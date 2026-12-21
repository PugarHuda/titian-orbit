// CCTP hook ("receive USDC on Base"). GET ?tx=<stellar hash>: where the burn stands on Iris.
// GET: the hook's config and the destination chains with their fee caps.
// POST {buyer, intentId, domain, evm}: the unsigned set_destination transaction for the buyer's wallet.
import { connection } from "next/server";
import { CCTP_HOOK } from "@/lib/config";
import { DOMAINS, burnStatus, forwardFee, hookConfig, setDestinationTx } from "@/lib/cctp";
import { fail, ipOf, isAccount, json, limited } from "@/lib/http";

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
  if (!isAccount(b.buyer)) return fail("buyer must be a Stellar account");
  if (!/^\d+$/.test(String(b.intentId ?? ""))) return fail("intentId must be an order number");
  try {
    return json({ xdr: await setDestinationTx(b.buyer, BigInt(b.intentId), Number(b.domain), String(b.evm ?? "")) });
  } catch (e) {
    return fail(String((e as Error)?.message ?? e));
  }
}
