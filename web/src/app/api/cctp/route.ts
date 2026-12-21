// CCTP hook ("receive USDC on Base"). GET ?tx=<stellar hash>: where the burn stands on Iris.
// GET: the hook's config and the destination chains with their fee caps.
// POST {buyer, intentId, domain, evm}: the unsigned set_destination transaction for the buyer's wallet.
// POST {step: "prepare" | "send", token, intentId, domain, evm, ...}: the same route for a wallet with no XLM.
//   prepare returns the authorization entries the buyer signs; send attaches them to calls the
//   server builds itself and the anchor submits them (set_hook on the escrow, set_destination here).
import { connection } from "next/server";
import { CCTP_HOOK } from "@/lib/config";
import { DOMAINS, burnStatus, forwardFee, hookConfig, routeCalls, setDestinationTx } from "@/lib/cctp";
import { prepareCalls, sendCalls } from "@/lib/authrelay";
import { anchorKeypair, verifyJwt } from "@/lib/anchor";
import { fail, ipOf, isAccount, json, limited } from "@/lib/http";
import { contractError, intentView } from "@/lib/relay";

export async function GET(req: Request) {
  await connection();
  if (await limited(`cctp:${ipOf(req)}`, 120, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  const tx = new URL(req.url).searchParams.get("tx");
  try {
    if (tx != null) {
      if (!/^[0-9a-fA-F]{64}$/.test(tx)) return fail("tx must be a Stellar transaction hash");
      return json(await burnStatus(tx));
    }
    const fees = await Promise.all(Object.keys(DOMAINS).map((d) => forwardFee(Number(d)).catch(() => null)));
    return json({
      hook: CCTP_HOOK,
      ...(await hookConfig()),
      domains: Object.entries(DOMAINS).map(([d, v], i) => ({ domain: Number(d), name: v.name, maxFee: fees[i]?.toString() ?? null })),
    });
  } catch (e) {
    return fail(String((e as Error)?.message ?? e), 502);
  }
}

export async function POST(req: Request) {
  if (await limited(`cctpb:${ipOf(req)}`, 30, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  const b = await req.json().catch(() => ({}));
  if (b.step === "prepare" || b.step === "send") return relayed(b);
  if (!isAccount(b.buyer)) return fail("buyer must be a Stellar account");
  if (!/^\d+$/.test(String(b.intentId ?? ""))) return fail("intentId must be an order number");
  try {
    return json({ xdr: await setDestinationTx(b.buyer, BigInt(b.intentId), Number(b.domain), String(b.evm ?? "")) });
  } catch (e) {
    return fail(String((e as Error)?.message ?? e));
  }
}

async function relayed(b: { step: string; token?: string; intentId?: unknown; domain?: unknown; evm?: unknown; maxFee?: unknown; hook?: string[]; dest?: string[] }) {
  const t = verifyJwt(b.token);
  if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
  if (!/^\d+$/.test(String(b.intentId ?? ""))) return fail("intentId must be an order number");
  const domain = Number(b.domain);
  if (!DOMAINS[domain]) return fail("unsupported destination chain");
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(b.evm ?? ""))) return fail("enter an EVM address (0x followed by 40 hex characters)");
  try {
    const i = await intentView(Number(b.intentId));
    if (i.recipient !== t.sub) return fail("this is not your order", 403);
    if (i.onward) return fail("a remittance order pays out locally: it cannot also go to another chain");
    if (b.step === "prepare") {
      const maxFee = await forwardFee(domain);
      const route = { intentId: BigInt(i.intentId), buyer: t.sub, domain, evm: String(b.evm), maxFee };
      const p = await prepareCalls(anchorKeypair().publicKey(), routeCalls(route));
      return json({ maxFee: maxFee.toString(), hook: p.auth.hook, dest: p.auth.dest, validUntil: p.validUntil });
    }
    // the buyer signed this fee cap; keep it within what a forward can cost (0.5 USDC)
    const maxFee = BigInt(String(b.maxFee ?? "-1"));
    if (maxFee < 0n || maxFee > 5_000_000n) return fail("bad fee cap");
    const route = { intentId: BigInt(i.intentId), buyer: t.sub, domain, evm: String(b.evm), maxFee };
    return json(await sendCalls(anchorKeypair(), t.sub, routeCalls(route), { hook: b.hook ?? [], dest: b.dest ?? [] }));
  } catch (e) {
    return fail(contractError(e));
  }
}
