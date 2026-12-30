// One command for judges, from a clean clone, no secrets: `cd web && npm ci && npm run judge`.
// Plays a brand-new wallet against the live anchor on Stellar testnet and checks each claim on-chain:
//   1. SEP-1 + SEP-10: the anchor publishes its toml and signs us in
//   2. SEP-24: a deposit is opened and an order reserved in the escrow
//   3. five forged payment proofs are each refused by the contract (simulated, nothing sent)
//   4. the honest proof settles the order: the contract releases USDC to our wallet
//   5. a proof of a real PayPal sandbox payment, signed by Reclaim's public attestor, meets the same contract
// usage: npm run judge [-- https://titian-orbit.vercel.app]
import fs from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { askEscrow, edited, VERDICTS } from "../src/lib/probe.ts";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const EXPERT = "https://stellar.expert/explorer/testnet";
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
};
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) =>
  (await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })).json();

console.log(`Titian judge run against ${base}\n`);

// 1. a new wallet with a USDC trustline, signed in with SEP-10
const kp = Keypair.random();
await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
const tl = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: USDC })).setTimeout(60).build();
tl.sign(kp);
await horizon.submitTransaction(tl);
console.log(`wallet ${kp.publicKey()}  ${EXPERT}/account/${kp.publicKey()}\n`);

const toml = await (await fetch(`${base}/.well-known/stellar.toml`)).text();
const get = (k: string) => toml.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`))?.[1];
const AUTH = get("WEB_AUTH_ENDPOINT"), T24 = get("TRANSFER_SERVER_SEP0024");
check("SEP-1 stellar.toml lists SEP-10 and SEP-24 endpoints", !!AUTH && !!T24);
const ch = await (await fetch(`${AUTH}?account=${kp.publicKey()}`)).json();
const ctx = TransactionBuilder.fromXDR(ch.transaction, Networks.TESTNET);
ctx.sign(kp);
const { token: jwt } = await (await fetch(AUTH!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: ctx.toXDR() }) })).json();
check("SEP-10 challenge signed, session token issued", !!jwt);

// 2. SEP-24 deposit, then an order on a demo-rail offer
const fd = new FormData();
fd.set("asset_code", "USDC"); fd.set("account", kp.publicKey()); fd.set("amount", "5");
const inter = await (await fetch(`${T24}/transactions/deposit/interactive`, { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: fd })).json();
check("SEP-24 interactive deposit opened", inter.type === "interactive_customer_info_needed", inter.id);
const token = new URL(inter.url).searchParams.get("token");
const { offers } = await (await fetch(`${base}/api/offers`)).json();
const offer = offers.find((o: { provider: string; available: string; min: number; max: number; paused?: boolean }) => o.provider === "demo" && Number(o.available) >= 5 && o.min <= 5 && (!o.max || o.max >= 5) && !o.paused);
if (!offer) throw new Error("no demo-rail offer with 5 USDC available right now");
const res = await post("/api/reserve", { token, offerId: offer.id, amount: "5" });
check("order reserved in the escrow", res.intentId !== undefined, `intent #${res.intentId}: pay ${res.fiatDue} ${res.currency}${res.hash ? `  ${EXPERT}/tx/${res.hash}` : ""}`);
if (res.intentId === undefined) {
  console.log(`\nStopped: the server did not open the order. Its answer: ${res.error ?? JSON.stringify(res)}`);
  process.exit(1);
}

// 3. forged proofs: the server signs a dishonest record, the contract judges it in simulation
for (const attack of ["underpay", "stranger", "other", "old", "forge"]) {
  const t = await post("/api/tamper", { intentId: res.intentId, attack, token: jwt });
  const refused = typeof t.verdict === "string" && !t.verdict.startsWith("accepted");
  check(`forged proof refused: ${t.attack ?? attack}`, refused, t.verdict ?? t.error);
}

// 4. the honest proof settles on-chain and the USDC lands in the wallet
const pr = await post("/api/prove-demo", { intentId: res.intentId });
check("honest proof verified on-chain, order settled", pr.ok === true, pr.hash ? `${EXPERT}/tx/${pr.hash}` : pr.error);
const bal = (await horizon.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance;
check("USDC released to the wallet", Number(bal) > 0, `${bal} USDC`);
const st = (await (await fetch(`${T24}/transaction?id=${inter.id}`, { headers: { authorization: `Bearer ${jwt}` } })).json()).transaction;
check("SEP-24 transaction completed", st?.status === "completed", st?.status);

// 5. steps 3 and 4 use the demo bank, whose test key our server holds. This proof is not ours: Reclaim signed it. The contract
// checks signature, then recipe, then order. So a genuine proof of an old order gets as far as "another order" (13), and the
// same proof with one digit changed stops at the signature (11). Straight to the network's RPC, our server is not asked.
const real = JSON.parse(fs.readFileSync(new URL("../public/proofs/paypal.json", import.meta.url), "utf8"));
const pp = offers.find((o: { provider: string }) => o.provider === "paypal");
for (const [name, proof, want] of [["real PayPal proof: Reclaim's signature accepted by the contract", real, 13], ["same proof, one digit changed: refused", edited(real), 11]] as const) {
  const n = await askEscrow(proof, pp?.id).catch((e) => String(e.message ?? e));
  check(name, n === want, typeof n === "number" ? VERDICTS[n] ?? `error ${n}` : n);
}

const failed = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
if (failed) process.exitCode = 1;
