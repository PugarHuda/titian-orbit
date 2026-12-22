import { after } from "next/server";
import { json } from "@/lib/http";
import { eurFloat, topUpEur } from "@/lib/liquidity";
import { refillIfLow } from "@/lib/treasury";

export const maxDuration = 60;

// GET: the demo EUR float. POST: top it up in the background if it is low (idempotent, locked), and
// ask the Fystack treasury to refill the QR payout float if that is low.
export async function GET() {
  return json({ eur: await eurFloat() });
}

export async function POST() {
  after(() => topUpEur().then((r) => console.log("liquidity", r), (e) => console.error("liquidity", e)));
  after(() => refillIfLow().then((r) => console.log("float", r), (e) => console.error("float", e)));
  return json({ ok: true });
}
