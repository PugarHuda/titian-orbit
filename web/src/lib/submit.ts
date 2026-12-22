// Horizon answers 504 when a transaction did not reach a ledger in time, which says nothing about whether it
// will. The same signed transaction can only ever land once, so it is looked up by hash and sent again.
import type { Horizon, Transaction, FeeBumpTransaction } from "@stellar/stellar-sdk";

type Sent = { hash: string };
/** Horizon never said what became of the transaction: it may still land, so nothing may be paid in its place yet. */
export class Unsure extends Error {}

/** What became of a sent transaction whose time bound is `until` (seconds, 0 for none). "dead" is certain: it failed,
 *  or it is in no ledger well after its bound. A Horizon that does not answer throws, and is never read as "dead". */
export async function fate(h: Pick<Horizon.Server, "transactions">, hash: string, until: number, now = Date.now() / 1000): Promise<"landed" | "dead" | "waiting"> {
  const t = await h.transactions().transaction(hash).call().catch((e) => {
    if ((e as { response?: { status?: number } }).response?.status === 404) return null;
    throw e;
  });
  if (t) return t.successful ? "landed" : "dead";
  return until > 0 && now > until + 30 ? "dead" : "waiting";
}

type Server = Pick<Horizon.Server, "submitTransaction" | "transactions">;
export async function submitTx(h: Server, tx: Transaction | FeeBumpTransaction, wait = 3000): Promise<Sent> {
  const hash = Buffer.from(tx.hash()).toString("hex");
  let doubt = false; // an earlier send may have landed
  for (let tries = 0; ; tries++) {
    try {
      return await h.submitTransaction(tx);
    } catch (e) {
      const status = (e as { response?: { status?: number } }).response?.status;
      const unsure = status ? status >= 500 : /\b50[234]\b|timeout|network|fetch/i.test(String((e as Error).message));
      if (!doubt && !unsure) throw e; // refused outright: sending it again changes nothing
      doubt = true;
      // a refusal now can mean the first send landed and Horizon has not shown it yet: look for a few ledgers
      for (let looks = unsure ? 1 : 5; looks > 0; looks--) {
        const landed = await h.transactions().transaction(hash).call().catch(() => null);
        if (landed?.successful) return { hash };
        if (landed) throw e;
        if (looks > 1) await new Promise((r) => setTimeout(r, wait));
      }
      if (!unsure) throw e;
      if (tries >= 4) throw new Unsure(`Horizon did not say whether transaction ${hash} landed`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
