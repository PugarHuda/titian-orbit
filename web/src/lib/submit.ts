// Horizon answers 504 when a transaction did not reach a ledger in time, which says nothing about whether it
// will. The same signed transaction can only ever land once, so it is looked up by hash and sent again.
import type { Horizon, Transaction, FeeBumpTransaction } from "@stellar/stellar-sdk";

type Sent = { hash: string };
type Server = Pick<Horizon.Server, "submitTransaction" | "transactions">;
export async function submitTx(h: Server, tx: Transaction | FeeBumpTransaction, wait = 3000): Promise<Sent> {
  const hash = Buffer.from(tx.hash()).toString("hex");
  for (let tries = 0; ; tries++) {
    try {
      return await h.submitTransaction(tx);
    } catch (e) {
      const status = (e as { response?: { status?: number } }).response?.status;
      const unsure = status ? status >= 500 : /\b50[234]\b|timeout|network|fetch/i.test(String((e as Error).message));
      if (tries === 0 && !unsure) throw e; // refused outright: sending it again changes nothing
      const landed = await h.transactions().transaction(hash).call().catch(() => null);
      if (landed?.successful) return { hash };
      if (landed || !unsure || tries >= 4) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
