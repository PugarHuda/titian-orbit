import { StrKey } from "@stellar/stellar-sdk";

export const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Access-Control-Allow-Origin": "*" } });
/** Lets a page on any site call this route (titian-sdk in a browser). Safe: a call carries its own token, never a cookie. */
export const preflight = () => new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST" } });
export const fail = (error: string, status = 400) => json({ error }, status);
/** The JSON body as an object; broken JSON, null or a bare value reads as an empty one, so the route's own checks answer it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const bodyOf = async (req: Request): Promise<any> => {
  const b: unknown = await req.json().catch(() => null);
  return b && typeof b === "object" ? b : {};
};

/**
 * Public origin of this anchor. Fixed by HOME_DOMAIN in production so a forged Host header
 * cannot change the SEP-10 home domain; local dev falls back to the request URL.
 */
export function originOf(req: Request): string {
  const home = process.env.HOME_DOMAIN;
  if (home) return home.startsWith("localhost") ? `http://${home}` : `https://${home}`;
  return new URL(req.url).origin;
}
export const hostOf = (req: Request) => new URL(originOf(req)).host;

export const isAccount = (a: unknown): a is string => typeof a === "string" && StrKey.isValidEd25519PublicKey(a);

/** "12.5" -> 125000000n (7 decimals). */
export function toStroops(v: unknown): bigint | null {
  const s = String(v ?? "").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * 10_000_000n + BigInt(f.padEnd(7, "0"));
}

/** Reads JSON or form-encoded bodies (SEP-24 wallets send either); a broken one reads as empty, as in bodyOf. */
export async function body(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) return bodyOf(req);
  const f = await req.formData().catch(() => new FormData());
  return Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)]));
}

/** Runs Redis commands on Upstash when it is connected; null without it or on failure. */
export async function kv(cmds: string[][]): Promise<unknown[] | null> {
  const url = process.env.KV_REST_API_URL, token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  try {
    const r = await fetch(`${url}/pipeline`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(cmds), cache: "no-store" });
    return ((await r.json()) as { result: unknown }[]).map((x) => x.result);
  } catch {
    return null;
  }
}

const hits = new Map<string, number[]>();
/** True when `key` made `max` calls in the last `windowSec`. The anchor gates offers on-chain
 *  (every intent needs its co-signature), so this is where buyer spam actually stops.
 *  Shared across server instances through Upstash Redis when it is connected (fixed window:
 *  INCR, then EXPIRE on the first hit); per-instance memory otherwise, and if Redis fails. */
export async function limited(key: string, max: number, windowSec: number): Promise<boolean> {
  const url = process.env.KV_REST_API_URL, token = process.env.KV_REST_API_TOKEN;
  if (url && token) {
    try {
      const k = `titian:rl:${key}`;
      const r = await fetch(`${url}/pipeline`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify([["INCR", k], ["EXPIRE", k, String(windowSec), "NX"]]),
        cache: "no-store",
      });
      const [{ result }] = (await r.json()) as { result: number }[];
      if (typeof result === "number") return result > max;
    } catch {
      // fall through to the local window
    }
  }
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowSec * 1000);
  const over = recent.length >= max;
  if (!over) recent.push(now);
  hits.set(key, recent);
  return over;
}
/** New accounts may leave eight orders open an hour per connection. A settled order gives its place back, so testing the
 *  whole flow again and again never reaches the limit; only orders left open count. Once per order: the note is deleted. */
export const OPEN_ORDERS = 8;
export const noteOrder = (intentId: number, ip: string) => kv([["SET", `titian:rl:order:${intentId}`, ip, "EX", "3600"]]);
export async function settledOrder(intentId: number) {
  const ip = (await kv([["GETDEL", `titian:rl:order:${intentId}`]]))?.[0];
  if (typeof ip === "string") await freePlace(ip);
}
/** For an attempt that opened no order: refusals used to fill the eight places, and nothing gave those back. */
export const freePlace = (ip: string) => kv([["DECR", `titian:rl:new-ip:${ip}`]]);
// Vercel sets x-real-ip itself and overwrites x-forwarded-for, so neither can be spoofed there.
// Behind another proxy, use the hop that proxy appends instead.
export const ipOf = (req: Request) =>
  req.headers.get("x-real-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
