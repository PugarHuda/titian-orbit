// Gaian (https://developer.gaian.network): the cash-out when no Titian buyer is around. A Stellar
// wallet pays a local QR code (PIX, VietQR, …) in USDC and the beneficiary receives fiat. The
// sandbox settles on Stellar testnet with Circle's testnet USDC and simulates the payout.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { kv } from "./http.ts";

const BASE = process.env.GAIAN_BASE ?? "https://sandbox.gaian.network";
const SANDBOX = BASE.includes("sandbox");
export const gaianReady = () => Boolean(process.env.GAIAN_KEY && process.env.GAIAN_SECRET);

// The sandbox's own test QR codes (developer.gaian.network/v2/introduction#sandbox-test-data)
export const SANDBOX_QR = {
  BRL: "00020126380014br.gov.bcb.pix0116test@example.com520400005303986540525.005802BR5913FULANO DE TAL6009SAO PAULO62070503***6304EC18",
  VND: "00020101021238600010A00000072701300006970407011697040000000000180208QRIBFTTA53037045802VN63047A5B",
  // not a Gaian sandbox code: a well-formed static QRIS (EMVCo, CRC checked) for a made-up warung
  IDR: "00020101021126660014ID.CO.QRIS.WWW01189360001400000000010215ID10200000000010303UMI51440014ID.CO.QRIS.WWW0215ID10200000000010303UMI5204581253033605802ID5913WARUNG TITIAN6007JAKARTA61051011063043733",
  // the same for a QR Ph (P2P, GCash) code and a Thai PromptPay code: made up, well-formed
  PHP: "00020101021127460012com.p2pqrpay0111GXCHPHM2XXX0311091712345675204541153036085802PH5915TINDAHAN TITIAN6006MAKATI6304CF63",
  THB: "00020101021129370016A0000006770101110113006681234567853037645802TH5911TITIAN SHOP6007BANGKOK6304C739",
};

/** The QR markets Titian cashes out to (Gaian's own list has more: developer.gaian.network/v2/supported-countries). */
export const MARKETS = {
  BR: { currency: "BRL", scheme: "PIX", sample: SANDBOX_QR.BRL, amount: 25, max: 500 },
  VN: { currency: "VND", scheme: "VietQR", sample: SANDBOX_QR.VND, amount: 50_000, max: 2_500_000 },
  ID: { currency: "IDR", scheme: "QRIS", sample: SANDBOX_QR.IDR, amount: 25_000, max: 2_000_000 },
  PH: { currency: "PHP", scheme: "QR Ph", sample: SANDBOX_QR.PHP, amount: 500, max: 25_000 },
  TH: { currency: "THB", scheme: "PromptPay", sample: SANDBOX_QR.THB, amount: 300, max: 20_000 },
} as const;
export type Market = keyof typeof MARKETS;
export const marketOf = (c: unknown): Market => (typeof c === "string" && Object.hasOwn(MARKETS, c) ? (c as Market) : "BR");

/** Signed call: HMAC-SHA256(secret, key + METHOD + path + query + body + timestamp), base64url
 *  with its padding kept; the body is compact JSON with top-level keys sorted. */
export const canonical = (data?: Record<string, unknown>) =>
  data ? JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1)))) : "";
