// USDC from another chain into a Stellar account through Circle CCTP: how a seller holding USDC on
// Arc or Base funds their offers. A round trip with no Titian keys and no faucet:
// 1. `cctp-buy.ts` with DOMAIN=26 buys 5 USDC by (demo) bank transfer, and the escrow's CCTP hook
//    sends it to a new EVM wallet on Arc Testnet, where gas is paid in USDC.
// 2. That wallet burns it towards Stellar with Circle's CctpForwarder as mint recipient and caller,
//    and a new Stellar wallet as the forward recipient in the hook data.
// 3. Once Iris attests the burn, Titian's anchor submits the forwarder's `mint_and_forward`
//    (POST /api/cctp {step: "mint"}); it needs no one's signature.
// --qr: the burn pays a PIX QR code instead. The hook data names the anchor's account with an id of that quote's
// own (an M… address), the forwarder mints there, and the anchor pays the QR through Gaian.
// usage: node scripts/cctp-in.ts [https://titian-orbit.vercel.app] [--fast | --qr]   (ARC_RPC=… to use another Arc RPC)
// --fast burns as a CCTP fast transfer (soft finality, the fee /api/cctp?fast= quotes from Iris).
import { execFileSync } from "node:child_process";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { Contract, JsonRpcProvider, Wallet } from "ethers";
import { SOURCES, TOKEN_MESSENGER, forwardHookData, forwarderBytes32 } from "../src/lib/cctp.ts";

const args = process.argv.slice(2);
const FAST = args.includes("--fast"), QR = args.includes("--qr");
const base = (args.find((a) => !a.startsWith("--")) ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const EXPERT = "https://stellar.expert/explorer/testnet";
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const arc = SOURCES[26];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");

// Arc's public RPC turns eth_sendRawTransaction away at times ("method not supported"): the same signed bytes then go
// through another public endpoint, which cannot do anything else with them
const at = (url: string) => new JsonRpcProvider(url, arc.chainId, { staticNetwork: true });
const arcRpc = at(process.env.ARC_RPC ?? arc.rpc), spare = at("https://arc-testnet.drpc.org");
const ask = arcRpc.send.bind(arcRpc);
arcRpc.send = (method, params) => ask(method, params).catch((e) => {
  if (method === "eth_sendRawTransaction" && /not supported/.test(String(e.message))) return spare.send(method, params);
  throw e;
});
// the EVM wallet on Arc, funded by step 1
const evm = Wallet.createRandom().connect(arcRpc);
execFileSync(process.execPath, ["scripts/cctp-buy.ts", base], { stdio: "inherit", env: { ...process.env, DOMAIN: "26", EVM: evm.address, ...(QR ? { BUY_USDC: "6" } : {}) } });
const usdc = new Contract(arc.usdc, ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"], evm);
let bal = 0n;
for (let t = 0; t < 60 && bal === 0n; t++) { bal = await usdc.balanceOf(evm.address); if (!bal) await sleep(5000); }
if (!bal) throw new Error("no USDC arrived on Arc");
console.log(`\nArc wallet ${evm.address} holds ${Number(bal) / 1e6} USDC`);

// the Stellar recipient: a new account with a USDC trustline
const kp = Keypair.random();
await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
const tl = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: USDC })).setTimeout(60).build();
tl.sign(kp);
await horizon.submitTransaction(tl);
console.log(`Stellar recipient ${kp.publicKey()}`);

let quote: { to: string; usdc: string; memo: string } | null = null, jwt = "";
const cashout = async (body: object) => {
  const j = await (await fetch(`${base}/api/cashout`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) })).json();
  if (j.error) throw new Error(j.error);
  return j;
};
if (QR) {
  const auth = (await (await fetch(`${base}/.well-known/stellar.toml`)).text()).match(/WEB_AUTH_ENDPOINT\s*=\s*"([^"]+)"/)![1];
  const c = TransactionBuilder.fromXDR((await (await fetch(`${auth}?account=${kp.publicKey()}`)).json()).transaction, Networks.TESTNET);
  c.sign(kp);
  jwt = (await (await fetch(auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: c.toXDR() }) })).json()).token;
  // the sample code asks for 25 BRL whatever we pass: step 1 bought 6 USDC, so Circle's fee can move
  quote = await cashout({ action: "quote", country: "BR", via: "cctp" });
  console.log(`QR quote: ${quote!.usdc} USDC to ${quote!.to}`);
}

// burn on Arc towards Stellar, keeping 0.2 USDC for gas; standard finality (2000) has no CCTP fee
const amount = quote ? BigInt(Math.round(Number(quote.usdc) * 1e6)) : bal - 200_000n;
if (amount > bal - 100_000n) throw new Error(`the QR needs ${Number(amount) / 1e6} USDC, more than the Arc wallet holds`);
const { finality, maxFee } = FAST ? await (await fetch(`${base}/api/cctp?fast=26&amount=${amount}`)).json() : { finality: 2000, maxFee: "0" };
await (await usdc.approve(TOKEN_MESSENGER, amount)).wait();
const tm = new Contract(TOKEN_MESSENGER, ["function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"], evm);
const burn = await (await tm.depositForBurnWithHook(amount, 27, forwarderBytes32(), arc.usdc, forwarderBytes32(), BigInt(maxFee), finality, forwardHookData(quote?.to ?? kp.publicKey()))).wait();
const t0 = Date.now();
console.log(`burned ${Number(amount) / 1e6} USDC on Arc towards Stellar (finality ${finality}, max fee ${maxFee}): ${arc.tx}${burn!.hash}`);

// Iris attests it; the anchor completes it on Stellar
for (let t = 0; ; t++) {
  const s = await (await fetch(`${base}/api/cctp?from=26&burn=${burn!.hash}`)).json();
  if (s.attested) { console.log(`Iris: ${s.status} after ${Math.round((Date.now() - t0) / 1000)} s, pays ${s.recipient}`); break; }
  if (t > 90) throw new Error(`not attested: ${JSON.stringify(s)}`);
  if (t % 6 === 0) console.log(`Iris: ${s.status ?? s.error}`);
  await sleep(10_000);
}
const m = await (await fetch(`${base}/api/cctp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "mint", from: 26, burn: burn!.hash }) })).json();
if (!m.hash) throw new Error(m.error);
console.log(`mint_and_forward on Stellar: ${EXPERT}/tx/${m.hash}`);
if (quote) {
  let s = { pending: true } as { pending?: boolean; status?: string; fiat?: number; fiatCurrency?: string; payment?: string };
  for (let n = 0; s.pending && n < 20; n++) { s = await cashout({ action: "settle", memo: quote.memo }); if (s.pending) await sleep(3000); }
  console.log(s.status === "paid" ? `QR: paid, ${s.fiat} ${s.fiatCurrency}, ${EXPERT}/tx/${s.payment}` : `QR: ${JSON.stringify(s)}`);
  process.exit(s.status === "paid" ? 0 : 1);
}
const line = (await horizon.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC");
console.log(`USDC on Stellar at ${kp.publicKey()}: ${line?.balance}`);
if (!Number(line?.balance)) process.exit(1);
