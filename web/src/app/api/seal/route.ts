// Seals a seller's payment account for a new offer: returns the hash the contract enforces
// and a box only this anchor can open. Nothing is stored here.
import { verifyJwt } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { sealPayee } from "@/lib/seal";

export async function POST(req: Request) {
  if (await limited(`seal:${ipOf(req)}`, 30, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  const { payee, withdraw } = await bodyOf(req);
  const p = String(payee ?? "").trim();
  if (!p || p.length > 200 || p.includes("\n")) return fail("enter the account buyers pay, up to 200 characters on one line");
  // a SEP-24 withdrawal: its id goes into the box, which is how its status finds this offer
  let ref: string | undefined;
  if (withdraw) {
    const t = verifyJwt<{ txid?: string; kind?: string }>(withdraw);
    if (!t?.txid || t.kind !== "withdrawal") return fail("this withdrawal link has expired: start again from your wallet", 403);
    ref = t.txid;
  }
  const { hash, box } = sealPayee(p, ref);
  return json({ hash: hash.toString("hex"), box: box.toString("hex") });
}
