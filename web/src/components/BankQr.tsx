"use client";
// Bank -> QR: buy USDC with a bank transfer and have it pay a local QR code (PIX, VietQR, QRIS, …).
// The quote and the payout are the cash-out's own (/api/cashout); only the way the USDC gets there differs:
// the buyer signs set_payout, and the escrow pays the anchor's payout account under the order's muxed id.
import { useEffect, useState } from "react";
import { EXPERT } from "@/lib/config";
import { signEntries } from "./CctpRoute";
import type { Ask } from "@/lib/payQr";
import { useT } from "./Lang";

export type QrQuote = { memo: string; usdc: string; fiat: number; fiatCurrency: string; beneficiary?: { merchantName?: string; beneficiaryName?: string; name?: string } };
type Paid = { status: string; payment?: string; fiat?: number; fiatCurrency?: string; reason?: string; refund?: string; pending?: boolean };

export const QR_COUNTRIES = [["BR", "Brazil · PIX", "BRL"], ["VN", "Vietnam · VietQR", "VND"], ["ID", "Indonesia · QRIS", "IDR"], ["PH", "Philippines · QR Ph", "PHP"], ["TH", "Thailand · PromptPay", "THB"]] as const;

async function call<T>(session: string, body: unknown): Promise<T> {
  const j = await fetch("/api/cashout", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify(body) }).then((r) => r.json());
  if (j.error) throw new Error(j.error);
  return j;
}

/** Points a reserved order at the quoted QR. Until this lands, the order pays the buyer's own wallet. */
export async function routeToQr(o: { session: string; account: string; testSecret?: string; intentId: number; memo: string }) {
  const at = { action: "route", memo: o.memo, intentId: o.intentId };
  const p = await call<{ payout: string[]; validUntil: number }>(o.session, { ...at, step: "prepare" });
  await call(o.session, { ...at, step: "send", payout: await signEntries(p.payout, p.validUntil, o.account, o.testSecret) });
}

export function QrFields({ session, quote, onQuote, ask }: { ask?: Ask | null; session: string; quote: QrQuote | null; onQuote: (q: QrQuote | null) => void }) {
  const t = useT();
  const [country, setCountry] = useState(ask?.country ?? "BR");
  const [qr, setQr] = useState(ask?.qr ?? "");
  const [amount, setAmount] = useState(ask?.amount ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const cur = QR_COUNTRIES.find((c) => c[0] === country)![2];
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); onQuote(null); };

  async function price() {
    setBusy(true); setErr("");
    try {
      onQuote(await call<QrQuote>(session, { action: "quote", country, ...(qr.trim() ? { qr: qr.trim() } : {}), ...(amount ? { amount: Number(amount) } : {}) }));
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  const who = quote?.beneficiary;
  return (
    <div className="remit">
      <p className="sub">{t("You pay the seller from your bank. The USDC goes from the escrow to Titian's payout account, which pays the QR code. If the QR cannot be paid, the USDC goes to your wallet.")}</p>
      <div className="field">
        <label htmlFor="qr-country">{t("Country")}</label>
        <select id="qr-country" value={country} onChange={(e) => edit(setCountry)(e.target.value)}>
          {QR_COUNTRIES.map(([c, label]) => <option key={c} value={c}>{label}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="qr-text">{t("QR code text (empty: a sample code)")}</label>
        <textarea id="qr-text" rows={2} value={qr} onChange={(e) => edit(setQr)(e.target.value)} placeholder="000201…" />
      </div>
      <div className="field">
        <label htmlFor="qr-amt">{t("Amount in {c} (empty: the sample amount)", { c: cur })}</label>
        <input id="qr-amt" inputMode="decimal" value={amount} onChange={(e) => edit(setAmount)(e.target.value.replace(/[^0-9.]/g, ""))} />
      </div>
      {quote ? (
        <p className="compare" role="status">{t("{n} {c} to {w} takes {u} USDC", { n: quote.fiat, c: quote.fiatCurrency, w: who?.merchantName ?? who?.beneficiaryName ?? who?.name ?? "the QR's owner", u: quote.usdc })}</p>
      ) : (
        <button type="button" className="btn ghost wide" disabled={busy || !session} onClick={price}>{busy ? t("Pricing the QR…") : session ? t("Price this QR") : t("Sign in below to price it")}</button>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}

/** After settlement: the anchor finds the released USDC on the ledger and pays the QR. */
export function QrPayout({ session, memo }: { session: string; memo: string }) {
  const t = useT();
  const [r, setR] = useState<Paid | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let stop = false;
    (async () => {
      for (let n = 0; n < 40 && !stop; n++) {
        const j = await call<Paid>(session, { action: "settle", memo }).catch((e: Error) => { if (!stop) setErr(e.message); return null; });
        if (stop) return;
        if (j && !j.pending) { setErr(""); setR(j); return; }
        await new Promise((x) => setTimeout(x, 4000));
      }
    })();
    return () => { stop = true; };
  }, [session, memo]);
  if (!r) return <p className="sub" role="status">{err || t("The anchor is paying the QR through Gaian…")}</p>;
  if (r.status === "refunded") return <p className="sub" role="status">{t("The QR could not be paid, so the USDC went back to your wallet.")} {r.reason} {r.refund && <a href={`${EXPERT}/tx/${r.refund}`} target="_blank" rel="noreferrer" className="dot">{t("See it on Stellar Expert")}</a>}</p>;
  return (
    <p className="okmsg" role="status">
      {r.status === "paid" ? t("The QR is paid: {n} {c}.", { n: r.fiat ?? "", c: r.fiatCurrency ?? "" }) : t("The QR payment is on its way: {n} {c}.", { n: r.fiat ?? "", c: r.fiatCurrency ?? "" })}{" "}
      {r.payment && <a href={`${EXPERT}/tx/${r.payment}`} target="_blank" rel="noreferrer" className="dot">{t("See it on Stellar Expert")}</a>}
    </p>
  );
}
