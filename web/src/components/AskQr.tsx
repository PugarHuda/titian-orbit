"use client";
// "Pay my QR": turns a local QR code into a link. Whoever opens it pays from their own bank on /buy, and the
// escrow's USDC pays the code. The request lives in the link's #fragment, which browsers never send to a server.
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { askLink, readQr } from "@/lib/payQr";
import { scanCamera, scanImage } from "@/lib/scanQr";
import { QR_COUNTRIES } from "./BankQr";
import { useT } from "./Lang";

export function AskQr() {
  const t = useT();
  const [country, setCountry] = useState("BR");
  const [qr, setQr] = useState("");
  const [amount, setAmount] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [link, setLink] = useState<{ url: string; img: string } | null>(null);
  const read = qr.trim() ? readQr(qr) : null;
  const cur = QR_COUNTRIES.find((c) => c[0] === country)![2];

  function take(text: string) {
    setQr(text); setErr(""); setLink(null);
    const c = readQr(text)?.country;
    if (QR_COUNTRIES.some((x) => x[0] === c)) setCountry(c!);
  }
  const scan = async (f: () => Promise<string>) => { setErr(""); try { take(await f()); } catch (e) { setErr(t((e as Error).message)); } setMsg(""); };

  const ask = { country, qr: qr.trim(), amount };
  async function make() {
    setErr(""); setCopied(false);
    const url = askLink(location.origin, ask);
    setLink({ url, img: await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: "L" }).catch(() => "") });
  }
  const [canShare, setCanShare] = useState(false);
  useEffect(() => { Promise.resolve().then(() => setCanShare(!!navigator.share)); }, []);

  return (
    <div className="two">
      <section className="panel">
        <h2>{t("Your QR code")}</h2>
        <div className="field">
          <label htmlFor="ask-country">{t("Country")}</label>
          <select id="ask-country" value={country} onChange={(e) => { setCountry(e.target.value); setLink(null); }}>
            {QR_COUNTRIES.map(([c, label]) => <option key={c} value={c}>{label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="ask-qr">{t("QR code text (empty: a sample code)")}</label>
          <textarea id="ask-qr" rows={3} value={qr} onChange={(e) => take(e.target.value)} placeholder="000201…" />
          <button type="button" className="btn ghost" onClick={() => scan(() => scanCamera(() => setMsg(t("Point the camera at the QR code…"))))}>{msg || t("Scan with the camera")}</button>
        </div>
        <div className="field">
          <label htmlFor="ask-img">{t("Or a picture of the code")}</label>
          <input id="ask-img" type="file" accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) scan(() => scanImage(f)); }} />
        </div>
        {read && <p className="okmsg" role="status">{t("This code pays {w}", { w: read.name || read.country })}{read.amount ? `, ${read.amount} ${cur}` : ""}</p>}
        {qr.trim() && !read && <p className="err" role="alert">{t("That is not a complete payment QR code: its checksum does not match. Copy the whole text.")}</p>}
        <div className="field">
          <label htmlFor="ask-amt">{read?.amount ? t("Amount in {c} (empty: the code's own)", { c: cur }) : t("Amount in {c} (empty: the sample amount)", { c: cur })}</label>
          <input id="ask-amt" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value.replace(/[^0-9.]/g, "")); setLink(null); }} />
        </div>
        <button type="button" className="btn light wide mt" disabled={(!!qr.trim() && !read) || (!!read && !read.amount && !Number(amount))} onClick={make}>{t("Make the link")}</button>
        {read && !read.amount && !Number(amount) && <p className="note">{t("This code has no amount of its own: enter one.")}</p>}
        {err && <p className="err" role="alert">{err}</p>}
      </section>
      <section className="panel light">
        <h2>{t("Send this link")}</h2>
        {!link && <p className="sub">{t("Whoever opens it pays from their own bank, in their own currency. The escrow releases the USDC, and Titian's anchor pays your QR code with it.")}</p>}
        {link && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- a generated data: URL */}
            {link.img && <img src={link.img} width={240} height={240} alt={t("QR code of the link")} />}
            <p style={{ wordBreak: "break-all" }}><a id="ask-link" href={link.url}>{link.url}</a></p>
            <div className="actions">
              <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(link.url).then(() => setCopied(true), () => setErr(t("Copy the link by hand: this browser refused")))}>{t(copied ? "Copied" : "Copy the link")}</button>
              {canShare && <button type="button" className="btn ghost" onClick={() => navigator.share({ title: "Titian", url: link.url }).catch(() => {})}>{t("Share")}</button>}
            </div>
          </>
        )}
        <p className="note">{t("Your code stays in the part of the link after #, which browsers do not send to any server until the payer asks for a price. Testnet: the QR payout is Gaian's sandbox.")}</p>
      </section>
    </div>
  );
}
