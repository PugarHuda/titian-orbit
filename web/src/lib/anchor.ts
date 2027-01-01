// Stateless SEP-10 / SEP-24 anchor. There is no database: SEP-24 transaction ids are
// HMAC-tagged, and their status lives in the Soroban contract (`sep24_status`), keyed by
// sha256(id). Anyone can audit every deposit this anchor ever handled on-chain.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Keypair, WebAuth } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE, USDC_ISSUER, fmtFiat, fmtUsdc } from "./config.ts";
import { readClient } from "./ramp.ts";
import { openBox } from "./seal.ts";
import { secretFor } from "./secrets.ts";

const secret = () => {
  const s = process.env.ANCHOR_SECRET;
  if (!s) throw new Error("ANCHOR_SECRET not set");
  return s;
};
export const anchorKeypair = () => Keypair.fromSecret(secret());
const macKey = () => secretFor("MAC");

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const hmac = (data: string) => createHmac("sha256", macKey()).update(data).digest();

/** ntfy.sh topic for a seller's order alerts: unguessable without the MAC key. */
export const ntfyTopic = (seller: string) => `titian-${hmac(`ntfy:${seller}`).toString("hex").slice(0, 24)}`;

// ---- JWT (HS256) ----
export function signJwt(claims: Record<string, unknown>, ttlSec: number, iss: string): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({ iss, iat: now, exp: now + ttlSec, ...claims }));
  return `${head}.${body}.${b64u(hmac(`${head}.${body}`))}`;
}

/** Checks signature and expiry. `typ` separates token kinds: session tokens have none, and a
 *  SEP-38 quote id (`typ: "quote"`) is only accepted where a quote is expected, never as a login. */
