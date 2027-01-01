"use client";

import { connectWallet, signIn, signWith } from "@/lib/wallet";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TamperPanel } from "./TamperPanel";
import { ReceiptHash } from "./ReceiptHash";
import { EscrowPanel } from "./EscrowPanel";
import { Steps } from "./Bridge";
import { useT } from "./Lang";
import { EXPERT, STARTER_MAX } from "@/lib/config";
import { CctpRoute, CctpStatus, PayoutRoute, XlmRoute, XlmStatus, signEntries } from "./CctpRoute";
import { QR_COUNTRIES, QrFields, QrPayout, type QrQuote, routeToQr } from "./BankQr";
import { askOf, payQr, readQr } from "@/lib/payQr";
import { useNow } from "@/lib/useNow";
import { sponsored, testWallet } from "@/lib/testwallet";

type OfferRow = {
  id: number; seller: string; currency: string; price: number; fair: number | null; provider: string; rail: string; available: number;
  fills: number; volume: number; min: number; max: number; avgMin: number | null; lost: number; backed?: number; premiumBps: number | null; depositBps?: number; expires: number; demo?: boolean;
};
type Intent = {
  intentId: number; fiatDue: string; currency: string; payee: string; provider: string; rail: string;
  amount: string; fee: string; expires: number; disputed: boolean; onward: string | null; seller: string; hash?: string; resumed?: boolean;
  optimistic?: number | null; claimedUntil?: number | null;
};
type Evidence = { evidence: { by: string; note: string; at: number }[]; votes: { buyer: string[]; seller: string[] } };

type Kept = {
  account: string; session: string; testSecret: string;
  order: null | { intent: Intent; step: number; amount: string; cctp: number | null; muxTo: string; asXlm: boolean; qrMemo: string; qrQuote: QrQuote | null };
};
const KEPT = "titian:buyer";
/** What this tab kept from before a reload, unless its sign-in has run out. */
function kept(): Kept | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as Kept | null;
    return k && JSON.parse(atob(k.session.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp > Date.now() / 1000 ? k : null;
  } catch { return null; }
}

const fits = (o: OfferRow, want: number) => o.available >= want && want >= o.min && (!o.max || want <= o.max);

const FEE = 0.0025; // protocol fee, taken once when the first leg settles
// ponytail: fixed reference figure, the World Bank's global average for sending $200 (~6.5%
// in recent quarters); fetch per corridor from their RPW data if this needs to be exact
const TYPICAL_COST = 0.065;

/** Payout legs a remittance can end in, and what the recipient's account looks like there. */
const PAYOUT_CURRENCIES = ["BRL", "MXN", "ARS", "EUR", "GBP", "CHF", "CAD", "THB"];
const PAYEE: Record<string, { label: string; example: string }> = {
  BRL: { label: "Pix key (pix:name@bank)", example: "pix:familia@banco.br" },
  MXN: { label: "CLABE", example: "002180700000000019" },
  ARS: { label: "CBU or alias", example: "familia.perez.mp" },
  EUR: { label: "IBAN", example: "DE89 3704 0044 0532 0130 00" },
  GBP: { label: "sort code and account", example: "04-00-04 12345678" },
  CHF: { label: "IBAN", example: "CH93 0076 2011 6238 5295 7" },
  CAD: { label: "Interac e-mail", example: "famille@example.ca" },
  THB: { label: "PromptPay id", example: "0812345678" },
};

/** QR a banking app can scan, for rails that have a standard one (Pix, SEPA EPC). */
function PayQr({ currency, payee, amount, order }: { currency: string; payee: string; amount: string; order: number }) {
  const t = useT();
  const [src, setSrc] = useState("");
  const q = payQr(currency, payee, amount, order);
  useEffect(() => {
    if (!q) return;
    import("qrcode").then((m) => m.toDataURL(q.payload, { margin: 1, width: 168 })).then(setSrc).catch(() => {});
  }, [q?.payload]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!q || !src) return null;
  return (
    <div className="qr">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={`${q.kind} code for ${amount} ${currency}`} width={168} height={168} />
      <span>{t("Scan with your banking app: {k}, amount filled in.", { k: q.kind })}</span>
    </div>
  );
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const onHash = (f: () => void) => { addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); };
const usdc = (stroops: string | number) => Number(stroops) / 1e7;

async function post<T>(url: string, data: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `request failed (${r.status})`);
  return j;
}

/** Big number with smaller cents, as on a wallet balance. */
// exact to the stroop, at least two decimals: 9.975 shows as 9.975, never 9.98 here and 9.97 on the receipt
const exact = (v: number) => {
  const [i, f = ""] = (Number.isFinite(v) ? v : 0).toFixed(7).replace(/0+$/, "").split(".");
  return [i, f.padEnd(2, "0")] as const;
};
function Amount({ value, unit }: { value: number; unit: string }) {
  const [i, f] = exact(value);
  return (
    <div className="balance">
      {Number(i).toLocaleString("en-US")}<small>.{f}</small>
      <span className="unit">{unit}</span>
    </div>
  );
}

