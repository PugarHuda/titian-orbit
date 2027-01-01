// Refunds an expired remittance offer to its sender. The contract lets anyone close an offer
// past its `expires`; the anchor submits it so the visitor needs no wallet or XLM.
import { anchorKeypair } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { keyClient, readClient } from "@/lib/ramp";
import { contractError } from "@/lib/relay";

export async function POST(req: Request) {
  if (await limited(`refund:${ipOf(req)}`, 10, 600)) return fail("too many requests: try again in a few minutes", 429);
  const { offerId } = await bodyOf(req);
  if (!Number.isSafeInteger(offerId) || offerId < 0) return fail("pass offerId");
  const o = await (await readClient()).offer({ offer_id: BigInt(offerId) }).then((r) => r.result, () => null);
  if (!o) return fail("no such offer", 404);
  if (o.expires === 0n || Date.now() / 1000 <= Number(o.expires) || o.closed) return fail("this offer is not a remittance past its refund time");
  try {
    const c = await keyClient(anchorKeypair().secret());
    const sent = await (await c.close_offer({ offer_id: BigInt(offerId) })).signAndSend();
    return json({ hash: sent.sendTransactionResponse?.hash });
  } catch (e) {
    return fail(contractError(e));
  }
}
