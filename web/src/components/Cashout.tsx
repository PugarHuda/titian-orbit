"use client";
// Cash out to any QR code through the anchor. The page plays the wallet (a test account) or uses
// the connected one: quote -> send USDC with the memo to the anchor's Fystack MPC treasury ->
// settle, where the anchor pays the QR through Gaian and the treasury refills it under policy.
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { EXPERT, HORIZON_URL, PASSPHRASE, USDC_ISSUER, sep7Pay } from "@/lib/config";
import { passkeyKeypair } from "@/lib/passkey";
import { ReservesCheck } from "./ReservesCheck";
import { connectWallet, signIn, signWith } from "@/lib/wallet";
import { CctpIn } from "./CctpIn";
import { useT } from "./Lang";
import { submitTx } from "@/lib/submit";

type Quote = { to: string; memo: string; usdc: string; fiat: string; fiatCurrency: string; rate?: number; beneficiary?: Record<string, unknown> };
type Refill = { id?: string; status: string; auto_approved?: boolean; error?: string; last_event?: { event: string; hash?: string } };
type Done = { memo: string; status: string; via?: string; payment?: string; orderId?: string; usdc?: string; fiat?: string; fiatCurrency?: string; deposit: { status: string }; gaian?: { statusLabel: string }; refill?: Refill; refunded?: string; refund?: string; reason?: string };
type Treasury = { reserves: { payload: string; signer: string; signature: string }; address: string; custody: string; balances: { asset: string; balance: string; onHold: string }[]; policies: { name: string; status: string; rules?: string[] }[]; recent: { direction: string; amount: string; asset: string; status: string; hash: string; at: string }[]; gaianRates: Record<string, { fiat: string; rate: number }>; gaianKyc?: { markets?: Record<string, string> } };

const SAMPLE = { BR: "PIX sandbox code, 25 BRL", VN: "VietQR sandbox code, 50 000 VND", ID: "sample QRIS code, 25 000 IDR", PH: "sample QR Ph code, 500 PHP", TH: "sample PromptPay code, 300 THB" } as const;
const CURRENCY = { BR: "BRL", VN: "VND", ID: "IDR", PH: "PHP", TH: "THB" } as const;
type Country = keyof typeof SAMPLE;

