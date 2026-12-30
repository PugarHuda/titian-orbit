// Uploads a ramp WASM, creates the contract and prepays 30 days of storage for both. The stellar CLI cannot do this while
// testnet's rent is high: one upload costs thousands of XLM and its fee field stops at 429 (see FEE_CAP in ramp.ts), so
// each step goes out in a fee bump, paid from Friendbot. Prints the contract id last. Each step is skipped if it is done.
// usage: node scripts/deploy.ts <file.wasm>      deploys the ramp (--plain [addresses] for another contract and its constructor's
//                                                 addresses: the probe takes none, vouch takes the escrow and USDC)
//        node scripts/deploy.ts <CONTRACT_ID> [days]    only prepays (30 days unless told), for any contract: one whose own code extends its storage
//        (the CCTP hook) charges that to whoever calls it next, which was 7,719 XLM on 2026-12-22
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { Address, Contract, Keypair, Operation, SorobanDataBuilder, type Transaction, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { QUICKNET_KEY } from "../src/lib/beacon.ts";
import { keepFunded } from "../src/lib/channels.ts";
import { PASSPHRASE, REFLECTOR_FX, RPC_URL, USDC_SAC } from "../src/lib/config.ts";

for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }
const admin = Keypair.fromSecret(process.env.ADMIN_SECRET!), me = admin.publicKey(), s = new rpc.Server(RPC_URL);
const DAYS = Number(/^\d+$/.exec(process.argv[3] ?? "")?.[0] ?? 30), TTL = DAYS * 17_280;

/** Simulates, then sends with the simulated resource fee and 20% on top, inside a fee bump. */
async function send(what: string, op: xdr.Operation, data?: xdr.SorobanTransactionData) {
  const build = async (sorobanData?: xdr.SorobanTransactionData) =>
    new TransactionBuilder(await s.getAccount(me), { fee: "10000", networkPassphrase: PASSPHRASE, sorobanData }).addOperation(op).setTimeout(60).build();
  // the raw answer: the shared client caps the fee it reports
  const sim = await s._simulateTransaction(await build(data));
  assert.ok(sim.transactionData && sim.minResourceFee, `${what}: ${sim.error}`);
  const fee = (BigInt(sim.minResourceFee) * 12n) / 10n;
  console.log(`${what}: at most ${Number(fee) / 1e7} XLM`);
  while (Number((await keepFunded(me, 0)).balances.find((b) => b.asset_type === "native")!.balance) < Number(fee) / 1e7 + 50) await keepFunded(me, Infinity);
  const env = (await build(new SorobanDataBuilder(sim.transactionData).setResourceFee(1).build())).toEnvelope() as xdr.TransactionEnvelope & { v1: xdr.TransactionV1Envelope };
  (env.v1.tx.ext as unknown as { sorobanData: { resourceFee: bigint } }).sorobanData.resourceFee = fee;
  // what the call may touch comes with its simulation, and so does who authorised it: the source account
  const auth = sim.results?.[0]?.auth ?? [];
  if (auth.length) (env.v1.tx.operations[0].body as unknown as { invokeHostFunctionOp: { auth: unknown[] } }).invokeHostFunctionOp.auth = auth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  const inner = TransactionBuilder.fromXDR(env.toXDR("base64"), PASSPHRASE) as Transaction;
  inner.sign(admin);
  const tx = TransactionBuilder.buildFeeBumpTransaction(admin, "10000", inner, PASSPHRASE);
  tx.sign(admin);
  const sent = await s.sendTransaction(tx);
  assert.equal(sent.status, "PENDING", JSON.stringify(sent, (_, v) => (typeof v === "bigint" ? String(v) : v)));
  const r = await s.pollTransaction(sent.hash, { attempts: 60 });
  assert.equal(r.status, "SUCCESS", `${what} ${sent.hash}`);
  console.log(`  ${sent.hash}`);
  return r as rpc.Api.GetSuccessfulTransactionResponse;
}

const codeKey = (hash: Buffer) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
let id = process.argv[2];
if (!/^C[A-Z2-7]{55}$/.test(id)) {
  const wasm = fs.readFileSync(id), hash = createHash("sha256").update(wasm).digest();
  if (!(await s.getLedgerEntries(codeKey(hash))).entries.length) await send("upload", Operation.uploadContractWasm({ wasm }));
  const arg = (a: string) => new Address(a).toScVal();
  const r = await send("create", Operation.createCustomContract({
    address: new Address(me), wasmHash: hash,
    // admin, usdc, oracle, band_bps, intent_ttl, beacon_key
    constructorArgs: process.argv[3] === "--plain" ? process.argv.slice(4).map(arg) : [arg(me), arg(USDC_SAC), arg(REFLECTOR_FX), nativeToScVal(300, { type: "u32" }), nativeToScVal(3600, { type: "u64" }), nativeToScVal(QUICKNET_KEY)],
  }));
  id = String(scValToNative(r.returnValue!));
  console.log(`created ${id}`);
}
const now = (await s.getLatestLedger()).sequence, instance = new Contract(id).getFootprint();
const code = codeKey(createHash("sha256").update(await s.getContractWasmByContractId(id)).digest());
for (const [what, key] of [["instance", instance], ["code", code]] as const) {
  const until = (await s.getLedgerEntries(key)).entries[0].liveUntilLedgerSeq ?? 0;
  console.log(`${what}: ${Math.floor((until - now) / 17_280)} days left`);
  if (until - now < TTL - 17_280) await send(`extend ${what} to ${DAYS} days`, Operation.extendFootprintTtl({ extendTo: TTL }), new SorobanDataBuilder().setReadOnly([key]).build());
}
console.log(id);
