"use client";
// The challenge: reserve the bounty offer with a throwaway wallet, then send the contract any claim you like.
// The relay (/api/reclaim/callback) passes it to `fulfill`, and what comes back is the contract's own answer.
import { useEffect, useState } from "react";
import { BOUNTY, CONTRACT_ID, EXPERT } from "@/lib/config";
import { readClient } from "@/lib/ramp";
import { testWallet } from "@/lib/testwallet";
import { useT } from "./Lang";
import { parse } from "./Verify";

type State = { left: number; won: number };
type Order = { intentId: number; fiatDue: string; currency: string; payee: string; amount: string; expires: number };

/** Order #38's real PayPal claim, rewritten to say this order was paid: right in every field, wrong in its signature. */
async function starter(o: Order) {
  const { claim, signatures } = parse(await (await fetch("/proofs/paypal.json")).text());
  const ctx = JSON.parse(claim.context), now = new Date().toISOString();
  Object.assign(ctx, { contextMessage: String(o.intentId) });
  Object.assign(ctx.extractedParameters, { amount: o.fiatDue, currency: o.currency, payee: o.payee, paidAt: now, paymentId: "0FAKE000000000000" });
  return JSON.stringify({ claim: { ...claim, context: JSON.stringify(ctx), timestampS: Math.floor(Date.parse(now) / 1000) }, signatures }, null, 1);
}

export function Bounty() {
  const t = useT();
  const [s, setS] = useState<State | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [answers, setAnswers] = useState<string[]>([]);
  const [won, setWon] = useState("");

  useEffect(() => {
    readClient().then(async (c) => {
      const o = (await c.offer({ offer_id: BigInt(BOUNTY.offer) })).result;
      setS({ left: Number(o.available + o.locked) / 1e7, won: Number(o.sold) / 1e7 });
    }).catch(() => setErr("Could not read the offer from the contract"));
  }, [won]);

  async function take() {
    setBusy("take"); setErr("");
    try {
      const w = await testWallet();
      const r = await fetch("/api/reserve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: w.session, offerId: BOUNTY.offer, amount: String(BOUNTY.prize) }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      setOrder(j);
      setRaw(await starter(j));
    } catch (e) { setErr((e as Error).message); }
    setBusy("");
  }

  async function send() {
    setBusy("send"); setErr("");
    try {
      const { claim, signatures } = parse(raw);
      const r = await fetch("/api/reclaim/callback", { method: "POST", body: JSON.stringify({ claimData: claim, signatures }) });
      const j = await r.json();
      if (r.ok && j.settled?.[0]) setWon(j.settled[0]);
      else setAnswers((a) => [j.error ?? "no answer", ...a]);
    } catch (e) { setErr((e as Error).message); }
    setBusy("");
  }

  return (
    <div className="two">
      <section className="panel">
        <h2>{t("Take a shot")}</h2>
        <p className="sub" role="status">
          {s ? t("{n} USDC in the pot, {w} USDC won so far", { n: s.left, w: s.won }) : t("Reading the offer from the contract…")}
          {" · "}<a href={`${EXPERT}/contract/${CONTRACT_ID}`} target="_blank" rel="noreferrer">{t("offer #{n} on the contract", { n: BOUNTY.offer })}</a>
        </p>
        {!order && <button type="button" className="btn light wide mt" disabled={!!busy} onClick={take}>{busy ? t("Making a wallet and locking {n} USDC for you…", { n: BOUNTY.prize }) : t("Lock {n} USDC for me", { n: BOUNTY.prize })}</button>}
        {order && (
          <>
            <p className="note">{t("Order #{id} holds {n} USDC for you for at least ten minutes. The claim below says you paid {f}. It is false. Edit it any way you like.", { id: order.intentId, n: Number(order.amount) / 1e7, f: `${order.fiatDue} ${order.currency}` })}</p>
            <label htmlFor="bounty-claim">{t("Reclaim claim (JSON)")}</label>
            <textarea id="bounty-claim" rows={14} spellCheck={false} style={{ display: "block", width: "100%", boxSizing: "border-box", font: "12px/1.4 ui-monospace, Consolas, monospace" }} value={raw} onChange={(e) => setRaw(e.target.value)} />
            <button type="button" className="btn light wide mt" disabled={!!busy || !!won} onClick={send}>{busy ? t("Asking the contract…") : t("Send it to the contract")}</button>
          </>
        )}
        {won && <p className="okmsg" role="status">{t("The contract paid out. You broke it: please tell us how.")} <a href={`${EXPERT}/tx/${won}`} target="_blank" rel="noreferrer">{t("See it on Stellar Expert")}</a></p>}
        {answers.length > 0 && <ul className="checks mt" role="status">{answers.map((a, k) => <li key={answers.length - k} className="no">{a}</li>)}</ul>}
        {err && <p className="err" role="alert">{err}</p>}
      </section>
      <section className="panel light">
        <h2>{t("What you are up against")}</h2>
        <table className="kv" style={{ fontSize: "0.85rem", wordBreak: "break-all", borderSpacing: "10px 2px", borderCollapse: "separate" }}>
          <tbody>
            <tr><td>{t("Payee")}</td><td><code>{BOUNTY.payee}</code></td></tr>
            <tr><td>{t("Attestor")}</td><td><code>0x244897572368eadf65bfbc5aec98d8e5443a9072</code></td></tr>
            <tr><td>{t("Code")}</td><td><a href="https://github.com/PugarHuda/titian-orbit/blob/main/contracts/ramp/src/proof.rs" target="_blank" rel="noreferrer">proof.rs</a></td></tr>
          </tbody>
        </table>
        <ul className="checks">
          <li>{t("Reclaim's public attestor signs for this rail. Titian does not hold its key, so we could not take this prize either.")}</li>
          <li>{t("You need not use this page: the contract's fulfill call is open to anyone, from any account.")}</li>
          <li>{t("Our own demo bank is not part of the challenge: its attestor is a test key we hold.")}</li>
          <li>{t("Testnet USDC has no cash value. When the pot is empty, the oldest order past ten minutes makes room for the next try.")}</li>
        </ul>
      </section>
    </div>
  );
}
