// SEP-31: a sending anchor (signed in with SEP-10) asks Titian to pay a receiver. The reply
// says where to send the USDC and with which memo.
import { anchorKeypair, verifySession } from "@/lib/anchor";
import { bodyOf, fail, json, toStroops } from "@/lib/http";
import { memoOf, newTransactionId, openReceiver } from "@/lib/sep31";

export async function POST(req: Request) {
  const t = verifySession(req);
  if (!t) return fail("SEP-10 token required", 403);
  const b = await bodyOf(req);
  if (b.asset_code && b.asset_code !== "USDC") return fail("only USDC is received");
  const stroops = toStroops(b.amount);
  if (!stroops || stroops < 10_000_000n || stroops > 10_000_000_000n) return fail("amount must be 1 to 1000 USDC");
  if (!b.receiver_id || !openReceiver(String(b.receiver_id))) return fail("receiver_id must come from PUT /kyc/customer with a sep31-receiver-* type");
  const id = newTransactionId({ amount: String(b.amount), receiver: String(b.receiver_id), sender: t.sub, at: Math.floor(Date.now() / 1000) });
  return json({ id, stellar_account_id: anchorKeypair().publicKey(), stellar_memo_type: "hash", stellar_memo: memoOf(id).toString("base64") }, 201);
}
