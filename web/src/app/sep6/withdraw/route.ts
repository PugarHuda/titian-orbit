import { newTxId, verifySession } from "@/lib/anchor";
import { fail, ipOf, json, kv } from "@/lib/http";
import { bindClassicWithdrawal } from "@/lib/sep31";
import { METHODS, cors, methodOf } from "@/lib/sep6";
import { MARKETS } from "@/lib/gaian";
import { NOT_A_QR, readQr } from "@/lib/payQr";
import { QR_METHODS, bindQrWithdrawal, cashoutLimited, quoteCashout, treasuryReady } from "@/lib/treasury";

export async function GET(req: Request) {
  const auth = verifySession(req);
  if (!auth) return fail("authentication_required", 403);
  const q = new URL(req.url).searchParams;
  if (q.get("asset_code") !== "USDC") return fail("only USDC withdrawals are supported");
  if (q.get("account") && q.get("account") !== auth.sub) return fail("account does not match SEP-10 token");
  const m = methodOf(q);
  const qrCountry = Object.hasOwn(QR_METHODS, m) ? QR_METHODS[m] : undefined;
  if (qrCountry) {
    // to a PIX / VietQR / QRIS code: the USDC goes to the Fystack treasury, the anchor pays the QR through Gaian
    if (!treasuryReady()) return fail("QR withdrawals are not configured on this deployment", 503);
    const dest = q.get("dest")?.trim();
    if (!dest) return json({ type: "non_interactive_customer_info_needed", fields: ["dest"] }, 403);
    if (dest.length > 600 || !readQr(dest)) return fail(NOT_A_QR);
    const busy = await cashoutLimited(auth.sub, ipOf(req));
    if (busy) return fail(busy, 429);
    const fiat = Number(q.get("dest_extra") ?? MARKETS[qrCountry].amount);
    if (!(fiat > 0) || fiat > MARKETS[qrCountry].max) return fail("dest_extra is the amount in the QR's currency, within the market's limit");
    try {
      const c = await quoteCashout(auth.sub, dest, fiat, qrCountry);
      const id = newTxId(auth.sub, "withdrawal");
      await bindQrWithdrawal(id, c.memo);
      return json({
        id, account_id: c.to, memo_type: "text", memo: c.memo, eta: 120, min_amount: 1, max_amount: 1000, fee_fixed: 0, fee_percent: 1,
        extra_info: { message: `Send ${c.usdc} USDC with this memo to the anchor's Fystack treasury; the anchor then pays ${c.fiat} ${c.fiatCurrency} to the QR through Gaian.` },
      });
    } catch (e) {
      return fail((e as Error).message, 502);
    }
  }
  const currency = METHODS[methodOf(q)];
  if (!currency) return fail(`funding_method must be one of ${Object.keys(METHODS).join(", ")}`);
  const dest = q.get("dest");
  if (!dest) return json({ type: "non_interactive_customer_info_needed", fields: ["dest"] }, 403);
  const id = newTxId(auth.sub, "withdrawal");
  const r = await bindClassicWithdrawal(id, auth.sub, currency, dest, Number(q.get("amount") ?? 10));
  if ("error" in r) return fail(r.error!, r.code);
  await kv([["LPUSH", `titian:s24:${auth.sub}`, id], ["LTRIM", `titian:s24:${auth.sub}`, "0", "49"]]);
  return json({
    id, account_id: r.account, memo_type: r.memo_type, memo: r.memo, eta: 3600, min_amount: 1, max_amount: 1000, fee_fixed: 0, fee_percent: 0,
    extra_info: { message: `Send ${r.amount} USDC with this memo. It is listed as a cash-out offer to your ${currency} account; unpaid after two days it comes back.` },
  });
}
export const OPTIONS = () => new Response(null, { headers: cors });
