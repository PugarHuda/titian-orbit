// Starts a Reclaim Builder verification session for a real payment rail. The session context
// carries the intent id as contextMessage, which the contract checks, so the resulting proof
// only settles this intent. Results arrive at /api/reclaim/callback through the org's
// callback subscription (registered once in Reclaim Builder).
import { StrKey } from "@stellar/stellar-sdk";
import { bodyOf, fail, ipOf, isAccount, json, limited, originOf } from "@/lib/http";
import { escrowContext, railOf, termsOf } from "@/lib/escrow";
import { intentView } from "@/lib/relay";

const BUILDER = "https://build.reclaimprotocol.org";

export async function POST(req: Request) {
  const { intentId, escrow, seller, index } = await bodyOf(req);
  // an order (contextMessage = intent id) or a Trustless Work escrow (contextMessage = "<escrow>:<seller>", and ":<index>" for one tranche)
  let rail: string | null, context: string;
  if (await limited(`rcs:${ipOf(req)}`, 20, 3600)) return fail("too many verification sessions from here: try again later", 429);
  if (escrow) {
    if (!StrKey.isValidContract(String(escrow)) || !isAccount(seller)) return fail("pass escrow and seller");
    if (index !== undefined && !(Number.isInteger(index) && index >= 0)) return fail("index must be a tranche number");
    const terms = await termsOf(seller, String(escrow), index);
    if (!terms) return fail("this escrow has no terms registered on Titian");
    rail = await railOf(terms);
    context = escrowContext(String(escrow), seller, index);
  } else {
    const i = await intentView(Number(intentId)).catch(() => null);
    if (!i) return fail("no such open order", 404);
    rail = i.provider;
    context = String(i.intentId);
  }
  if (!rail) return fail("unknown payment rail");
  const providerId = process.env[`RECLAIM_PROVIDER_${rail.toUpperCase()}`];
  const token = process.env.RECLAIM_ORG_TOKEN;
  if (!token || !providerId) return fail(`Reclaim is not configured for the ${rail} rail on this deployment`, 501);
  const r = await fetch(`${BUILDER}/verifications/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ providers: [{ providerId }], context: { contextAddress: "0x0", contextMessage: context } }),
  });
  const s = await r.json();
  if (!r.ok) return fail(`Reclaim: ${s.title ?? s.detail ?? r.status}`, 502);
  const url = new URL(s.verificationUrl);
  url.searchParams.set("redirectUrl", originOf(req));
  return json({ requestUrl: url.toString(), sessionId: s.id });
}