export function Cashout() {
  const t = useT();
  const [country, setCountry] = useState<Country>("BR");
  const [qr, setQr] = useState("");
  const [amount, setAmount] = useState("");
  const [step, setStep] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [deposit, setDeposit] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [tr, setTr] = useState<Treasury | null>(null);
  const [withXlm, setWithXlm] = useState(false);
  const [phone, setPhone] = useState(false);
  const [sep7, setSep7] = useState<{ uri: string; img: string } | null>(null);
  // paid from another chain: the quote to burn for, and how to settle it afterwards
  const [chain, setChain] = useState(false);
  const [burn, setBurn] = useState<{ to: string; usdc: string; settle: () => void } | null>(null);
  const [history, setHistory] = useState<Done[]>([]);
  useEffect(() => { fetch("/api/treasury").then((r) => r.json()).then((j) => !j.error && setTr(j)).catch(() => {}); }, [done]);
  // the refill is the treasury's own step: follow it until Fystack's MPC signers have sent it
  useEffect(() => {
    if (!done?.refill?.id || ["SUCCESS", "FAILED", "CANCELLED"].includes(done.refill.status)) return;
    const t = setTimeout(() => fetch(`/api/cashout?memo=${done.memo}`).then((r) => r.json()).then((j) => !j.error && setDone(j)), 4000);
    return () => clearTimeout(t);
  }, [done]);

  async function scan() {
    setErr("");
    try {
      // native QR decoding (Chrome, Edge, Android); no library
      const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: ImageBitmapSource) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
      if (!Detector) throw new Error(t("This browser cannot read QR codes: paste the code text instead"));
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const v = document.createElement("video");
      v.srcObject = stream; v.muted = true; v.playsInline = true;
      await v.play();
      const d = new Detector({ formats: ["qr_code"] });
      setStep(t("Point the camera at the QR code…"));
      try {
        for (let n = 0; n < 150; n++) {
          const [hit] = await d.detect(v);
          if (hit?.rawValue) { setQr(hit.rawValue); return; }
          await new Promise((x) => setTimeout(x, 200));
        }
        throw new Error(t("No QR code seen in 30 seconds"));
      } finally {
        stream.getTracks().forEach((x) => x.stop());
        setStep("");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function run(mode: "test" | "wallet" | "passkey") {
    setErr(""); setMsg(""); setQuote(null); setDone(null); setDeposit(""); setSep7(null); setBurn(null);
    try {
      const h = new Horizon.Server(HORIZON_URL);
      const usdc = new Asset("USDC", USDC_ISSUER);
      let account: string, sign: (xdr: string) => Promise<string>;
      if (mode === "wallet") {
        account = await connectWallet();
        sign = async (xdr) => (await signWith(account, xdr)).signedTxXdr;
      } else {
        const kp = mode === "passkey" ? await passkeyKeypair() : Keypair.random();
        account = kp.publicKey();
        sign = async (xdr) => { const x = TransactionBuilder.fromXDR(xdr, PASSPHRASE); x.sign(kp); return x.toXDR(); };
      }
      // a new test or passkey account: Friendbot XLM, a USDC trustline and 20 USDC from the DEX
      if (mode !== "wallet" && !(await h.loadAccount(account).then(() => true, () => false))) {
        setStep(t("Funding a test wallet with 20 USDC…"));
        if (!(await fetch(`https://friendbot.stellar.org?addr=${account}`)).ok) throw new Error("Friendbot did not fund the account, try again");
        const setup = new TransactionBuilder(await h.loadAccount(account), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
          .addOperation(Operation.changeTrust({ asset: usdc }))
          .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: account, destAsset: usdc, destAmount: "20" }))
          .setTimeout(120).build();
        await submitTx(h, TransactionBuilder.fromXDR(await sign(setup.toXDR()), PASSPHRASE));
      }
      if (mode === "passkey") setMsg(`${t("Passkey wallet {a}: the same passkey always opens this account", { a: `${account.slice(0, 6)}…${account.slice(-4)}` })} ${t("The passkey is the only key: keep it in a synced passkey manager (iCloud Keychain, Google Password Manager), or the account is lost with the device.")}`);
      setStep(t("Signing in with SEP-10…"));
      const jwt = await signIn(account, sign);
      const call = async <T,>(body: unknown): Promise<T> => {
        const j = await fetch("/api/cashout", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) }).then((r) => r.json());
        if (j.error) throw new Error(j.error);
        return j;
      };
      setStep(t("Gaian is reading the QR code and pricing it…"));
      const q = await call<Quote>({ action: "quote", country, ...(qr.trim() ? { qr: qr.trim() } : {}), ...(amount ? { amount: Number(amount) } : {}), ...(chain ? { via: "cctp" } : {}) });
      setQuote(q);
      if (chain) {
        const settle = async () => {
          setBurn(null); setStep(t("The anchor is paying the QR through Gaian…"));
          try {
            for (let n = 0; n < 30; n++) {
              const r = await call<Done & { pending?: boolean }>({ action: "settle", memo: q.memo });
              if (!r.pending) { setDone(r); break; }
              await new Promise((x) => setTimeout(x, 3000));
            }
          } catch (e) { setErr((e as Error).message); }
          setStep("");
        };
        setBurn({ to: q.to, usdc: q.usdc, settle });
        return;
      }
      if (phone) {
        // SEP-7: any Stellar wallet on a phone scans this and pays; the anchor finds the memo on the ledger
        const uri = sep7Pay(q);
        setSep7({ uri, img: await QRCode.toDataURL(uri, { margin: 1, width: 240 }) });
        setStep(t("Waiting for the payment from your phone wallet…"));
        for (let n = 0; n < 60; n++) {
          await new Promise((r) => setTimeout(r, 4000));
          const r = await call<Done & { pending?: boolean }>({ action: "settle", memo: q.memo });
          if (!r.pending) { setSep7(null); setDone(r); return; }
        }
        throw new Error(t("No payment arrived within 4 minutes: quote again"));
      }
      setStep(t("Sending {n} USDC to the Fystack treasury…", { n: q.usdc }));
      // with XLM: a path payment, the DEX converts and the treasury still receives exactly q.usdc.
      // The DEX's best path right now sets the price; the user pays at most 2% more than it.
      let op;
      if (withXlm) {
        const best = (await h.strictReceivePaths([Asset.native()], usdc, q.usdc).call()).records
          .sort((x, y) => Number(x.source_amount) - Number(y.source_amount))[0];
        if (!best) throw new Error(t("The DEX has no XLM to USDC path right now"));
        // the DEX alone cannot bound itself (a thin book could be pushed): Reflector's XLM price
        // is the independent check. Pay at most 2% over the best path and 3% over the oracle.
        const ox = await fetch("/api/fair?c=XLM").then((r) => r.json()).catch(() => null);
        if (!ox?.usd) throw new Error(t("No fresh Reflector XLM price: try again in a minute"));
        const atOracle = Number(q.usdc) / ox.usd;
        if (Number(best.source_amount) > atOracle * 1.03) throw new Error(t("The DEX asks {x} XLM, over 3% above Reflector's price ({o} XLM): not paying", { x: best.source_amount, o: atOracle.toFixed(2) }));
        const max = Math.min(Number(best.source_amount) * 1.02, atOracle * 1.03).toFixed(7);
        setStep(t("Paying about {x} XLM (at most {m}) for {n} USDC…", { x: best.source_amount, m: max, n: q.usdc }));
        op = Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: max, destination: q.to, destAsset: usdc, destAmount: q.usdc,
          path: best.path.map((a) => (a.asset_type === "native" ? Asset.native() : new Asset(a.asset_code!, a.asset_issuer!))) });
      } else op = Operation.payment({ destination: q.to, asset: usdc, amount: q.usdc });
      const pay = new TransactionBuilder(await h.loadAccount(account), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(op)
        .addMemo(Memo.text(q.memo))
        .setTimeout(120).build();
      const sent = await submitTx(h, TransactionBuilder.fromXDR(await sign(pay.toXDR()), PASSPHRASE));
      setDeposit(sent.hash);
      setStep(t("The anchor is paying the QR through Gaian…"));
      setDone(await call<Done>({ action: "settle", memo: q.memo, hash: sent.hash }));
      fetch(`/api/cashout?account=${account}`, { headers: { authorization: `Bearer ${jwt}` } }).then((r) => r.json()).then((j) => j.cashouts && setHistory(j.cashouts)).catch(() => {});
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setStep("");
    }
  }

  const who = quote?.beneficiary as { merchantName?: string; beneficiaryName?: string; name?: string; isValid?: boolean } | undefined;
  return (
    <div className="two">
      <div className="panel">
        <h2>{t("Pay a QR code with USDC")}</h2>
        <div className="field">
          <label htmlFor="co-country">{t("Country")}</label>
          <select id="co-country" value={country} onChange={(e) => setCountry(e.target.value as Country)}>
            <option value="BR">Brazil · PIX</option>
            <option value="VN">Vietnam · VietQR</option>
            <option value="ID">Indonesia · QRIS</option>
            <option value="PH">Philippines · QR Ph</option>
            <option value="TH">Thailand · PromptPay</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="co-qr">{t("QR code text (empty: {s})", { s: SAMPLE[country] })}</label>
          <textarea id="co-qr" rows={3} value={qr} onChange={(e) => setQr(e.target.value)} placeholder="000201…" />
          <button type="button" className="btn light" disabled={!!step} onClick={scan}>{t("Scan with the camera")}</button>
        </div>
        <div className="field">
          <label htmlFor="co-amt">{t("Amount in {c} (empty: the sample amount)", { c: CURRENCY[country] })}</label>
          <input id="co-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        </div>
        <label className="mt" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={withXlm} onChange={(e) => setWithXlm(e.target.checked)} />
          {t("Pay with XLM: the DEX converts, the treasury receives USDC")}
        </label>
        <label className="mt" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={phone} onChange={(e) => setPhone(e.target.checked)} />
          {t("Pay from the same account in a phone wallet (SEP-7 QR)")}
        </label>
        <label className="mt" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={chain} onChange={(e) => setChain(e.target.checked)} />
          {t("Pay with USDC on Base or Arc (Circle CCTP); the wallet here only signs in, for a refund")}
        </label>
        {sep7 && (
          <div className="mt" role="status">
            {/* eslint-disable-next-line @next/next/no-img-element -- a generated data: URL */}
            <img src={sep7.img} width={240} height={240} alt={t("SEP-7 payment QR code")} />
            <p className="note"><a href={sep7.uri} data-sep7={sep7.uri}>{t("Open in a Stellar wallet")}</a> · {t("pays the quote above; the anchor finds the memo on the ledger")}</p>
          </div>
        )}
        <button type="button" className="btn light wide mt" disabled={!!step} onClick={() => run("test")}>{step || t("Try it with a test wallet")}</button>
        <button type="button" className="btn wide mt" disabled={!!step} onClick={() => run("wallet")}>{t("Pay from my wallet")}</button>
        <button type="button" className="btn light wide mt" disabled={!!step} onClick={() => run("passkey")}>{t("Use a passkey instead of a wallet")}</button>
        {msg && <p className="note" role="status">{msg}</p>}
        {burn && <CctpIn pay={burn} onDone={burn.settle} />}
        {err && <p className="err" role="alert">{err}</p>}
        <ol className="checks mt" aria-live="polite">
          {quote && <li className="yes"><b>{t("Quote (Gaian)")}</b> {quote.usdc} USDC → {quote.fiat} {quote.fiatCurrency} ({t("includes a 1% buffer for the rate moving; what Gaian does not use stays with the anchor as its fee")}){who ? ` · ${[who.merchantName, who.beneficiaryName, who.name].find((x) => x && x !== "UNKNOWN") ?? (who.isValid ? t("valid QR") : "")}` : ""} · memo {quote.memo}</li>}
          {deposit && <li className="yes"><b>{t("Into the treasury (Fystack MPC)")}</b> {quote?.to.slice(0, 6)}… <a href={`${EXPERT}/tx/${deposit}`} target="_blank" rel="noreferrer">{t("deposit")}</a></li>}
          {done?.via && done.via !== "USDC" && <li className="yes"><b>{t("Paid with")}</b> {done.via}</li>}
          {done?.gaian && done.payment && <li className={done.gaian.statusLabel === "completed" ? "yes" : "no"}><b>{t("Paid out (Gaian)")}</b> {done.usdc ?? ""} USDC, {done.gaian.statusLabel} · Fystack: {done.deposit.status} <a href={`${EXPERT}/tx/${done.payment}`} target="_blank" rel="noreferrer">{t("payment")}</a></li>}
          {done?.refund && <li className="yes"><b>{t("Refunded")}</b> {done.refunded} USDC · {done.reason} <a href={`${EXPERT}/tx/${done.refund}`} target="_blank" rel="noreferrer">{t("refund")}</a></li>}
          {done?.refill && <li className={done.refill.error && !/blocked by workspace policy/.test(done.refill.error) ? "no" : "yes"}><b>{t("Treasury refill (Fystack policy)")}</b> {done.refill.error ?? `${done.refill.auto_approved ? t("approved by policy") + " · " : ""}${(done.refill.auto_approved && done.refill.status === "PENDING_APPROVAL" ? "QUEUED" : done.refill.status).replaceAll("_", " ").toLowerCase()}`}{done.refill.last_event?.hash && <> <a href={`${EXPERT}/tx/${done.refill.last_event.hash}`} target="_blank" rel="noreferrer">tx</a></>}</li>}
        </ol>
        {history.length > 1 && (
          <>
            <h3 className="mt">{t("Your cash-outs")}</h3>
            <ul className="checks">{history.map((x) => <li key={x.memo}>{x.memo} · {x.status} · {x.fiat ? `${x.fiat} ${x.fiatCurrency}` : `${x.refunded} USDC ${t("refunded")}`}</li>)}</ul>
          </>
        )}
      </div>
      <div className="panel">
        <h2>{t("The anchor's treasury")}</h2>
        {!tr ? <p className="note">{t("Loading the Fystack treasury…")}</p> : (
          <>
            <p className="note"><b>{t("Proof of reserves")}</b>: {(() => { const r = JSON.parse(tr.reserves.payload); return `${r.assets.total_on_ledger} USDC ${t("on the ledger")} (${t("treasury")} ${r.assets.treasury.on_ledger}, ${t("hot float")} ${r.assets.hot_float.on_ledger})${r.assets.treasury.fystack_lag ? ` · ${t("Fystack index lag")} ${r.assets.treasury.fystack_lag}` : ""} · ${t("held for sellers")} ${r.liabilities.total}`; })()} · <a href="/api/treasury" target="_blank" rel="noreferrer">{t("signed by the anchor")}</a> · <a href="/api/treasury?check=policy" target="_blank" rel="noreferrer">{t("policy check")}</a></p>
            <ReservesCheck />
            <p className="note">{tr.custody}. <a href={`${EXPERT}/account/${tr.address}`} target="_blank" rel="noreferrer">{tr.address.slice(0, 6)}…{tr.address.slice(-4)}</a></p>
            <ul className="checks">
              {tr.balances.map((b) => <li key={b.asset}><b>{b.asset}</b> {b.balance}{Number(b.onHold) > 0 ? ` (${b.onHold} ${t("held for refills awaiting approval")})` : ""}</li>)}
            </ul>
            {tr.policies.map((p) => (
              <div key={p.name} className="mt"><b>{t("Policy")}: {p.name}</b> · {p.status}
                {p.rules && <ul className="checks">{p.rules.map((r) => <li key={r}>{r}</li>)}</ul>}
              </div>
            ))}
            <h3 className="mt">{t("Last movements")}</h3>
            <ul className="checks">
              {tr.recent.slice(0, 6).map((x) => <li key={x.hash + x.direction}>{x.direction === "in" ? "↓" : "↑"} {x.amount} {x.asset} · {x.status} <a href={`${EXPERT}/tx/${x.hash}`} target="_blank" rel="noreferrer">tx</a></li>)}
            </ul>
            <h3 className="mt">{t("Gaian reference rates (per USDC)")}</h3>
            <p className="note">{Object.entries(tr.gaianRates).map(([, r]) => `${r.rate.toLocaleString()} ${r.fiat}`).join(" · ")}</p>
            {tr.gaianKyc?.markets && <p className="note"><b>{t("Gaian KYC")}</b> ({t("the anchor is Gaian's customer, per market")}): {Object.entries(tr.gaianKyc.markets).map(([c, st]) => `${c} ${st === "APPROVED" ? "✓" : st.toLowerCase()}`).join(" · ")}</p>}
          </>
        )}
      </div>
    </div>
  );
}
