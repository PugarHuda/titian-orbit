"use client";

import { useEffect, useRef, useState } from "react";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { ANCHOR_ACCOUNT, EXPERT, HORIZON_URL, PASSPHRASE, RAILS, STARTER_MAX, USDC_ISSUER } from "@/lib/config";
import { walletClient } from "@/lib/ramp";
import { connectWallet, signIn, signWith } from "@/lib/wallet";
import { PriceManager } from "./PriceManager";
import { SellerEscrow } from "./SellerEscrow";
import { useT } from "./Lang";
import { ReceiptHash } from "./ReceiptHash";
import { submitTx } from "@/lib/submit";

const CURRENCIES = ["EUR", "GBP", "BRL", "MXN", "ARS", "CHF", "CAD", "THB"];
const LIVE_RAILS = ["demo", "paypal"]; // the ones registered on the contract
const USDC = new Asset("USDC", USDC_ISSUER);

type Order = { intentId: number; offerId: number; recipient: string; amount: string; fiatDue: string; currency: string; expires: number; disputed: boolean };
type Mine = { id: number; currency: string; available: number; locked: number; bond: number; price: number; fills: number; avgMin: number | null; lost: number; premiumBps: number | null; paused: boolean; sold: number; expires: number; optimistic: number | null; depositBps: number };

