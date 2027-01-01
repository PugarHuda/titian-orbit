// SEP-24 withdraw for wallets that only know the classic flow: send USDC to
// withdraw_anchor_account with a memo. Unlike the default withdraw, the anchor holds the USDC
// between the payment and the listing, so the page says so before the user picks it.
import { verifyJwt } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { bindClassicWithdrawal } from "@/lib/sep31";

export async function POST(req: Request) {
  if (await limited(`withdraw-classic:${ipOf(req)}`, 10, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  const { withdraw, currency, payee, amount } = await bodyOf(req);
  const t = verifyJwt<{ sub: string; txid?: string; kind?: string }>(withdraw);
  if (!t?.txid || t.kind !== "withdrawal") return fail("this withdrawal link has expired: start again from your wallet", 403);
  const r = await bindClassicWithdrawal(t.txid, t.sub, String(currency ?? ""), String(payee ?? ""), Number(amount));
  return "error" in r ? fail(r.error!, r.code) : json(r);
}
