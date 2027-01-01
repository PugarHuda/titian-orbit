// Server-side relayer: the anchor key pays fees and is the `caller` of intents it opens.
import { Horizon } from "@stellar/stellar-sdk";
import { anchorKeypair, ntfyTopic } from "./anchor.ts";
import { beaconSig, roundTime } from "./beacon.ts";
import { relayClient } from "./channels.ts";
import { HORIZON_URL, RAILS, fmtFiat } from "./config.ts";
import type { ProofArg } from "./proof.ts";
import { keyClient, readClient } from "./ramp.ts";
import { openOrder } from "./orders.ts";
import { openPayee } from "./seal.ts";

export async function hasUsdcTrustline(account: string): Promise<boolean | "no-account"> {
  // a contract account (passkey smart wallet) holds USDC in the asset's contract, no trustline;
  // the testnet USDC issuer does not set auth_required, so its balances start authorized
  if (account.startsWith("C")) return true;
  try {
    const a = await new Horizon.Server(HORIZON_URL).loadAccount(account);
    return a.balances.some((b) => "asset_code" in b && b.asset_code === "USDC");
  } catch {
    return "no-account";
  }
}

/** Open intent this anchor already holds for `recipient`, if any. */
export async function openIntent(recipient: string): Promise<number | null> {
  const r = (await (await readClient()).open_intent({ caller: anchorKeypair().publicKey(), recipient })).result;
  return r === undefined || r === null ? null : Number(r);
}

/** Where a remittance's USDC goes next: a cash-out offer for the recipient's bank account. */
export type OnwardArg = { currency: string; provider: string; payee_hash: Buffer; payee_box: Buffer };

export async function reserve(recipient: string, offerId: number, amount: bigint, ref?: Buffer, onward?: OnwardArg) {
  const anchor = anchorKeypair();
  const c = await keyClient(anchor.secret());
  const args = { caller: anchor.publicKey(), recipient, offer_id: BigInt(offerId), amount, sep24_ref: ref, onward };
  // several orders fit in one ledger this way; the anchor's own queue, one per ledger, is the fallback
  let opened = await openOrder(anchor, c.spec.funcArgsToScVals("signal_intent", args));
  if (!opened) {
    const sent = await (await c.signal_intent(args)).signAndSend();
    opened = { id: Number(sent.result), hash: sent.sendTransactionResponse!.hash };
  }
  const { id: intentId, hash } = opened;
  await pingSeller(offerId, intentId).catch(() => {}); // best effort: the order stands either way
  return { intentId, hash };
}

async function pingSeller(offerId: number, intentId: number) {
  const v = await intentView(intentId);
  await notify(v.seller, `Titian order #${intentId}`, "moneybag", "/sell",
    `Expect ${v.fiatDue} ${v.currency} for ${Number(v.amount) / 1e7} USDC (offer #${offerId}). Check it on /sell before acting.`);
}

// a public topic: anyone could post to it, so an alert only points at a page that reads the chain
const notify = (seller: string, title: string, tag: string, path: string, body: string) =>
  fetch(`https://ntfy.sh/${ntfyTopic(seller)}`, {
    method: "POST",
    headers: { Title: title, Tags: tag, Click: `${process.env.NEXT_PUBLIC_SITE_URL ?? "https://titian-orbit.vercel.app"}${path}` },
    body,
    signal: AbortSignal.timeout(3000),
  });

/** Full intent details for the server. `payee` is the seller's opened account: only hand it
 *  to the intent's own buyer (see `publicIntent`). */
