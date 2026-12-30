// Cash out to any QR, through the anchor's Fystack treasury and Gaian.
//
//   1. quote:  Gaian decodes the QR and prices it; the user is told to send that much USDC to the
//              treasury, a Fystack MPC wallet on Stellar, with a one-time memo.
//   2. settle: the payment must be on the ledger (Horizon) and credited by Fystack (its deposit
//              record, or the deposit.confirmed webhook). The anchor's hot account then pays the
//              QR through Gaian, and asks Fystack to refill itself from the treasury by the same
//              amount. Fystack's policy decides that refill: small ones to the hot account pass
//              on their own, anything else waits for the approval group, and the anchor's key can
//              never send treasury money anywhere but the hot account.
//
// The user's USDC therefore sits in MPC custody, not in a hot key, from the moment it arrives;
// the hot key only ever holds one float, which the treasury tops up under a written policy.
import { Account, Asset, BASE_FEE, Claimant, Horizon, Memo, MuxedAccount, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { anchorKeypair } from "./anchor.ts";
import { CONTRACT_ID, HORIZON_URL, PASSPHRASE, USDC_ISSUER } from "./config.ts";
import { FORWARDER } from "./cctp.ts";
import { fy, fystackReady, withdraw, withdrawal } from "./fystack.ts";
import { type Market, MARKETS, call, gaianReady, marketOf, marketsOf, orderQr, orderStatus, parseQr, settleQr, UNPAID, webhookSecret, userFor, waitApproved } from "./gaian.ts";
import { kv, limited } from "./http.ts";
import { submitFresh } from "./ramp.ts";
import { Unsure, fate } from "./submit.ts";
import POLICY from "./fystack-policy.json" with { type: "json" };

export const USDC_ASSET = "e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b"; // Fystack's id for Circle testnet USDC
export const treasuryWallet = () => process.env.FYSTACK_TREASURY ?? "";
export const treasuryReady = () => fystackReady() && gaianReady() && Boolean(treasuryWallet());

let addr = "";
export async function treasuryAddress(): Promise<string> {
  if (addr) return addr;
  // A wallet's address never changes, and Fystack's sandbox answers 503 for hours at times: remember it
  // across instances, so an outage there does not stop quotes.
  const k = `titian:fystack:address:${treasuryWallet()}`;
  const known = (await kv([["GET", k]]))?.[0];
  if (typeof known === "string") return (addr = known);
  addr = (await fy<{ address: string }>("GET", `/wallets/${treasuryWallet()}/deposit-address?asset_id=${USDC_ASSET}`)).address;
  await kv([["SET", k, addr]]);
  return addr;
}

type Pending = { account: string; qr: string; amount: number; country: string; usdc: string; memo: string; to: string;
  /** Bank -> QR: the escrow order whose USDC pays this QR. It lands in the hot account under the order's
   *  muxed id, never in the treasury, so nothing is refilled for it. */
  order?: number;
  /** Another chain -> QR: the muxed id Circle's forwarder mints this quote's USDC to, on the hot account too. */
  inbound?: string;
  /** Gaian sandbox only: how its simulated payout must end. */
  outcome?: string };
const key = (memo: string) => `titian:cashout:${memo}`;
const byMuxedId = (p: Pick<Pending, "order" | "inbound">) => p.order !== undefined || !!p.inbound;

/** Prices `qr` and reserves a memo. `usdc` carries 1% over Gaian's quote for the minutes until
 *  the payout (the quote lives 120 s); any change stays in the treasury as the anchor's fee. */
export async function quoteCashout(account: string, qr: string, amount: number, country: string, fromChain = false, outcome?: string) {
  const anchor = anchorKeypair().publicKey();
  // an account Fystack's KYT screening rejected (webhook kyt.*) cannot cash out
  if ((await kv([["GET", `titian:kyt:flag:${account}`]]))?.[0]) throw new Error("this account was flagged by the treasury's transaction screening");
  const userId = await userFor(anchor, country);
  await waitApproved(userId, country);
  const [beneficiary, q] = await Promise.all([
    parseQr(qr, country, userId).catch((e: Error) => ({ error: e.message })),
    gaianQuote(qr, amount, country, userId, anchor),
  ]);
  // USDC has 6 decimals on the chains it is burned on
  const unit = fromChain ? 1e6 : 1e7;
  const usdc = (Math.ceil(Number(q.cryptoAmount) * 1.01 * unit) / unit).toFixed(fromChain ? 6 : 7);
  // The hot account pays Gaian before the treasury refills it: never take USDC it cannot pay out.
  const float = await topUpFloat(await hotFloat(), Number(q.cryptoAmount)).catch(() => 0);
  if (float < Number(q.cryptoAmount) + 1) throw new Error(`the anchor's payout float is ${float.toFixed(2)} USDC, too low for this QR right now; the treasury refills it after each payout, try again in a minute`);
  const memo = `tq-${randomBytes(6).toString("hex")}`;
  // a burn has no memo: its hook data names the anchor's account with an id of this quote's own
  const inbound = fromChain ? randomBytes(8).readBigUInt64BE().toString() : undefined;
  const p: Pending = { account, qr, amount, country, usdc, memo, to: inbound ? hotMuxed(inbound) : await treasuryAddress(), inbound, outcome };
  // a burn can take a while to be attested, and must still find its quote (or its refund) then
  await kv([["SET", key(memo), JSON.stringify(p), "EX", String(inbound ? 30 * 86400 : 3600)]]);
  return { ...p, qr: undefined, beneficiary, fiat: q.fiatAmount, fiatCurrency: q.fiatCurrency, rate: q.exchangeRate, feeUsd: q.protocolFeeUsd };
}

async function gaianQuote(qr: string, amount: number, country: string, userId: string, from: string) {
  const q = await call<Record<string, string | number>>("POST", "/api/v2/quote", { qrString: qr, amount, country, chainId: 148, settlementCurrency: "USDC", userId, fromAddress: from });
  const cryptoAmount = q.cryptoAmount ?? q.settlementAmount ?? q.amountCrypto ?? q.totalCryptoAmount;
  if (!(Number(cryptoAmount) > 0)) throw new Error(`Gaian quote has no USDC amount: ${Object.keys(q).join(",")}`);
  return { cryptoAmount: String(cryptoAmount), fiatAmount: q.fiatAmount, fiatCurrency: q.fiatCurrency, exchangeRate: q.exchangeRate, protocolFeeUsd: q.protocolFeeUsd };
}

/** The anchor's USDC payout float for QR cash-outs is refilled by the Fystack treasury, whose policy
 *  caps that at 200 USD a day. On testnet, when the float is short anyway, the anchor buys the gap plus
 *  25 USDC with its own testnet XLM on the DEX, so the cap is never loosened to keep demos running. */
async function topUpFloat(float: number, need: number): Promise<number> {
  if (float >= need + 1) return float;
  const lock = await kv([["SET", "titian:liquidity:float", "1", "NX", "EX", "120"]]);
  if (lock?.[0] !== "OK") return float;
  const kp = anchorKeypair();
  const acct = await new Horizon.Server(HORIZON_URL).loadAccount(kp.publicKey());
  const buy = Math.ceil(need + 1 - float + 25);
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "2000", destination: kp.publicKey(), destAsset: new Asset("USDC", USDC_ISSUER), destAmount: String(buy) }))
    .setTimeout(60).build();
  tx.sign(kp);
  await submitFresh(kp, tx);
  return float + buy;
}

