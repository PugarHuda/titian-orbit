// Plays what a buyer can do beyond a plain order, over public HTTP and with fresh wallets:
//   qr       pay a seller by bank, and have the released USDC pay a PIX QR code (Gaian's sandbox)
//   partial  pay 75% of what is due by mistake: the escrow releases that share
//   deposit  an offer that asks for a refundable deposit (needs SELLER_BRL_SECRET: skipped without it)
//   reversal the seller proves the bank reversed the payment; the buyer is blocked, repays, and can order again
//            (needs the same key: skipped without it)
// usage: node scripts/buy-extras.ts <site>
import assert from "node:assert/strict";
import fs from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder, authorizeEntry, xdr } from "@stellar/stellar-sdk";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const secrets = new URL("../../.secrets.env", import.meta.url);
if (fs.existsSync(secrets)) for (const l of fs.readFileSync(secrets, "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = async (path: string, body: unknown, jwt?: string): Promise<Json> =>
  (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) }, body: JSON.stringify(body) })).json();
const ok = (j: Json) => { assert.ok(!j.error, String(j.error)); return j; };
const toml = await (await fetch(`${base}/.well-known/stellar.toml`)).text();
const AUTH = toml.match(/WEB_AUTH_ENDPOINT\s*=\s*"([^"]+)"/)![1];
async function signIn(kp: Keypair) {
  const c = TransactionBuilder.fromXDR((await (await fetch(`${AUTH}?account=${kp.publicKey()}`)).json()).transaction, Networks.TESTNET);
  c.sign(kp);
  return String(ok(await (await fetch(AUTH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: c.toXDR() }) })).json()).token);
}
async function wallet(usdc = 0) {
  const kp = Keypair.random();
  assert.ok((await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`)).ok, "friendbot");
  const b = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET }).addOperation(Operation.changeTrust({ asset: USDC }));
  if (usdc) b.addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "1500", destination: kp.publicKey(), destAsset: USDC, destAmount: String(usdc) }));
  const t = b.setTimeout(60).build(); t.sign(kp);
  await horizon.submitTransaction(t);
  return { kp, jwt: await signIn(kp) };
}
const usdcOf = async (kp: Keypair) => Number((await horizon.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance ?? 0);
const signAll = (list: string[], until: number, kp: Keypair) =>
  Promise.all(list.map(async (b) => (await authorizeEntry(xdr.SorobanAuthorizationEntry.fromXDR(b, "base64"), kp, until, Networks.TESTNET)).toXDR("base64")));
type Offer = { id: number; provider: string; available: number; min: number; max: number; paused?: boolean; depositBps: number; currency: string; seller: string };
const offers = async (): Promise<Offer[]> => (await (await fetch(`${base}/api/offers`)).json()).offers;
const pick = (list: Offer[], usdc: number) => { const o = list.find((x) => x.provider === "demo" && x.available >= usdc && x.min <= usdc && (!x.max || x.max >= usdc) && !x.paused && !x.depositBps); assert.ok(o, `no demo offer with ${usdc} USDC`); return o; };

async function payQr() {
  const { kp, jwt } = await wallet();
  const q = await post("/api/cashout", { action: "quote", country: "BR" }, jwt);
  if (/not configured/.test(q.error ?? "")) { console.log("qr: skipped, this server has no Gaian key"); return; }
  ok(q);
  const amount = String(Math.max(1, Math.ceil((Number(q.usdc) / 0.9975) * 100 + 1e-6) / 100));
  const i = ok(await post("/api/reserve", { token: jwt, offerId: pick(await offers(), Number(amount)).id, amount }));
  const at = { action: "route", memo: q.memo, intentId: i.intentId };
  const p = ok(await post("/api/cashout", { ...at, step: "prepare" }, jwt));
  ok(await post("/api/cashout", { ...at, step: "send", payout: await signAll(p.payout, p.validUntil, kp) }, jwt));
  const other = await wallet();
  assert.match(String((await post("/api/cashout", { ...at, step: "send", payout: [] }, other.jwt)).error), /not your order/, "a stranger cannot reroute it");
  assert.ok((await post("/api/cashout", { action: "settle", memo: q.memo }, jwt)).pending, "nothing is paid before the bank transfer is proven");
  ok(await post("/api/prove-demo", { intentId: i.intentId }));
  let s: Json = { pending: true };
  for (let n = 0; s.pending && n < 20; n++) { s = ok(await post("/api/cashout", { action: "settle", memo: q.memo }, jwt)); if (s.pending) await new Promise((r) => setTimeout(r, 3000)); }
  assert.equal(s.status, "paid", JSON.stringify(s));
  assert.equal(await usdcOf(kp), 0, "the USDC paid the QR, not the wallet");
  console.log(`qr: paid ${i.fiatDue} ${i.currency} by bank; order #${i.intentId} released ${s.received} USDC (${s.deposited}); QR paid ${s.fiat} ${s.fiatCurrency} (${s.payment})`);
}
async function partial() {
  const { kp, jwt } = await wallet();
  const i = ok(await post("/api/reserve", { token: jwt, offerId: pick(await offers(), 4).id, amount: "4" }));
  const r = ok(await post("/api/prove-demo", { intentId: i.intentId, share: 0.75 }));
  const got = await usdcOf(kp);
  assert.ok(got > 2.9 && got < 3, `released ${got}`);
  console.log(`partial: paid 75% of order #${i.intentId}, got ${got} of 4 USDC (${r.hash})`);
}
async function depositAndReversal() {
  if (!process.env.SELLER_BRL_SECRET) return console.log("deposit, reversal: skipped, no seller key here");
  const { keyClient } = await import("../src/lib/ramp.ts");
  const seller = Keypair.fromSecret(process.env.SELLER_BRL_SECRET);
  const c = await keyClient(seller.secret());
  const mine = (await offers()).find((o) => o.seller === seller.publicKey() && o.provider === "demo" && o.available >= 2);
  assert.ok(mine, "the BRL seller has no offer with 2 USDC");
  const set = async (bps: number) => (await c.set_buyer_deposit({ offer_id: BigInt(mine.id), bps })).signAndSend();
  const { kp, jwt } = await wallet(5);
  await set(500);
  try {
    const order = { token: jwt, offerId: mine.id, amount: "2" };
    const ask = ok(await post("/api/reserve", order));
    assert.equal(ask.needsDeposit?.usdc, 0.1);
    const i = ok(await post("/api/reserve", { ...order, deposit: await signAll(ask.needsDeposit.auth, ask.needsDeposit.validUntil, kp) }));
    assert.equal(await usdcOf(kp), 4.9);
    ok(await post("/api/prove-demo", { intentId: i.intentId }));
    const got = await usdcOf(kp);
    assert.ok(got > 6.99, `deposit back and USDC in: ${got}`);
    console.log(`deposit: 0.1 USDC locked with order #${i.intentId}, back on payment (${i.hash})`);

    const sj = await signIn(seller);
    assert.match(String((await post("/api/med", { action: "prove", intentId: i.intentId }, jwt)).error), /only the seller/);
    const rev = ok(await post("/api/med", { action: "prove", intentId: i.intentId }, sj));
    assert.match(String((await post("/api/reserve", order)).error), /reversed/, "blocked");
    const p = ok(await post("/api/med", { action: "repay", step: "prepare", intentId: i.intentId }, jwt));
    const paid = ok(await post("/api/med", { action: "repay", step: "send", intentId: i.intentId, repay: await signAll(p.repay, p.validUntil, kp) }, jwt));
    assert.ok(ok(await post("/api/reserve", order)).needsDeposit, "can order again");
    console.log(`reversal: proven (${rev.hash}), buyer blocked, repaid ${rev.amount} USDC (${paid.repay}), can order again`);
  } finally { await set(0); }
}
// at the same time: it is quicker, and the anchor's one account must cope with requests that overlap
await Promise.all([payQr(), partial(), depositAndReversal()]);
