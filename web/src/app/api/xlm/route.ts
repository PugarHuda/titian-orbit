// "1 USDC of this order as XLM, for fees": the order's hook becomes contracts/swap-hook, which swaps on Soroswap at
// settlement, at the buyer's minimum price or not at all. Relayed like /api/cctp, so a wallet with no XLM can use it.
// GET: what 1 USDC buys now. GET ?tx=<settlement hash>: how much XLM that settlement paid, null if it did not swap.
// POST {step: "prepare"} returns the two authorizations the buyer signs, {step: "send"} submits them.
import { Address, Contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { connection } from "next/server";
import { anchorKeypair, verifyJwt } from "@/lib/anchor";
import { type Call, prepareCalls, sendCalls } from "@/lib/authrelay";
import { CONTRACT_ID, RPC_URL, SWAP_HOOK } from "@/lib/config";
import { fail, ipOf, json, limited } from "@/lib/http";
import { readClient } from "@/lib/ramp";
import { contractError, intentView } from "@/lib/relay";

const USDC = 10_000_000n;

async function quote(): Promise<bigint> {
  const { usdc, xlm, router } = (await (await readClient(SWAP_HOOK)).config()).result;
  const out = (await (await readClient(router)).router_get_amounts_out({ amount_in: USDC, path: [usdc, xlm] })).result.unwrap() as bigint[];
  return out[1];
}

export async function GET(req: Request) {
  await connection();
  if (await limited(`xlm:${ipOf(req)}`, 120, 600)) return fail("too many requests from here: try again in a few minutes", 429);
  const tx = new URL(req.url).searchParams.get("tx");
  try {
    if (tx === null) return json({ xlm: Number(await quote()) / 1e7 });
    if (!/^[0-9a-fA-F]{64}$/.test(tx)) return fail("tx must be a Stellar transaction hash");
    const t = await new rpc.Server(RPC_URL).getTransaction(tx);
    if (t.status !== "SUCCESS") return fail("no such settled transaction", 404);
    const swapped = t.events.contractEventsXdr.flat().find((e) => e.contractId && Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(e.contractId)).toString() === SWAP_HOOK);
    const data = swapped && "v0" in swapped.body ? scValToNative(swapped.body.v0.data) as { xlm: bigint } : null;
    return json({ xlm: data ? Number(data.xlm) / 1e7 : null });
  } catch (e) {
    return fail(contractError(e), 502);
  }
}

export async function POST(req: Request) {
  if (await limited(`xlmb:${ipOf(req)}`, 20, 600)) return fail("too many requests, try again later", 429);
  const b = await req.json().catch(() => ({}));
  const t = verifyJwt(b.token);
  if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);
  if (!/^\d+$/.test(String(b.intentId ?? ""))) return fail("intentId must be an order number");
  if (b.step !== "prepare" && b.step !== "send") return fail("step must be prepare or send");
  if (b.step === "send" && !/^[1-9]\d{0,17}$/.test(String(b.min ?? ""))) return fail("bad minimum");
  try {
    const i = await intentView(Number(b.intentId));
    if (i.recipient !== t.sub) return fail("this is not your order", 403);
    if (i.onward) return fail("a remittance order pays out locally: it cannot also pay XLM");
    if (BigInt(i.amount) - BigInt(i.fee) <= USDC) return fail("this order is too small to swap 1 USDC of it");
    // 2% under today's price; the buyer signs this number, and under it the swap does not happen
    const min = b.step === "send" ? BigInt(b.min) : ((await quote()) * 98n) / 100n;
    const id = nativeToScVal(BigInt(i.intentId), { type: "u64" }), amount = (v: bigint) => nativeToScVal(v, { type: "i128" });
    const calls: Record<string, Call> = {
      hook: { contract: CONTRACT_ID, fn: "set_hook", op: new Contract(CONTRACT_ID).call("set_hook", id, new Address(SWAP_HOOK).toScVal()) },
      swap: { contract: SWAP_HOOK, fn: "set_swap", op: new Contract(SWAP_HOOK).call("set_swap", id, new Address(t.sub).toScVal(), amount(USDC), amount(min)) },
    };
    if (b.step === "prepare") {
      const p = await prepareCalls(anchorKeypair().publicKey(), calls);
      return json({ ...p.auth, min: min.toString(), validUntil: p.validUntil });
    }
    return json(await sendCalls(anchorKeypair(), t.sub, calls, { hook: b.hook ?? [], swap: b.swap ?? [] }));
  } catch (e) {
    return fail(contractError(e));
  }
}
