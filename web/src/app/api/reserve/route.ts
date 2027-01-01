// Opens an intent for a buyer who proved control of their account with SEP-10: either the
// SEP-24 interactive token (carries the deposit id) or a plain SEP-10 token from the web app.
// The buyer never pays fees; the anchor key relays.
import { txRef, verifyJwt } from "@/lib/anchor";
import { bodyOf, fail, freePlace, ipOf, json, limited, noteOrder, OPEN_ORDERS, toStroops } from "@/lib/http";
import { topUpEur } from "@/lib/liquidity";
import { reportsOf } from "@/lib/med";
import { after } from "next/server";
import { Address, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { anchorKeypair } from "@/lib/anchor";
import { prepareCalls, sendCalls } from "@/lib/authrelay";
import { BOUNTY, CONTRACT_ID } from "@/lib/config";
import { keepFunded } from "@/lib/channels";
import { type OnwardArg, cancel, contractError, hasUsdcTrustline, intentView, openIntent, openIntents, reserve } from "@/lib/relay";
import { sameTerms } from "@/lib/quotes";
import { buyerDeposits, listOffers, readClient } from "@/lib/ramp";
import { sealPayee } from "@/lib/seal";

/** The /bounty pot holds five orders. When it is full, the oldest one that has had its ten minutes makes room.
 *  Read from the contract: a list kept beside it once lost the orders whose cancellation failed, and they held the pot for hours. */
async function makeRoom() {
  const old = (await openIntents((o) => o.offerId === BOUNTY.offer && !o.disputed && o.created < Date.now() / 1000 - 600)).sort((a, b) => a.created - b.created);
  for (const o of old) if (await cancel(o.intentId).then(() => true, () => false)) return;
}

export { preflight as OPTIONS } from "@/lib/http";
export async function POST(req: Request) {
  const place = { held: false }; // counted against this connection, with no order to show for it yet
  try {
    return await open(req, place);
  } finally {
    if (place.held) await freePlace(ipOf(req));
  }
}
async function open(req: Request, place: { held: boolean }) {
  const b = await bodyOf(req);
  const t = verifyJwt<{ txid?: string }>(b.token);
  if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
  const recipient = t.sub;
  const ref = t.txid ? txRef(t.txid) : undefined;
  // before the limits, so a typing mistake does not use up a try
  const amount = toStroops(b.amount);
  if (!amount || amount < 10_000_000n) return fail("the smallest order is 1 USDC");
  if (!Number.isSafeInteger(Number(b.offerId ?? NaN)) || Number(b.offerId) < 0) return fail("no such offer", 404);
  // the gate: offers on this anchor need its co-signature, so these limits bind on-chain too
  if ((await limited(`ip:${ipOf(req)}`, 30, 600)) || (await limited(`acct:${recipient}`, 6, 600))) {
    return fail("too many orders in a short time: wait a few minutes", 429);
  }
  // remittance: the USDC becomes a cash-out offer paying someone's bank, in the sender's name
  let onward: OnwardArg | undefined;
  if (b.onward) {
    const payee = String(b.onward.payee ?? "").trim();
    const currency = String(b.onward.currency ?? "");
    if (!/^[A-Z]{3}$/.test(currency) || payee.length < 3 || payee.length > 120) return fail("enter the currency and the bank or Pix account to pay out to");
    const { hash, box } = sealPayee(payee);
    onward = { currency, provider: "demo", payee_hash: hash, payee_box: box };
  }

  const c = await readClient();
  const offer = await c.offer({ offer_id: BigInt(Number(b.offerId)) }).then((r) => r.result).catch(() => null);
  if (!offer?.provider) return fail("no such offer", 404);
  if (offer.gate !== anchorKeypair().publicKey()) return fail("this seller does not take orders through this site: reserve the offer on-chain with your own wallet");
  // history on one rail raises the limit on that rail only (contract v1.6)
  const limit = BigInt((await c.rail_limit({ recipient, provider: offer.provider })).result);
  if (amount > limit) return fail(`this account can buy up to ${Number(limit) / 1e7} USDC on the ${String(offer.provider)} rail right now: each completed purchase there raises it`);
  // Reserving is free, so fresh accounts could lock sellers' USDC for an hour at a time. An
  // account with no completed purchase on this rail (limit still the base) gets fewer tries; the
  // contract adds strikes for orders left to expire (three in a day: a day off), and a seller can
  // ask buyers for a deposit.
  const fresh = limit <= BigInt((await c.config()).result.base_limit);
  const depositBps = (await buyerDeposits([Number(b.offerId)]))[Number(b.offerId)] ?? 0;
  if (fresh && !depositBps) {
    if (await limited(`new-acct:${recipient}`, 2, 3600)) return fail("new accounts can open two orders an hour: finish or cancel the one you have, or wait a little", 429);
    place.held = true;
    if (await limited(`new-ip:${ipOf(req)}`, OPEN_ORDERS, 3600)) return fail("new accounts on your internet connection have left eight orders unpaid this hour: finish one, try again later, or use another connection", 429);
  }
  // a seller reported a reversed transfer from this account (Pix MED style, lib/med.ts)
  const med = await reportsOf(recipient);
  if (med.length) return fail(`a seller reported a reversed bank transfer from this account (order #${med[0].intentId}); it cannot reserve through this anchor until ${new Date((med[0].at + 30 * 86400) * 1000).toISOString().slice(0, 10)}`, 403);
  // a remittance never lands in the wallet, so it needs no trustline
  const tl = onward ? true : await hasUsdcTrustline(recipient);
  if (tl === "no-account") return fail("that Stellar account does not exist yet: use \"Test wallet\" or fund it first");
  if (!tl) return fail("that account has no USDC trustline yet: add USDC in your wallet first (Titian can pay the reserve for you)");

  // One open order per account. Expired ones are cleared; a live one is only resumed for the
  // same deposit session (or the same signed-in web buyer), never handed to anyone else.
  const open = await openIntent(recipient);
  if (open !== null) {
    const o = await intentView(open);
    if (o.expires <= Date.now() / 1000 && !o.disputed) {
      await cancel(open);
    } else if ((ref ? ref.toString("hex") : null) === o.sep24Ref) {
      return json({ ...o, resumed: true });
    } else {
      const until = new Date(o.expires * 1000).toISOString().slice(11, 16);
      return fail(`this account already has an open order (#${open}) until ${until} UTC: finish it there or wait for it to expire`, 409);
    }
  }
  // the seller asks for a deposit: it leaves the buyer's wallet, so the buyer signs this reservation too.
  // First call: the authorization to sign. Second call, with it in `deposit`: the order.
  if (depositBps) {
    if (onward) return fail("this seller asks for a deposit, which a remittance cannot carry: pick another seller");
    const usdc = Number((amount * BigInt(depositBps)) / 10_000n) / 1e7;
    const u = (v: bigint | number, type: "u64" | "i128") => nativeToScVal(BigInt(v), { type });
    const calls = { deposit: { contract: CONTRACT_ID, fn: "signal_intent", anchorToo: true, op: new Contract(CONTRACT_ID).call("signal_intent",
      new Address(anchorKeypair().publicKey()).toScVal(), new Address(recipient).toScVal(), u(Number(b.offerId), "u64"), u(amount, "i128"), ref ? nativeToScVal(ref) : xdr.ScVal.scvVoid(), xdr.ScVal.scvVoid()) } };
    try {
      if (!Array.isArray(b.deposit)) {
        const p = await prepareCalls(anchorKeypair().publicKey(), calls);
        return json({ needsDeposit: { usdc, auth: p.auth.deposit, validUntil: p.validUntil } });
      }
      const sent = await sendCalls(anchorKeypair(), recipient, calls, { deposit: b.deposit.map(String) });
      const id = await openIntent(recipient);
      if (id === null) throw new Error("the order was not opened");
      return json({ ...(await intentView(id)), hash: sent.deposit });
    } catch (e) {
      const m = contractError(e);
      return fail(/^contract rejected/.test(m) ? m : `this seller asks for a refundable deposit of ${usdc} USDC, and this wallet could not put it up: ${m.slice(0, 160)}`);
    }
  }
  const bounty = Number(b.offerId) === BOUNTY.offer;
  if (bounty && offer.available < amount) await makeRoom();
  try {
    const { intentId, hash } = await reserve(recipient, Number(b.offerId), amount, ref, onward).catch(async (e) => {
      if (bounty || !/not enough liquidity/.test(contractError(e))) throw e;
      const others = sameTerms(await listOffers(), offer, Number(b.offerId), amount), deposits = await buyerDeposits(others.map((o) => o.id));
      const next = others.find((o) => !deposits[o.id]);
      if (!next) throw e;
      return reserve(recipient, next.id, amount, ref, onward);
    });
    place.held = false; // the order has it now, until it settles
    if (fresh) await noteOrder(intentId, ipOf(req));
    // the scan takes seconds: clear a place behind this visitor, before the next one finds the pot full
    if (bounty && offer.available < 2n * amount) after(() => makeRoom().catch((e) => console.error("bounty", e)));
    after(() => keepFunded(anchorKeypair().publicKey(), 4000).catch((e) => console.error("anchor XLM", e)));
    // the demo seller restocks as it sells, so a busy hour does not leave the next visitor without a seller
    if (offer.provider === "demo" && offer.currency === "EUR") after(() => topUpEur().catch((e) => console.error("liquidity", e)));
    return json({ ...(await intentView(intentId)), hash });
  } catch (e) {
    return fail(contractError(e));
  }
}
