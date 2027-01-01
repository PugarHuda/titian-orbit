// Demo rail only: simulates the bank transfer and has the demo attestor sign the claim.
import { signDemoClaim } from "@/lib/demoAttest";
import { bodyOf, fail, ipOf, json, limited, settledOrder } from "@/lib/http";
import { contractError, fulfill, intentView } from "@/lib/relay";

export { preflight as OPTIONS } from "@/lib/http";
export async function POST(req: Request) {
  if (await limited(`prove-demo:${ipOf(req)}`, 30, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  // `share` underpays on purpose (0.75 = 75%), to show the contract releasing only what was paid
  const { intentId, share } = await bodyOf(req);
  const part = share === undefined ? 1 : Number(share);
  if (!(part > 0 && part <= 1)) return fail("share must be above 0 and at most 1");
  try {
    const i = await intentView(Number(intentId));
    if (i.provider !== "demo") return fail("this intent is on a real payment rail: prove it with Reclaim");
    const proof = await signDemoClaim({ intentId: i.intentId, amount: (Math.floor(Math.round(Number(i.fiatDue) * 100) * part) / 100).toFixed(2), currency: i.currency, recipient: i.payee });
    const hash = await fulfill(i.intentId, proof);
    await settledOrder(i.intentId);
    return json({ ok: true, hash, claim: { context: proof.context.toString(), owner: proof.owner.toString() } });
  } catch (e) {
    return fail(contractError(e));
  }
}