/** Refills the hot account before it runs dry, not only after a payout: one request an hour at most (the
 *  idempotency key), 25 USDC, the most Fystack's policy passes without a person. */
export async function refillIfLow(low = 30): Promise<{ float: number; refill?: Refill }> {
  const float = await hotFloat();
  if (float >= low || !treasuryReady()) return { float };
  return { float, refill: await refillHot("25", `float:${Math.floor(Date.now() / 3_600_000)}`, `Titian refill: the payout float is down to ${float.toFixed(2)} USDC`) };
}

/** USDC in the anchor's hot account, the float Gaian payouts come out of. */
export async function hotFloat(): Promise<number> {
  const a = await new Horizon.Server(HORIZON_URL).loadAccount(anchorKeypair().publicKey());
  return Number(a.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER)?.balance ?? 0);
}

/** The user's payment, checked on the ledger: from them, to the treasury, arriving as USDC, with
 *  the memo. A path payment counts too: a wallet holding only XLM can pay, the DEX converts, and
 *  the treasury still receives exactly the USDC. */
async function paidIn(p: Pending, hash: string) {
  const h = new Horizon.Server(HORIZON_URL);
  const tx = await h.transactions().transaction(hash).call();
  if (!tx.successful || tx.memo !== p.memo) throw new Error("that transaction does not carry this cash-out's memo");
  const ops = await h.operations().forTransaction(hash).call();
  type Op = { type: string; from?: string; to?: string; asset_code?: string; asset_issuer?: string; amount?: string; source_asset_type?: string; source_amount?: string };
  const pay = (ops.records as unknown as Op[]).find((o) => ["payment", "path_payment_strict_receive", "path_payment_strict_send"].includes(o.type) && o.from === p.account && o.to === p.to && o.asset_code === "USDC" && o.asset_issuer === USDC_ISSUER);
  if (!pay || Number(pay.amount) < Number(p.usdc)) throw new Error(`send at least ${p.usdc} USDC from your account to ${p.to}`);
  return { amount: pay.amount!, via: pay.type === "payment" ? "USDC" : `${pay.source_amount} ${pay.source_asset_type === "native" ? "XLM" : "other asset"} through the DEX` };
}

/** Fystack's own record of the deposit (its indexer, or the deposit.confirmed webhook). The
 *  ledger has already shown the USDC in the MPC wallet, so a slow indexer only delays the record,
 *  not the payout: the answer says which it was. */
