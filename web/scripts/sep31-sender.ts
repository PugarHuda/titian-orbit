// Plays a SEP-31 *sending* anchor against Titian, then a local buyer who pays the receiver:
// SEP-1 -> SEP-10 -> SEP-31 info -> SEP-12 receiver -> SEP-31 transaction -> USDC payment with
// the memo -> poll until the payout is listed -> a BRL buyer pays the receiver and proves it
// -> poll until completed. Public HTTP only, no keys of Titian's.
// usage: node scripts/sep31-sender.ts https://titian-orbit.vercel.app
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const base = process.argv[2] ?? "http://localhost:3100";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const toml = await (await fetch(`${base}/.well-known/stellar.toml`)).text();
const get = (k: string) => toml.match(new RegExp(`${k} = "([^"]+)"`))![1];
const AUTH = get("WEB_AUTH_ENDPOINT"), S31 = get("DIRECT_PAYMENT_SERVER"), KYC = get("KYC_SERVER");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function account(withUsdc: string | null) {
  const kp = Keypair.random();
  await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  const t = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: USDC }));
  if (withUsdc) t.addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: kp.publicKey(), destAsset: USDC, destAmount: withUsdc }));
  const tx = t.setTimeout(60).build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
  return kp;
}

async function signIn(kp: Keypair) {
  const ch = await (await fetch(`${AUTH}?account=${kp.publicKey()}`)).json();
  const tx = TransactionBuilder.fromXDR(ch.transaction, Networks.TESTNET);
  tx.sign(kp);
  return (await (await fetch(AUTH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: tx.toXDR() }) })).json()).token as string;
}

// --- the sending anchor ---
const sender = await account("10");
const jwt = await signIn(sender);
const h = { authorization: `Bearer ${jwt}`, "content-type": "application/json" };
const info = await (await fetch(`${S31}/info`)).json();
console.log("SEP-31 receiver types:", Object.keys(info.receive.USDC.sep12.receiver.types).join(", "));
const need = await (await fetch(`${KYC}/customer?type=sep31-receiver-brl`, { headers: h })).json();
console.log("SEP-12 receiver needs:", Object.keys(need.fields).join(", "));
const receiver = await (await fetch(`${KYC}/customer`, { method: "PUT", headers: h, body: JSON.stringify({ type: "sep31-receiver-brl", bank_account_number: "pix:avo.lucia@titian.demo" }) })).json();
const senderId = await (await fetch(`${KYC}/customer`, { method: "PUT", headers: h, body: JSON.stringify({ type: "sep31-sender" }) })).json();
const t = await (await fetch(`${S31}/transactions`, { method: "POST", headers: h, body: JSON.stringify({ amount: "5", asset_code: "USDC", sender_id: senderId.id, receiver_id: receiver.id }) })).json();
if (t.error) throw new Error(t.error);
console.log(`transaction ${t.id.slice(0, 16)}…: send 5 USDC to ${t.stellar_account_id.slice(0, 6)}… memo ${t.stellar_memo}`);

const pay = new TransactionBuilder(await horizon.loadAccount(sender.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: t.stellar_account_id, asset: USDC, amount: "5" }))
  .addMemo(Memo.hash(Buffer.from(t.stellar_memo, "base64").toString("hex")))
  .setTimeout(60).build();
pay.sign(sender);
console.log("paid:", (await horizon.submitTransaction(pay)).hash);

const status = async () => (await (await fetch(`${S31}/transactions/${t.id}`, { headers: h })).json()).transaction;
let s = await status();
for (let k = 0; k < 20 && s.status === "pending_sender"; k++) { await sleep(3000); s = await status(); }
console.log(`status: ${s.status}, ${s.amount_out} ${s.amount_out_asset}: ${s.message}`);
const offerId = Number(s.more_info_url.split("/r/o")[1]);

// --- a local BRL buyer pays the receiver ---
const buyer = await account(null);
const token = await signIn(buyer);
const res = await (await fetch(`${base}/api/reserve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, offerId, amount: "5" }) })).json();
if (res.error) throw new Error(res.error);
console.log(`buyer reserved order ${res.intentId}: pay ${res.fiatDue} ${res.currency} to ${res.payee}`);
const pr = await (await fetch(`${base}/api/prove-demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intentId: res.intentId }) })).json();
console.log("proof settled:", pr.ok, pr.hash ?? pr.error);
const seen = (await status()).status;
console.log("track:", s.more_info_url, "| sender sees:", seen);
if (seen !== "completed") process.exitCode = 1;
