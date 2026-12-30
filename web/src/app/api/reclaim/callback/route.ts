// Receives Reclaim proofs and settles the intent each one names. Accepts a Reclaim Builder
// callback delivery ({ event, data: signed JWS }) or a bare legacy proof (from the browser).
// No trust in this server or in the JWS is needed: the contract re-verifies the attestor
// signatures and every field, including that contextMessage equals the intent id.
import { StrKey } from "@stellar/stellar-sdk";
import { toProofArg } from "@/lib/proof";
import { settleEscrow } from "@/lib/escrow";
import { fail, ipOf, json, limited } from "@/lib/http";
import { contractError, fulfill } from "@/lib/relay";

type ReclaimProof = { claimData: { provider: string; parameters: string; context: string; owner: string; timestampS: number; epoch: number }; signatures: string[] };
type Delivery = { event?: string; data?: string };
type Result = { results?: { requests?: { proof?: ReclaimProof }[] }[] };

// ponytail: plaintext JWS only. If result encryption is turned on in Builder, decrypt with
// decryptCallback from @reclaimprotocol/client first.
function proofsOf(body: unknown): ReclaimProof[] {
  if (Array.isArray(body)) return body;
  const d = body as Delivery & ReclaimProof;
  if (d?.claimData) return [d];
  if (typeof d?.data !== "string") return [];
  const jws = JSON.parse(d.data) as { payload: string };
  const payload = JSON.parse(Buffer.from(jws.payload, "base64url").toString()) as Result;
  return (payload.results ?? []).flatMap((p) => (p.requests ?? []).flatMap((r) => (r.proof ? [r.proof] : [])));
}

const contextOf = (p: ReclaimProof) => String(JSON.parse(p.claimData.context).contextMessage);

export async function POST(req: Request) {
  // proofs are re-verified on-chain, so this only bounds the work (and fees) one sender can cause
  if (await limited(`rcb:${ipOf(req)}`, 60, 3600)) return fail("too many deliveries: try again later", 429);
  const raw = await req.text();
  let proofs: ReclaimProof[];
  try {
    proofs = proofsOf(JSON.parse(raw.startsWith("%7B") || raw.startsWith("%5B") ? decodeURIComponent(raw) : raw));
  } catch {
    return fail("body is not a Reclaim proof");
  }
  // A non-terminal Builder event (or a rejected / expired session) carries no proof: acknowledge it.
  if (!proofs.length) return json({ ok: true, settled: [] });
  const settled = [];
  for (const p of proofs) {
    if (!p?.claimData || !p.signatures?.length) return fail("body is not a Reclaim proof");
    try {
      const ctx = contextOf(p), arg = toProofArg(p.claimData, p.signatures);
      // "<escrow>:<seller>" names a Trustless Work escrow, ":<index>" after it one tranche; a number names an order
      const [escrow, , index] = ctx.split(":");
      settled.push(StrKey.isValidContract(escrow) ? await settleEscrow(escrow, { index: index === undefined ? undefined : Number(index), proof: arg }) : await fulfill(Number(ctx), arg));
    } catch (e) {
      return fail(contractError(e));
    }
  }
  return json({ ok: true, settled });
}