async function credited(hash: string): Promise<{ id?: string; status: string }> {
  for (let n = 0; n < 8; n++) {
    const list = await fy<{ id: string; tx_hash: string; status: string; amount: string; wallet_id: string }[]>(
      "GET", `/workspaces/${process.env.FYSTACK_WORKSPACE}/transactions?direction=in&search=${hash}&limit=5`);
    const t = list.find((x) => x.tx_hash === hash && x.wallet_id === treasuryWallet());
    if (t && ["confirmed", "completed"].includes(t.status)) return t;
    const hook = (await kv([["GET", `titian:fystack:deposit:${hash}`]]))?.[0];
    if (typeof hook === "string") return JSON.parse(hook) as typeof t & object;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { status: "on the ledger; Fystack's indexer has not recorded it yet" };
}

const uuidOf = (s: string) => { const h = createHash("sha256").update(s).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

export async function settleCashout(memo: string, hash: string) {
  const done = (await kv([["GET", `${key(memo)}:done`]]))?.[0];
  if (typeof done === "string") return finishLate(memo, JSON.parse(done));
  const raw = (await kv([["GET", key(memo)]]))?.[0];
  if (typeof raw !== "string") throw new Error("unknown or expired cash-out: quote again");
  const p = JSON.parse(raw) as Pending;
  const lock = await kv([["SET", `${key(memo)}:lock`, "1", "NX", "EX", "300"]]);
  if (lock && lock[0] !== "OK") {
    // settling already (the Fystack webhook and the wallet's own call can arrive together): wait for it
    for (let n = 0; n < 45; n++) {
      await new Promise((r) => setTimeout(r, 2000));
      const d = (await kv([["GET", `${key(memo)}:done`]]))?.[0];
      if (typeof d === "string") return JSON.parse(d);
    }
    throw new Error("this cash-out is still being settled: check it again in a minute");
  }
  try {
    return await payOut(p, memo, hash);
  } finally {
    await kv([["DEL", `${key(memo)}:lock`]]);
  }
}

// ---- bank -> QR: a buyer pays a seller by bank transfer, and the released USDC pays a QR code ----

const orderKey = (order: number) => `titian:qrorder:${CONTRACT_ID}:${order}`;
/** Where the escrow pays an order that settles a QR: the hot account, muxed with the order's number. */
export const orderAddress = (order: number) => hotMuxed(String(order));
const hotMuxed = (id: string) => new MuxedAccount(new Account(anchorKeypair().publicKey(), "0"), id).accountId();

/** Ties a quote to the order that will pay it. One order pays one QR, or the same USDC would count twice. */
export async function bindOrder(memo: string, order: number, buyer: string, net: number) {
  const raw = (await kv([["GET", key(memo)]]))?.[0];
  if (typeof raw !== "string") throw new Error("that quote expired: ask for a new one");
  const p = JSON.parse(raw) as Pending;
  // a refund goes back as a payment or a claimable balance, which a contract account cannot take
  if (!buyer.startsWith("G")) throw new Error("paying a QR needs a G… wallet for now, so a refund can always reach you");
  if (p.account !== buyer) throw new Error("that quote belongs to another account");
  if (net < Number(p.usdc)) throw new Error(`this order releases ${net} USDC, less than the ${p.usdc} the QR needs`);
  if (p.inbound) throw new Error("that quote is paid from another chain");
  if (p.order !== undefined && p.order !== order) throw new Error("that quote already belongs to another order");
  const r = await kv([["SET", orderKey(order), memo, "NX", "EX", String(30 * 86400)], ["GET", orderKey(order)]]);
  if (r?.[1] !== memo) throw new Error("this order already pays another QR");
  await kv([["SET", key(memo), JSON.stringify({ ...p, order }), "EX", String(30 * 86400)]]);
}

type Change = { asset_code?: string; asset_issuer?: string; type: string; from?: string; to?: string; amount: string; destination_muxed_id?: string };
/** USDC the contract `from` paid `hot` under the muxed `id` in one operation: the ledger's own record. */
export const paidUnder = (changes: Change[], id: string, hot: string, from: string) =>
  changes.filter((c) => c.type === "transfer" && c.asset_code === "USDC" && c.asset_issuer === USDC_ISSUER && c.from === from && c.to === hot && c.destination_muxed_id === id)
    .reduce((n, c) => n + Math.round(Number(c.amount) * 1e7), 0) / 1e7;

/** The transaction that paid the hot account for this quote's muxed id, if there is one: the escrow's release
 *  of its order, or Circle's forwarder minting its burn. Null for a quote paid with a memo. */
async function muxedPayment(p: Pending): Promise<{ hash: string; amount: number } | null> {
  const id = p.inbound ?? String(p.order), from = p.inbound ? FORWARDER : CONTRACT_ID;
  const hot = anchorKeypair().publicKey();
  const r = await fetch(`${HORIZON_URL}/accounts/${hot}/payments?order=desc&limit=200`, { cache: "no-store" });
  const j = (await r.json()) as { _embedded?: { records: { transaction_hash: string; transaction_successful?: boolean; asset_balance_changes?: Change[] }[] } };
  for (const x of j._embedded?.records ?? []) {
    const amount = x.transaction_successful === false ? 0 : paidUnder(x.asset_balance_changes ?? [], id, hot, from);
    if (amount > 0) return { hash: x.transaction_hash, amount };
  }
  return null;
}

/** Pays the QR an order was bound to, once the escrow has released it. Safe to call at any time. */
export async function settleOrderQr(order: number) {
  const memo = (await kv([["GET", orderKey(order)]]))?.[0];
  if (typeof memo !== "string") return null;
  const hash = await depositWithMemo(memo);
  return hash ? settleCashout(memo, hash) : null;
}

type Refill = { id?: string; status: string; auto_approved?: boolean; error?: string };

/** The treasury tops the hot account up by `amount`, under Fystack's policy; one request per
 *  cash-out step (the idempotency key), so a retried settle cannot refill twice. */
async function refillHot(amount: string, tag: string, note: string): Promise<Refill> {
  try {
    const w = await withdraw(treasuryWallet(), USDC_ASSET, amount, anchorKeypair().publicKey(), note, uuidOf(tag));
    return { id: w.withdrawal.id, status: w.withdrawal.status, auto_approved: w.auto_approved };
  } catch (e) {
    return { status: "denied", error: (e as Error).message };
  }
}

type Bal = { asset_type: string; asset_code?: string; asset_issuer?: string };
/** Whether an account's balances include a trustline to this USDC (any other "USDC" does not count). */
export const holdsUsdc = (balances?: Bal[]) => !!balances?.some((b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER);
/** A refund the account can always take: a payment, or a claimable balance only it can claim. */
export const refundOp = (account: string, amount: string, canTake: boolean) => {
  const usdc = new Asset("USDC", USDC_ISSUER);
  return canTake
    ? Operation.payment({ destination: account, asset: usdc, amount })
    : Operation.createClaimableBalance({ asset: usdc, amount, claimants: [new Claimant(account, Claimant.predicateUnconditional())] });
};

// What was about to be sent for a memo, written down before it goes out. Without the note nothing is sent.
async function note(memo: string, what: "paying" | "refunding", v: object) {
  if (!(await kv([["SET", `${key(memo)}:${what}`, JSON.stringify(v), "EX", String(30 * 86400)]]))) throw new Error("the payout could not be recorded, so it was not sent");
}
async function noted<T>(memo: string, what: "paying" | "refunding"): Promise<T | null> {
  const r = await kv([["GET", `${key(memo)}:${what}`]]);
  if (!r) throw new Error("the payout records cannot be read right now: try again in a minute");
  return typeof r[0] === "string" ? JSON.parse(r[0]) : null;
}

/** A cash-out that cannot be paid out is refunded at once from the hot account (the user does not
 *  wait for anyone), and the treasury then refills the hot account under the same policy. */
async function refund(p: Pick<Pending, "account" | "order" | "inbound">, memo: string, amount: string, why: string, refilled = false) {
  const kp = anchorKeypair();
  const h = new Horizon.Server(HORIZON_URL);
  // a refund sent before whose fate was unknown then: it counts if it landed, and is sent again only once it cannot
  const old = await noted<{ hash: string; until: number; as: string; why: string }>(memo, "refunding");
  if (old) {
    why = old.why;
    const f = await fate(h, old.hash, old.until);
    if (f === "waiting") throw new Error("the refund is on its way: check again in a minute");
    if (f === "landed") return { refunded: amount, refund: old.hash, as: old.as, reason: why };
  }
  // a sender who has dropped the USDC trustline since (or paid with XLM and never had one) cannot
  // take a payment: the refund becomes a claimable balance only they can claim, whenever they add it back
  const user = await h.loadAccount(p.account).catch(() => null);
  const canTake = holdsUsdc(user?.balances);
  const tx = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(refundOp(p.account, amount, !!canTake))
    .addMemo(Memo.text(`refund ${memo}`.slice(0, 28)))
    .setTimeout(60).build();
  tx.sign(kp);
  const as = canTake ? "payment" : "claimable balance";
  const sent = await submitFresh(kp, tx, (t) => note(memo, "refunding", { hash: Buffer.from(t.hash()).toString("hex"), until: Number(t.timeBounds?.maxTime ?? 0), as, why }));
  if (refilled || byMuxedId(p)) return { refunded: amount, refund: sent.hash, as, reason: why };
  const refill = await refillHot(amount, `${memo}:refund`, `Titian refill after refunding cash-out ${memo}: ${why}`.slice(0, 200));
  return { refunded: amount, refund: sent.hash, as, reason: why, refill };
}

/** Gaian builds the payout transaction; the anchor signs it only if it is nothing but USDC payments
 *  from its own account, adding up to no more than the user paid in. */
export function checkGaianTx(tx: Transaction, anchor: string, max: number) {
  let total = 0;
  if (tx.source !== anchor) throw new Error("Gaian's transaction is not from the anchor's account");
  for (const op of tx.operations) {
    const pay = op as { type: string; source?: string; asset?: Asset; amount?: string };
    if (pay.type !== "payment" || (pay.source && pay.source !== anchor) || pay.asset?.getCode() !== "USDC" || pay.asset.getIssuer() !== USDC_ISSUER) {
      throw new Error("Gaian's transaction does more than pay USDC");
    }
    total += Number(pay.amount);
  }
  if (!(total > 0) || total > max + 1e-7) throw new Error(`Gaian asks ${total} USDC, more than the ${max} USDC paid in`);
}

async function payOut(p: Pending, memo: string, hash: string) {
  // the ledger is read again here: a hash from the caller proves nothing by itself
  const muxed = byMuxedId(p) ? await muxedPayment(p) : null;
  if (byMuxedId(p) && !muxed) throw new Error("the USDC for this QR has not arrived");
  const received = muxed ? { amount: muxed.amount.toFixed(7), via: p.inbound ? "Circle CCTP" : `escrow order #${p.order}` } : await paidIn(p, hash);
  const deposit = muxed ? { status: p.inbound ? "minted by Circle's forwarder to the anchor's payout account" : "released by the escrow to the anchor's payout account" } as { id?: string; status: string } : await credited(hash);
  if (muxed) hash = muxed.hash;
  // paid in: from here the quote must not expire, and sweepCashouts sees it to its end whoever leaves
  await kv([["EXPIRE", key(memo), String(30 * 86400)], ["HSET", OPEN, memo, hash]]);
  const base = { memo, account: p.account, received: received.amount, via: received.via, deposit: { id: deposit.id, status: deposit.status }, deposited: hash };
  const finish = async (out: object) => {
    await kv([["SET", `${key(memo)}:done`, JSON.stringify(out), "EX", String(30 * 86400)], ["LPUSH", `titian:cashouts:${p.account}`, memo], ["LTRIM", `titian:cashouts:${p.account}`, "0", "49"]]);
    return out;
  };

  // The hot account pays Gaian: the order's own XDR, memo included, signed by the anchor.
  const kp = anchorKeypair();
  let o: Awaited<ReturnType<typeof orderQr>>, sent: { hash: string };
  const giveBack = async (why: string) => finish({ ...base, status: "refunded", ...(await refund(p, memo, received.amount, why)) });
  if (await noted(memo, "refunding")) return giveBack("");
  // Horizon can answer 504 for a payment that lands a moment later. So the payment is noted before it goes out, and a
  // settle that cannot tell what became of it asks the ledger: never a second payment, nor a refund beside it.
  const before = await noted<{ o: typeof o; sent: { hash: string }; until?: number } | 1>(memo, "paying");
  if (before === 1) throw new Error("a payout for this memo was interrupted while it was being sent: the operator checks the ledger before anything else moves");
  if (before) {
    const f = before.until === undefined ? "landed" : await fate(new Horizon.Server(HORIZON_URL), before.sent.hash, before.until);
    if (f === "waiting") throw new Error("the payment for this QR is on its way: check again in a minute");
    if (f === "dead") return giveBack("the payment for the QR did not reach the ledger");
    ({ o, sent } = before);
  } else try {
    if (Number(received.amount) < Number(p.usdc)) throw new Error(`only ${received.amount} of ${p.usdc} USDC was released`);
    o = await orderQr(kp.publicKey(), p.qr, p.amount, p.country, p.outcome);
    const tx = TransactionBuilder.fromXDR(o.xdr, PASSPHRASE) as Transaction;
    checkGaianTx(tx, kp.publicKey(), Number(received.amount));
    tx.sign(kp);
    sent = await submitFresh(kp, tx, (t) => note(memo, "paying", { o, sent: { hash: Buffer.from(t.hash()).toString("hex") }, until: Number(t.timeBounds?.maxTime ?? 0) }));
  } catch (e) {
    if (e instanceof Unsure) throw new Error("the payment for this QR is on its way: check again in a minute");
    // nothing left the hot account: give the user their USDC back
    return giveBack(`the QR could not be paid: ${(e as Error).message}`);
  }
  await note(memo, "paying", { o, sent });
  // so Gaian's webhook can find this cash-out by its order; without one, whoever reads the cash-out ends it
  await kv([["SET", gaianOrderKey(o.orderId), memo, "EX", String(30 * 86400)]]);
  const listening = webhookSecret().catch((e: Error) => console.error("Gaian webhook not registered:", e.message));
  const gaian = await settleQr(o.orderId, sent.hash);
  await listening;
  if (UNPAID.includes(String(gaian.statusLabel))) {
    // Gaian sends a failed order's USDC back to the anchor; the anchor refunds the user now
    return finish({ ...base, status: "refunded", payment: sent.hash, orderId: o.orderId, gaian, ...(await refund(p, memo, received.amount, `Gaian reported the payout ${gaian.statusLabel}`)) });
  }
  const refill = muxed ? undefined : await refillHot(o.usdc, memo, `Titian refill for cash-out ${memo} (Gaian order ${o.orderId})`);
  return finish({ ...base, status: gaian.statusLabel === "completed" ? "paid" : "processing", payment: sent.hash, orderId: o.orderId, usdc: o.usdc, fiat: o.fiat, fiatCurrency: o.fiatCurrency, gaian, refill });
}

const gaianOrderKey = (orderId: string) => `titian:gaian:order:${orderId}`;
type Out = { memo: string; account: string; status: string; orderId?: string; received: string };

/** A cash-out recorded as "processing" ends when Gaian says so, however late: paid, or refunded to
 *  the buyer once. Runs whenever anyone reads it, and when Gaian's webhook reports the order. */
export async function finishLate(memo: string, out: Out, pay: typeof refund = refund): Promise<Out> {
  if (out.status !== "processing" || !out.orderId) return out;
  const gaian = await orderStatus(out.orderId).catch(() => null);
  const unpaid = UNPAID.includes(String(gaian?.statusLabel));
  if (!gaian || !(unpaid || gaian.statusLabel === "completed")) return out;
  // no lock, no refund: without Redis two readers could both pay
  if ((await kv([["SET", `${key(memo)}:late`, "1", "NX", "EX", "300"]]))?.[0] !== "OK") return out;
  try {
    const done = (await kv([["GET", `${key(memo)}:done`]]))?.[0];
    if (typeof done === "string" && JSON.parse(done).status !== "processing") return JSON.parse(done);
    const next = unpaid
      ? { ...out, status: "refunded", gaian, ...(await pay({ account: out.account }, memo, out.received, `Gaian reported the payout ${gaian.statusLabel}`, true)) }
      : { ...out, status: "paid", gaian };
    await kv([["SET", `${key(memo)}:done`, JSON.stringify(next), "EX", String(30 * 86400)]]);
    return next;
  } finally {
    await kv([["DEL", `${key(memo)}:late`]]);
  }
}

/** Gaian's webhook names an order: re-reads it from Gaian and ends the cash-out it belongs to. */
export async function gaianOrderChanged(orderId: string) {
  const memo = (await kv([["GET", gaianOrderKey(orderId)]]))?.[0];
  if (typeof memo === "string") await cashoutStatus(memo);
}

const OPEN = "titian:cashouts:open"; // memo -> payment hash, for every cash-out paid in and not seen to its end
/** Ends the cash-outs nobody came back to: a settle that was cut off, or a payout Gaian finished late. Runs behind
 *  other cash-outs and once a day, at most every five minutes. Null: not due yet. */
export async function sweepCashouts() {
  if ((await kv([["SET", "titian:cashouts:swept", "1", "NX", "EX", "300"]]))?.[0] !== "OK") return null;
  const flat = ((await kv([["HGETALL", OPEN]]))?.[0] ?? []) as string[];
  let ended = 0;
  const stop = Date.now() + 60_000;
  for (let n = 0; n < flat.length && Date.now() < stop; n += 2) {
    const [memo, hash] = flat.slice(n, n + 2);
    if ((await kv([["GET", `${key(memo)}:lock`]]))?.[0]) continue; // being settled now
    const out = (await settleCashout(memo, hash).catch((e: Error) => console.error(`cash-out ${memo} is still open: ${e.message}`))) as Out | undefined;
    if (!out || out.status === "processing") continue;
    await kv([["HDEL", OPEN, memo]]);
    ended++;
  }
  return { open: flat.length / 2, ended };
}

/** A settled cash-out with its refill's live state (Fystack, or its withdrawal webhook). */
export async function cashoutStatus(memo: string) {
  const raw = (await kv([["GET", `${key(memo)}:done`]]))?.[0];
  if (typeof raw !== "string") return null;
  const out = (await finishLate(memo, JSON.parse(raw))) as Out & { refill?: Refill };
  if (out.refill?.id) {
    const w = await withdrawal(treasuryWallet(), out.refill.id).catch(() => null) as { withdrawal?: { status: string; tx_hash?: string }; status?: string } | null;
    const live = w?.withdrawal ?? w;
    const hook = (await kv([["GET", `titian:fystack:withdrawal:${out.refill.id}`]]))?.[0];
    out.refill = { ...out.refill, status: live?.status ?? out.refill.status, ...(typeof hook === "string" ? { last_event: JSON.parse(hook) } : {}) };
  }
  return out;
}

/** The last cash-outs of one account, newest first. */
export async function cashoutsOf(account: string) {
  const memos = ((await kv([["LRANGE", `titian:cashouts:${account}`, "0", "19"]]))?.[0] ?? []) as string[];
  const rows = memos.length ? ((await kv([["MGET", ...memos.map((m) => `${key(m)}:done`)]]))?.[0] ?? []) as (string | null)[] : [];
  return rows.filter((x): x is string => typeof x === "string").map((x) => JSON.parse(x));
}

/** The treasury as anyone can see it: balance, policy, last deposits and refills. */
/** Cash-outs per hour: six per signed-in account (what a person needs), thirty per address (a
 *  farm of fresh accounts behind one IP). Each quote costs Gaian and the treasury a call. */
export async function cashoutLimited(account: string, ip: string): Promise<string | null> {
  if (await limited(`cashout:acct:${account}`, 6, 3600)) return "six cash-outs an hour per account";
  if (await limited(`cashout:${ip}`, 30, 3600)) return "too many cash-outs from one address this hour";
  return null;
}

/** The anchor is Gaian's customer here (it pays every QR from its own hot account), so the KYC that
 *  gates a payout is the anchor's, per market. Shown on /cashout so nobody has to take it on trust. */
export async function gaianKyc() {
  const userId = await userFor(anchorKeypair().publicKey(), "BR");
  return { userId, markets: await marketsOf(userId) };
}

export async function treasuryStatus() {
  const ws = process.env.FYSTACK_WORKSPACE;
  const [assets, txs, policies] = await Promise.all([
    fy<Array<{ asset?: { symbol?: string }; balance?: string; on_hold?: string; available_balance?: string }>>("GET", `/wallets/${treasuryWallet()}/overview?offset=0&limit=20`).catch(() => []),
    fy<Array<{ id: string; direction: string; amount: string; status: string; tx_hash: string; created_at: string; wallet_id: string; asset?: { symbol?: string } }>>("GET", `/workspaces/${ws}/transactions?limit=20`).catch(() => []),
    fy<Array<{ name: string; status: string; description?: string; approval_group?: { name: string; threshold: number } }>>("GET", `/workspaces/${ws}/policies?limit=10`).catch(() => []),
  ]);
  const usdcFy = Number(assets.find((a) => a.asset?.symbol === "USDC")?.balance ?? 0);
  const [onLedger, hot] = await Promise.all([ledgerUsdc(await treasuryAddress()), hotFloat()]);
  // Proof of reserves, signed by the anchor. Assets: what Fystack says the treasury holds, what the
  // ledger says (Fystack lagging the ledger is shown, never hidden), and the hot account's float.
  // Liabilities: seller USDC the anchor holds in custody, which sits in each seller's own MPC vault,
  // apart from the anchor's money. Every address is listed so anyone can re-read it on the ledger.
  const vaults = await sellerVaults();
  const reserves = JSON.stringify({
    type: "titian.reserves.v2", network: "testnet", asset: `USDC:${USDC_ISSUER}`,
    assets: {
      treasury: { address: await treasuryAddress(), on_ledger: onLedger, per_fystack: usdcFy, fystack_lag: Number((onLedger - usdcFy).toFixed(7)) },
      hot_float: { address: anchorKeypair().publicKey(), on_ledger: hot },
      total_on_ledger: Number((onLedger + hot).toFixed(7)),
    },
    liabilities: {
      seller_vaults: vaults,
      total: Number(vaults.reduce((n, v) => n + v.on_ledger, 0).toFixed(7)),
      note: "held 1:1 in each seller's own Fystack MPC wallet, never in the treasury; cash-outs settle in seconds, so an open quote is not a liability until it is paid",
    },
    issued_at: Math.floor(Date.now() / 1000),
  });
  const kp = anchorKeypair();
  return {
    reserves: { payload: reserves, signer: kp.publicKey(), signature: Buffer.from(kp.sign(Buffer.from(reserves))).toString("base64") },
    wallet: treasuryWallet(),
    address: await treasuryAddress(),
    custody: "Fystack MPC (threshold signatures; the key is never assembled)",
    balances: assets.map((a) => ({ asset: a.asset?.symbol, balance: a.balance, onHold: a.on_hold, available: a.available_balance })),
    policies: policies.map((x) => ({ name: x.name, status: x.status, rules: [x.description ?? "", x.approval_group ? `Approvals: ${x.approval_group.name}, ${x.approval_group.threshold} of its members` : ""].filter(Boolean) })),
    recent: txs.filter((t) => t.wallet_id === treasuryWallet()).slice(0, 10).map((t) => ({ direction: t.direction, amount: t.amount, asset: t.asset?.symbol, status: t.status, hash: t.tx_hash, at: t.created_at })),
  };
}

/** Every seller vault and its USDC on the ledger (the vault store is a handful of Redis keys). */
async function sellerVaults(): Promise<Array<{ address: string; on_ledger: number }>> {
  const keys: string[] = [];
  let cursor = "0";
  do {
    const r = (await kv([["SCAN", cursor, "MATCH", "titian:vault:*", "COUNT", "500"]]))?.[0] as [string, string[]] | undefined;
    if (!r) break;
    [cursor] = r;
    keys.push(...r[1]);
  } while (cursor !== "0" && keys.length < 2000);
  if (!keys.length) return [];
  const vals = (await kv([["MGET", ...keys]]))?.[0] as (string | null)[] | undefined;
  const addrs = (vals ?? []).flatMap((v) => (v ? [(JSON.parse(v) as { address: string }).address] : []));
  return Promise.all(addrs.map(async (address) => ({ address, on_ledger: await ledgerUsdc(address).catch(() => 0) })));
}

async function ledgerUsdc(address: string): Promise<number> {
  const a = await new Horizon.Server(HORIZON_URL).loadAccount(address);
  return Number(a.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER)?.balance ?? 0);
}

type LiveRule = { effect: string; condition: string; is_enabled: boolean };
/** Whether the rules in force let the treasury refill `hot`. Only `rules` counts: the same reply also carries a
 *  change that still waits for approval, and reading that as live once turned this check green too early. */
export function refillState(rules: LiveRule[] | undefined, hot: string): string {
  const on = rules?.filter((r) => r.is_enabled && r.condition.includes("withdrawal.destination_address"));
  if (!on?.length) return "unknown: Fystack does not show the live rules";
  return on.some((r) => r.effect === "ALLOW") && on.every((r) => r.condition.includes(hot)) ? "allowed to this anchor's account" : "refused: the live policy names another account";
}

/** Policy as code: the rules in fystack-policy.json, checked by Fystack's own validator and
 *  compared with the live policy. CI calls it, so a rule that stops parsing fails the build. */
export async function policyCheck() {
  const ws = process.env.FYSTACK_WORKSPACE;
  const fill = (c: string) => c.replaceAll("{ANCHOR_KEY}", process.env.FYSTACK_KEY ?? "").replaceAll("{HOT}", anchorKeypair().publicKey());
  const rules = await Promise.all(POLICY.rules.map(async (x) => {
    const v = await fy<{ valid: boolean }>("POST", `/workspaces/${ws}/policies/rules/validate`, { trigger_action: x.trigger_action, condition: fill(x.condition), effect: x.effect })
      .then((r) => r.valid, (e: Error) => e.message);
    return { effect: x.effect, description: x.description, valid: v === true, ...(v === true ? {} : { error: String(v).replace(/^Fystack [^:]+: /, "") }) };
  }));
  const live = (await fy<{ id: string; name: string; status: string; description?: string }[]>("GET", `/workspaces/${ws}/policies?limit=10`)).find((p) => p.name === POLICY.name);
  // the live rules must name today's hot account: after the anchor's key changed they named the old one, Fystack
  // refused every refill, and a check of the name and status alone still said "ok"
  const hot = anchorKeypair().publicKey();
  const full = live ? await fy<{ rules?: LiveRule[] }>("GET", `/workspaces/${ws}/policies/${live.id}`).catch(() => null) : null;
  const refills = refillState(full?.rules, hot);
  return { policy: POLICY.name, source: "web/src/lib/fystack-policy.json", live: live ? { status: live.status, description_matches: live.description === POLICY.description } : null, hot_account: hot, refills, rules, ok: rules.every((x) => x.valid) && live?.status === "active" && !refills.startsWith("refused") };
}

// SEP-6 withdraw to a QR code (funding_method QR_BR / QR_VN): the wallet gets the treasury as
// account_id and the tq- memo; polling /sep6/transaction settles it once the payment is on-chain.
export const QR_METHODS: Record<string, Market> = { QR_BR: "BR", QR_VN: "VN", QR_ID: "ID", QR_PH: "PH", QR_TH: "TH" };
const s6 = (id: string) => `titian:s6qr:${id}`;
export const bindQrWithdrawal = async (id: string, memo: string) => kv([["SET", s6(id), memo, "EX", String(30 * 86400)]]);
export const qrMemoOf = async (id: string) => { const m = (await kv([["GET", s6(id)]]))?.[0]; return typeof m === "string" ? m : null; };

/** The treasury payment carrying `memo`, if one has arrived (Horizon, newest 100 payments). */
export async function depositWithMemo(memo: string): Promise<string | null> {
  const raw = (await kv([["GET", key(memo)]]))?.[0];
  if (typeof raw !== "string") return null;
  const p = JSON.parse(raw) as Pending;
  if (byMuxedId(p)) return (await muxedPayment(p))?.hash ?? null;
  const to = await treasuryAddress();
  const r = await fetch(`${HORIZON_URL}/accounts/${to}/payments?order=desc&limit=100&join=transactions`, { cache: "no-store" });
  type Rec = { transaction_hash: string; from?: string; to?: string; asset_code?: string; asset_issuer?: string; amount?: string; transaction?: { memo?: string; successful?: boolean } };
  const j = (await r.json()) as { _embedded?: { records: Rec[] } };
  // only the quote's own account paying enough USDC counts: a stranger's dust with the same memo
  // must not hide the real payment
  return j._embedded?.records.find((x) => x.transaction?.memo === memo && x.transaction?.successful !== false && x.from === p.account && x.to === to
    && x.asset_code === "USDC" && x.asset_issuer === USDC_ISSUER && Number(x.amount) >= Number(p.usdc))?.transaction_hash ?? null;
}

/** The SEP-6 record of a QR withdrawal; settles it (in the background) once the USDC is in. */
export async function qrWithdrawalStatus(id: string, memo: string, background: (f: () => Promise<unknown>) => void) {
  const raw = (await kv([["GET", key(memo)]]))?.[0];
  if (typeof raw !== "string") return null;
  const p = JSON.parse(raw) as Pending;
  const base = { id, kind: "withdrawal", withdraw_anchor_account: p.to, withdraw_memo: memo, withdraw_memo_type: "text", amount_in: p.usdc, amount_in_asset: `stellar:USDC:${USDC_ISSUER}`, to: p.account };
  const done = (await kv([["GET", `${key(memo)}:done`]]))?.[0];
  if (typeof done === "string") {
    const d = (await finishLate(memo, JSON.parse(done))) as Out & { status: string; deposited: string; payment?: string; orderId?: string; fiat?: string; fiatCurrency?: string; refund?: string; reason?: string };
    if (d.status === "refunded") return { ...base, status: "refunded", stellar_transaction_id: d.deposited, message: d.reason, refunds: { amount_refunded: p.usdc, amount_fee: "0", payments: [{ id: d.refund, id_type: "stellar", amount: p.usdc, fee: "0" }] } };
    return { ...base, status: d.status === "paid" ? "completed" : "pending_external", stellar_transaction_id: d.deposited, external_transaction_id: d.orderId, amount_out: String(d.fiat ?? p.amount), amount_out_asset: `iso4217:${d.fiatCurrency ?? MARKETS[marketOf(p.country)].currency}`, message: `Paid the QR through Gaian (order ${d.orderId}); the anchor's Fystack treasury refills the payout float.` };
  }
  const hash = await depositWithMemo(memo);
  if (!hash) return { ...base, status: "pending_user_transfer_start", message: `Send ${p.usdc} USDC to ${p.to} with memo ${memo}.` };
  background(() => settleCashout(memo, hash).catch(() => {}));
  return { ...base, status: "pending_anchor", stellar_transaction_id: hash, message: "USDC received in the Fystack treasury; paying the QR through Gaian." };
}
