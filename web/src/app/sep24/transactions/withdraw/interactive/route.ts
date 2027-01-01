// SEP-24 withdrawal: the interactive page turns the wallet's USDC into a cash-out offer that
// pays the account holder's bank. A local buyer pays that bank, proves it, and takes the USDC.
import { newTxId, signJwt, verifyJwt, verifySession } from "@/lib/anchor";
import { body, fail, json, kv, originOf, toStroops } from "@/lib/http";

export async function POST(req: Request) {
  const auth = verifySession(req);
  if (!auth) return fail("authentication_required", 403);
  const b = await body(req);
  if (b.asset_code !== "USDC") return fail("only USDC withdrawals are supported");
  const account = auth.sub;
  if (b.account && b.account !== account) return fail("account does not match SEP-10 token");
  if (b.amount && !toStroops(b.amount)) return fail("amount must be a positive number with at most 7 decimals");
  const id = newTxId(account, "withdrawal");
  await kv([["LPUSH", `titian:s24:${account}`, id], ["LTRIM", `titian:s24:${account}`, "0", "49"]]);
  const token = signJwt({ sub: account, txid: id, kind: "withdrawal" }, 3600, originOf(req));
  let preset = b.amount ? `&amount=${encodeURIComponent(b.amount)}` : "";
  // a SEP-38 USDC -> fiat quote fixes the size and the currency of the cash-out offer
  if (b.quote_id) {
    const q = verifyJwt<{ quote: { sell_asset: string; buy_asset: string; sell_amount: string } }>(b.quote_id, "quote");
    if (!q || q.sub !== account) return fail("quote_id is unknown or expired");
    const cur = q.quote.buy_asset.match(/^iso4217:([A-Z]{3})$/)?.[1];
    if (!q.quote.sell_asset.startsWith("stellar:USDC:") || !cur) return fail("quote_id must sell USDC for a fiat currency");
    preset = `&amount=${q.quote.sell_amount}&currency=${cur}`;
  }
  return json({ type: "interactive_customer_info_needed", url: `${originOf(req)}/withdraw?token=${token}${preset}`, id });
}

export const OPTIONS = () => new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST" } });
