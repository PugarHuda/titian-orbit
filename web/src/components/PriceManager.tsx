"use client";
// Contract v1.8: a seller lets another account keep an offer's price current, never under the seller's floor, and
// that account sets it here. The manager cannot touch the USDC, the payee or the pause.
import { StrKey } from "@stellar/stellar-sdk";
import { type FormEvent, useState } from "react";
import { DUTCH_ID, EXPERT } from "@/lib/config";
import { walletClient } from "@/lib/ramp";

type Sign = (xdr: string, address: string) => Promise<{ signedTxXdr: string; signerAddress: string }>;
const pct = (bps: number) => `${bps >= 0 ? "+" : ""}${bps / 100}%`;

export function PriceManager({ addr, offers, sign, onDone }: { addr: string; offers: number[]; sign: Sign; onDone: () => void }) {
  const [busy, setBusy] = useState(false), [said, setSaid] = useState<{ text: string; hash?: string; bad?: boolean } | null>(null);
  const submit = (work: (c: Awaited<ReturnType<typeof walletClient>>, f: FormData, how: string) => Promise<{ text: string; hash?: string }>) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), how = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? "";
    setBusy(true); setSaid(null);
    try { setSaid(await work(await walletClient(addr, (x) => sign(x, addr)), f, how)); onDone(); } catch (x) {
      const m = String((x as Error)?.message ?? x);
      setSaid({ bad: true, text: /#3\)/.test(m) ? "That price is under the seller's floor, or more than 3% from the oracle rate." : /#201\)/.test(m) ? "The price has to fall: the end must be lower than the start." : /#1\)/.test(m) ? "That offer has no price manager." : m.slice(0, 200) });
    }
    setBusy(false);
  };

  const appoint = submit(async (c, f, how) => {
    const id = Number(f.get("offer")), offer_id = BigInt(id);
    if (how === "check") {
      const m = (await c.manager({ offer_id })).result as { who: string; min_premium_bps: number } | undefined;
      return { text: m ? `${m.who} prices offer #${id}, never under ${pct(m.min_premium_bps)}.` : `Nobody but you prices offer #${id}.` };
    }
    const who = String(f.get("who")).trim();
    if (how === "set" && !StrKey.isValidEd25519PublicKey(who) && !StrKey.isValidContract(who)) throw new Error("Enter the manager's Stellar address (G… or C…).");
    const sent = await (await c.set_manager({ offer_id, manager: how === "set" ? { who, min_premium_bps: Math.round(Number(f.get("floor")) * 100) } : undefined })).signAndSend();
    return { text: how === "set" ? `They can now price offer #${id}. You can take it back at any time.` : `Only you price offer #${id} again.`, hash: sent.sendTransactionResponse?.hash };
  });
  // two signatures: the escrow lets the contract set the price, down to where the fall ends; then the fall starts
  const fall = submit(async (c, f) => {
    const id = Number(f.get("offer")), offer_id = BigInt(id), bps = (k: string) => Math.round(Number(f.get(k)) * 100), from_bps = bps("from"), to_bps = bps("to");
    if (from_bps <= to_bps) throw new Error("The price has to fall: the end must be lower than the start.");
    await (await c.set_manager({ offer_id, manager: { who: DUTCH_ID, min_premium_bps: to_bps } })).signAndSend();
    const dutch = await walletClient(addr, (x) => sign(x, addr), DUTCH_ID);
    const sent = await (await dutch.start({ offer_id, from_bps, to_bps, secs: BigInt(Math.round(Number(f.get("hours")) * 3600)) })).signAndSend();
    return { text: `Offer #${id} now starts at ${pct(from_bps)} and falls to ${pct(to_bps)} until somebody buys. "Remove manager" stops it.`, hash: sent.sendTransactionResponse?.hash };
  });
  const price = submit(async (c, f) => {
    const id = Number(f.get("offer")), premium_bps = Math.round(Number(f.get("premium")) * 100);
    const sent = await (await c.manage_premium({ offer_id: BigInt(id), premium_bps })).signAndSend();
    return { text: `Offer #${id} now sells at the oracle rate ${pct(premium_bps)}.`, hash: sent.sendTransactionResponse?.hash };
  });

  return (
    <details className="mt">
      <summary>Price managers</summary>
      {offers.length > 0 && (
        <form onSubmit={appoint}>
          <p className="hint">Let someone else keep a floating price current. They cannot go under your floor or touch your USDC.</p>
          <label htmlFor="pm-offer">Your offer</label>
          <select id="pm-offer" name="offer">{offers.map((o) => <option key={o} value={o}>#{o}</option>)}</select>
          <label htmlFor="pm-who">Manager&apos;s address</label>
          <input id="pm-who" name="who" placeholder="G… or C…" autoComplete="off" spellCheck={false} />
          <label htmlFor="pm-floor">Your floor, % from the oracle rate</label>
          <input id="pm-floor" name="floor" type="number" step="0.01" min="-3" max="3" defaultValue="0" required />
          <div className="actions">
            <button className="btn light" value="set" disabled={busy}>Let them price it</button>
            <button className="btn ghost" value="remove" disabled={busy}>Remove manager</button>
            <button className="btn ghost" value="check" disabled={busy}>Who prices it?</button>
          </div>
        </form>
      )}
      {offers.length > 0 && (
        <form onSubmit={fall}>
          <p className="hint">Or let the price fall by itself until somebody buys. A contract does it, and it cannot go under where you end. Your wallet asks twice.</p>
          <label htmlFor="pf-offer">Offer to let fall</label>
          <select id="pf-offer" name="offer">{offers.map((o) => <option key={o} value={o}>#{o}</option>)}</select>
          <label htmlFor="pf-from">Start, % from the oracle rate</label>
          <input id="pf-from" name="from" type="number" step="0.01" min="-3" max="3" defaultValue="2" required />
          <label htmlFor="pf-to">End, % from the oracle rate</label>
          <input id="pf-to" name="to" type="number" step="0.01" min="-3" max="3" defaultValue="0" required />
          <label htmlFor="pf-hours">Over how many hours</label>
          <input id="pf-hours" name="hours" type="number" step="0.5" min="0.5" max="720" defaultValue="24" required />
          <div className="actions"><button className="btn light" disabled={busy}>Let the price fall</button></div>
        </form>
      )}
      <form onSubmit={price}>
        <p className="hint">Did a seller make you their price manager? Set the price of their offer here.</p>
        <label htmlFor="pm-id">Offer number</label>
        <input id="pm-id" name="offer" type="number" min="0" step="1" required />
        <label htmlFor="pm-premium">Price, % from the oracle rate</label>
        <input id="pm-premium" name="premium" type="number" step="0.01" min="-3" max="3" required />
        <div className="actions"><button className="btn light" disabled={busy}>Set the price</button></div>
      </form>
      <p className="note" role="status">
        {busy ? "Waiting for your wallet…" : said?.text} {said?.hash && <a href={`${EXPERT}/tx/${said.hash}`} target="_blank" rel="noreferrer">See the transaction</a>}
      </p>
    </details>
  );
}
