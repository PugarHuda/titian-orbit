// Fystack webhooks (deposit.confirmed, withdrawal.*), verified with the workspace's Ed25519 key
// before anything is recorded. A confirmed treasury deposit lets a cash-out settle at once.
import { after } from "next/server";
import { HORIZON_URL } from "@/lib/config";
import { fy, webhookDigest, webhookFresh, webhookValid } from "@/lib/fystack";
import { settleCashout } from "@/lib/treasury";
import { fail, json, kv } from "@/lib/http";

export const maxDuration = 120;

let pub = "";
export async function POST(req: Request) {
  const event = await req.json().catch(() => null);
  const sig = req.headers.get("x-webhook-signature") ?? "";
  if (!event || !sig) return fail("signed event required", 400);
  pub ||= (await fy<{ public_key: string }>("GET", `/workspaces/${process.env.FYSTACK_WORKSPACE}/webhook-verification-key`)).public_key;
  if (!webhookValid(pub, event, sig)) return fail("bad signature", 401);
  const e = event as { event?: string; resource_id?: string; payload?: { idempotency_key?: string; tx_hash?: string; id?: string; status?: string; amount?: string; wallet_id?: string; from_address?: string; kyt_status?: string; transaction?: { tx_hash?: string } | null } };
  const p = e.payload ?? {};
  // a captured event posted again: too old by its own clock, or already seen (by idempotency key
  // and by digest, so a KYT "approved" cannot be replayed to clear a later rejection)
  if (!webhookFresh(event)) return fail("stale event", 409);
  const seen = await kv([
    ["SET", `titian:fystack:seen:${webhookDigest(event)}`, "1", "NX", "EX", String(30 * 86400)],
    ...(p.idempotency_key ? [["SET", `titian:fystack:seen:${p.idempotency_key}`, "1", "NX", "EX", String(30 * 86400)]] : []),
  ]);
  if (seen && seen.some((r) => r !== "OK")) return json({ ok: true, duplicate: true });
  const cmds: string[][] = [["LPUSH", "titian:fystack:events", JSON.stringify({ event: e.event, at: Date.now(), id: p.id, status: p.status, amount: p.amount, hash: p.tx_hash })], ["LTRIM", "titian:fystack:events", "0", "49"]];
  if (e.event === "deposit.confirmed" && p.tx_hash) cmds.push(["SET", `titian:fystack:deposit:${p.tx_hash}`, JSON.stringify({ id: p.id, status: "confirmed", amount: p.amount, wallet_id: p.wallet_id }), "EX", "86400"]);
  // a refill's progress (pending → executed → confirmed, or failed/cancelled), read by /api/cashout
  const wid = p.id ?? e.resource_id;
  if (e.event?.startsWith("withdrawal.") && wid) cmds.push(["SET", `titian:fystack:withdrawal:${wid}`, JSON.stringify({ event: e.event, status: p.status, hash: p.transaction?.tx_hash ?? p.tx_hash, at: Date.now() }), "EX", String(30 * 86400)]);
  // KYT: a deposit the screening rejected flags its sender, who can no longer cash out here
  if ((e.event?.includes("kyt") || p.kyt_status) && p.from_address) {
    if (p.kyt_status === "rejected" || e.event?.endsWith("rejected")) cmds.push(["SET", `titian:kyt:flag:${p.from_address}`, JSON.stringify({ deposit: p.id, at: Date.now() })]);
    if (p.kyt_status === "approved" || e.event?.endsWith("approved")) cmds.push(["DEL", `titian:kyt:flag:${p.from_address}`]);
  }
  await kv(cmds);
  // a confirmed deposit into the treasury settles its cash-out right away, whether or not the
  // wallet that paid is still open (the tq- memo on the ledger names the cash-out)
  if (e.event === "deposit.confirmed" && p.tx_hash && p.wallet_id === process.env.FYSTACK_TREASURY) {
    const hash = p.tx_hash;
    after(async () => {
      const tx = await fetch(`${HORIZON_URL}/transactions/${hash}`).then((r) => r.json()).catch(() => null);
      if (typeof tx?.memo === "string" && /^tq-[0-9a-f]{12}$/.test(tx.memo)) await settleCashout(tx.memo, hash).catch(() => {});
    });
  }
  return json({ ok: true });
}
