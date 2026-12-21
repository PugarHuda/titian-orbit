// Contract v1.5 `set_payout`: the buyer has this order's USDC paid to a muxed M… address (an exchange
// deposit with its memo id, CAP-67) or a muxed W… contract address (CAP-84) instead of their wallet. Relayed like /api/cctp, so a wallet with no
// XLM can do it: POST {step: "prepare"} returns the authorization the buyer signs, {step: "send"} submits.
import { Address, Contract, StrKey, nativeToScVal } from "@stellar/stellar-sdk";
import { CONTRACT_ID } from "@/lib/config";
import { anchorKeypair, verifyJwt } from "@/lib/anchor";
import { prepareCalls, sendCalls } from "@/lib/authrelay";
import { fail, ipOf, json, limited } from "@/lib/http";
import { contractError, intentView } from "@/lib/relay";

export async function POST(req: Request) {
  if (await limited(`payout:${ipOf(req)}`, 20, 600)) return fail("too many requests, try again later", 429);
  const b = await req.json().catch(() => ({}));
  const t = verifyJwt(b.token);
  if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
  if (!/^\d+$/.test(String(b.intentId ?? ""))) return fail("intentId must be an order number");
  const to = String(b.to ?? "").trim();
  if (!StrKey.isValidMed25519PublicKey(to) && !StrKey.isValidMuxedContract(to)) return fail("enter a muxed address: M… (an account with its memo id) or W… (a contract with its id, CAP-84)");
  try {
    const i = await intentView(Number(b.intentId));
    if (i.recipient !== t.sub) return fail("this is not your order", 403);
    if (i.onward) return fail("a remittance order pays out locally: it cannot also go to another address");
    const calls = {
      payout: { contract: CONTRACT_ID, fn: "set_payout", op: new Contract(CONTRACT_ID).call("set_payout", nativeToScVal(BigInt(i.intentId), { type: "u64" }), new Address(to).toScVal()) },
    };
    if (b.step === "prepare") {
      const p = await prepareCalls(anchorKeypair().publicKey(), calls);
      return json({ payout: p.auth.payout, validUntil: p.validUntil });
    }
    if (b.step === "send") return json(await sendCalls(anchorKeypair(), t.sub, calls, { payout: b.payout ?? [] }));
    return fail("step must be prepare or send");
  } catch (e) {
    return fail(contractError(e));
  }
}
