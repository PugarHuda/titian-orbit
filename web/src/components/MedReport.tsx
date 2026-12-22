"use client";
// Seller side of lib/med.ts: report a bank transfer that was reversed after the USDC was released.
import { useState } from "react";
import { EXPERT } from "@/lib/config";
import { connectWallet, signIn, signWith } from "@/lib/wallet";
import { signEntries } from "./CctpRoute";

export function MedReport() {
  const [id, setId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);

  async function session() {
    const a = await connectWallet();
    const jwt = await signIn(a, async (xdr) => (await signWith(a, xdr)).signedTxXdr);
    const post = async (body: object) => {
      const r = await fetch("/api/med", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` }, body: JSON.stringify({ intentId: Number(id), ...body }) }).then((x) => x.json());
      if (r.error) throw new Error(r.error);
      return r;
    };
    return { a, post };
  }
  async function act(f: () => Promise<{ text: string; hash?: string }>) {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, ...(await f()) }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  }
  const prove = () => act(async () => {
    const r = await (await session()).post({ action: "prove" });
    return { text: `The contract checked the reversal of order #${r.intentId}. Its buyer cannot order anywhere on this escrow until ${r.amount} USDC is repaid to you.`, hash: r.hash };
  });
  const repay = () => act(async () => {
    const { a, post } = await session();
    const p = await post({ action: "repay", step: "prepare" });
    const r = await post({ action: "repay", step: "send", repay: await signEntries(p.repay, p.validUntil, a) });
    return { text: `Order #${id} is repaid: its buyer can order again.`, hash: r.repay };
  });
  const send = () => act(async () => {
    const r = await (await session()).post({ note });
    return { text: `Reported. Order #${r.intentId}'s buyer cannot reserve through this anchor for 30 days; the report is public at /api/med?buyer=${r.buyer}.` };
  });

  return (
    <section className="panel mt" style={{ maxWidth: 640 }}>
      <h2>Your transfer was reversed after the release?</h2>
      <p className="note">
        Prove it to the contract, for up to 90 days after the release: it reads the bank&apos;s signed record that this very
        payment was reversed, blocks the buyer from ordering until they repay you, and pays you from the insurance pool,
        up to what your own sales put into it. On a rail with no reversal record yet (all but the demo bank), file a public
        report within 72 hours instead, like Brazil&apos;s Pix MED: the buyer cannot reserve through this anchor for 30 days.
      </p>
      <div className="field">
        <label htmlFor="med-id">Order number</label>
        <input id="med-id" inputMode="numeric" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ""))} />
      </div>
      <div className="field">
        <label htmlFor="med-note">What happened (public)</label>
        <input id="med-note" value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} placeholder="Bank reversed the transfer on …" />
      </div>
      <div className="actions mt" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn light" disabled={busy || !id} onClick={prove}>{busy ? "Working…" : "Prove the reversal on-chain (demo bank)"}</button>
        <button type="button" className="btn ghost" disabled={busy || !id} onClick={send}>File a 30-day report</button>
      </div>
      <p className="note mt">Were you the buyer? <button type="button" className="linkish" disabled={busy || !id} onClick={repay}>Repay this order&apos;s seller</button> from your wallet and you can order again.</p>
      {msg && <p className={msg.ok ? "okmsg" : "err"} role={msg.ok ? "status" : "alert"}>{msg.text} {msg.hash && <a href={`${EXPERT}/tx/${msg.hash}`} target="_blank" rel="noreferrer">See the transaction</a>}</p>}
    </section>
  );
}
