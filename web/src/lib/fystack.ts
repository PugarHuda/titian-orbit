// Fystack (https://docs.fystack.io): the anchor's treasury. USDC that wallets send to the anchor
// (SEP-6 withdrawals) lands in a Fystack MPC wallet on Stellar, whose key is split across
// Fystack's MPC nodes; it leaves only by a Fystack withdrawal, which the workspace's policy and
// approval group decide. Requests are signed with an Ed25519 client key: Fystack holds only the
// public half, so there is no shared API secret to leak.
import { createPrivateKey, sign as edSign, verify as edVerify, createPublicKey, randomUUID, createHash } from "node:crypto";

const BASE = process.env.FYSTACK_BASE ?? "https://api.enterprise-sandbox.fystack.io/api/v1";
export const STELLAR_TESTNET = "b2e6f9a1-3c7d-4e15-9a2b-8f4c1d6e0a55";
export const fystackReady = () => Boolean(process.env.FYSTACK_KEY && process.env.FYSTACK_PRIVATE_KEY && process.env.FYSTACK_WORKSPACE);

/** ACCESS-SIGN = base64(Ed25519(method=…&path=…&timestamp=…&body=…)); the path is the decoded
 *  pathname without the query, the body the exact bytes sent. */
export const canonicalFy = (method: string, path: string, ts: string, body: string) => `method=${method}&path=${path}&timestamp=${ts}&body=${body}`;
export const signFy = (pem: string, msg: string) => edSign(null, Buffer.from(msg), createPrivateKey(pem)).toString("base64");

// The signature covers method, path, timestamp (seconds) and body, not the query string, and
// Fystack refuses a signature it has seen. Two requests to one path in the same second (two
// transaction searches for different hashes, from two requests at once) sign alike, so the
// second is refused: send it again in the next second, with a new timestamp.
export async function fy<T>(method: "GET" | "POST" | "PUT" | "DELETE", route: string, data?: unknown, idem?: string): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await fyOnce<T>(method, route, data, idem);
    } catch (e) {
      if (n >= 3 || !/signature already used/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + Math.random() * 400));
    }
  }
}

async function fyOnce<T>(method: "GET" | "POST" | "PUT" | "DELETE", route: string, data?: unknown, idem?: string): Promise<T> {
  const url = new URL(BASE + route);
  const body = data === undefined ? "" : JSON.stringify(data);
  const ts = Math.floor(Date.now() / 1000).toString();
  const pem = process.env.FYSTACK_PRIVATE_KEY!.replace(/\\n/g, "\n");
  const r = await fetch(url, {
    method,
    headers: {
      "content-type": "application/json",
      "ACCESS-API-KEY": process.env.FYSTACK_KEY!,
      "ACCESS-TIMESTAMP": ts,
      "ACCESS-SIGN": signFy(pem, canonicalFy(method, decodeURIComponent(url.pathname), ts, body)),
      ...(idem ? { "X-Idempotency-Key": idem } : {}),
    },
    body: body || undefined,
    cache: "no-store",
  });
  const j = (await r.json().catch(() => ({}))) as { data?: T; message?: string; success?: boolean };
  if (!r.ok || j.success === false) throw new Error(`Fystack ${route.split("?")[0]}: ${j.message ?? r.status}${(j as { error?: unknown }).error ? " " + JSON.stringify((j as { error?: unknown }).error) : ""}`);
  return (j.data ?? j) as T;
}

const ws = () => process.env.FYSTACK_WORKSPACE!;

export type FyWallet = { id: string; name: string; wallet_type: string; status?: string };
export const wallets = () => fy<FyWallet[]>("GET", `/workspaces/${ws()}/wallets`);
export const createWallet = (name: string, purpose = "general") =>
  fy<{ wallet_id: string; status: string }>("POST", "/wallets", { name, wallet_type: "mpc", wallet_purpose: purpose, network_ids: [STELLAR_TESTNET] });
export const depositAddress = (walletId: string, assetId: string) =>
  fy<{ address: string; qr_code?: string; memo?: string }>("GET", `/wallets/${walletId}/deposit-address?asset_id=${assetId}`);
export const walletAssets = (walletId: string) => fy<Array<Record<string, unknown>>>("GET", `/wallets/${walletId}/assets`);
export const withdraw = (walletId: string, assetId: string, amount: string, to: string, notes: string, idem: string = randomUUID()) =>
  fy<{ auto_approved: boolean; withdrawal: { id: string; status: string } }>("POST", `/wallets/${walletId}/request-withdrawal`, { asset_id: assetId, amount, recipient_address: to, notes }, idem);
export const withdrawal = (walletId: string, id: string) =>
  fy<{ id: string; status: string; transaction?: { hash?: string; tx_hash?: string } }>("GET", `/wallets/${walletId}/withdrawals/${id}`);

/** Fystack signs each webhook body (JSON with keys sorted, recursively) with the workspace's
 *  Ed25519 key, sent hex or base64 in x-webhook-signature. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
/** A signed event can be captured and posted again. Refuse one whose own timestamp (any of the
 *  usual field names, seconds or millis) is more than `maxAgeMs` old or in the future; an event
 *  with no timestamp passes here and is caught by the digest de-duplication in the route. */
export function webhookFresh(event: unknown, now = Date.now(), maxAgeMs = 3_600_000): boolean {
  const e = (event ?? {}) as Record<string, unknown>;
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const raw = [e.timestamp, e.created_at, e.occurred_at, p.created_at, p.updated_at].find((v) => v != null);
  if (raw == null) return true;
  let t = typeof raw === "number" ? raw : /^\d+$/.test(String(raw)) ? Number(raw) : Date.parse(String(raw));
  if (!Number.isFinite(t)) return false;
  if (t < 1e12) t *= 1000; // seconds
  return t <= now + 300_000 && now - t <= maxAgeMs;
}

/** sha256 of the event's canonical JSON: the replay key when the event carries no idempotency key. */
export function webhookDigest(event: unknown): string {
  return createHash("sha256").update(canonicalJson(event)).digest("hex");
}

export function webhookValid(publicKey: string, event: unknown, signature: string): boolean {
  const der = /^[0-9a-f]{64}$/i.test(publicKey) ? Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKey, "hex")]) : null;
  const key = der ? createPublicKey({ key: der, format: "der", type: "spki" }) : createPublicKey(publicKey);
  const sig = /^[0-9a-f]+$/i.test(signature) ? Buffer.from(signature, "hex") : Buffer.from(signature, "base64");
  return edVerify(null, Buffer.from(canonicalJson(event)), key, sig);
}
