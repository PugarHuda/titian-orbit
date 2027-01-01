// Pay a local QR code (PIX, VietQR) with USDC through Gaian, for a signed-in wallet.
//   POST { action: "order", qr?, amount?, country? }  (Authorization: Bearer <SEP-10 token>)
//        -> { orderId, xdr, memo, usdc, fiat, fiatCurrency, feeUsd, expiresAt }; the wallet signs xdr
//   POST { action: "settle", orderId, hash }           -> the order's final status
import { verifySession } from "@/lib/anchor";
import { gaianReady, orderQr, SANDBOX_QR, settleQr } from "@/lib/gaian";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { NOT_A_QR, readQr } from "@/lib/payQr";

export async function POST(req: Request) {
  if (!gaianReady()) return fail("the Gaian sandbox key is not configured on this deployment", 503);
  const b = (await bodyOf(req)) as Record<string, unknown>;
  try {
    if (b.action === "settle") {
      if (typeof b.orderId !== "string" || !/^[\w-]{6,80}$/.test(b.orderId) || !/^[0-9a-f]{64}$/.test(String(b.hash))) return fail("orderId and a transaction hash are required");
      // Gaian checks the hash against its own order; this only keeps strangers from spending the anchor's API quota
      if (await limited(`gaian-settle:${ipOf(req)}`, 30, 3600)) return fail("too many settle calls from one address this hour", 429);
      return json(await settleQr(b.orderId, String(b.hash)));
    }
    const s = verifySession(req);
    if (!s) return fail("sign in with SEP-10 first", 401);
    const country = b.country === "VN" ? "VN" : "BR";
    const qr = b.qr ? String(b.qr).trim() : country === "VN" ? SANDBOX_QR.VND : SANDBOX_QR.BRL;
    if (qr.length > 600 || !readQr(qr)) return fail(NOT_A_QR);
    if (await limited(`gaian:${ipOf(req)}`, 6, 3600)) return fail("six QR payments an hour from one address", 429);
    const amount = Number(b.amount ?? (country === "VN" ? 50000 : 25));
    if (!(amount > 0)) return fail("amount must be positive");
    return json(await orderQr(s.sub, qr, amount, country));
  } catch (e) {
    return fail((e as Error).message, 502);
  }
}
