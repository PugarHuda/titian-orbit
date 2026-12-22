// Relative imports, so that node can test this file without a bundler.
// What a tester found. Kept in Redis, read back only with the server's own key (scripts/feedback.mjs).
import { secretFor } from "../../../lib/secrets.ts";
import { fail, ipOf, json, kv, limited } from "../../../lib/http.ts";
import { createHmac, timingSafeEqual } from "node:crypto";

const FIELDS = ["purpose", "stuck", "trust", "today"] as const;

export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const note = Object.fromEntries(FIELDS.map((f) => [f, typeof b?.[f] === "string" ? (b[f] as string).trim().slice(0, 1000) : ""]));
  if (!Object.values(note).some(Boolean)) return fail("write at least one answer");
  if (await limited(`feedback:${ipOf(req)}`, 5, 3600)) return fail("too many answers from this connection: try again in an hour", 429);
  // no address and no browser details: only the answers and the day
  const saved = await kv([["LPUSH", "titian:feedback", JSON.stringify({ day: new Date().toISOString().slice(0, 10), ...note })], ["LTRIM", "titian:feedback", "0", "499"]]);
  return typeof saved?.[0] === "number" ? json({ ok: true }) : fail("the answers could not be saved: please try again later", 503);
}

export async function GET(req: Request) {
  const want = Buffer.from(createHmac("sha256", secretFor("MAC")).update("feedback").digest("hex"));
  const got = Buffer.from(req.headers.get("authorization")?.replace("Bearer ", "") ?? "");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return fail("not allowed", 401);
  const r = await kv([["LRANGE", "titian:feedback", "0", "-1"]]);
  return Array.isArray(r?.[0]) ? json((r[0] as string[]).map((x) => JSON.parse(x))) : fail("storage is not reachable", 503);
}
