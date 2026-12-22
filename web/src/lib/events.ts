// The escrow contract's events from the last week (what the RPC retains), newest last.
// No database: every page that needs history reads it from here. Cached for a minute per
// server instance, since one full read takes ~11 RPC pages.
import { rpc, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { CONTRACT_ID, RPC_URL } from "./config.ts";

export type ChainEvent = { kind: string; id: number; tx: string; at: string; v: Record<string, unknown> };

/** `id` is the order or offer in the second topic; NaN for an event that names none (insurance_paid). */
export function decodeEvent(e: { topic: xdr.ScVal[]; value: xdr.ScVal; txHash: string; ledgerClosedAt: string }): ChainEvent {
  const v = scValToNative(e.value);
  return { kind: String(scValToNative(e.topic[0])), id: e.topic[1] ? Number(scValToNative(e.topic[1])) : NaN, tx: e.txHash, at: e.ledgerClosedAt, v: v && typeof v === "object" ? v : {} };
}

let cache: { at: number; events: Promise<ChainEvent[]> } | null = null;

export function contractEvents(): Promise<ChainEvent[]> {
  if (!cache || Date.now() - cache.at > 60_000) {
    const events = read();
    cache = { at: Date.now(), events };
    events.catch(() => (cache = null));
  }
  return cache.events;
}

async function read(): Promise<ChainEvent[]> {
  const server = new rpc.Server(RPC_URL);
  const latest = (await server.getLatestLedger()).sequence;
  const filters = [{ type: "contract" as const, contractIds: [CONTRACT_ID] }];
  const out: ChainEvent[] = [];
  let cursor: string | undefined;
  // each request scans a fixed window of ledgers (about 10,000), so keep following the
  // cursor, through empty pages too, until it reaches the latest ledger
  for (let page = 0; page < 30; page++) {
    const r = await server.getEvents(cursor ? { cursor, filters, limit: 200 } : { startLedger: Math.max(1, latest - 110_000), filters, limit: 200 });
    out.push(...r.events.map(decodeEvent));
    cursor = r.cursor;
    if (r.events.length < 200 && Number(BigInt(cursor.split("-")[0]) >> 32n) >= latest) break;
  }
  return out;
}