export const sign = (key: string, secret: string, method: string, path: string, body: string, ts: string) =>
  createHmac("sha256", secret).update(key + method + path + "" + body + ts).digest("base64").replace(/\+/g, "-").replace(/\//g, "_");

/** How long Gaian asks us to wait, in seconds, when it turned a call away for its rate limit; null for any other error. */
export const waitOf = (message: string) => {
  const s = Number(/too many .*try again in (\d+) seconds?/i.exec(message)?.[1] ?? NaN);
  return s <= 60 ? s : null;
};

/** One Gaian call. A rate-limited one did nothing yet, so it waits as told and goes again, for a minute in all:
 *  the alternative was refunding a buyer whose QR could be paid twelve seconds later. */
export async function call<T>(method: "GET" | "POST", path: string, data?: Record<string, unknown>, extra: Record<string, string> = {}): Promise<T> {
  for (const until = Date.now() + 60_000; ;) {
    try { return await once<T>(method, path, data, extra); } catch (e) {
      const s = waitOf((e as Error).message);
      if (s === null || Date.now() + (s + 1) * 1000 > until) throw e;
      await new Promise((r) => setTimeout(r, (s + 1) * 1000));
    }
  }
}

async function once<T>(method: "GET" | "POST", path: string, data: Record<string, unknown> | undefined, extra: Record<string, string>): Promise<T> {
  const key = process.env.GAIAN_KEY!, secret = process.env.GAIAN_SECRET!;
  const body = canonical(data);
  const ts = Math.floor(Date.now() / 1000).toString();
  const [p, query = ""] = path.split("?"); // the raw query, without "?", is signed after the path
  const sig = sign(key, secret, method, p + query, body, ts);
  const r = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", "X-Gaian-Key": key, "X-Gaian-Timestamp": ts, "X-Gaian-Signature": sig, "X-Request-ID": randomUUID(), ...extra },
    body: body || undefined,
    cache: "no-store",
  });
  const j = (await r.json().catch(() => ({}))) as { data?: T; error?: { message?: string; code?: string }; message?: string };
  if (!r.ok || j.error) {
    const why = j.error?.message ?? j.message ?? r.status;
    // the sandbox drops a country for days at a time (Brazil 25 to 29 December 2026, then Indonesia)
    const off = /no psp enabled|temporarily unavailable for this destination/i.test(String(why));
    if (off && typeof data?.country === "string") await kv([["SET", offKey(data.country), "1", "EX", "1800"]]);
    throw new Error(off ? `Gaian cannot pay QR codes in ${data?.country ?? "this country"} right now. Another country may still work` : `Gaian ${path}: ${why}`);
  }
  if (p === "/api/v2/quote" && typeof data?.country === "string") await kv([["DEL", offKey(data.country)]]);
  return (j.data ?? j) as T;
}

const offKey = (country: string) => `titian:gaian:off:${country}`;
/** Markets Gaian refused in the last half hour, learned from its own answers: shown before someone picks one. */
export async function countriesOff(): Promise<string[]> {
  const cs = Object.keys(MARKETS), r = (await kv([["MGET", ...cs.map(offKey)]]))?.[0] as (string | null)[] | undefined;
  return cs.filter((_, k) => r?.[k] != null);
}

let hook = "";
/** The secret Gaian signs this site's order events with. Gaian lists it to its own customer, so nothing has to be
 *  copied into the environment. The live site registers itself the first time; previews and scripts never do. */
export async function webhookSecret(): Promise<string> {
  if (hook) return hook;
  if (process.env.VERCEL_ENV !== "production" || !process.env.NEXT_PUBLIC_SITE_URL) throw new Error("only the live site has a Gaian webhook");
  type Hook = { url: string; secret: string };
  const url = `${process.env.NEXT_PUBLIC_SITE_URL}/api/gaian/webhook`;
  const mine = (await call<Hook[] | null>("GET", "/api/v2/webhook-endpoints"))?.find?.((h) => h.url === url);
  return (hook = (mine ?? (await call<Hook>("POST", "/api/v2/webhook-endpoints", { url, eventTypes: ["order.status.updated"] }))).secret);
}

