// Pay by bank, receive USDC on Base: one order through the live escrow and the CCTP hook, no Titian keys.
// A new wallet reserves an order, names the CCTP hook as the order's hook and a Base Sepolia address as the
// destination, then settles with the demo rail's proof. The escrow hands the USDC to the hook, which burns it
// through Circle CCTP; Circle's forwarder mints it on Base Sepolia.
// usage: node scripts/cctp-buy.ts [https://titian-orbit.vercel.app]
//   DOMAIN=26 for Arc Testnet instead of Base Sepolia; EVM=0x… to name the recipient (default: a new address)
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { Wallet } from "ethers";
import { keyClient } from "../src/lib/ramp.ts";
import { CCTP_HOOK, RPC_URL } from "../src/lib/config.ts";
import { SOURCES } from "../src/lib/cctp.ts";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const EXPERT = "https://stellar.expert/explorer/testnet";
const DOMAIN = Number(process.env.DOMAIN ?? 6);
const chain = SOURCES[DOMAIN];
if (!chain) throw new Error("DOMAIN must be 6 (Base Sepolia) or 26 (Arc Testnet)");
const chainRpc = process.env.ARC_RPC && DOMAIN === 26 ? process.env.ARC_RPC : chain.rpc;
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const server = new rpc.Server(RPC_URL);
const post = async (path: string, body: unknown) =>
  (await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const chainUsdc = async (addr: string) => {
  const data = "0x70a08231" + addr.slice(2).toLowerCase().padStart(64, "0"); // balanceOf(addr)
  const r = await (await fetch(chainRpc, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: chain.usdc, data }, "latest"] }) })).json();
  return Number(BigInt(r.result)) / 1e6;
};

// a new wallet, signed in with SEP-10
const kp = Keypair.random();
await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
const tl = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5") })).setTimeout(60).build();
tl.sign(kp);
await horizon.submitTransaction(tl);
const toml = await (await fetch(`${base}/.well-known/stellar.toml`)).text();
const AUTH = toml.match(/WEB_AUTH_ENDPOINT\s*=\s*"([^"]+)"/)![1];
const ch = TransactionBuilder.fromXDR((await (await fetch(`${AUTH}?account=${kp.publicKey()}`)).json()).transaction, Networks.TESTNET);
ch.sign(kp);
const { token } = await (await fetch(AUTH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: ch.toXDR() }) })).json();
const evm = process.env.EVM ?? Wallet.createRandom().address;
console.log(`Stellar wallet ${kp.publicKey()}\n${chain.name} recipient ${evm}`);

const usdc = process.env.BUY_USDC ?? "5";
// reserve it on a demo-rail offer
const { offers } = await (await fetch(`${base}/api/offers`)).json();
const offer = offers.find((o: { provider: string; available: string; min: number; max: number; paused?: boolean }) => o.provider === "demo" && Number(o.available) >= Number(usdc) && o.min <= Number(usdc) && (!o.max || o.max >= Number(usdc)) && !o.paused);
const res = await post("/api/reserve", { token, offerId: offer.id, amount: usdc });
if (res.intentId === undefined) throw new Error(JSON.stringify(res));
console.log(`order #${res.intentId} reserved: pay ${res.fiatDue} ${res.currency}`);

// the buyer names the CCTP hook on the escrow, and the destination on the hook
const buyer = await keyClient(kp.secret());
const hookTx = await (await buyer.set_hook({ intent_id: BigInt(res.intentId), hook: CCTP_HOOK })).signAndSend();
console.log(`set_hook: ${EXPERT}/tx/${hookTx.sendTransactionResponse?.hash}`);
const { xdr, error } = await post("/api/cctp", { buyer: kp.publicKey(), intentId: res.intentId, domain: DOMAIN, evm });
if (!xdr) throw new Error(error);
const dtx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
dtx.sign(kp);
const sent = await server.sendTransaction(dtx);
let got = await server.getTransaction(sent.hash);
while (got.status === "NOT_FOUND") { await new Promise((r) => setTimeout(r, 1500)); got = await server.getTransaction(sent.hash); }
console.log(`set_destination (${got.status}): ${EXPERT}/tx/${sent.hash}`);
if (got.status !== "SUCCESS") throw new Error("the destination was not saved, so the order would settle on Stellar");

// settle with the proof: the escrow pays the hook, the hook burns through CCTP
const pr = await post("/api/prove-demo", { intentId: res.intentId });
if (!pr.ok) throw new Error(pr.error);
console.log(`settled, USDC burned through CCTP: ${EXPERT}/tx/${pr.hash}`);

// Circle attests the burn and its forwarder mints on the EVM chain
for (let t = 0; t < 120; t++) {
  const s = await (await fetch(`${base}/api/cctp?tx=${pr.hash}`)).json();
  if (s.forwardTxHash) {
    console.log(`Iris: ${s.status}, forward ${s.forwardState}; ${chain.name} mint: ${chain.tx}${s.forwardTxHash}`);
    break;
  }
  if (t % 6 === 0) console.log(`Iris: ${s.status ?? s.error}${s.forwardState ? `, forward ${s.forwardState}` : ""}`);
  await new Promise((r) => setTimeout(r, 10_000));
}
for (let t = 0; t < 30; t++) {
  const b = await chainUsdc(evm);
  if (b > 0) { console.log(`USDC on ${chain.name} at ${evm}: ${b}`); break; }
  await new Promise((r) => setTimeout(r, 5_000));
}