export async function intentView(intentId: number) {
  const c = await readClient();
  const i = (await c.intent({ intent_id: BigInt(intentId) })).result;
  // the SDK hands back an Err value, not a throw, when the contract panics (no such intent)
  if (i === undefined || (i as { isErr?: () => boolean }).isErr?.()) throw new Error("HostError: Error(Contract, #1)");
  const [o, until, window] = await Promise.all([
    c.offer({ offer_id: i.offer_id }).then((r) => r.result),
    c.claimed_until({ intent_id: BigInt(intentId) }).then((r) => r.result),
    c.optimistic_window({ offer_id: i.offer_id }).then((r) => r.result),
  ]);
  const rail = RAILS[o.provider] ?? { label: o.provider, decimals: 2, hint: "" };
  return {
    intentId,
    offerId: Number(i.offer_id),
    recipient: i.recipient as string,
    caller: i.caller as string,
    amount: i.amount.toString(),
    fee: i.fee.toString(),
    fiatDue: fmtFiat(i.fiat_due, rail.decimals),
    currency: o.currency as string,
    payee: openPayee(o.payee_box, o.payee_hash) ?? "",
    provider: o.provider as string,
    rail: rail.label,
    seller: o.seller as string,
    created: Number(i.created),
    expires: Number(i.expires),
    disputed: Boolean(i.disputed),
    // optimistic offers: how long the seller has to object to "I paid", and when that ends
    optimistic: window == null ? null : Number(window),
    claimedUntil: until == null ? null : Number(until),
    // remittance: the currency the recipient is paid out in, if this order is one
    onward: i.onward?.[0] ? (i.onward[0].currency as string) : null,
    sep24Ref: i.sep24_ref ? Buffer.from(i.sep24_ref).toString("hex") : null,
  };
}

export type IntentView = Awaited<ReturnType<typeof intentView>>;

/** What anyone may see about an intent: no seller account details. */
export const publicIntent = ({ payee: _p, sep24Ref: _r, ...rest }: IntentView) => rest;

/** Every open intent, newest first. Fine at demo scale; an indexer replaces this later. */
export async function openIntents(filter: (i: IntentView) => boolean) {
  const n = Number((await (await readClient()).intent_count()).result);
  const all = await Promise.all(
    Array.from({ length: n }, (_, k) => n - 1 - k).map((id) => intentView(id).catch(() => null)),
  );
  return all.filter((i): i is IntentView => !!i && filter(i));
}

/** Adds a note for the dispute panel, as the intent's caller (the anchor, for its buyers). */
export async function addEvidence(intentId: number, note: string) {
  const c = await keyClient(process.env.ANCHOR_SECRET!);
  const sent = await (await c.add_evidence({ by: anchorKeypair().publicKey(), intent_id: BigInt(intentId), note: Buffer.from(note, "utf8") })).signAndSend();
  return sent.sendTransactionResponse?.hash;
}

/** Freezes an intent for the dispute panel. The anchor raises it as the intent's caller. */
export async function dispute(intentId: number) {
  const c = await keyClient(process.env.ANCHOR_SECRET!);
  const sent = await (await c.dispute({ by: anchorKeypair().publicKey(), intent_id: BigInt(intentId) })).signAndSend();
  await intentView(intentId).then((v) => notify(v.seller, `Titian order #${intentId} disputed`, "warning", `/disputes`,
    `The buyer says the payment proof fails for ${Number(v.amount) / 1e7} USDC. A staked panel decides; add your evidence on /disputes.`)).catch(() => {});
  return sent.sendTransactionResponse?.hash;
}

/** Seats the jurors of a disputed order once its drand round is out. Anyone may do this and everyone gets the same
 *  panel; the anchor does it so nobody has to. False: nothing to draw, or the round is more than `wait` seconds away. */
export async function drawJurors(intentId: number, wait = 0): Promise<boolean> {
  const d = (await (await readClient()).pending_draw({ intent_id: BigInt(intentId) })).result as { round: bigint } | null | undefined;
  if (!d) return false;
  const left = roundTime(d.round) + 2 - Date.now() / 1000; // drand's servers have it a second or so after its time
  if (left > wait) return false;
  if (left > 0) await new Promise((r) => setTimeout(r, left * 1000));
  await (await (await relayClient()).draw_jurors({ intent_id: BigInt(intentId), signature: await beaconSig(d.round) })).signAndSend();
  return true;
}

/** The buyer says they paid, on an optimistic offer (the anchor is the intent's caller). */
export async function claimPaid(intentId: number) {
  const c = await keyClient(process.env.ANCHOR_SECRET!);
  const sent = await (await c.claim_paid({ by: anchorKeypair().publicKey(), intent_id: BigInt(intentId) })).signAndSend();
  return sent.sendTransactionResponse?.hash;
}

