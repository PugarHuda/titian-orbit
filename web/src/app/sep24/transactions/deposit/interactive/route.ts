import { newTxId, signJwt, verifyJwt, verifySession } from "@/lib/anchor";
import { body, fail, json, kv, originOf, toStroops } from "@/lib/http";

export async function POST(req: Request) {
  const auth = verifySession(req);
  if (!auth) return fail("authentication_required", 403);
  const b = await body(req);
  if (b.asset_code !== "USDC") return fail("only USDC deposits are supported");
  const account = auth.sub;
  if (b.account && b.account !== account) return fail("account does not match SEP-10 token");
  if (b.amount && !toStroops(b.amount)) return fail("amount must be a positive number with at most 7 decimals");
  // a SEP-38 firm quote pins the offer and the size
  let preset = b.amount ? `&amount=${encodeURIComponent(b.amount)}` : "";
  if (b.quote_id) {
    const q = verifyJwt<{ quote: { offerId: number; buy_amount: string; fee: { total: string }; buy_asset: string } }>(b.quote_id, "quote");
    if (!q || q.sub !== account) return fail("quote_id is unknown or expired");
    if (q.quote.offerId === undefined) return fail("quote_id is a USDC -> fiat quote, not a deposit quote");
    const gross = (Number(q.quote.buy_amount) + Number(q.quote.fee.total)).toFixed(7);
    preset = `&offer=${q.quote.offerId}&amount=${gross}`;
  }
  const id = newTxId(account);
  // ponytail: the only per-account state: a list of ids for /transactions (newest first, last 50)
  await kv([["LPUSH", `titian:s24:${account}`, id], ["LTRIM", `titian:s24:${account}`, "0", "49"]]);
  const token = signJwt({ sub: account, txid: id }, 3600, originOf(req));
  const url = `${originOf(req)}/deposit?token=${token}${preset}`;
  return json({ type: "interactive_customer_info_needed", url, id });
}

export const OPTIONS = () => new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST" } });
