// Public numbers for /stats: last week's activity from contract events, and live escrow
// totals checked against the contract's actual USDC balance (proof of reserves).
import { createHash } from "node:crypto";
import { Asset, contract, rpc } from "@stellar/stellar-sdk";
import { CONTRACT_ID, PASSPHRASE, RPC_URL, USDC_ISSUER } from "./config";
import { contractEvents } from "./events";
import { readClient } from "./ramp";
import { openIntents } from "./relay";
import { openBox } from "./seal";

const n = (x: unknown) => Number(x) / 1e7;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** What the page says about things outside the contract's own state. None of it needs the rest, so it runs beside it. */
async function surroundings() {
  // the public attestor the PayPal rail is pinned to: up means a buyer can make a proof right now
  const t0 = Date.now();
  const attestorUp = await fetch("https://attestor.reclaimprotocol.org:444/browser-rpc", { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  const attestor = { up: attestorUp, ms: Date.now() - t0 };
  // the latest scheduled run of the live checks (anchor tests and wallet journeys), from GitHub
  const live = await fetch("https://api.github.com/repos/PugarHuda/titian-orbit/actions/workflows/live.yml/runs?per_page=1&status=completed", {
    headers: { accept: "application/vnd.github+json", "user-agent": "titian-stats" }, signal: AbortSignal.timeout(4000),
  }).then((r) => r.json(), () => null).then((j) => j?.workflow_runs?.[0] as { conclusion: string; updated_at: string; html_url: string } | undefined, () => undefined);
  // the code that runs, hashed here, and whether GitHub's own signature says our public workflow built exactly those bytes
  const code = await new rpc.Server(RPC_URL).getContractWasmByContractId(CONTRACT_ID).then((w) => createHash("sha256").update(w).digest("hex"), () => null);
  const built = code && await fetch(`https://api.github.com/repos/PugarHuda/titian-orbit/attestations/sha256:${code}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "titian-stats" }, signal: AbortSignal.timeout(4000),
  }).then(async (r) => (r.ok ? ((await r.json()).attestations?.length ?? 0) > 0 : r.status === 404 ? false : null), () => null);
  return { attestor, live, code, built };
}

export async function stats() {
  const around = surroundings();
  const [events, c] = await Promise.all([contractEvents(), readClient()]);
  const signaled = new Map(events.filter((e) => e.kind === "intent_signaled").map((e) => [e.id, Date.parse(e.at)]));
  const done = events.filter((e) => e.kind === "intent_fulfilled");
  const how = (e: (typeof done)[number]) => {
    const p = Buffer.from(e.v.payment_id as Uint8Array).toString("utf8");
    return p === "seller" ? "seller" : p === "panel" ? "panel" : p === "optimistic" ? "optimistic" : "proof";
  };
  const minutes = done.flatMap((e) => (signaled.has(e.id) ? [(Date.parse(e.at) - signaled.get(e.id)!) / 60_000] : []));

  // live escrow: what every offer and juror accounts for, against what the contract holds
  const count = Number((await c.offer_count()).result);
  const offers = await Promise.all(Array.from({ length: count }, (_, id) => c.offer({ offer_id: BigInt(id) }).then((r) => r.result)));
  const pool: string[] = (await c.pool()).result;
  const stakes = await Promise.all(pool.map((a) => c.juror({ who: a }).then((r) => n(r.result?.stake ?? 0))));
  const sac = await contract.Client.from({ contractId: new Asset("USDC", USDC_ISSUER).contractId(PASSPHRASE), rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const held = n((await (sac as any).balance({ id: CONTRACT_ID })).result);
  const sum = (f: (o: (typeof offers)[number]) => unknown) => offers.reduce((a, o) => a + n(f(o)), 0);
  // the insurance pool (20% of every fee) stays in the contract too
  const insurance = n((await c.insurance()).result);
  // appeal bonds are held until the appeal round ends
  const open = await openIntents(() => true);
  const disputed = open.filter((i) => i.disputed);
  // a buyer's deposit is held while the order is open
  const deposits = await Promise.all(open.map((i) => c.deposit({ intent_id: BigInt(i.intentId) }).then((r) => n(r.result?.amount ?? 0))));
  const rulings = await Promise.all(disputed.map((i) => c.ruling({ intent_id: BigInt(i.intentId) }).then((r) => n(r.result?.appeal_bond ?? 0))));
  const escrow = { available: sum((o) => o.available), locked: sum((o) => o.locked), bonds: sum((o) => o.bond), stakes: stakes.reduce((a, b) => a + b, 0), insurance, appeals: rulings.reduce((a, b) => a + b, 0), deposits: deposits.reduce((a, b) => a + b, 0) };
  const owed = escrow.available + escrow.locked + escrow.bonds + escrow.stakes + escrow.insurance + escrow.appeals + escrow.deposits;

  const t = (await c.totals()).result;
  const { attestor, live, code, built } = await around;
  return {
    attestor,
    code: { sha256: code, attested: code ? built : null },
    liveChecks: live ? { ok: live.conclusion === "success", at: live.updated_at, url: live.html_url } : null,
    allTime: { orders: Number(t.orders), settled: Number(t.settled), volume: n(t.volume), disputes: Number(t.disputes) },
    week: {
      orders: signaled.size,
      settled: done.length,
      volume: done.reduce((a, e) => a + n(e.v.amount), 0),
      byProof: done.filter((e) => how(e) === "proof").length,
      bySeller: done.filter((e) => how(e) === "seller").length,
      byPanel: done.filter((e) => how(e) === "panel").length,
      byClaim: done.filter((e) => how(e) === "optimistic").length,
      medianMinutes: median(minutes),
      cancelled: events.filter((e) => e.kind === "intent_cancelled").length,
      disputes: events.filter((e) => e.kind === "intent_disputed").length,
      slashed: events.filter((e) => e.kind === "bond_slashed").reduce((a, e) => a + n(e.v.amount), 0),
      remittances: events.filter((e) => e.kind === "offer_created" && done.some((d) => d.tx === e.tx)).length,
    },
    // SEP-24 withdrawals: cash-out offers whose sealed payee box carries a withdrawal id
    withdrawals: (() => {
      const w = offers.filter((o) => openBox(o.payee_box)?.ref?.endsWith("-w"));
      return { count: w.length, sold: w.reduce((a, o) => a + n(o.sold), 0) };
    })(),
    live: { offers: offers.filter((o) => !o.closed && o.available > 0n).length, sellers: new Set(offers.filter((o) => !o.closed).map((o) => o.seller)).size, jurors: pool.length },
    reserves: { ...escrow, owed, held, ok: Math.abs(held - owed) < 1e-7 },
  };
}
