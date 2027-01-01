// Optimistic settlement. "claim": the signed-in buyer says they paid; the seller then has the
// offer's window to dispute. "finalize": after the window, anyone releases the USDC.
import { verifyJwt } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { claimPaid, contractError, finalize, intentView } from "@/lib/relay";

export async function POST(req: Request) {
  const b = await bodyOf(req);
  try {
    if (await limited(`clm:${ipOf(req)}`, 20, 3600)) return fail("too many requests from here: try again later", 429);
    const i = await intentView(Number(b.intentId));
    if (b.action === "finalize") {
      if (!i.claimedUntil || Date.now() / 1000 < i.claimedUntil) return fail("the seller can still object: try again when the window ends");
      return json({ ok: true, hash: await finalize(i.intentId) });
    }
    const t = verifyJwt(b.token);
    if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
    if (i.recipient !== t.sub) return fail("this is not your order", 403);
    if (!i.optimistic) return fail("this seller needs a proof: prove the transfer instead");
    if (i.claimedUntil) return json({ ok: true, claimedUntil: i.claimedUntil });
    return json({ ok: true, hash: await claimPaid(i.intentId), claimedUntil: Math.floor(Date.now() / 1000) + i.optimistic });
  } catch (e) {
    return fail(contractError(e));
  }
}