/** Whether a webhook delivery is Gaian's: `sha256=` HMAC of `timestamp.rawBody`, at most five minutes old. */
export function webhookOk(secret: string, raw: string, timestamp: string, signature: string, now = Date.now() / 1000) {
  if (!secret || !(Math.abs(now - Number(timestamp)) <= 300)) return false;
  const want = Buffer.from("sha256=" + createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex")), got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** One Gaian user per Stellar account, with its wallet linked. In the sandbox it gets Gaian's test
 *  KYC so a judge can pay at once; in production the user goes through Gaian's hosted KYC link. */
export async function userFor(account: string, country: string): Promise<string> {
  const k = `titian:gaian:user:${account}`;
  const cached = (await kv([["GET", k]]))?.[0];
  if (typeof cached === "string") return cached;
  const { userId } = await call<{ userId: string }>("POST", "/api/v2/users");
  await call("POST", `/api/v2/users/${userId}/wallets`, { address: account, chain: "stellar" });
  if (!SANDBOX) throw new Error("production needs the user's own KYC: POST /api/v2/users/{id}/kyc-url");
  await call("POST", `/api/v2/users/${userId}/kyc`, {
    email: `${account.slice(0, 12).toLowerCase()}@sandbox.titian.test`,
    firstName: "Sandbox", lastName: "Payer", dateOfBirth: "1990-01-15", nationality: country,
    type: "PASSPORT", nationalId: account.slice(1, 13), expiryDate: "2030-01-01",
    addressLine1: "1 Test Street", city: "Test City", countryOfResidence: country, occupation: "OCC1",
  });
  await kv([["SET", k, userId, "EX", String(30 * 86400)]]);
  return userId;
}

type MarketStatus = { status: string; rejectReason?: string };
/** Gaian's KYC state for one user, per payout market (BR, VN, ID, …): APPROVED, PENDING, REJECTED. */
export async function marketsOf(userId: string) {
  const { markets } = await call<{ markets: Record<string, MarketStatus> }>("GET", `/api/v2/users/${userId}/markets`);
  return Object.fromEntries(Object.entries(markets ?? {}).map(([c, m]) => [c, m.status]));
}
export async function waitApproved(userId: string, country: string) {
  for (let n = 0; n < 15; n++) {
    // { markets: { BR: { status }, VN: …, … } }: keyed by country
    const { markets } = await call<{ markets: Record<string, MarketStatus> }>("GET", `/api/v2/users/${userId}/markets`);
    const m = markets?.[country];
    if (m?.status === "APPROVED") return;
    if (m?.status === "REJECTED") throw new Error(`Gaian rejected ${country} for this user: ${m.rejectReason ?? "no reason given"}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Gaian has not approved ${country} for this user yet, try again in a minute`);
}

export type GaianOrder = { orderId: string; xdr: string; memo?: string; usdc: string; fiat: number; fiatCurrency: string; feeUsd: string; expiresAt: string };

/** Quote and place an order paying `qr` (amount in the QR's fiat) from `account`'s USDC. The
 *  returned XDR is an unsigned Stellar payment, memo included, for the wallet to sign. */
export async function orderQr(account: string, qr: string, amount: number, country: string, outcome?: string): Promise<GaianOrder> {
  const userId = await userFor(account, country);
  await waitApproved(userId, country);
  const q = await call<{ quoteId: string; fiatAmount: number; fiatCurrency: string; protocolFeeUsd: string }>("POST", "/api/v2/quote", {
    qrString: qr, amount, country, chainId: 148, settlementCurrency: "USDC", userId, fromAddress: account,
  });
  const o = await call<{ orderId: string; encodedTransaction: string; memo?: string; settlementAmount: string; expiresAt: string }>("POST", "/api/v2/orders", { quoteId: q.quoteId }, outcome && SANDBOX ? { "x-sandbox-outcome": outcome } : {});
  return { orderId: o.orderId, xdr: o.encodedTransaction, memo: o.memo, usdc: o.settlementAmount, fiat: q.fiatAmount, fiatCurrency: q.fiatCurrency, feeUsd: q.protocolFeeUsd, expiresAt: o.expiresAt };
}

/** Gaian's final states in which the QR was not paid. */
export const UNPAID = ["failed", "refunded", "cancelled", "expired"];
export const orderStatus = (orderId: string) => call<{ status: number | string; statusLabel: string }>("GET", `/api/v2/orders/${encodeURIComponent(orderId)}`);

/** Tells Gaian the payment landed, then follows the order to a final state (about 10 s). */
export async function settleQr(orderId: string, transactionHash: string) {
  await call("POST", `/api/v2/orders/${encodeURIComponent(orderId)}/verify`, { transactionHash });
  let last = { status: 0 as number | string, statusLabel: "verified" };
  for (let n = 0; n < 10; n++) {
    last = await orderStatus(orderId);
    if (["completed", ...UNPAID].includes(String(last.statusLabel))) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return last;
}

/** Who a QR pays, before any money moves: Gaian decodes the merchant or person behind it. */
export const parseQr = (qrString: string, country: string, userId?: string) =>
  call<Record<string, unknown>>("POST", "/api/v2/parseQr", { qrString, country, ...(userId ? { userId } : {}) });

/** Gaian's indicative fiat-per-USDC rate for each market (VN, PH, BR, TH, AR, PE, ID, CO). */
export async function gaianRates(): Promise<Record<string, { fiat: string; rate: number; at: string }>> {
  const d = await call<{ rates: { country: string; fiatCurrency: string; exchangeRate: string; capturedAt: string }[] }>("GET", "/api/v2/exchange-rate");
  return Object.fromEntries((d.rates ?? []).map((x) => [x.country, { fiat: x.fiatCurrency, rate: Number(x.exchangeRate), at: x.capturedAt }]));
}

/** What a user may still spend today, per market. */
export const limitsOf = (userId: string) => call<Record<string, unknown>>("GET", `/api/v2/limits/user?userId=${encodeURIComponent(userId)}`);

/** A user's Gaian orders, newest first. */
export const ordersOf = (userId: string) => call<unknown>("GET", `/api/v2/users/${encodeURIComponent(userId)}/orders`);
