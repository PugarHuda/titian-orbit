// Gaian's order events. The event only says which order to look
// at: its state is read from Gaian again, so a replayed or reordered event cannot move money.
import { after } from "next/server";
import { webhookOk, webhookSecret } from "@/lib/gaian";
import { fail, ipOf, json, limited } from "@/lib/http";
import { gaianOrderChanged } from "@/lib/treasury";

export const maxDuration = 120;

export async function POST(req: Request) {
  const raw = await req.text();
  if (await limited(`gaian-hook:${ipOf(req)}`, 120, 60)) return fail("too many events", 429);
  const secret = await webhookSecret().catch((e: Error) => { console.error("Gaian webhook secret not read:", e.message); return ""; });
  if (!webhookOk(secret, raw, req.headers.get("x-gaian-timestamp") ?? "", req.headers.get("x-gaian-signature") ?? "")) return fail("bad signature", 401);
  const { orderId } = JSON.parse(raw) as { orderId?: unknown };
  if (typeof orderId === "string") after(() => gaianOrderChanged(orderId).catch(() => {}));
  return json({ ok: true });
}
