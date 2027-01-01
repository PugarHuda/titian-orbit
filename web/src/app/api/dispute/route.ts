// A buyer who paid but cannot prove it freezes their order for the arbiter. Signed in with
// SEP-10, so only the order's own recipient can raise it through the anchor.
import { after } from "next/server";
import { verifyJwt } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { contractError, dispute, drawJurors, intentView } from "@/lib/relay";

export const maxDuration = 90;

export async function POST(req: Request) {
  if (await limited(`dispute:${ipOf(req)}`, 20, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  const b = await bodyOf(req);
  const t = verifyJwt(b.token);
  if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
  try {
    const i = await intentView(Number(b.intentId));
    if (i.recipient !== t.sub) return fail("this is not your order", 403);
    if (i.disputed) return json({ ok: true });
    const hash = await dispute(i.intentId);
    // the jurors come from a drand round about 30 seconds from now; /disputes draws them if this does not
    after(() => drawJurors(i.intentId, 60).catch(() => {}));
    return json({ ok: true, hash });
  } catch (e) {
    return fail(contractError(e));
  }
}
