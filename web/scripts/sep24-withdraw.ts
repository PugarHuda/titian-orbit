// SEP-24 withdrawal end to end against a running Titian: a wallet starts a withdrawal, the
// interactive step turns its USDC into a cash-out offer, a local buyer pays and proves, and the
// wallet's status goes incomplete -> pending_external -> completed.
// usage: node --env-file=.env.local scripts/sep24-withdraw.ts https://titian-orbit.vercel.app
import fs from "node:fs";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { keyClient } from "../src/lib/ramp.ts";
for (const l of fs.readFileSync("../.secrets.env", "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] = v; }
const base = process.argv[2] ?? "http://localhost:3100";
async function login(kp: Keypair) {
  const ch = await (await fetch(`${base}/auth?account=${kp.publicKey()}`)).json();
  const tx = TransactionBuilder.fromXDR(ch.transaction, Networks.TESTNET); tx.sign(kp);
  return (await (await fetch(`${base}/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: tx.toXDR() }) })).json()).token as string;
}
const wallet = Keypair.fromSecret(process.env.ARB2_SECRET!);
const jwt = await login(wallet);
const fd = new FormData(); fd.set("asset_code", "USDC"); fd.set("amount", "2");
const inter = await (await fetch(`${base}/sep24/transactions/withdraw/interactive`, { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: fd })).json();
console.log("interactive:", inter.type, inter.id);
const status = async () => (await (await fetch(`${base}/sep24/transaction?id=${inter.id}`, { headers: { authorization: `Bearer ${jwt}` } })).json()).transaction;
console.log("status:", (await status()).status);

// the interactive token lives in a URL: it must not work as a wallet session
const token0 = new URL(inter.url).searchParams.get("token");
const leaked = await fetch(`${base}/sep24/transaction?id=${inter.id}`, { headers: { authorization: `Bearer ${token0}` } });
console.log("interactive token as a session:", leaked.status, "(403 expected)");
// a SEP-38 sell quote presets the cash-out
const q = await (await fetch(`${base}/sep38/quote`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
  body: JSON.stringify({ sell_asset: "stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5", buy_asset: "iso4217:BRL", sell_amount: "3", context: "sep24" }) })).json();
const fq = new FormData(); fq.set("asset_code", "USDC"); fq.set("quote_id", q.id);
const iq = await (await fetch(`${base}/sep24/transactions/withdraw/interactive`, { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: fq })).json();
console.log("quoted withdrawal url presets:", new URL(iq.url).search.replace(/token=[^&]+&?/, ""));

// what the interactive page does: seal the payee with the withdrawal id, then the wallet signs create_offer
const token = new URL(inter.url).searchParams.get("token");
const payee = `pix:withdraw-${Date.now()}@titian.demo`;
const s = await (await fetch(`${base}/api/seal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payee, withdraw: token }) })).json();
const c = await keyClient(process.env.ARB2_SECRET!);
const { anchor } = await (await fetch(`${base}/api/offers`)).json(); // gated like /sell: the anchor may reserve after SEP-10
const sent = await (await c.create_offer({
  seller: wallet.publicKey(), amount: 20_000_000n, currency: "BRL", price_e7: 0n, provider: "demo",
  payee_hash: Buffer.from(s.hash, "hex"), payee_box: Buffer.from(s.box, "hex"),
  terms: { min_order: 10_000_000n, max_order: 0n, gate: anchor, premium_bps: 0 },
})).signAndSend();
const offerId = Number(sent.result);
console.log("cash-out offer", offerId);
const t1 = await status();
console.log("status:", t1.status, "|", t1.message);

// a local buyer pays the Pix key and proves it
const buyer = await login(Keypair.fromSecret(process.env.ARB1_SECRET!));
const res = await (await fetch(`${base}/api/reserve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: buyer, offerId, amount: "2" }) })).json();
console.log(`buyer reserved intent ${res.intentId}: pays ${res.fiatDue} ${res.currency} to ${res.payee ?? "(the sealed Pix key)"}`);
const pr = await (await fetch(`${base}/api/prove-demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intentId: res.intentId }) })).json();
console.log("proof settled:", pr.ok, pr.hash ?? pr.error);
const t2 = await status();
console.log("status:", JSON.stringify(t2));
const list = (await (await fetch(`${base}/sep24/transactions?asset_code=USDC&kind=withdrawal`, { headers: { authorization: `Bearer ${jwt}` } })).json()).transactions;
console.log("withdrawal history:", list.length, list.some((t: { id: string }) => t.id === inter.id));