// a test wallet made on /withdraw signs here, in the page, as a real wallet would in its popup
let testKey: { pub: string; sign: (xdr: string) => string } | null = null;
const sign = async (xdr: string, address: string) =>
  testKey?.pub === address ? { signedTxXdr: testKey.sign(xdr), signerAddress: address } : signWith(address, xdr);

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function SellForm({ withdraw: w24 }: { withdraw?: { token: string; txid: string; account: string; amount?: string; currency?: string } } = {}) {
  const t = useT();
  const [addr, setAddr] = useState("");
  const [usdc, setUsdc] = useState<number | null>(null);
  const [mode, setMode] = useState<"sell" | "cashout">(w24 ? "cashout" : "sell");
  const [currency, setCurrency] = useState(w24?.currency && /^[A-Z]{3}$/.test(w24.currency) ? w24.currency : "EUR");
  const [fairOf, setFairOf] = useState<{ c: string; v: number | null }>({ c: "", v: null });
  const fair = fairOf.c === currency ? fairOf.v : null;
  // null until the seller types: the default follows the oracle and the mode (selling earns a
  // small premium; cashing out takes the oracle rate so it fills fast)
  const [priceEdit, setPrice] = useState<string | null>(null);
  const price = priceEdit ?? (fair ? (fair * (mode === "sell" ? 1.01 : 1)).toFixed(4) : "");
  const [amount, setAmount] = useState(w24?.amount ?? "100");
  const [rail, setRail] = useState("demo");
  const [payee, setPayee] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const [mine, setMine] = useState<Mine[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [topic, setTopic] = useState("");
  // the topic is a MAC of the account, given only after a SEP-10 sign-in as that account
  async function getTopic() {
    try {
      const token = await signIn(addr, async (xdr) => (await sign(xdr, addr)).signedTxXdr);
      const r = await fetch("/api/ntfy", { headers: { authorization: `Bearer ${token}` } }).then((x) => x.json());
      if (!r.topic) throw new Error(r.error ?? "no topic");
      setTopic(r.topic);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }
  const [now, setNow] = useState(0);
  const [minOrder, setMinOrder] = useState("1");
  const [maxOrder, setMaxOrder] = useState("");
  const [gated, setGated] = useState(true);
  const [floating, setFloating] = useState(true);
  const [premiumEdit, setPremium] = useState<string | null>(null);
  const premium = premiumEdit ?? (mode === "sell" ? "1" : "0");
  const [policy, setPolicy] = useState({ anchor: "", bondBps: 0 });
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [notify, setNotify] = useState(false);
  const seen = useRef<Set<number> | null>(null);

  useEffect(() => {
    fetch(`/api/fair?c=${currency}`).then((r) => r.json()).then((j) => setFairOf({ c: currency, v: j.fair ?? null }));
  }, [currency]);
  const pickMode = (m: "sell" | "cashout") => { setMode(m); setPrice(null); setPremium(null); };
  const pickCurrency = (c: string) => { setCurrency(c); setPrice(null); };
  // the PayPal recipe proves US dollar payments only
  const currencies = rail === "paypal" ? ["USD"] : CURRENCIES;
  const pickRail = (r: string) => { setRail(r); if ((r === "paypal") !== (currency === "USD")) pickCurrency(r === "paypal" ? "USD" : "EUR"); };

  async function refresh(a = addr) {
    if (!a) return;
    try {
      const acct = await new Horizon.Server(HORIZON_URL).loadAccount(a);
      const b = acct.balances.find((x) => "asset_code" in x && x.asset_code === "USDC");
      setUsdc(b ? Number(b.balance) : 0);
    } catch { setUsdc(null); }
    // the orders take seconds longer to read: a new offer shows (and can be taken back) without waiting for them
    const [, i] = await Promise.all([
      fetch(`/api/offers?seller=${a}`).then((r) => r.json()).then((o) => { setMine(o.offers ?? []); setPolicy({ anchor: o.anchor ?? "", bondBps: o.bondBps ?? 0 }); }),
      fetch(`/api/intents?seller=${a}`).then((r) => r.json()),
    ]);
    const list: Order[] = i.intents ?? [];
    // a browser notification for each order that was not there on the last check
    if (seen.current && Notification?.permission === "granted") {
      for (const x of list) if (!seen.current.has(x.intentId)) new Notification(`Titian order #${x.intentId}`, { body: `Expect ${x.fiatDue} ${x.currency} for ${Number(x.amount) / 1e7} USDC` });
    }
    seen.current = new Set(list.map((x) => x.intentId));
    setOrders(list);
    setNow(Date.now() / 1000);
  }

  useEffect(() => {
    if (!addr || !notify) return;
    const t = setInterval(() => refresh(), 20_000);
    return () => clearInterval(t);
  }, [addr, notify]); // eslint-disable-line react-hooks/exhaustive-deps

  async function enableNotify() {
    if (typeof Notification === "undefined") return setMsg({ ok: false, text: "This browser has no notifications: use the feed link instead." });
    if ((await Notification.requestPermission()) !== "granted") return setMsg({ ok: false, text: "Notifications are blocked for this site." });
    setNotify(true);
  }

  // the wallet's view of a withdrawal started by the test wallet on /withdraw
  const [w24Status, setW24Status] = useState<{ status: string; message?: string } | null>(null);
  // SEP-7: the wallet that opened /withdraw signs the offer itself, from a web+stellar:tx link or QR
  const [sep7Mode, setSep7Mode] = useState(false);
  const [sep7, setSep7] = useState<string | null>(null);
  // classic SEP-24: the wallet sends USDC to the anchor with a memo, the anchor lists it
  const [classic, setClassic] = useState<{ account: string; memo: string; amount: string } | null>(null);
  const [classicOpen, setClassicOpen] = useState(false);
  const classicStart = async () => {
    setMsg(null);
    const r = await fetch("/api/withdraw-classic", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ withdraw: w24?.token, currency, payee, amount }) }).then((x) => x.json());
    if (r.error) setMsg({ ok: false, text: r.error });
    else setClassic(r);
  };
  useEffect(() => {
    if (!w24) return;
    const saved = sessionStorage.getItem(`titian:test:${w24.account}`);
    if (!saved) return;
    const { secret, jwt } = JSON.parse(saved) as { secret: string; jwt: string };
    const kp = Keypair.fromSecret(secret);
    testKey = { pub: kp.publicKey(), sign: (xdr) => { const t = TransactionBuilder.fromXDR(xdr, PASSPHRASE); t.sign(kp); return t.toXDR(); } };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-off restore from sessionStorage after hydration
    setAddr(kp.publicKey());
    refresh(kp.publicKey());
    const poll = () => fetch(`/sep24/transaction?id=${w24.txid}`, { headers: { authorization: `Bearer ${jwt}` } }).then((r) => r.json()).then((j) => j.transaction && setW24Status(j.transaction)).catch(() => {});
    poll();
    const t = setInterval(poll, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function connect() {
    try {
      const a = await connectWallet();
      setAddr(a);
      refresh(a);
    } catch (e) { setMsg({ ok: false, text: `Wallet: ${(e as Error).message ?? e}` }); }
  }

  async function run(label: string, f: () => Promise<{ text: string; hash?: string }>) {
    setBusy(label); setMsg(null);
    try {
      const r = await f();
      setMsg({ ok: true, ...r });
      refresh();
    } catch (e) { setMsg({ ok: false, text: friendly(e) }); }
    setBusy("");
  }

  const getTestUsdc = () => run("swap", async () => {
    const h = new Horizon.Server(HORIZON_URL);
    const acct = await h.loadAccount(addr);
    const tb = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).setTimeout(120);
    if (!acct.balances.some((b) => "asset_code" in b && b.asset_code === "USDC")) tb.addOperation(Operation.changeTrust({ asset: USDC }));
    tb.addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "1500", destination: addr, destAsset: USDC, destAmount: "200" }));
    const { signedTxXdr } = await sign(tb.build().toXDR(), addr);
    const res = await submitTx(h, TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE));
    return { text: "Swapped testnet XLM for 200 USDC on the Stellar DEX.", hash: res.hash };
  });

  const createOffer = () => run("offer", async () => {
    if (w24 && addr !== w24.account) throw new Error(`Connect the account that started this withdrawal (${w24.account.slice(0, 4)}…${w24.account.slice(-4)}).`);
    const s = await fetch("/api/seal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payee, withdraw: w24?.token }) }).then((r) => r.json());
    if (s.error) throw new Error(s.error);
    const c = await walletClient(addr, (x) => sign(x, addr));
    const tx = await c.create_offer({
      seller: addr,
      amount: BigInt(Math.round(Number(amount) * 1e7)),
      currency,
      price_e7: floating ? 0n : BigInt(Math.round(Number(price) * 1e7)),
      provider: rail,
      payee_hash: Buffer.from(s.hash, "hex"),
      payee_box: Buffer.from(s.box, "hex"),
      terms: {
        min_order: BigInt(Math.round((Number(minOrder) || 0) * 1e7)),
        max_order: BigInt(Math.round((Number(maxOrder) || 0) * 1e7)),
        gate: gated ? policy.anchor || ANCHOR_ACCOUNT : undefined, // the policy may still be loading when a quick hand clicks
        premium_bps: floating ? Math.round(Number(premium) * 100) : undefined,
      },
    });
    if (sep7Mode) {
      const xdr = tx.built!.toXDR();
      const uri = `web+stellar:tx?xdr=${encodeURIComponent(xdr)}&network_passphrase=${encodeURIComponent(PASSPHRASE)}&msg=${encodeURIComponent(`Titian: list ${amount} USDC as a cash-out offer`)}`;
      // ponytail: no QR, a Soroban transaction this size (~2.9 kB) does not fit in one
      setSep7(uri);
      return { text: "Open the link with the wallet that started this withdrawal: it signs and submits the offer as built here, and your wallet's withdrawal status follows it." };
    }
    const sent = await tx.signAndSend();
    return {
      text: mode === "cashout"
        ? `Cash-out #${sent.result} is live. When a buyer pays ${Number(amount) * Number(price) > 0 ? (Number(amount) * Number(price)).toFixed(2) : ""} ${currency} into your account and proves it, they get your USDC.`
        : `Offer #${sent.result} is live. Buyers can see it now.`,
      hash: sent.sendTransactionResponse?.hash,
    };
  });

  // with no order open, close the offer and take back the bond too; otherwise take what is free
  const withdraw = (o: Mine) => run(`w${o.id}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    if (o.locked === 0) {
      const sent = await (await c.close_offer({ offer_id: BigInt(o.id) })).signAndSend();
      return { text: `Closed offer #${o.id}: ${o.available + o.bond} USDC back, bond included.`, hash: sent.sendTransactionResponse?.hash };
    }
    const sent = await (await c.withdraw({ offer_id: BigInt(o.id), amount: BigInt(Math.round(o.available * 1e7)) })).signAndSend();
    return { text: `Withdrew ${o.available} USDC from offer #${o.id}. The bond comes back when its open orders finish.`, hash: sent.sendTransactionResponse?.hash };
  });

  const pause = (o: Mine) => run(`p${o.id}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    const sent = await (await c.set_paused({ offer_id: BigInt(o.id), paused: !o.paused })).signAndSend();
    return { text: o.paused ? `Offer #${o.id} takes orders again.` : `Offer #${o.id} is paused: no new orders until you resume it.`, hash: sent.sendTransactionResponse?.hash };
  });

  // ponytail: one fixed 6-hour window; a picker when sellers ask for another length
  const optimistic = (o: Mine) => run(`o${o.id}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    const sent = await (await c.set_optimistic({ offer_id: BigInt(o.id), window: BigInt(o.optimistic ? 0 : 6 * 3600) })).signAndSend();
    return {
      text: o.optimistic
        ? `Offer #${o.id} needs a proof again for new orders.`
        : `Offer #${o.id} accepts "I paid" without a proof: you have 6 hours to dispute each one, or it releases to the buyer.`,
      hash: sent.sendTransactionResponse?.hash,
    };
  });

  // ponytail: one fixed 5%; a picker when sellers ask for another size (the contract allows up to 10%)
  const deposit = (o: Mine) => run(`b${o.id}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    const sent = await (await c.set_buyer_deposit({ offer_id: BigInt(o.id), bps: o.depositBps ? 0 : 500 })).signAndSend();
    return {
      text: o.depositBps
        ? `Offer #${o.id} asks buyers for no deposit any more.`
        : `Offer #${o.id} now asks buyers for 5% of each order in USDC. They get it back when they pay or cancel in time; you keep it if they let the order run out.`,
      hash: sent.sendTransactionResponse?.hash,
    };
  });

  const addNote = (o: Order) => run(`n${o.intentId}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    const sent = await (await c.add_evidence({ by: addr, intent_id: BigInt(o.intentId), note: Buffer.from(notes[o.intentId] ?? "", "utf8") })).signAndSend();
    setNotes({ ...notes, [o.intentId]: "" });
    return { text: `Note added to order #${o.intentId} for the panel.`, hash: sent.sendTransactionResponse?.hash };
  });

  const release = (o: Order) => run(`r${o.intentId}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    const sent = await (await c.seller_release({ intent_id: BigInt(o.intentId) })).signAndSend();
    return { text: `Released order #${o.intentId} to the buyer.`, hash: sent.sendTransactionResponse?.hash };
  });

  const dispute = (o: Order) => run(`d${o.intentId}`, async () => {
    const c = await walletClient(addr, (x) => sign(x, addr));
    const sent = await (await c.dispute({ by: addr, intent_id: BigInt(o.intentId) })).signAndSend();
    return { text: `Order #${o.intentId} is frozen for the dispute panel.`, hash: sent.sendTransactionResponse?.hash };
  });

  const effective = floating ? (fair ?? 0) * (1 + (Number(premium) || 0) / 100) : Number(price);
  const delta = fair && effective ? ((effective - fair) / fair) * 100 : null;
  // a seller with 10 sales and no lost dispute posts half the bond (the contract decides)
  const trusted = !!mine[0] && mine[0].fills >= 10 && mine[0].lost === 0;
  const bondBps = trusted ? policy.bondBps / 2 : policy.bondBps;

  if (!addr) {
    return (
      <div className="panel centered">
        <h2>{t("Connect your wallet")}</h2>
        <p className="sub">Listing USDC needs a wallet that can sign on testnet: Varial (formerly Freighter), xBull, Lobstr, Albedo, Hana and others work.</p>
        <button className="btn light wide" onClick={connect}>{t("Connect a wallet")}</button>
        {w24 && (
          <button type="button" className="btn ghost wide mt" onClick={() => { setSep7Mode(true); setAddr(w24.account); refresh(w24.account); }}>
            {t("My wallet cannot sign here: give me a SEP-7 link")}
          </button>
        )}
        {w24 && !classicOpen && (
          <button type="button" className="btn ghost wide mt" onClick={() => setClassicOpen(true)}>
            {t("My wallet only sends USDC to the anchor")}
          </button>
        )}
        {w24 && classicOpen && !classic && (
          <div className="mt">
            <p className="hint">
              {t("Your wallet sends the USDC to Titian's anchor account, which lists it as a cash-out offer to your account. The anchor holds it until it is listed, a few seconds; if no buyer pays you within two days it goes back to your wallet.")}
            </p>
            <label htmlFor="ccur">{t("Currency")}</label>
            <select id="ccur" value={currency} onChange={(e) => pickCurrency(e.target.value)}>
              {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </select>
            <label htmlFor="cpayee">{t("Your account that buyers pay")}</label>
            <input id="cpayee" value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="IBAN, Pix key, CLABE…" />
            <label htmlFor="camt">USDC</label>
            <input id="camt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <button type="button" className="btn light wide mt" disabled={!payee.trim() || !Number(amount)} onClick={classicStart}>{t("Get payment instructions")}</button>
          </div>
        )}
        {classic && (
          <p className="okmsg mt" role="status">
            Go back to your wallet and confirm: it sends {classic.amount} USDC to {classic.account.slice(0, 4)}…{classic.account.slice(-4)} with
            the memo it reads from this withdrawal. Your wallet&apos;s status follows the payment and then the payout.
          </p>
        )}
        {msg && <p className="err" role="alert">{msg.text}</p>}
      </div>
    );
  }

  return (
    <div className="two">
      <section className="panel">
        {w24Status && (
          <p className="note" role="status" aria-live="polite">
            What your wallet sees (SEP-24 <code>/transaction</code>): <b>{w24Status.status}</b>
            {w24Status.message ? ` · ${w24Status.message}` : ""}
          </p>
        )}
        {!w24 && <p className="note"><a href="/withdraw">Or withdraw the way a wallet does (SEP-24) →</a></p>}
        <div className="mode" role="group" aria-label="What you want to do">
          <button type="button" aria-pressed={mode === "sell"} onClick={() => pickMode("sell")}>{t("Sell to buyers")}</button>
          <button type="button" aria-pressed={mode === "cashout"} onClick={() => pickMode("cashout")}>{t("Cash out to my bank")}</button>
        </div>
        <p className="sub mt">
          {mode === "sell"
            ? "Keep USDC on offer and earn a small spread. Buyers pay your account and prove it."
            : "Turn USDC into money in your bank account. Your USDC is offered at the oracle rate; whoever pays you gets it."}
        </p>
        <p className="sub">Wallet {short(addr)} holds {usdc ?? "–"} USDC.</p>
        {usdc !== null && usdc < Number(amount) && (
          <button className="btn ghost" onClick={getTestUsdc} disabled={!!busy}>{busy === "swap" ? "Swapping…" : "Get 200 testnet USDC"}</button>
        )}
        <div className="field">
          <label htmlFor="cur">Currency you want to receive</label>
          <select id="cur" value={currency} onChange={(e) => pickCurrency(e.target.value)}>
            {currencies.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="amt">USDC to {mode === "sell" ? "offer" : "cash out"}</label>
          <input id="amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <div className="mode" role="group" aria-label="How the price is set">
            <button type="button" aria-pressed={floating} onClick={() => setFloating(true)}>Follow the oracle</button>
            <button type="button" aria-pressed={!floating} onClick={() => setFloating(false)}>Fixed price</button>
          </div>
          {floating ? (
            <>
              <label htmlFor="price" className="mt">Premium over the oracle rate, %</label>
              <input id="price" inputMode="decimal" value={premium} onChange={(e) => setPremium(e.target.value)} />
            </>
          ) : (
            <>
              <label htmlFor="price" className="mt">Price ({currency} per USDC)</label>
              <input id="price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </>
          )}
          <span className="hint">
            {fair ? `Oracle rate ${fair.toFixed(4)}, so ${effective.toFixed(4)} now.${delta !== null ? ` You are ${Math.abs(delta).toFixed(1)}% ${delta >= 0 ? "above" : "below"} it; the limit is 3%.` : ""}` : "Loading the oracle rate…"}
            {floating ? " Your price moves with the rate, so the offer never goes stale." : " If the rate moves more than 3% away, buyers cannot order until you reprice."}
            {Number(amount) > 0 && effective > 0 ? ` About ${(Number(amount) * effective).toFixed(2)} ${currency} in total.` : ""}
          </span>
        </div>
        <div className="field">
          <label htmlFor="rail">How you get paid</label>
          <select id="rail" value={rail} onChange={(e) => pickRail(e.target.value)}>
            {Object.entries(RAILS).map(([k, r]) => <option key={k} value={k} disabled={!LIVE_RAILS.includes(k)}>{r.label}{LIVE_RAILS.includes(k) ? "" : " (needs a Reclaim provider)"}</option>)}
          </select>
          <span className="hint">{RAILS[rail].hint}</span>
        </div>
        <div className="field">
          <label htmlFor="payee">Your account on that rail</label>
          <input id="payee" placeholder={rail === "paypal" ? "PayPal email, exactly as PayPal shows it to the payer" : "IBAN, PIX key or account id, exactly as the app shows it"} value={payee} onChange={(e) => setPayee(e.target.value)} />
          <span className="hint">Stored on-chain only as a hash. Buyers see it after they reserve.</span>
        </div>
        <div className="field">
          <label htmlFor="minmax">Order size, USDC</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input id="minmax" aria-label="Smallest order" inputMode="decimal" value={minOrder} onChange={(e) => setMinOrder(e.target.value)} />
            <input aria-label="Largest order" inputMode="decimal" placeholder="no maximum" value={maxOrder} onChange={(e) => setMaxOrder(e.target.value)} />
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={Number(maxOrder) > 0 && Number(maxOrder) <= STARTER_MAX} onChange={(e) => { setMaxOrder(e.target.checked ? String(STARTER_MAX) : ""); if (e.target.checked) setMinOrder("1"); }} />
          {t("Welcome first-time buyers: orders of 1 to {n} USDC, no deposit. Buyers see your offer marked as a good first order.", { n: STARTER_MAX })}
        </label>
        <label className="check">
          <input type="checkbox" checked={gated} onChange={(e) => setGated(e.target.checked)} />
          Only buyers screened by Titian (it co-signs each order and rate-limits accounts). Off: anyone can reserve directly on-chain, and this site does not list it for buyers.
        </label>
        <p className="hint">
          You also lock a bond of {((Number(amount) || 0) * bondBps / 10_000).toFixed(2)} USDC ({bondBps / 100}%{trusted ? ", half rate for your record" : ""}). It comes back when you close the
          offer, minus 10% of any order the dispute panel rules you withheld. Sellers with 10 sales and no lost dispute post half.
        </p>
        <button className="btn light wide mt" disabled={!!busy || !payee.trim() || !Number(amount)} onClick={createOffer}>
          {busy === "offer" ? "Locking USDC…" : mode === "sell" ? `Lock ${amount} USDC and list it` : `Cash out ${amount} USDC`}
        </button>
        {!busy && (!payee.trim() || !Number(amount)) && <p className="hint">{!payee.trim() ? "Enter your account on that rail above to continue." : "Enter an amount to continue."}</p>}
        {sep7 && (
          <div className="note mt">
            <a href={sep7}>{t("Sign in my wallet (SEP-7)")}</a>{" "}
            <button type="button" className="linkish" onClick={() => navigator.clipboard?.writeText(sep7)}>{t("Copy the link")}</button>
          </div>
        )}
        {msg && (
          <p className={msg.ok ? "okmsg" : "err"} role="status">
            {msg.text} {msg.hash && <a href={`${EXPERT}/tx/${msg.hash}`} target="_blank" rel="noreferrer">View transaction</a>}
          </p>
        )}
      </section>

      <div style={{ display: "grid", gap: 24 }}>
        <section className="panel">
          <h2>Orders to check</h2>
          <p className="sub">Buyers who reserved your USDC. Most settle by themselves when the proof arrives.</p>
          {orders.length === 0 && <p className="sub">No open orders right now.</p>}
          <p className="note">
            {notify ? "Checking every 20 seconds; a notification appears for each new order." : (
              <button type="button" className="linkish" style={{ marginTop: 0 }} onClick={enableNotify}>Notify me of new orders in this browser</button>
            )}{" "}
            {topic ? (
              <>On your phone, subscribe to <code>{topic}</code> in the free <a href="https://ntfy.sh" target="_blank" rel="noreferrer">ntfy</a> app
              (<a href={`https://ntfy.sh/${topic}`} target="_blank" rel="noreferrer">open</a>). Keep it private: anyone with it can read your alerts.</>
            ) : (
              <button type="button" className="linkish" style={{ marginTop: 0 }} onClick={getTopic}>Get phone alerts (sign in with your wallet)</button>
            )} Or follow <a href={`/api/feed?seller=${addr}`} target="_blank" rel="noreferrer">your order feed</a> in a feed reader, or pipe it to Telegram or email with IFTTT or Zapier.
          </p>
          {orders.map((o) => (
            <div key={o.intentId} className="order">
              <div className="top-line">
                <span>#{o.intentId}: {o.fiatDue} {o.currency} for {Number(o.amount) / 1e7} USDC</span>
                {o.disputed ? <span className="tag hot">in dispute</span> : <span className="tag">{Math.max(0, Math.round((o.expires - now) / 60))} min left</span>}
              </div>
              <span className="hint" style={{ fontSize: "0.8rem", color: "#9ba19f" }}>Buyer {short(o.recipient)}. Check your account before releasing.</span>
              {o.disputed && (
                <div style={{ display: "flex", gap: 8 }}>
                  <input aria-label={`Note for the panel on order ${o.intentId}`} placeholder="Note for the panel (public)" maxLength={500} value={notes[o.intentId] ?? ""} onChange={(e) => setNotes({ ...notes, [o.intentId]: e.target.value })} />
                  <ReceiptHash onHash={(l) => setNotes({ ...notes, [o.intentId]: ((notes[o.intentId] ?? "") ? notes[o.intentId] + " · " : "") + l })} />
                  <button className="btn ghost" disabled={!!busy || !(notes[o.intentId] ?? "").trim()} onClick={() => addNote(o)}>Add note</button>
                </div>
              )}
              <div className="actions">
                <button className="btn light" disabled={!!busy} onClick={() => release(o)}>{busy === `r${o.intentId}` ? "Releasing…" : `${o.fiatDue} ${o.currency} arrived: release`}</button>
                {!o.disputed && <button className="btn ghost" disabled={!!busy} onClick={() => dispute(o)}>{busy === `d${o.intentId}` ? "Freezing…" : "Dispute"}</button>}
              </div>
            </div>
          ))}
        </section>
        <section className="panel">
          <h2>Your offers</h2>
          {mine[0] && (
            <p className="sub">
              Your record: {mine[0].fills} sale{mine[0].fills === 1 ? "" : "s"}
              {mine[0].avgMin !== null ? `, released in ${Math.max(1, mine[0].avgMin)} min on average` : ""}, {mine[0].lost} dispute{mine[0].lost === 1 ? "" : "s"} lost. Buyers see this next to your offers.
            </p>
          )}
          {mine.length === 0 && <p className="sub">Nothing listed from this wallet yet.</p>}
          {mine.map((o) => (
            <div key={o.id} className="order">
              <div className="top-line">
                <span>
                  #{o.id}: {o.available} USDC at {o.price.toFixed(4)} {o.currency}
                  {o.premiumBps !== null ? ` (oracle ${o.premiumBps >= 0 ? "+" : ""}${o.premiumBps / 100}%)` : ""}
                  {o.locked ? `, ${o.locked} in orders` : ""}{o.bond ? `, bond ${o.bond}` : ""}{o.sold ? `, ${o.sold} sold` : ""}
                </span>
                {o.paused && <span className="tag">paused</span>}
                {o.depositBps > 0 && <span className="tag">{o.depositBps / 100}% deposit</span>}
                {o.optimistic && <span className="tag">optimistic {o.optimistic / 3600}h</span>}
              </div>
              {o.expires > 0 && (
                <span className="hint" style={{ fontSize: "0.8rem", color: "#9ba19f" }}>
                  A remittance: if nobody buys it by {new Date(o.expires * 1000).toUTCString()}, anyone can refund it to you. <a href={`/r/offer/${o.id}`}>Track it</a>
                </span>
              )}
              <div className="actions">
                <button className="btn ghost" style={{ padding: "6px 10px", fontSize: "0.8rem" }} disabled={!!busy} onClick={() => pause(o)}>
                  {busy === `p${o.id}` ? "Saving…" : o.paused ? "Resume orders" : "Pause (I am away)"}
                </button>
                <button className="btn ghost" style={{ padding: "6px 10px", fontSize: "0.8rem" }} disabled={!!busy} onClick={() => optimistic(o)}
                  title="For rails with no zkTLS provider yet: a buyer's &quot;I paid&quot; releases after 6 hours unless you dispute it">
                  {busy === `o${o.id}` ? "Saving…" : o.optimistic ? "Require a proof again" : "Accept \"I paid\" (6 h to object)"}
                </button>
                <button className="btn ghost" style={{ padding: "6px 10px", fontSize: "0.8rem" }} disabled={!!busy} onClick={() => deposit(o)}
                  title="Stops buyers from locking your USDC for an hour for free. Only buyers who already hold some USDC can order.">
                  {busy === `b${o.id}` ? "Saving…" : o.depositBps ? "Stop asking for a deposit" : "Ask buyers for a 5% deposit"}
                </button>
                <button className="btn ghost" style={{ padding: "6px 10px", fontSize: "0.8rem" }} disabled={!!busy || (o.available === 0 && o.locked > 0)} onClick={() => withdraw(o)}>
                  {busy === `w${o.id}` ? "Withdrawing…" : o.locked === 0 ? "Close, take all back" : "Withdraw free USDC"}
                </button>
              </div>
            </div>
          ))}
          <p className="note">
            Reserved USDC stays locked until the buyer proves payment, you release it, or the hour runs out. A remittance you sent
            shows here too: it is a cash-out offer in your name until a buyer pays your recipient.
          </p>
          {addr && <p className="note"><a href={`/back?seller=${addr}`}>{t("New seller? Ask people who know you to back you: share this page with them.")}</a></p>}
          <SellerEscrow addr={addr} offers={mine} />
          <PriceManager addr={addr} offers={mine.filter((o) => o.premiumBps !== null).map((o) => o.id)} sign={sign} onDone={() => refresh(addr)} />
        </section>
      </div>
    </div>
  );
}

function friendly(e: unknown) {
  const m = String((e as Error)?.message ?? e);
  if (m.includes("#3)")) return "That price is more than 3% away from the oracle rate. Move it closer.";
  if (m.includes("#33)")) return "The stake is below the pool's minimum.";
  if (m.includes("#47)")) return "Too few price feeds agree right now. Try again shortly.";
  if (m.includes("#48)")) return "The price feeds disagree with each other, so listing this currency is paused.";
  if (m.includes("#49)")) return "USDC is off its 1.00 peg on the price feeds, so listing is paused.";
  if (m.includes("#2)")) return "Check the amounts: the largest order must be at least the smallest.";
  if (m.includes("#4)")) return "The oracle has no rate for that currency on testnet.";
  if (/balance|underfunded|#10\)/i.test(m)) return "Not enough USDC in this wallet.";
  return m.slice(0, 240);
}
