// Tamper demo (demo rail only): builds a dishonest version of this order's transfer record
// and simulates `fulfill` with it. Nothing is sent: the response is the contract's own verdict.
import { rpc } from "@stellar/stellar-sdk";
import { signDemoClaim } from "@/lib/demoAttest";
import { verifyJwt } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { readClient } from "@/lib/ramp";
import { contractError, intentView } from "@/lib/relay";

const ATTACKS = {
  underpay: "Pay 1 cent less than the order",
  stranger: "Pay someone else, claim it anyway",
  other: "Reuse a proof made for another order",
  old: "Replay a transfer from yesterday",
  forge: "Edit one byte of a signed record",
} as const;
type Attack = keyof typeof ATTACKS;

export async function POST(req: Request) {
  const { intentId, attack, token } = (await bodyOf(req)) as { intentId: number; attack: Attack; token?: string };
  if (!Object.hasOwn(ATTACKS, String(attack))) return fail(`attack must be one of ${Object.keys(ATTACKS).join(", ")}`);
  // the records carry the seller's account, which only this order's buyer may see
  const t = verifyJwt(token);
  if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
  if (await limited(`tamper:${ipOf(req)}`, 150, 600)) return fail("too many attempts: try again in a few minutes", 429);
  const i = await intentView(Number(intentId)).catch(() => null);
  if (!i) return fail("no such open order", 404);
  if (i.recipient !== t.sub) return fail("this is not your order", 403);
  if (i.provider !== "demo") return fail("the tamper demo runs on the demo rail only");
  const cents = Math.round(Number(i.fiatDue) * 100);
  const p = await signDemoClaim({
    intentId: i.intentId,
    currency: i.currency,
    amount: attack === "underpay" ? ((cents - 1) / 100).toFixed(2) : i.fiatDue,
    recipient: attack === "stranger" ? "DE44-5001-0517-5407-3249-31" : i.payee,
    contextMessage: attack === "other" ? String(i.intentId + 1000) : undefined,
    paidAt: attack === "old" ? i.created - 86_400 : undefined,
  });
  if (attack === "forge") {
    // raise the amount after signing: 9.44 -> 99.44
    p.context = Buffer.from(p.context.toString().replace(`"amount":"${i.fiatDue}"`, `"amount":"9${i.fiatDue}"`));
  }
  let verdict: string;
  try {
    const tx = await (await readClient()).fulfill({ intent_id: BigInt(i.intentId), p });
    verdict = rpc.Api.isSimulationError(tx.simulation!) ? contractError(tx.simulation.error) : "accepted (this should never happen)";
  } catch (e) {
    verdict = contractError(e);
  }
  return json({ attack: ATTACKS[attack], verdict });
}
