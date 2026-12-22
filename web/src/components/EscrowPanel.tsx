"use client";
// Large orders: the seller locks USDC in a Trustless Work escrow; a bank-transfer proof checked
// by the Titian contract is what lets the anchor release it.
import { useState } from "react";
import { useT } from "./Lang";
import { EXPERT } from "@/lib/config";

const VIEWER = "https://viewer.trustlesswork.com";

type Opened = { tranches?: number; escrow: string; seller: string; fiatDue: string; currency: string; payee: string; txs: Record<string, string> };
type Released = { proveTx?: string; statusTx: string; approveTx: string; releaseTx: string };

export function EscrowPanel({ token }: { token: string }) {
  const t = useT();
  const [usdc, setUsdc] = useState(5);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [opened, setOpened] = useState<Opened | null>(null);
  const [done, setDone] = useState<Released[]>([]);
  const [split, setSplit] = useState(false);
  const parts = opened?.tranches ?? 1;

  async function post(body: object) {
    const r = await fetch("/api/escrow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, ...body }), signal: AbortSignal.timeout(150_000) })
      .catch((e: Error) => { throw new Error(e.name === "TimeoutError" ? "Trustless Work did not answer in time: try again in a minute" : e.message); });
    const j = await r.json().catch(() => ({ error: "no response" }));
    if (!r.ok) throw new Error(j.error ?? "failed");
    return j;
  }
  async function step(name: string, f: () => Promise<void>) {
    setBusy(name);
    setErr("");
    try { await f(); } catch (e) { setErr((e as Error).message); }
    setBusy("");
  }
  const tx = (h?: string, label = "tx") => h && <a href={`${EXPERT}/tx/${h}`} target="_blank" rel="noreferrer">{label}</a>;

  return (
    <details className="tamper escrow">
      <summary>{t("Or have the seller lock it in a Trustless Work escrow (testnet: up to 10 USDC)")}</summary>
      <p className="note">
        For orders above an offer&apos;s limit, the seller funds a Trustless Work escrow with you as receiver. Titian&apos;s
        anchor is its approver and release signer, and it can approve only after the Titian contract has checked your bank
        transfer on-chain. Disputes go to the Titian arbiter. Testnet: up to 10 USDC, demo bank.
      </p>
      {!opened && (
        <div className="row">
          <input type="number" min={split ? 2 : 1} max={10} value={usdc} onChange={(e) => setUsdc(Number(e.target.value))} aria-label="USDC in escrow" />
          <button type="button" className="btn ghost plain" disabled={!!busy} onClick={() => step("open", async () => setOpened(await post({ action: "open", usdc, tranches: split })))}>
            {busy === "open" ? "Seller is deploying and funding…" : `Open a ${usdc} USDC escrow`}
          </button>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />Pay in two tranches, each released on its own proof</label>
        </div>
      )}
      {opened && (
        <ol className="escrow-log">
          <li>
            Escrow <a href={`${VIEWER}/${opened.escrow}`} target="_blank" rel="noreferrer">{opened.escrow.slice(0, 6)}…{opened.escrow.slice(-4)}</a> funded by
            the seller ({tx(opened.txs.deployTx, "deploy")}, {tx(opened.txs.fundTx, "fund")}); terms registered on Titian ({tx(opened.txs.registerTx, "tx")}{opened.txs.registerTx2 && <>, {tx(opened.txs.registerTx2, "tx")}</>}).
          </li>
          <li>Send <b>{opened.fiatDue} {opened.currency}</b> to <code>{opened.payee}</code>{parts > 1 ? " for the first half, then the same again for the second. Stop after one, and the seller's other half stays locked, not lost." : <> (<a href={`/escrow/${opened.escrow}?seller=${opened.seller}`} target="_blank" rel="noreferrer">escrow page</a>).</>}</li>
          {done.map((d, k) => (
            <li key={k}>
              Titian checked {parts > 1 ? `transfer ${k + 1} of ${parts}` : "the transfer"} ({tx(d.proveTx, "proof")}), then the anchor marked, approved and released {parts > 1 ? "that tranche" : "the escrow"}
              {" "}({tx(d.statusTx, "milestone")}, {tx(d.approveTx, "approve")}, {tx(d.releaseTx, "release")}).
            </li>
          ))}
          {done.length < parts && (
            <li>
              <button type="button" className="btn light plain" disabled={!!busy} onClick={() => step("prove", async () => { const r = await post({ action: "prove", escrow: opened.escrow, ...(parts > 1 ? { index: done.length } : {}) }); setDone((d) => [...d, r]); })}>
                {busy === "prove" ? "Proving on Titian, then releasing…" : parts > 1 ? `I sent transfer ${done.length + 1} of ${parts}: prove it and release` : "I sent it: prove it and release"}
              </button>
            </li>
          )}
        </ol>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </details>
  );
}
