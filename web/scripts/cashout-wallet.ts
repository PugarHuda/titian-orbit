// Plays a wallet cashing USDC out to a PIX QR code through the anchor: SEP-10 -> quote (Gaian
// decodes and prices the QR) -> USDC to the anchor's Fystack MPC treasury with the memo ->
// settle: Fystack credits the deposit, the anchor pays the QR through Gaian, and the treasury
// refills the anchor under Fystack's policy. Public HTTP only.
// usage: node scripts/cashout-wallet.ts <site>
//        OUTCOME=fail|pending|timeout node --env-file=../.secrets.env scripts/cashout-wallet.ts <site>
//        has Gaian's sandbox end the payout that way (the team's demo seller pays), and waits for the refund
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { sep7Pay } from "../src/lib/config.ts";

const base = process.argv[2] ?? "http://localhost:3100";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const toml = await (await fetch(`${base}/.well-known/stellar.toml`)).text();
const AUTH = toml.match(/WEB_AUTH_ENDPOINT = "([^"]+)"/)![1];

const OUTCOME = process.env.OUTCOME;
const kp = OUTCOME ? Keypair.fromSecret(process.env.SELLER_EUR_SECRET!) : Keypair.random();
if (!OUTCOME) await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
const setup = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: USDC }))
  .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: kp.publicKey(), destAsset: USDC, destAmount: "10" }))
  .setTimeout(60).build();
setup.sign(kp);
await horizon.submitTransaction(setup);
const ch = await (await fetch(`${AUTH}?account=${kp.publicKey()}`)).json();
const c = TransactionBuilder.fromXDR(ch.transaction, Networks.TESTNET);
c.sign(kp);
const jwt = (await (await fetch(AUTH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: c.toXDR() }) })).json()).token;

const post = async (body: unknown) => {
  const r = await (await fetch(`${base}/api/cashout`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) })).json();
  if (r.error) throw new Error(r.error);
  return r;
};
const QR = "00020126380014br.gov.bcb.pix0116test@example.com520400005303986540525.005802BR5913FULANO DE TAL6009SAO PAULO62070503***6304EC18";
const q = await post({ action: "quote", country: process.env.COUNTRY ?? "BR", outcome: OUTCOME }).catch((e: Error) => { // COUNTRY=VN or ID for VietQR or QRIS
  // SKIP_IF_OFF=1 (live CI, not for Brazil): Gaian itself says it has no provider for this country now. Any other error still fails
  if (!process.env.SKIP_IF_OFF || !/^Gaian cannot pay QR codes in [A-Z]{2} right now/.test(e.message)) throw e;
  console.log(`::warning title=${process.env.COUNTRY} cash-out NOT tested::${e.message}`);
  process.exit(0);
});
console.log("quote:", q.usdc, "USDC for", q.fiat, q.fiatCurrency, "| beneficiary:", JSON.stringify(q.beneficiary).slice(0, 160));
// SEP7=1: pay what the SEP-7 link says, as a phone wallet would, and settle by memo alone
const link = new URL(sep7Pay(q).replace("web+stellar:", "https://sep7.invalid/")).searchParams;
const pay = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: process.env.SEP7 ? link.get("network_passphrase")! : Networks.TESTNET })
  .addOperation(process.env.SEP7
    ? Operation.payment({ destination: link.get("destination")!, asset: new Asset(link.get("asset_code")!, link.get("asset_issuer")!), amount: link.get("amount")! })
    : Operation.payment({ destination: q.to, asset: USDC, amount: q.usdc }))
  .addMemo(Memo.text(process.env.SEP7 ? link.get("memo")! : q.memo))
  .setTimeout(60).build();
pay.sign(kp);
const sent = await horizon.submitTransaction(pay);
console.log("into the treasury:", q.to, sent.hash, process.env.SEP7 ? "(from the SEP-7 link)" : "");
let s = await post({ action: "settle", memo: q.memo, ...(process.env.SEP7 ? {} : { hash: sent.hash }) });
for (let n = 0; s.pending && n < 20; n++) { await new Promise((r) => setTimeout(r, 3000)); s = await post({ action: "settle", memo: q.memo }); }
console.log("fystack deposit:", s.deposit.status, "| gaian:", s.gaian.statusLabel, s.payment, "| refill:", JSON.stringify(s.refill));
if (OUTCOME) {
  // nobody settles again: only reading it (or the webhook, or the sweep) ends it from here
  for (let n = 0; s.status === "processing" && n < 40; n++) { await new Promise((r) => setTimeout(r, 5000)); s = await (await fetch(`${base}/api/cashout?memo=${q.memo}`)).json(); }
  console.log(OUTCOME, "->", s.status, "|", s.reason ?? "", s.refund ?? "", s.refunded ?? "");
  process.exit(s.status === (OUTCOME === "pending" ? "paid" : "refunded") ? 0 : 1);
}
if (s.gaian.statusLabel !== "completed") process.exit(1);

// The same through SEP-6, as any wallet would: GET /withdraw?funding_method=QR_BR, then pay it
// with XLM (a path payment: the DEX converts, the treasury receives exactly the USDC), then poll.
const S6 = toml.match(/TRANSFER_SERVER = "([^"]+)"/)![1];
const h6 = { authorization: `Bearer ${jwt}` };
const w = await (await fetch(`${S6}/withdraw?asset_code=USDC&funding_method=QR_BR&dest=${encodeURIComponent(QR)}&dest_extra=25`, { headers: h6 })).json();
if (!w.id) throw new Error(`SEP-6 QR withdraw: ${JSON.stringify(w)}`);
const due = String(w.extra_info.message).match(/Send ([\d.]+) USDC/)![1];
console.log("sep-6 qr:", w.id, w.account_id, w.memo, due, "USDC");
const x = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: w.account_id, destAsset: USDC, destAmount: due }))
  .addMemo(Memo.text(w.memo))
  .setTimeout(60).build();
x.sign(kp);
console.log("paid with XLM:", (await horizon.submitTransaction(x)).hash);
let st = { status: "" , message: "" };
for (let n = 0; n < 30 && !["completed", "refunded", "error"].includes(st.status); n++) {
  await new Promise((r) => setTimeout(r, 4000));
  st = (await (await fetch(`${S6}/transaction?id=${w.id}`, { headers: h6 })).json()).transaction;
}
console.log("sep-6 status:", st.status, "|", st.message);
if (st.status !== "completed") process.exit(1);
