// Cash out to any QR code through the anchor: Fystack holds the USDC, Gaian pays the QR.
//   POST { action: "quote", qr?, amount?, country?, via?: "cctp" }  (Authorization: Bearer <SEP-10 token>)
//        -> { to, memo, usdc, beneficiary, fiat, fiatCurrency, rate }: send usdc to `to` with `memo`
//   POST { action: "settle", memo, hash? } -> deposit, Gaian payment and treasury refill (or refund);
//        without hash the anchor looks for the memo on the ledger (a phone wallet paid a SEP-7 QR): 202 until it lands
//   POST { action: "route", step: "prepare" | "send", memo, intentId, payout? }: bank -> QR. The buyer signs
//        set_payout, so the escrow pays the anchor's payout account under this order's muxed id; "settle" then
//        finds that release instead of a deposit
//   GET  ?markets    -> { off: ["ID", …] }: countries Gaian refused in the last half hour
//   GET  ?sweep      -> ends cash-outs nobody came back to (daily, vercel.json)
//   GET  ?memo=tq-…    -> that cash-out, with its refill's live Fystack status
//   GET  ?account=G…   -> that account's last cash-outs (its own SEP-10 session only)
import { NOT_A_QR, readQr } from "@/lib/payQr";
import { after } from "next/server";
import { Address, Contract, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { anchorKeypair, verifySession } from "@/lib/anchor";
import { prepareCalls, sendCalls } from "@/lib/authrelay";
import { CONTRACT_ID } from "@/lib/config";
import { countriesOff, MARKETS, marketOf } from "@/lib/gaian";
import { bodyOf, fail, ipOf, json } from "@/lib/http";
import { contractError, intentView } from "@/lib/relay";
import { bindOrder, cashoutLimited, cashoutStatus, cashoutsOf, depositWithMemo, orderAddress, quoteCashout, settleCashout, sweepCashouts, treasuryReady } from "@/lib/treasury";

export const maxDuration = 120;

export async function GET(req: Request) {
  const u = new URL(req.url);
  if (u.searchParams.has("markets")) return json({ off: await countriesOff() });
  if (u.searchParams.has("sweep")) return json((await sweepCashouts()) ?? { due: false });
  const memo = u.searchParams.get("memo"), account = u.searchParams.get("account");
  if (memo && /^tq-[0-9a-f]{12}$/.test(memo)) {
    const s = await cashoutStatus(memo);
    return s ? json(s) : fail("no settled cash-out with that memo", 404);
  }
  if (account && /^G[A-Z2-7]{55}$/.test(account)) {
    // amounts, Gaian order ids and Fystack ids are the account holder's business
    if (verifySession(req)?.sub !== account) return fail("sign in with SEP-10 as that account", 401);
    return json({ cashouts: await cashoutsOf(account) });
  }
  return fail("pass memo=tq-… or account=G…");
}

export async function POST(req: Request) {
  if (!treasuryReady()) return fail("the Fystack treasury or Gaian key is not configured on this deployment", 503);
  const b = (await bodyOf(req)) as Record<string, unknown>;
  after(() => sweepCashouts());
  try {
    if (b.action === "settle") {
      if (!/^tq-[0-9a-f]{12}$/.test(String(b.memo)) || (b.hash !== undefined && !/^[0-9a-f]{64}$/.test(String(b.hash)))) return fail("a tq- memo (and optionally the payment's transaction hash) is required");
      const hash = b.hash ? String(b.hash) : await depositWithMemo(String(b.memo));
      if (!hash) return json({ pending: true, message: "no payment with this memo on the ledger yet" }, 202);
      return json(await settleCashout(String(b.memo), hash).catch((e: Error) => {
        // sent, but Horizon has not said whether it landed: a caller that polls by memo keeps polling
        if (!b.hash && /is on its way/.test(e.message)) return { pending: true, message: e.message };
        throw e;
      }));
    }
    const s = verifySession(req);
    if (!s) return fail("sign in with SEP-10 first", 401);
    if (b.action === "route") return await route(s.sub, b);
    const country = marketOf(b.country), m = MARKETS[country];
    const qr = b.qr ? String(b.qr).trim() : m.sample;
    if (qr.length > 600 || !readQr(qr)) return fail(NOT_A_QR);
    const busy = await cashoutLimited(s.sub, ipOf(req));
    if (busy) return fail(busy, 429);
    const amount = Number(b.amount ?? m.amount);
    if (!(amount > 0) || amount > m.max) return fail("amount out of range");
    // via "cctp": the USDC is burned on Base or Arc towards `to`, an M… address, instead of sent with a memo
    if (b.via === "cctp" && !s.sub.startsWith("G")) return fail("paying from another chain needs a G… account, so a refund can always reach you");
    // Gaian's sandbox can be told how a payout ends. A failed one costs the payout float, so only the team's demo seller may ask.
    const team = process.env.SELLER_EUR_SECRET && Keypair.fromSecret(process.env.SELLER_EUR_SECRET).publicKey() === s.sub;
    const outcome = team && ["fail", "pending", "timeout"].includes(String(b.outcome)) ? String(b.outcome) : undefined;
    return json(await quoteCashout(s.sub, qr, amount, country, b.via === "cctp", outcome));
  } catch (e) {
    return fail((e as Error).message, 502);
  }
}

async function route(buyer: string, b: Record<string, unknown>) {
  if (!/^tq-[0-9a-f]{12}$/.test(String(b.memo)) || !/^\d+$/.test(String(b.intentId ?? ""))) return fail("a tq- memo and an order number are required");
  try {
    const i = await intentView(Number(b.intentId));
    if (i.recipient !== buyer) return fail("this is not your order", 403);
    if (i.onward) return fail("a remittance order pays out to a bank: it cannot also pay a QR");
    const to = orderAddress(i.intentId);
    const calls = { payout: { contract: CONTRACT_ID, fn: "set_payout", op: new Contract(CONTRACT_ID).call("set_payout", nativeToScVal(BigInt(i.intentId), { type: "u64" }), new Address(to).toScVal()) } };
    if (b.step === "prepare") {
      const p = await prepareCalls(anchorKeypair().publicKey(), calls);
      return json({ payout: p.auth.payout, validUntil: p.validUntil });
    }
    if (b.step !== "send") return fail("step must be prepare or send");
    // bound first: USDC must never be routed here without a QR to pay (or refund) it against
    await bindOrder(String(b.memo), i.intentId, buyer, (Number(i.amount) - Number(i.fee)) / 1e7);
    return json({ ...(await sendCalls(anchorKeypair(), buyer, calls, { payout: Array.isArray(b.payout) ? b.payout.map(String) : [] })), to });
  } catch (e) {
    return fail(contractError(e));
  }
}