/** Releases a claimed intent whose objection window passed. Permissionless; the anchor pays the fee. */
export async function finalize(intentId: number) {
  const c = await relayClient();
  const sent = await (await c.finalize({ intent_id: BigInt(intentId) })).signAndSend();
  return sent.sendTransactionResponse?.hash;
}

/** Cancels an intent (the anchor is its caller, and anyone may cancel after expiry). */
export async function cancel(intentId: number) {
  const c = await keyClient(process.env.ANCHOR_SECRET!);
  await (await c.cancel_intent({ intent_id: BigInt(intentId) })).signAndSend();
}

/** Settles an order on a proof. A buyer who paid at least half, but not all, of what was due gets that
 *  share (`fulfill_partial`): the transfer cannot be topped up, so the alternative is getting nothing. */
export async function fulfill(intentId: number, proof: ProofArg) {
  const c = await relayClient();
  const args = { intent_id: BigInt(intentId), p: proof };
  const send = async (tx: { signAndSend: () => Promise<{ sendTransactionResponse?: { hash: string } }> }) => (await tx.signAndSend()).sendTransactionResponse?.hash;
  try {
    return await send(await c.fulfill(args));
  } catch (e) {
    if (!/Error\(Contract, #16\)/.test(String((e as Error)?.message ?? e))) throw e;
    // this one cuts the order short, so the contract wants its caller, the anchor
    return await keyClient(process.env.ANCHOR_SECRET!).then((a) => a.fulfill_partial(args)).then(send).catch(() => { throw e; });
  }
}

/** Contract error code from a failed simulation/submission, as a readable message. */
export function contractError(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  const code = m.match(/Error\(Contract, #(\d+)\)/)?.[1];
  const names: Record<string, string> = {
    "1": "not found", "2": "bad amount", "3": "price outside the oracle band", "4": "no oracle price for this currency",
    "5": "unknown payment rail", "6": "not enough liquidity in this offer", "7": "intent expired", "10": "claim identifier mismatch",
    "11": "proof not signed by a trusted attestor", "12": "proof is from a different payment provider", "13": "proof was made for another intent",
    "14": "payment went to the wrong recipient", "15": "payment was in the wrong currency", "16": "payment amount too low",
    "17": "payment is older than the intent", "18": "this payment was already used", "19": "proof is missing a required field", "20": "SEP-24 reference already used", "21": "this address already has an open order: finish or wait for it to expire",
    "22": "that is above this account's limit: each completed purchase raises it", "23": "only the buyer or seller can dispute this order", "24": "this order is in dispute: the panel decides it",
    "25": "this order is not in dispute", "26": "fee above the 1% cap",
    "27": "outside this seller's order size", "28": "you already voted on this dispute", "29": "only members drawn for this dispute can vote", "30": "an order is still open on this offer", "31": "three of your orders expired unpaid today: you can order again 24 hours after the last one", "32": "this offer is paused or closed", "33": "the juror stake is too low", "34": "you sit on an open dispute or joined less than an hour ago: try again later", "35": "the juror pool is full: stake at least 10% more than its lowest juror", "36": "this escrow already has terms registered", "37": "this escrow is already paid",
    "38": "this offer needs a proof: \"I paid\" alone is not accepted", "39": "the buyer said they paid: the seller disputes it or it releases after the window",
    "47": "too few price feeds agree right now (oracle quorum): try again shortly",
    "48": "the price feeds disagree with each other, so trading this currency is paused for now",
    "49": "USDC is off its 1.00 peg on the price feeds, so new orders are paused",
    "51": "that is not the drand signature this draw waits for", "52": "the drand beacon still has time to draw these jurors",
    "53": "new orders on this payment rail are stopped: a proof that should not exist was accepted on it", "54": "this payment rail has reached its hourly limit: try again next hour",
    "50": "a payment this account was paid out for was reversed: repay that seller to trade again",
  };
  return code ? `contract rejected: ${names[code] ?? `error #${code}`}` : m.slice(0, 300);
}
