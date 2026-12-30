// Gaian's order events (register with scripts/gaian-webhook.ts). The event only says which order to look
// at: its state is read from Gaian again, so a replayed or reordered event cannot move money.
import { after } from "next/server";
import { webhookOk } from "@/lib/gaian";
import { fail, json } from "@/lib/http";
import { gaianOrderChanged } from "@/lib/treasury";

export const maxDuration = 120;

export async function POST(req: Request) {
  const raw = await req.text();
  if (!webhookOk(raw, req.headers.get("x-gaian-timestamp") ?? "", req.headers.get("x-gaian-signature") ?? "")) return fail("bad signature", 401);
  const { orderId } = JSON.parse(raw) as { orderId?: unknown };
  if (typeof orderId === "string") after(() => gaianOrderChanged(orderId).catch(() => {}));
  return json({ ok: true });
}
