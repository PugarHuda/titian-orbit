// Like Brazil's Pix MED (Mecanismo Especial de Devolução): a seller whose incoming transfer was
// reversed after the USDC was released can report it, within 72 hours of the release, for an
// order they really sold. The report is public, names the seller, and keeps the buyer from
// reserving through this anchor for 30 days. It moves no money: the contract already paid out.
import { contractEvents } from "./events.ts";
import { CONTRACT_ID } from "./config.ts";
import { signDemoClaim } from "./demoAttest.ts";
import { kv } from "./http.ts";
import { keyClient, readClient } from "./ramp.ts";

export const MED_WINDOW = 72 * 3600;
const DAYS_30 = 30 * 86400;
type Report = { intentId: number; seller: string; buyer: string; at: number; note: string };
const k = (buyer: string) => `titian:med:${buyer}`;

/** Which order a report names, checked against the contract's own events. */
export async function medOrder(intentId: number, now = Date.now()) {
  const ev = await contractEvents();
  const sig = ev.find((e) => e.kind === "intent_signaled" && e.id === intentId);
  const ful = ev.find((e) => e.kind === "intent_fulfilled" && e.id === intentId);
  if (!sig || !ful) throw new Error("no order with that number settled in the last week");
  if ((now - Date.parse(ful.at)) / 1000 > MED_WINDOW) throw new Error("the 72-hour window after the release has closed");
  const offer = (await (await readClient()).offer({ offer_id: BigInt(sig.v.offer_id as bigint) })).result;
  return { seller: String(offer.seller), buyer: String(sig.v.recipient), releasedAt: ful.at };
}

export async function report(seller: string, intentId: number, note: string) {
  const o = await medOrder(intentId);
  if (o.seller !== seller) throw new Error("only the seller of that order can report it");
  // one report per order, kept 30 days
  const first = await kv([["SET", `titian:med:order:${CONTRACT_ID}:${intentId}`, "1", "NX", "EX", String(DAYS_30)]]);
  if (!first || first[0] !== "OK") throw new Error("that order is already reported");
  const r: Report = { intentId, seller, buyer: o.buyer, at: Math.floor(Date.now() / 1000), note: note.slice(0, 280) };
  await kv([["RPUSH", k(o.buyer), JSON.stringify(r)], ["EXPIRE", k(o.buyer), String(DAYS_30)]]);
  return r;
}

export async function reportsOf(buyer: string): Promise<Report[]> {
  const raw = (await kv([["LRANGE", k(buyer), "0", "-1"]]))?.[0];
  const now = Date.now() / 1000;
  return Array.isArray(raw) ? raw.map((x) => JSON.parse(String(x)) as Report).filter((r) => now - r.at < DAYS_30) : [];
}

/** The on-chain version (contract v1.6): the bank's own record that the payment behind a settled order was
 *  reversed, checked by the escrow. The buyer cannot order until they repay, and the insurance pool pays the
 *  seller up to what their own sales put in. Demo rail only: its bank is simulated, so the demo attestor signs
 *  the record, and only for the order's own seller. */
export async function proveReversal(seller: string, intentId: number) {
  const c = await keyClient(process.env.ANCHOR_SECRET!);
  const r = (await c.receipt({ intent_id: BigInt(intentId) })).result;
  if (!r) throw new Error("no receipt for that order: it is not settled by a proof, or already reversed");
  if (String(r.seller) !== seller) throw new Error("only the seller of that order can report it");
  if (String(r.provider) !== "demo") throw new Error("only the demo rail has a reversal recipe so far: file the 30-day report instead");
  const p = await signDemoClaim({ intentId, amount: "0.00", currency: "EUR", recipient: "reversed", contextMessage: `reversal:${intentId}`, paymentId: Buffer.from(r.payment_id).toString("utf8"), reversal: true });
  const sent = await (await c.prove_reversal({ intent_id: BigInt(intentId), p })).signAndSend();
  return { intentId, buyer: String(r.buyer), amount: Number(r.amount) / 1e7, hash: sent.sendTransactionResponse?.hash };
}

/** An order whose reversal is proven and not repaid. */
export async function openReversal(intentId: number) {
  const r = (await (await readClient()).reversal({ intent_id: BigInt(intentId) })).result;
  return r ? { intentId, seller: String(r.seller), buyer: String(r.buyer), amount: Number(r.amount) / 1e7 } : null;
}
