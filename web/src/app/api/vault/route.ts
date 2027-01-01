// Seller vaults (Fystack MPC), behind a SEP-10 session.
//   GET                     -> { vault: { address, balance } | null }
//   GET ?withdrawal=<id>    -> that withdrawal's Fystack status (only from the session's own vault)
//   POST { action: "open" } -> creates the MPC wallet and its USDC trustline
//   POST { action: "withdraw", amount } -> back to the session's own account, after approval
import { verifySession } from "@/lib/anchor";
import { fystackReady, withdrawal } from "@/lib/fystack";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { openVault, vaultBalance, vaultOf, withdrawVault } from "@/lib/vault";

export const maxDuration = 60;

export async function GET(req: Request) {
  const s = verifySession(req);
  if (!s) return fail("sign in with SEP-10 first", 401);
  const v = await vaultOf(s.sub);
  const id = new URL(req.url).searchParams.get("withdrawal");
  if (id) {
    if (!v || !/^[0-9a-f-]{36}$/.test(id)) return fail("no such withdrawal", 404);
    // the path names the session's own vault wallet, so another seller's withdrawal is not found
    const w = await withdrawal(v.wallet, id).catch(() => null);
    return w ? json({ status: w.status, hash: w.transaction?.tx_hash ?? w.transaction?.hash ?? null }) : fail("no such withdrawal", 404);
  }
  return json({ vault: v && { address: v.address, balance: await vaultBalance(v) } });
}

export async function POST(req: Request) {
  if (!fystackReady()) return fail("Fystack is not configured on this deployment", 503);
  const s = verifySession(req);
  if (!s) return fail("sign in with SEP-10 first", 401);
  const b = (await bodyOf(req)) as { action?: string; amount?: string };
  try {
    if (b.action === "open") {
      if (!(await vaultOf(s.sub)) && (await limited(`vault:${ipOf(req)}`, 3, 3600))) return fail("three new vaults an hour from one address", 429);
      const v = await openVault(s.sub);
      return json({ vault: { address: v.address, balance: await vaultBalance(v) } });
    }
    if (b.action === "withdraw") {
      const v = await vaultOf(s.sub);
      if (!v) return fail("no vault for this account");
      if (!/^\d+(\.\d{1,7})?$/.test(String(b.amount)) || !(Number(b.amount) > 0)) return fail("amount must be a positive USDC amount");
      const w = await withdrawVault(s.sub, v, String(b.amount));
      return json({ withdrawal: { id: w.withdrawal.id, status: w.withdrawal.status, auto_approved: w.auto_approved } });
    }
    return fail("action must be open or withdraw");
  } catch (e) {
    return fail((e as Error).message, 502);
  }
}