export function verifyJwt<T = Record<string, unknown>>(token: string | null | undefined, typ?: "quote"): (T & { sub: string; exp: number }) | null {
  if (!token || typeof token !== "string") return null; // a request body can hold anything
  const [h, b, s] = token.replace(/^Bearer\s+/i, "").split(".");
  if (!h || !b || !s) return null;
  const want = hmac(`${h}.${b}`);
  const got = Buffer.from(s, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const c = JSON.parse(Buffer.from(b, "base64url").toString());
  if (c.typ !== typ) return null;
  return c.exp > Date.now() / 1000 ? c : null;
}

// ---- SEP-10 ----
export function challenge(account: string, homeDomain: string): string {
  return WebAuth.buildChallengeTx(anchorKeypair(), account, homeDomain, 300, PASSPHRASE, homeDomain);
}

/** Verifies a signed challenge; returns the authenticated account. An account that exists
 *  must be signed for with its signers up to the medium threshold (SEP-10); one that does not
 *  exist yet, with its master key. */
/** A wallet's SEP-10 session from an Authorization header. Interactive-page tokens (they carry a
 * `txid` and travel in URLs, so they can leak through history or a referrer) are refused here. */
export function verifySession(req: Request) {
  const t = verifyJwt<{ txid?: string }>(req.headers.get("authorization"));
  return t && !t.txid ? t : null;
}
export async function verifyChallenge(xdr: string, homeDomain: string): Promise<string> {
  const server = anchorKeypair().publicKey();
  const { clientAccountID } = WebAuth.readChallengeTx(xdr, server, PASSPHRASE, homeDomain, homeDomain);
  const r = await fetch(`${HORIZON_URL}/accounts/${clientAccountID}`, { cache: "no-store" });
  if (r.status === 404) {
    WebAuth.verifyChallengeTxSigners(xdr, server, PASSPHRASE, [clientAccountID], homeDomain, homeDomain);
  } else if (r.ok) {
    const a = (await r.json()) as { signers: { key: string; weight: number; type: string }[]; thresholds: { med_threshold: number } };
    WebAuth.verifyChallengeTxThreshold(xdr, server, PASSPHRASE, a.thresholds.med_threshold, a.signers, homeDomain, homeDomain);
  } else {
    throw new Error(`could not load the account from Horizon (${r.status})`);
  }
  return clientAccountID;
}

// ---- SEP-24 transaction ids ----
// withdrawal ids end in "-w", and the MAC covers that, so a deposit id cannot be relabelled
const idTag = (ts: string, nonce: string, account: string, w: boolean) =>
  hmac(`${ts}|${nonce}|${account}${w ? "|w" : ""}`).subarray(0, 8).toString("hex");
export function newTxId(account: string, kind: "deposit" | "withdrawal" = "deposit"): string {
  const ts = Date.now().toString(36);
  const nonce = randomBytes(6).toString("hex");
  const w = kind === "withdrawal";
  return `${ts}-${nonce}-${idTag(ts, nonce, account, w)}${w ? "-w" : ""}`;
}
export const isWithdrawal = (id: string) => id.endsWith("-w");

export function txIdValid(id: string, account: string): boolean {
  const [ts, nonce, tag, w, ...rest] = id.split("-");
  if (!ts || !nonce || !tag || rest.length || (w !== undefined && w !== "w")) return false;
  return idTag(ts, nonce, account, w === "w") === tag;
}

export const txRef = (id: string) => createHash("sha256").update(id).digest();
const startedAt = (id: string) => new Date(parseInt(id.split("-")[0], 36)).toISOString();

/** SEP-24 transaction object, built from the on-chain status. */
export async function sep24Transaction(id: string, origin: string, to = "") {
  if (isWithdrawal(id)) return sep24Withdrawal(id, origin, to);
  const c = await readClient();
  const st = (await c.sep24_status({ caller: anchorKeypair().publicKey(), sep24_ref: txRef(id) })).result as
    | { intent_id: bigint; state: { tag?: string } | number; amount: bigint; fiat_due: bigint; fee: bigint; disputed: boolean; updated: bigint }
    | undefined;
  const base = {
    id,
    kind: "deposit",
    to,
    started_at: startedAt(id),
    more_info_url: `${origin}/tx/${id}`,
  };
  if (!st) return { ...base, status: "incomplete" };
  const state = Number(typeof st.state === "number" ? st.state : 0) || ({ Pending: 1, Completed: 2, Cancelled: 3 } as Record<string, number>)[String(st.state)] || 1;
  const status = state === 2 ? "completed" : state === 3 ? "expired" : st.disputed ? "on_hold" : "pending_user_transfer_start";
  return {
    ...base,
    status,
    amount_in: fmtFiat(st.fiat_due),
    amount_out: fmtUsdc(st.amount - st.fee),
    amount_fee: fmtUsdc(st.fee),
    message: st.disputed && state === 1 ? `Titian order #${st.intent_id} is in dispute: the panel will decide` : `Titian order #${st.intent_id}`,
    ...(state !== 1 ? { completed_at: new Date(Number(st.updated) * 1000).toISOString() } : {}),
  };
}

/** A withdrawal is a cash-out offer the account made from the interactive page, found by the id
 * sealed in its payee box. Its status follows the offer: waiting for buyers, then sold out. */
async function classicWithdrawal(base: { id: string; kind: string; from: string; started_at: string; more_info_url: string }, id31: string, origin: string) {
  const { readTransactionId, sep31Transaction } = await import("./sep31");
  const p = readTransactionId(id31);
  if (!p) return { ...base, status: "error" };
  const s = await sep31Transaction(id31, p, origin);
  const status = ({ pending_sender: "pending_user_transfer_start", pending_receiver: "pending_external" } as Record<string, string>)[s.status] ?? s.status;
  return {
    ...base,
    status,
    amount_in: s.amount_in,
    amount_in_asset: s.amount_in_asset,
    ...("amount_out" in s ? { amount_out: s.amount_out, amount_out_asset: s.amount_out_asset } : {}),
    amount_fee: "0",
    withdraw_anchor_account: s.stellar_account_id,
    withdraw_memo: s.stellar_memo,
    withdraw_memo_type: "hash",
    ...("more_info_url" in s ? { more_info_url: s.more_info_url } : {}),
    ...("refunds" in s && s.refunds ? { refunds: { ...s.refunds, payments: s.refunds.payments.map((x) => ({ ...x, id: base.id })) } } : {}),
    message: status === "pending_user_transfer_start" ? `Send ${s.amount_in} USDC to ${s.stellar_account_id} with this transaction's memo.` : s.message,
  };
}

async function sep24Withdrawal(id: string, origin: string, account: string) {
  const base = { id, kind: "withdrawal", from: account, started_at: startedAt(id), more_info_url: `${origin}/sell` };
  // a classic-wallet withdrawal: the USDC comes to the anchor with a memo, then is listed
  const { kv } = await import("./http");
  const classic = (await kv([["GET", `titian:w24c:${id}`]]))?.[0];
  if (typeof classic === "string") return classicWithdrawal(base, classic, origin);
  const c = await readClient();
  const n = Number((await c.offer_count()).result);
  // ponytail: reads every offer, newest first; index offers by seller once there are thousands
  for (let i = n - 1; i >= 0; i--) {
    const o = (await c.offer({ offer_id: BigInt(i) })).result as { seller: string; currency: string; payee_box: Buffer; available: bigint; locked: bigint; sold: bigint; closed: boolean; price_e7: bigint };
    if (o.seller !== account || openBox(o.payee_box)?.ref !== id) continue;
    const total = o.available + o.locked + o.sold;
    // fiat the buyers paid: fiat_due of each settled order on this offer, from the week of events the RPC keeps
    let paid = 0n;
    if (o.sold > 0n) {
      const { contractEvents } = await import("./events");
      const ev = await contractEvents();
      const done = new Set(ev.filter((e) => e.kind === "intent_fulfilled").map((e) => e.id));
      for (const e of ev) if (e.kind === "intent_signaled" && Number(e.v.offer_id) === i && done.has(e.id)) paid += BigInt(e.v.fiat_due as bigint);
    }
    const done = o.available === 0n && o.locked === 0n;
    const status = done ? (o.sold > 0n ? "completed" : "expired") : "pending_external";
    return {
      ...base,
      status,
      amount_in: fmtUsdc(total),
      amount_in_asset: `stellar:USDC:${USDC_ISSUER}`,
      ...(paid > 0n ? { amount_out: fmtFiat(paid), amount_out_asset: `iso4217:${o.currency}` } : {}),
      amount_fee: "0",
      message: done
        ? o.sold > 0n ? `Cash-out offer #${i}: ${fmtUsdc(o.sold)} USDC paid out to your account` : `Cash-out offer #${i} closed, USDC back in your wallet`
        : `Cash-out offer #${i}: ${fmtUsdc(o.sold)} of ${fmtUsdc(total)} USDC paid out; buyers pay your account in ${o.currency} and prove it`,
    };
  }
  return { ...base, status: "incomplete" };
}
