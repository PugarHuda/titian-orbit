// Reversed-transfer reports (Pix MED style), see lib/med.ts.
//   GET  ?buyer=G…                        -> that account's reports from the last 30 days (public)
//   POST { intentId, note } (SEP-10 session of the order's seller) -> files one
//   POST { intentId, action: "prove" } (the same session) -> proves it to the contract (demo rail)
//   GET  ?reversal=<order>                -> an order proven reversed and not repaid
//   POST { intentId, action: "repay", step: "prepare" | "send", repay? } -> anyone repays its seller, who then
//        is whole, and the buyer can order again; the payer signs, the anchor submits
import { Address, Contract, nativeToScVal } from "@stellar/stellar-sdk";
import { anchorKeypair, verifySession } from "@/lib/anchor";
import { prepareCalls, sendCalls } from "@/lib/authrelay";
import { CONTRACT_ID } from "@/lib/config";
import { contractError } from "@/lib/relay";
import { fail, ipOf, json, limited } from "@/lib/http";
import { openReversal, proveReversal, report, reportsOf } from "@/lib/med";

export async function GET(req: Request) {
  const rev = new URL(req.url).searchParams.get("reversal");
  if (rev !== null) return /^\d{1,15}$/.test(rev) ? json({ reversal: await openReversal(Number(rev)) }) : fail("reversal must be an order number");
  const buyer = new URL(req.url).searchParams.get("buyer") ?? "";
  if (!/^G[A-Z2-7]{55}$/.test(buyer)) return fail("pass buyer=G…");
  return json({ buyer, reports: await reportsOf(buyer) });
}

export async function POST(req: Request) {
  const s = verifySession(req);
  if (!s) return fail("sign in with SEP-10 first", 401);
  if (await limited(`med:${ipOf(req)}`, 12, 3600)) return fail("too many reports from one address this hour", 429);
  const b = (await req.json().catch(() => ({}))) as { intentId?: unknown; note?: unknown; action?: unknown; step?: unknown; repay?: unknown };
  const id = Number(b.intentId);
  if (!Number.isInteger(id) || id < 0) return fail("intentId must be an order number");
  try {
    if (b.action === "prove") return json(await proveReversal(s.sub, id));
    if (b.action === "repay") {
      const calls = { repay: { contract: CONTRACT_ID, fn: "repay_reversal", op: new Contract(CONTRACT_ID).call("repay_reversal", new Address(s.sub).toScVal(), nativeToScVal(BigInt(id), { type: "u64" })) } };
      if (b.step === "send") return json(await sendCalls(anchorKeypair(), s.sub, calls, { repay: Array.isArray(b.repay) ? b.repay.map(String) : [] }));
      const p = await prepareCalls(anchorKeypair().publicKey(), calls);
      return json({ repay: p.auth.repay, validUntil: p.validUntil });
    }
    return json(await report(s.sub, id, typeof b.note === "string" ? b.note : ""));
  } catch (e) {
    return fail(contractError(e), 400);
  }
}