export function BuyFlow({
  token, account: fixedAccount, presetAmount, presetOffer, hero,
}: { token?: string; account?: string; presetAmount?: string; presetOffer?: number; hero?: boolean }) {
  const t = useT();
  const [offers, setOffers] = useState<OfferRow[] | null>(null);
  const [feeBps, setFeeBps] = useState(25);
  const [currency, setCurrency] = useState("");
  const [offerId, setOfferId] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [amount, setAmount] = useState(presetAmount ?? "10");
  const [account, setAccount] = useState(fixedAccount ?? "");
  const [session, setSession] = useState(token ?? "");
  const [limits, setLimits] = useState<Record<string, number> | null>(null);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [step, setStep] = useState(0); // 0 choose, 1 pay, 3 dispute, 4 done
  const [busy, setBusy] = useState<false | "reserve" | "prove" | "dispute" | "claim">(false);
  const [making, setMaking] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<{ hash?: string; context?: string } | null>(null);
  const now = useNow();
  const [testSecret, setTestSecret] = useState("");
  const [needsTrust, setNeedsTrust] = useState(false);
  // remittance: pay here, the USDC becomes a cash-out offer that pays someone else's bank
  const [remit, setRemit] = useState(false);
  const [payout, setPayout] = useState("");
  const [payoutTo, setPayoutTo] = useState("");
  const [ev, setEv] = useState<Evidence | null>(null);
  const [note, setNote] = useState("");
  const [panel, setPanel] = useState({ k: 2, n: 3 });
  const [sources, setSources] = useState<Record<string, number | null>>({});
  const [refused, setRefused] = useState<Record<string, string | null>>({});
  const [cctp, setCctp] = useState<number | null>(null); // CCTP destination chain chosen for this order
  // bank -> QR: the released USDC pays a local QR code
  const hash = useSyncExternalStore(onHash, () => location.hash, () => "");
  const ask = useMemo(() => (token ? null : askOf(hash)), [hash, token]); // someone's "pay my QR" link
  const [toQrPick, setToQr] = useState<boolean | null>(null);
  const toQr = toQrPick ?? !!ask;
  const [qrQuote, setQrQuote] = useState<QrQuote | null>(null);
  const [qrMemo, setQrMemo] = useState(""); // set once this order is routed to the QR
  const [asXlm, setAsXlm] = useState(false); // 1 USDC of this order is swapped to XLM
  const [waited, setWaited] = useState(0); // seconds since "Reserve" was pressed
  const [muxTo, setMuxTo] = useState(""); // an exchange deposit (M…) this order pays instead

  // A reload, or a phone closing the tab while the buyer is in their banking app, must not lose the order: this
  // tab keeps it, with the session and the throwaway test key. A SEP-24 page has its own token and resumes by itself.
  const settling = step === 1 || step === 3;
  useEffect(() => {
    if (token || !account || !session) return;
    const order = intent && settling ? { intent, step, amount, cctp, muxTo, asXlm, qrMemo, qrQuote } : null;
    try { sessionStorage.setItem(KEPT, JSON.stringify({ account, session, testSecret, order } satisfies Kept)); } catch { /* storage blocked: as before */ }
  }, [token, account, session, testSecret, intent, settling, step, amount, cctp, muxTo, asXlm, qrMemo, qrQuote]);
  /* eslint-disable react-hooks/set-state-in-effect -- a one-off restore from sessionStorage after hydration */
  useEffect(() => {
    const k = token ? null : kept();
    if (!k || (fixedAccount && fixedAccount !== k.account)) return;
    setAccount(k.account); setSession(k.session); setTestSecret(k.testSecret);
    const o = k.order;
    if (!o || (o.intent.expires < Date.now() / 1000 && !o.intent.disputed)) return;
    setIntent(o.intent); setStep(o.step); setAmount(o.amount); setCctp(o.cctp); setMuxTo(o.muxTo); setAsXlm(o.asXlm); setQrMemo(o.qrMemo); setQrQuote(o.qrQuote);
    if (o.qrMemo) setToQr(true);
    watchUntilSettled(o.intent.intentId, o.intent.disputed ? undefined : o.intent.expires); // it may have been paid while the page was away
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /* eslint-enable react-hooks/set-state-in-effect */

  // inside the embeddable widget (/embed in a host page's iframe): tell the host the order settled.
  // Everything sent is public on-chain data, so any origin may hear it.
  useEffect(() => {
    if (step !== 4 || !intent || window.parent === window) return;
    window.parent.postMessage({ type: "titian:settled", intentId: intent.intentId, amount: intent.amount, account, hash: result?.hash ?? null }, "*");
  }, [step, intent, account, result]);

  const atStart = step === 0; // reload when back on the first step: offers change after each order
  useEffect(() => {
    fetch("/api/offers").then((r) => r.json()).then((j) => {
      const list: OfferRow[] = j.offers ?? [];
      setOffers(list);
      setFeeBps(j.feeBps ?? 25);
      setPanel({ k: j.arbiterK ?? 1, n: j.arbiters?.length ?? 1 });
      setSources(j.sources ?? {});
      setRefused(j.priceRefused ?? {});
      const preset = list.find((o) => o.id === presetOffer);
      setCurrency(preset?.currency ?? list[0]?.currency ?? "");
      if (preset) setOfferId(preset.id);
    }).catch(() => setErr("Could not load sellers. Refresh to try again."));
  }, [presetOffer, atStart]);
  useEffect(() => {
    if (!account) return;
    fetch(`/api/account?a=${account}`).then((r) => r.json()).then((j) => setLimits(j.limits ?? null)).catch(() => {});
  }, [account, step]);

  const inCur = useMemo(() => (offers ?? []).filter((o) => o.currency === currency).sort((a, b) => a.price - b.price), [offers, currency]);
  const want = Number(amount) || 0;
  // the cheapest seller who can fill the order, unless the buyer picked one
  // (one that asks for a deposit only if nobody else can: most buyers hold no USDC yet)
  const best = inCur.find((o) => fits(o, want) && !o.depositBps) ?? inCur.find((o) => fits(o, want)) ?? inCur[0];
  const offer = inCur.find((o) => o.id === offerId) ?? best;
  const currencies = useMemo(() => [...new Set((offers ?? []).map((o) => o.currency))], [offers]);
  const limit = limits?.[offer?.provider ?? "demo"] ?? null; // each rail counts its own history
  const fiat = offer && want > 0 ? Math.ceil(want * offer.price * 100) / 100 : 0;
  const net = want * (1 - feeBps / 10_000);
  const max = Math.floor(Math.min(limit ?? 100, offer?.available ?? 0, offer?.max || Infinity));
  // any currency the Reflector forex feed prices can be the payout leg
  const payoutChoices = PAYOUT_CURRENCIES.filter((c) => c !== currency);
  const payoutCur = payoutChoices.includes(payout) ? payout : payoutChoices[0] ?? "";
  // the rate is kept with the currency it is for, so a stale one never shows for a new currency
  const [fairOf, setFairOf] = useState<{ c: string; v: number | null }>({ c: "", v: null });
  const payoutFair = fairOf.c === payoutCur ? fairOf.v : null;
  useEffect(() => {
    if (!remit || !payoutCur) return;
    fetch(`/api/fair?c=${payoutCur}`).then((r) => r.json()).then((r) => setFairOf({ c: payoutCur, v: r.fair ?? null }), () => {});
  }, [remit, payoutCur]);

  async function connectWalletAndSignIn() {
    setErr("");
    try {
      const address = await connectWallet();
      setSession(await signIn(address, async (xdr) => (await signWith(address, xdr)).signedTxXdr));
      setAccount(address);
    } catch (e) {
      setErr(`Wallet: ${(e as Error).message ?? e}. You can also use a test wallet.`);
    }
  }

  /** A passkey smart wallet: no app, no XLM, no trustline. The anchor deploys it; sign-in is SEP-45. */
  async function usePasskey() {
    setMaking(true); setErr("");
    try {
      const { passkeyWallet, passkeySignIn } = await import("@/lib/smartwallet");
      const address = await passkeyWallet();
      setSession(await passkeySignIn(address));
      setAccount(address);
    } catch (e) { setErr(`Passkey wallet: ${(e as Error).message}. You can also use a test wallet.`); }
    setMaking(false);
  }

  async function sponsorWallet() {
    setMaking(true); setErr("");
    try {
      await sponsored(account, async (xdr) => (await signWith(account, xdr)).signedTxXdr);
      setNeedsTrust(false);
    } catch (e) { setErr(`Could not add the trustline: ${(e as Error).message}`); }
    setMaking(false);
  }

  /** Testnet convenience: a new account with a USDC trustline, made in this browser. Titian
   *  pays its reserves (sponsored, CAP-33), so it holds 0 XLM and still receives USDC. */
  async function makeTestWallet() {
    setMaking(true); setErr("");
    try {
      const w = await testWallet();
      setSession(w.session);
      setAccount(w.account);
      setTestSecret(w.secret);
    } catch (e) { setErr(`Could not create a test wallet: ${(e as Error).message}`); }
    setMaking(false);
  }

  async function reserve() {
    if (!offer) return;
    setBusy("reserve"); setErr(""); setCctp(null); setMuxTo(""); setQrMemo(""); setAsXlm(false); setWaited(0);
    const clock = setInterval(() => setWaited((s) => s + 1), 1000);
    try {
      const onward = remit ? { currency: payoutCur, payee: payoutTo } : undefined;
      const order = { token: session, offerId: offer.id, amount, onward };
      let i = await post<Intent & { needsDeposit?: { auth: string[]; validUntil: number } }>("/api/reserve", order);
      // this seller asks for a deposit: the buyer signs the reservation, which moves it into the escrow
      if (i.needsDeposit) i = await post<Intent>("/api/reserve", { ...order, deposit: await signEntries(i.needsDeposit.auth, i.needsDeposit.validUntil, account, testSecret || undefined) });
      setIntent(i);
      setStep(i.disputed ? 3 : 1);
      if (toQr && qrQuote) await payTheQr(i.intentId, qrQuote.memo);
    } catch (e) {
      const m = (e as Error).message;
      setNeedsTrust(/trustline/.test(m));
      setErr(m);
    }
    clearInterval(clock);
    setBusy(false);
  }

  /** The buyer signs where the escrow pays; until that lands the order still pays their own wallet. */
  async function payTheQr(intentId: number, memo: string) {
    try {
      await routeToQr({ session, account, testSecret: testSecret || undefined, intentId, memo });
      setQrMemo(memo);
    } catch (e) { setErr(`Not routed to the QR yet, so this order pays your wallet: ${(e as Error).message}`); }
  }

  /** Past `until` an order that is gone may have been cancelled instead of paid, so the watch ends there. */
  function watchUntilSettled(id: number, until = Infinity) {
    const poll = setInterval(async () => {
      if (Date.now() / 1000 > until) return clearInterval(poll);
      const s = await fetch(`/api/intent?id=${id}`).then((x) => x.json()).catch(() => ({}));
      if (s.settled) { clearInterval(poll); setResult((r) => r ?? {}); setStep(4); setBusy(false); }
    }, 4000);
  }

  async function proveDemo(share?: number) {
    if (!intent) return;
    setBusy("prove"); setErr("");
    try {
      const r = await post<{ hash: string; claim: { context: string } }>("/api/prove-demo", { intentId: intent.intentId, share });
      if (share) setIntent({ ...intent, fiatDue: (Number(intent.fiatDue) * share).toFixed(2), amount: String(Number(intent.amount) * share), fee: String(Number(intent.fee) * share) });
      setResult({ hash: r.hash, context: r.claim.context });
      setStep(4);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  async function proveReclaim() {
    if (!intent) return;
    setBusy("prove"); setErr("");
    try {
      const r = await post<{ requestUrl: string }>("/api/reclaim/start", { intentId: intent.intentId });
      window.open(r.requestUrl, "_blank", "noopener");
      watchUntilSettled(intent.intentId); // the proof reaches our callback and the contract settles
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }

  async function openDispute() {
    if (!intent) return;
    setBusy("dispute"); setErr("");
    try {
      await post("/api/dispute", { token: session, intentId: intent.intentId });
      setIntent({ ...intent, disputed: true });
      setStep(3);
      watchUntilSettled(intent.intentId);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  // optimistic offers: "I paid" starts the seller's window to object; after it anyone releases
  async function claim(action: "claim" | "finalize") {
    if (!intent) return;
    setBusy("claim"); setErr("");
    try {
      const r = await post<{ claimedUntil?: number }>("/api/claim", { token: session, intentId: intent.intentId, action });
      if (action === "claim") setIntent({ ...intent, claimedUntil: r.claimedUntil ?? null });
      else watchUntilSettled(intent.intentId);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  const loadEvidence = (id: number) => fetch(`/api/evidence?intent=${id}`).then((r) => r.json()).then(setEv).catch(() => {});
  useEffect(() => {
    if (step === 3 && intent) loadEvidence(intent.intentId);
  }, [step, intent?.intentId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function sendNote() {
    if (!intent || !note.trim()) return;
    setBusy("dispute"); setErr("");
    try {
      await post("/api/evidence", { token: session, intentId: intent.intentId, note });
      setNote("");
      await loadEvidence(intent.intentId);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  const left = intent ? Math.max(0, Math.floor(intent.expires - now)) : 0;
  const shownUsdc = intent ? usdc(intent.amount) - usdc(intent.fee) : net;
  const delta = offer?.fair ? ((offer.price - offer.fair) / offer.fair) * 100 : 0;
  const isDemo = (intent?.provider ?? offer?.provider) === "demo";

  return (
    <div className="hero-stage" id="buy">
      <section className="wallet" aria-live="polite" aria-label="Buy USDC">
        <div className="wallet-top">
          <div className="who">
            <span className="av" aria-hidden="true" />
            <span>
              {account ? t("Your wallet") : t("Not signed in")}
              <br />
              <span className="addr" title={account || undefined}>{account ? short(account) : t("Sign in below to buy")}</span>
            </span>
          </div>
          <Amount value={shownUsdc} unit="USDC" />
          <div className="delta">
            {step === 4 ? (intent?.onward ? `Now a ${intent.onward} cash-out offer` : cctp != null ? `On its way to ${cctp === 26 ? "Arc" : "Base"} through Circle CCTP` : qrMemo ? t("Paying your QR code") : muxTo ? `Paid to ${muxTo.slice(0, 6)}…${muxTo.slice(-4)}` : t("Released to your wallet")) : offer ? `${offer.price.toFixed(4)} ${offer.currency} per USDC, ${delta >= 0 ? "+" : ""}${delta.toFixed(1)}% vs oracle` : t("Loading sellers…")}
          </div>
        </div>
        <Steps step={step === 3 ? 2 : step} />

        <div className="wallet-body">
          {step === 0 && (
            <>
              {ask && toQr && (
                <p className="okmsg" role="status">
                  {t("Someone asks you to pay {w} from your bank.", { w: `${readQr(ask.qr)?.name || t("a sample code")}${ask.amount || readQr(ask.qr)?.amount ? ` (${ask.amount || readQr(ask.qr)?.amount} ${QR_COUNTRIES.find((c) => c[0] === ask.country)![2]})` : ""}` })}{" "}
                  {t("Only pay if you know who sent you this link: a paid code cannot be taken back.")}
                </p>
              )}
              <div className="amount-box">
                <div className="top-line">
                  <label htmlFor="amt" className="sr-only" style={{ position: "absolute", left: -9999 }}>{t("USDC to buy")}</label>
                  <input id="amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
                  <span className="chip"><i aria-hidden="true" />USDC</span>
                </div>
                <div className="meta">
                  <span>{t("You pay {a} {c}", { a: fiat ? fiat.toFixed(2) : "–", c: offer?.currency ?? "" })}</span>
                  <span style={limit !== null && want > limit ? { color: "var(--ember)" } : undefined}>{limit !== null ? t("Your limit {n} USDC", { n: limit }) : t("New accounts: up to 100")}</span>
                </div>
              </div>
              <div className="quick" role="group" aria-label="Quick amounts">
                {[10, 25, 50].map((v) => (
                  <button key={v} type="button" aria-pressed={want === v} onClick={() => setAmount(String(v))}>{v}</button>
                ))}
                <button type="button" aria-pressed={want === max && max > 0} onClick={() => setAmount(String(max))}>{t("Max")}</button>
              </div>

              <div className="mode" role="group" aria-label="Who receives">
                <button type="button" aria-pressed={!remit && !toQr} onClick={() => { setRemit(false); setToQr(false); }}>{t("USDC to my wallet")}</button>
                <button type="button" aria-pressed={remit} onClick={() => { setRemit(true); setToQr(false); }}>{t("Send to someone's bank")}</button>
                {!token && <button type="button" style={{ gridColumn: "1 / -1" }} aria-pressed={toQr} onClick={() => { setToQr(true); setRemit(false); }}>{t("Pay a QR code (PIX, QRIS, VietQR…)")}</button>}
              </div>

              {currencies.length > 1 && (
                <div className="cur-tabs" role="group" aria-label="Currency you pay with">
                  {currencies.map((c) => (
                    <button key={c} type="button" aria-pressed={c === currency} onClick={() => { setCurrency(c); setOfferId(null); setShowAll(false); }}>
                      {t("Pay in {c}", { c })}
                    </button>
                  ))}
                </div>
              )}

              <div className="list" role="group" aria-label="Sellers">
                {offers === null && <p className="sub mt">{t("Loading sellers from the contract…")}</p>}
                {offers?.length === 0 && <p className="sub mt">{t("No seller has USDC listed right now. List some on the Sell page.")}</p>}
                {/* no peer can fill it: point to licensed anchors rather than a dead end */}
                {offers !== null && !inCur.some((o) => fits(o, want)) && (
                  <p className="sub mt">
                    {t("No peer seller can fill this amount right now. Licensed anchors on Stellar sell USDC too:")}{" "}
                    <a href="https://anchors.stellar.org" target="_blank" rel="noreferrer">{t("Stellar Anchor Directory")}</a>.
                  </p>
                )}
                {(showAll ? inCur : offer ? [offer] : []).map((o) => (
                  <button key={o.id} type="button" className="item" aria-pressed={o.id === offer?.id} onClick={() => setOfferId(o.id)}>
                    <span>
                      <span className="name">{o.price.toFixed(4)} {o.currency}</span>
                      {/* ponytail: tiers from the on-chain record only (sales, disputes lost, volume) */}
                      {o.demo && <span className="badge" title="The anchor's own testnet seller, topped up automatically for judge mode">{t("demo liquidity")}</span>}
                      {o.max > 0 && o.max <= STARTER_MAX && !o.depositBps && <span className="badge" title={t("Small orders, no deposit")}>{t("good first order")}</span>}
                      {!o.lost && o.fills >= 20 && o.volume >= 1000 && <span className="badge gold" title="20+ sales, 1,000+ USDC sold, no dispute lost">{t("trusted")}</span>}
                      {!o.lost && o.fills >= 5 && !(o.fills >= 20 && o.volume >= 1000) && <span className="badge" title="5+ sales on-chain and no dispute lost">{t("reliable")}</span>}
                      <br />
                      <span className="k">
                        {[
                          `${o.expires ? t("a remittance cash-out") : o.rail}, ${t("seller {a}", { a: short(o.seller) })}`,
                          t(o.fills === 1 ? "{n} sale" : "{n} sales", { n: o.fills }),
                          o.premiumBps !== null && t("follows the oracle {p}%", { p: `${o.premiumBps >= 0 ? "+" : ""}${o.premiumBps / 100}` }),
                          o.fills + o.lost > 0 && t("{p}% completed", { p: Math.round((100 * o.fills) / (o.fills + o.lost)) }),
                          o.avgMin !== null && t("releases in ~{n} min", { n: Math.max(1, o.avgMin) }),
                          !!o.backed && t("backed with {n} USDC", { n: Math.floor(o.backed) }),
                          o.lost && t(o.lost === 1 ? "{n} dispute lost" : "{n} disputes lost", { n: o.lost }),
                          o.depositBps && t("asks a refundable {p}% deposit in USDC", { p: o.depositBps / 100 }),
                          (o.min > 1 || o.max) && (o.max ? t("orders {a}–{b} USDC", { a: o.min, b: o.max }) : t("orders from {a} USDC", { a: o.min })),
                        ].filter(Boolean).join(", ")}
                      </span>
                    </span>
                    <span className="v">
                      {o.available.toFixed(0)} USDC
                      <br />
                      <span className="k">{o.id === best?.id ? t("cheapest for this amount") : o.fair ? t("{p}% vs oracle", { p: (((o.price - o.fair) / o.fair) * 100).toFixed(1) }) : t("paused: price feeds disagree")}</span>
                    </span>
                  </button>
                ))}
              </div>
              {inCur.length > 1 && (
                <button type="button" className="linkish" onClick={() => setShowAll(!showAll)}>
                  {showAll ? t("Show only the best price") : t("Compare all {n} sellers", { n: inCur.length })}
                </button>
              )}

              {remit && (
                <div className="remit">
                  <p className="sub">
                    You pay {currency}. The USDC never lands in a wallet: it becomes a cash-out offer in your name at the oracle rate,
                    and the first {payoutCur} buyer pays your recipient directly. If nobody buys within 2 days, anyone can refund it to you.
                  </p>
                  <div className="field">
                    <label htmlFor="po-cur">{t("They receive")}</label>
                    <select id="po-cur" value={payoutCur} onChange={(e) => setPayout(e.target.value)}>
                      {payoutChoices.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  {offer?.fair && payoutFair && want > 0 && ((fairIn: number) => {
                    // what the money is worth at mid-market, against what the recipient gets here
                    const paid = want * offer.price;
                    const mid = (paid / fairIn) * payoutFair;
                    const here = want * (1 - FEE) * payoutFair;
                    const cost = 1 - here / mid;
                    const typical = mid * (1 - TYPICAL_COST);
                    return (
                      <p className="compare">
                        They get about <b>{here.toFixed(2)} {payoutCur}</b> for your {paid.toFixed(2)} {currency}: {(cost * 100).toFixed(1)}% all in.
                        At the global average cost of sending money ({(TYPICAL_COST * 100).toFixed(1)}%, World Bank Remittance Prices
                        Worldwide) they would get about {typical.toFixed(2)}, so {(here - typical).toFixed(2)} {payoutCur} less.
                      </p>
                    );
                  })(offer.fair)}
                  <div className="field">
                    <label htmlFor="po-to">Their {PAYEE[payoutCur]?.label ?? "bank account"}</label>
                    <input id="po-to" value={payoutTo} placeholder={PAYEE[payoutCur]?.example ?? "account number"} onChange={(e) => setPayoutTo(e.target.value)} />
                  </div>
                </div>
              )}

              {toQr && (
                <QrFields key={hash} ask={ask} session={session} quote={qrQuote} onQuote={(q) => {
                  setQrQuote(q);
                  // enough that what is left after the fee covers the QR
                  if (q) setAmount(String(Math.max(1, offer?.min ?? 1, Math.ceil((Number(q.usdc) / (1 - feeBps / 10_000)) * 100 + 1e-6) / 100)));
                }} />
              )}

              {!fixedAccount && !session && (
                <>
                  <p className="sub mt">{t("Sign in so the USDC can only go to an account you control.")}</p>
                  <div className="signin">
                    <button type="button" className="btn light plain" onClick={connectWalletAndSignIn}>{t("Connect a wallet")}</button>
                    <button type="button" className="btn ghost plain" disabled={making} onClick={usePasskey}>{t("Passkey wallet")}</button>
                    <button type="button" className="btn ghost plain" disabled={making} onClick={makeTestWallet}>{making ? t("Creating…") : t("Test wallet")}</button>
                  </div>
                </>
              )}
              {session && /^C[A-Z2-7]{55}$/.test(account) && !fixedAccount && <RecoveryKey account={account} />}
              {testSecret && (
                <p className="secret">
                  {t("Test wallet ready: 0 XLM, with a USDC trustline whose reserve Titian paid. Secret key, to import it elsewhere:")} <code>{testSecret}</code>
                </p>
              )}
              {needsTrust && account && !fixedAccount && (
                <button type="button" className="btn ghost wide mt" disabled={making} onClick={sponsorWallet}>
                  {making ? "Adding USDC…" : "Add USDC to my wallet: Titian pays the reserve"}
                </button>
              )}

              <button className="btn light wide mt" disabled={!!busy || making || !offer || !account || !session || want <= 0 || (limit !== null && want > limit) || (remit && (!payoutCur || payoutTo.trim().length < 3)) || (toQr && (!qrQuote || !account.startsWith("G")))} onClick={reserve}>
                {busy === "reserve" ? t("Reserving on-chain…") : t(toQr ? "Reserve {n} USDC for the QR" : remit ? "Reserve {n} USDC to send" : "Reserve {n} USDC", { n: want || 0 })}
              </button>
              {busy === "reserve" && <p className="sub">{t(waited < 20 ? "Locking the seller's USDC in the contract. Usually 5 to 15 seconds: {s} s." : "Busier than usual, still working. Keep this page open: {s} s.", { s: waited })}</p>}
              <p className="note">
                {t("{p}% fee, taken in USDC. The price is checked against the Reflector oracle when you reserve.", { p: (feeBps / 100).toFixed(2) })}
              </p>
              {session && !remit && <EscrowPanel token={session} />}
            </>
          )}

          {intent && (step === 1 || step === 3) && (
            <>
              <h2>{step === 3 ? t("Order in dispute") : t("Pay the seller")}</h2>
              {intent.resumed && <p className="sub">{t("This account already had an open order, so you are continuing it.")}</p>}
              {step === 1 ? (
                <p className="sub">
                  {t("The escrow holds {n} USDC for you. Time left:", { n: usdc(intent.amount) })} <span className="timer">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span>
                </p>
              ) : (
                <p className="sub">
                  Order #{intent.intentId} is frozen. A panel of {panel.n} decides it: {panel.k} matching votes send it to you (plus 10% of it
                  from the seller&apos;s bond) or back to the seller. The seller can also release it, and a proof still settles it at once.
                </p>
              )}
              <div className="pay-card">
                <span>{t("Send exactly")}</span>
                <div className="big">{intent.fiatDue} {intent.currency}</div>
                <dl>
                  <dt>{t("To")}</dt><dd>{intent.payee || "ask the anchor: account unavailable"}</dd>
                  <dt>{t("With")}</dt><dd>{isDemo ? t("Titian Demo Bank (simulated)") : intent.rail}</dd>
                  <dt>{t("Order")}</dt><dd>#{intent.intentId}</dd>
                  {intent.onward && <><dt>{t("Then")}</dt><dd>paid out in {intent.onward} to your recipient</dd></>}
                </dl>
                {intent.payee && <PayQr currency={intent.currency} payee={intent.payee} amount={intent.fiatDue} order={intent.intentId} />}
              </div>
              {step === 1 && qrMemo && <p className="okmsg">{t("When this order settles, the USDC pays your QR: {n} {c}.", { n: qrQuote?.fiat ?? "", c: qrQuote?.fiatCurrency ?? "" })}</p>}
              {step === 1 && toQr && !qrMemo && !busy && qrQuote && (
                <button type="button" className="btn ghost wide" onClick={() => { setErr(""); payTheQr(intent.intentId, qrQuote.memo); }}>{t("Sign again: have this order pay the QR")}</button>
              )}
              {step === 1 && session && !intent.onward && !toQr && (
                <>
                  {cctp == null && !muxTo && shownUsdc > 1 && <XlmRoute key={intent.intentId} intentId={intent.intentId} token={session} account={account} testSecret={testSecret || undefined} onRouted={() => setAsXlm(true)} />}
                  {!muxTo && !asXlm && <CctpRoute intentId={intent.intentId} token={session} account={account} testSecret={testSecret || undefined} onRouted={setCctp} />}
                  {cctp == null && !asXlm && <PayoutRoute intentId={intent.intentId} token={session} account={account} testSecret={testSecret || undefined} onRouted={setMuxTo} />}
                </>
              )}
              {step === 3 && (
                <div className="evidence">
                  <p className="k">
                    Panel votes: {ev?.votes.buyer.length ?? 0} for you, {ev?.votes.seller.length ?? 0} for the seller, {panel.k} needed
                  </p>
                  {ev?.evidence.map((x, k) => (
                    <p key={k} className="note-item"><b>{x.by === intent.seller ? "Seller:" : "You:"}</b> {x.note}</p>
                  ))}
                  <label htmlFor="ev" className="k">Add a note for the panel (public on-chain: a bank reference, the time you paid, a receipt&apos;s sha256)</label>
                  <textarea id="ev" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
                  <ReceiptHash onHash={(l) => setNote((n) => (n ? n + " · " : "") + l)} />
                  <button type="button" className="btn ghost plain" disabled={!!busy || !note.trim()} onClick={sendNote}>
                    {busy === "dispute" ? t("Recording…") : t("Add note")}
                  </button>
                </div>
              )}
              {isDemo ? (
                <>
                  <button className="btn light wide mt" disabled={!!busy} onClick={() => proveDemo()}>
                    {busy === "prove" ? t("Verifying the proof on Stellar…") : t("Send {a} {c} and prove it", { a: intent.fiatDue, c: intent.currency })}
                  </button>
                  <p className="note">
                    {t("On testnet the bank is simulated: a test attestor signs the transfer record in the format Reclaim attestors use, and the contract verifies it the same way.")}
                  </p>
                  {step === 1 && !qrMemo && (
                    <button type="button" className="linkish" disabled={!!busy} onClick={() => proveDemo(0.75)}>
                      {t("Send only 75% by mistake: see what the contract releases")}
                    </button>
                  )}
                  {step === 1 && session && <TamperPanel intentId={intent.intentId} token={session} />}
                </>
              ) : (intent.provider ?? offer?.provider) === "paypal" ? (
                <div className="note">
                  <p>
                    Send <b>{intent.fiatDue} USD</b> from your PayPal sandbox account (Goods and services) to the address above, then prove
                    it with Reclaim&apos;s public attestor from a browser that is logged in to sandbox.paypal.com.
                  </p>
                  <PaypalExtension order={intent.intentId} onStart={() => { setBusy("prove"); watchUntilSettled(intent.intentId); }} />
                  <details>
                  <summary>Or prove it from a terminal</summary>
                  <ol className="steps-mini">
                    <li>In Chrome, open <code>chrome://inspect/#remote-debugging</code> and turn remote debugging on (the script reads your sandbox session from it; nothing is sent to Titian but the signed proof).</li>
                    <li>Run, with Node 23.6+ and your PayPal transaction id:</li>
                  </ol>
                  <code style={{ display: "block", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                    git clone https://github.com/PugarHuda/titian-orbit &amp;&amp; cd titian-orbit/web &amp;&amp; npm ci &amp;&amp; npm i --no-save @reclaimprotocol/agent@0.2.17 &amp;&amp; node scripts/paypal.ts prove {String(intent.intentId)} &lt;PayPal transaction id&gt;
                  </code>
                  <button type="button" className="linkish" onClick={() => navigator.clipboard?.writeText(`git clone https://github.com/PugarHuda/titian-orbit && cd titian-orbit/web && npm ci && npm i --no-save @reclaimprotocol/agent@0.2.17 && node scripts/paypal.ts prove ${intent.intentId} `)}>Copy the command</button>
                  </details>
                  <p>The proof goes to the public relay, which can only pass it to the contract: the contract checks the attestor&apos;s signature, the amount, the payee and this order&apos;s id itself. A finished proof can be re-checked on <a href="/verify">/verify</a>.</p>
                  <button type="button" className="btn light wide mt" disabled={!!busy} onClick={() => { setBusy("prove"); watchUntilSettled(intent.intentId); }}>
                    {busy === "prove" ? t("Waiting for your Reclaim proof…") : "I've run it: wait for the contract"}
                  </button>
                </div>
              ) : (
                <button className="btn light wide" disabled={!!busy} onClick={proveReclaim}>
                  {busy === "prove" ? t("Waiting for your Reclaim proof…") : t("I've paid: prove it with Reclaim")}
                </button>
              )}
              {step === 1 && session && intent.optimistic && !intent.claimedUntil && (
                <button type="button" className="btn ghost wide mt" disabled={!!busy} onClick={() => claim("claim")}>
                  {busy === "claim" ? t("Recording…") : `I paid: release it unless the seller objects within ${intent.optimistic / 3600} h`}
                </button>
              )}
              {step === 1 && intent.claimedUntil && (
                now < intent.claimedUntil ? (
                  <p className="note">
                    You said you paid. The seller can dispute it until {new Date(intent.claimedUntil * 1000).toLocaleString()}; if they
                    do not, the USDC is yours and anyone can release it.
                  </p>
                ) : (
                  <button type="button" className="btn light wide mt" disabled={!!busy} onClick={() => claim("finalize")}>
                    {busy === "claim" ? t("Releasing…") : "No objection from the seller: release my USDC"}
                  </button>
                )
              )}
              {step === 1 && session && (
                <button type="button" className="linkish" disabled={!!busy} onClick={openDispute}>
                  {busy === "dispute" ? t("Freezing the order…") : t("I paid but the proof fails: open a dispute")}
                </button>
              )}
            </>
          )}

          {step === 4 && intent && (
            <>
              <div className="done-amt">+{exact(shownUsdc).join(".")} USDC</div>
              {intent.onward ? (
                <p className="sub">
                  Paid. The USDC is now a {intent.onward} cash-out offer in your name at the oracle rate, and the next {intent.onward} buyer
                  pays your recipient. <a href={`/r/${intent.intentId}`}>{t("Track it")}</a>, and share that link with your recipient. Checked on-chain:
                </p>
              ) : (
                <p className="sub">{cctp != null ? t("The escrow burned your USDC through Circle CCTP for the chain you chose") : qrMemo ? t("The escrow released the USDC for your QR code") : muxTo ? t("The escrow paid your USDC to the exchange deposit you named") : t("The escrow released your USDC")}{usdc(intent.fee) > 0 ? ` ${t("(fee {n} USDC)", { n: usdc(intent.fee) })}` : ""}. {t("Checked on-chain:")}</p>
              )}
              <ul className="checks">
                <li>{t("the transfer record is signed by an attestor this offer trusts")}</li>
                <li>{t("{a} {c} or more was paid", { a: intent.fiatDue, c: intent.currency })}</li>
                <li>{t("it went to the seller's account (matched by hash)")}</li>
                <li>{t("the proof was made for order #{n}", { n: intent.intentId })}</li>
                <li>{t("this bank transfer was never used before")}</li>
              </ul>
              {result?.hash && (
                <p className="mt">
                  <a href={`${EXPERT}/tx/${result.hash}`} target="_blank" rel="noreferrer" className="dot">{t("See the settlement on Stellar Expert")}</a>
                </p>
              )}
              {result?.hash && cctp != null && <CctpStatus hash={result.hash} domain={cctp} />}
              {result?.hash && asXlm && <XlmStatus hash={result.hash} />}
              {qrMemo && <QrPayout session={session} memo={qrMemo} />}
              {!intent.onward && !qrMemo && (
                <p className="mt">
                  <a href="/cashout" className="btn light">{t("Spend it at a shop: pay a PIX or VietQR code")}</a>
                </p>
              )}
              {result?.context && (
                <details>
                  <summary>{t("Show the signed transfer record")}</summary>
                  <pre>{JSON.stringify(JSON.parse(result.context), null, 2)}</pre>
                </details>
              )}
              {token ? (
                <p className="note">You can close this window. Your wallet will show the deposit as completed.</p>
              ) : (
                <button className="btn ghost wide mt" onClick={() => { setStep(0); setIntent(null); setResult(null); setQrQuote(null); }}>{t("Buy more")}</button>
              )}
            </>
          )}

          {err && <p className="err" role="alert">{err}</p>}
        </div>
      </section>

      {hero && offer && (
        <aside className="float" aria-label="Oracle check">
          <div className="k">{t("Reflector oracle, time-weighted")}</div>
          {offer.fair != null ? (
            <div className="display">{offer.fair.toFixed(4)} {offer.currency}</div>
          ) : (
            <div>Paused: {refused[offer.currency] ?? "the price feeds do not agree"}</div>
          )}
          <div className="k" style={{ marginTop: 10 }}>{t("Best seller")}</div>
          <div>{offer.price.toFixed(4)} {offer.currency}{offer.fair != null && ` (${delta >= 0 ? "+" : ""}${delta.toFixed(1)}%)`}</div>
          <div className="k" style={{ marginTop: 10 }}>{t("Offers more than 3% away cannot be listed or bought from.")}</div>
          {(sources[offer.currency] ?? 0) > 1 && (
            <div className="k" style={{ marginTop: 10 }}>
              {t("Cross-checked on-chain: {n} price sources for {c}.", { n: sources[offer.currency] ?? 0, c: offer.currency })}{" "}
              {sources.USDC ? `${t("USDC's 1.00 peg: {n} (RedStone, Reflector).", { n: sources.USDC })} ` : ""}{t("If they disagree, new orders pause.")}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

/** The PayPal proof in one click, from the browser extension in /extension. It finds the payment itself; the
 *  buyer's PayPal session stays in their browser. */
function PaypalExtension({ order, onStart }: { order: number; onStart: () => void }) {
  const [here, setHere] = useState<boolean | null>(null);
  useEffect(() => {
    const look = () => setHere(document.documentElement.dataset.titianProver === "1");
    look();
  }, []);
  if (here) return <button type="button" className="btn light wide" onClick={() => { window.postMessage({ type: "titian:prove", order }, window.location.origin); onStart(); }}>I&apos;ve paid: prove it in one click</button>;
  return (
    <div className="card">
      <p><b>One click, with the Titian extension</b> (Chrome, Edge, Brave; once):</p>
      <ol className="steps-mini">
        <li><a href="/titian-paypal-extension.zip" download>Download it</a> and unzip it.</li>
        <li>Open <code>chrome://extensions</code>, turn on Developer mode, choose &quot;Load unpacked&quot; and pick the folder.</li>
        <li>Keep this page open: click the extension&apos;s icon in the toolbar and enter order <b>{order}</b>. Next time the button is right here.</li>
      </ol>
    </div>
  );
}

/** A passkey wallet's way back if the device is lost: a Stellar account the buyer holds elsewhere
 *  (Freighter, a hardware wallet) gets a context rule of its own on the wallet. */
function RecoveryKey({ account }: { account: string }) {
  const [g, setG] = useState("");
  const [busy, setBusy] = useState(false);
  const [hash, setHash] = useState("");
  const [err, setErr] = useState("");
  async function add() {
    setBusy(true); setErr("");
    try {
      const { addRecoveryKey } = await import("@/lib/smartwallet");
      setHash(await addRecoveryKey(account, g));
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  if (hash) return <p className="sub">Recovery key added: <a href={`${EXPERT}/tx/${hash}`} target="_blank" rel="noreferrer" className="dot">on Stellar Expert</a></p>;
  return (
    <details className="card mt">
      <summary>Lose this device, keep the wallet: add a recovery key</summary>
      <p className="sub">
        A Stellar account you hold elsewhere (Freighter, a hardware wallet) gets its own rule on this wallet, so it can sign
        for it, and add a new passkey, if this one is lost. Your passkey approves the change; Titian pays the fee.
      </p>
      <input placeholder="G… account you control" value={g} onChange={(e) => setG(e.target.value.trim())} disabled={busy} />
      <button type="button" className="btn light wide" disabled={busy || !/^G[A-Z2-7]{55}$/.test(g)} onClick={add}>{busy ? "Confirm with your passkey…" : "Add it"}</button>
      {err && <p className="err">{err}</p>}
    </details>
  );
}
