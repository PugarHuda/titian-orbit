"use client";
// The whole product in one run, for a judge with two minutes: a test wallet buys USDC with a
// bank-transfer proof, tries five ways to cheat the contract, opens a dispute, and cashes out
// through SEP-6, Gaian and the anchor's Fystack treasury. Every step calls the same public endpoints a wallet or the app uses, and
// links what it did on-chain.
import { useState } from "react";
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { EXPERT, HORIZON_URL, PASSPHRASE, USDC_ISSUER } from "@/lib/config";
import { signIn } from "@/lib/wallet";
import { useT } from "./Lang";
import { submitTx } from "@/lib/submit";
import { askEscrow, edited, VERDICTS } from "@/lib/probe";

type Row = { title: string; text: string; ok?: boolean; link?: [string, string] };
type Offer = { id: number; provider: string; seller: string; currency: string; available: number; min: number; max: number; paused: boolean; gated: boolean };
type Offers = { offers: Offer[]; jurorStake?: number; pool?: string[] };
const ATTACKS = ["underpay", "stranger", "other", "old", "forge"] as const;

// an answer that never comes ends the run with a reason, where it used to spin for good; the slowest call, a cash-out, has 120 s
const ask = (url: string, o?: RequestInit) => fetch(url, { ...o, signal: AbortSignal.timeout(130_000) }).catch((e: Error) => {
  throw new Error(`${new URL(url, location.href).pathname} ${e.name === "TimeoutError" ? "did not answer in two minutes" : "could not be reached"}; run it again in a minute`);
});
// a timed-out or crashed function answers with an empty or HTML body: say which call and its status
const body = async (x: Response) => {
  const t = await x.text();
  try { return JSON.parse(t); } catch { throw new Error(`${new URL(x.url).pathname} answered HTTP ${x.status}${t ? "" : " with no body"}; run it again in a minute`); }
};
const post = async <T,>(url: string, b: unknown): Promise<T> => {
  const r = await ask(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(body);
  if (r.error) throw new Error(r.error);
  return r;
};

export function JudgeTour() {
  const t = useT();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const add = (r: Row) => setRows((x) => [...x, r]);

  async function run() {
    setRows([]); setErr(""); setBusy(true);
    fetch("/api/liquidity", { method: "POST" }).catch(() => {}); // tops the demo EUR float up if it runs low
    try {
      // 1. a wallet, as a new user would have
      const kp = Keypair.random();
      const h = new Horizon.Server(HORIZON_URL);
      const usdc = new Asset("USDC", USDC_ISSUER);
      if (!(await ask(`https://friendbot.stellar.org?addr=${kp.publicKey()}`)).ok) throw new Error("Friendbot did not fund the account, try again");
      const setup = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(Operation.changeTrust({ asset: usdc }))
        .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: kp.publicKey(), destAsset: usdc, destAmount: "20" }))
        .setTimeout(120).build();
      setup.sign(kp);
      await submitTx(h, setup);
      const jwt = await signIn(kp.publicKey(), async (xdr) => { const t = TransactionBuilder.fromXDR(xdr, PASSPHRASE); t.sign(kp); return t.toXDR(); });
      add({ title: "Test wallet", text: `${kp.publicKey().slice(0, 6)}… funded, 20 test USDC from the DEX, signed in with SEP-10.`, ok: true, link: [`${EXPERT}/account/${kp.publicKey()}`, "account"] });

      // 2. reserve a seller's USDC
      const { offers, jurorStake = 10, pool = [] } = await ask("/api/offers").then(body) as Offers;
      const fit = (n: number) => offers.find((o) => o.currency === "EUR" && o.gated && !o.paused && o.available >= n && n >= o.min && (!o.max || n <= o.max));
      const offer = fit(5);
      if (!offer) throw new Error("no EUR seller can fill 5 USDC right now");
      const i = await post<{ intentId: number; fiatDue: string; currency: string; payee: string; hash?: string }>("/api/reserve", { token: jwt, offerId: offer.id, amount: "5" });
      add({ title: "Reserve", text: `Order #${i.intentId}: 5 USDC locked for an hour. Pay ${i.fiatDue} ${i.currency} to ${i.payee}.`, ok: true, link: i.hash ? [`${EXPERT}/tx/${i.hash}`, "transaction"] : undefined });

      // 3. five ways to cheat; the contract refuses each, and says which check failed
      for (const a of ATTACKS) {
        const v = await post<{ attack: string; verdict: string }>("/api/tamper", { intentId: i.intentId, attack: a, token: jwt });
        add({ title: `Cheat: ${v.attack}`, text: `Contract: ${v.verdict}`, ok: !v.verdict.startsWith("accepted") });
      }

      // 4. the honest proof settles it
      const p = await post<{ hash: string }>("/api/prove-demo", { intentId: i.intentId });
      add({ title: "Prove", text: "A signed record of the transfer (the demo rail; the PayPal rail is the real one) settles the order. The anchor's relayer sent it, not the buyer: whoever submits a proof, the USDC can only go to the order's recipient, so a stolen or front-run proof pays the same buyer.", ok: true, link: [`${EXPERT}/tx/${p.hash}`, "settlement"] });

      // the demo bank's key is ours, so put a proof we could not have signed in front of the same contract
      const pp = offers.find((o) => o.provider === "paypal");
      if (pp) {
        const real = await ask("/proofs/paypal.json").then(body);
        const [genuine, altered] = await Promise.all([askEscrow(real, pp.id), askEscrow(edited(real), pp.id)]);
        add({ title: "A real PayPal proof", text: `Reclaim's public attestor signed this one, for a PayPal sandbox payment. Contract: ${VERDICTS[genuine] ?? `error ${genuine}`}. With one digit changed: ${VERDICTS[altered] ?? `error ${altered}`}.`, ok: genuine === 13 && altered === 11, link: ["/rails", "who each rail trusts"] });
      }

      // 5. a second order where the buyer says the proof fails: frozen for the panel
      const j = await post<{ intentId: number }>("/api/reserve", { token: jwt, offerId: (fit(2) ?? offer).id, amount: "2" });
      const d = await post<{ hash?: string }>("/api/dispute", { token: jwt, intentId: j.intentId });
      add({ title: "Dispute", text: `Order #${j.intentId} frozen: a staked 2-of-3 panel now decides, buyer or seller, nowhere else.`, ok: true, link: d.hash ? [`${EXPERT}/tx/${d.hash}`, "transaction"] : ["/disputes", "disputes"] });

      // 6. who decides it: the staked pool. The tour does not join it: a new juror cannot leave
      // for an hour (anti-sybil warm-up), so every run would leave an idle juror behind.
      add({ title: "Juror", text: `${pool.length} staked jurors, ${jurorStake} USDC each, are drawn for disputes by stake. Anyone can join from Disputes; a juror is drawn only after a one-hour warm-up and cannot leave during it.`, ok: true, link: ["/disputes", "disputes"] });

      // 7. cash out the way an API wallet does it (SEP-6): USDC to the anchor with a memo
      const auth = { authorization: `Bearer ${jwt}` };
      const w = await ask("/sep6/withdraw?asset_code=USDC&funding_method=PIX&amount=5&dest=" + encodeURIComponent(`pix:judge-${Date.now()}@titian.demo`), { headers: auth }).then(body);
      if (w.error) throw new Error(w.error);
      const pay = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(Operation.payment({ destination: w.account_id, asset: usdc, amount: "5" }))
        .addMemo(Memo.hash(Array.from(atob(w.memo), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")))
        .setTimeout(60).build();
      pay.sign(kp);
      await submitTx(h, pay);
      let s = { status: "pending_user_transfer_start", message: "", more_info_url: "" };
      for (let k = 0; k < 20 && s.status === "pending_user_transfer_start"; k++) {
        await new Promise((r) => setTimeout(r, 3000));
        s = (await ask(`/sep6/transaction?id=${w.id}`, { headers: auth }).then(body)).transaction;
      }
      add({ title: "Cash out (SEP-6)", text: `${s.status.replaceAll("_", " ")}: ${s.message}`, ok: s.status === "pending_external", link: s.more_info_url ? [s.more_info_url, "offer"] : undefined });

      // 8. no local buyer at all: pay a PIX QR code straight from the wallet through Gaian
      const g = await ask("/api/gaian", { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ action: "order", country: "BR" }) }).then(body);
      if (g.error) {
        add({ title: "Pay a PIX QR (Gaian)", text: `Not run: ${g.error}`, ok: undefined });
      } else {
        const gt = TransactionBuilder.fromXDR(g.xdr, PASSPHRASE);
        gt.sign(kp);
        const sent = await submitTx(h, gt);
        const st = await post<{ statusLabel: string }>("/api/gaian", { action: "settle", orderId: g.orderId, hash: sent.hash });
        add({ title: "Pay a PIX QR (Gaian)", text: `${g.usdc} USDC paid a ${g.fiat} ${g.fiatCurrency} PIX code through Gaian's sandbox (payout simulated): ${st.statusLabel}.`, ok: st.statusLabel === "completed", link: [`${EXPERT}/tx/${sent.hash}`, "payment"] });
      }

      // 9. the anchor's way: the USDC goes into Fystack MPC custody, the anchor pays the QR
      //    through Gaian, and Fystack's policy decides the treasury's refill of the anchor
      const q = await ask("/api/cashout", { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ action: "quote", country: "BR" }) }).then(body);
      if (q.error) {
        add({ title: "Cash out to a QR (Fystack + Gaian)", text: `Not run: ${q.error}`, ok: undefined });
      } else {
        const dep = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
          .addOperation(Operation.payment({ destination: q.to, asset: usdc, amount: q.usdc }))
          .addMemo(Memo.text(q.memo))
          .setTimeout(60).build();
        dep.sign(kp);
        const d = await submitTx(h, dep);
        add({ title: "Into the treasury (Fystack)", text: `${q.usdc} USDC sent to the anchor's Fystack MPC wallet ${q.to.slice(0, 6)}… with memo ${q.memo}, for a ${q.fiat} ${q.fiatCurrency} PIX code.`, ok: true, link: [`${EXPERT}/tx/${d.hash}`, "deposit"] });
        const c = await post<{ deposit: { status: string }; payment: string; gaian: { statusLabel: string }; usdc: string; refill: { status: string; auto_approved?: boolean; error?: string } }>("/api/cashout", { action: "settle", memo: q.memo, hash: d.hash });
        add({ title: "Paid out (Gaian)", text: `Fystack credited the deposit (${c.deposit.status}); the anchor paid the PIX code with ${c.usdc} USDC through Gaian: ${c.gaian.statusLabel}.`, ok: c.gaian.statusLabel === "completed", link: [`${EXPERT}/tx/${c.payment}`, "payment"] });
        const rf = c.refill;
        add({ title: "Treasury refill (Fystack policy)", text: rf.error ? (/blocked by workspace policy/.test(rf.error) ? `Fystack's policy blocked this refill: ${(/Rule: ([^\n]+)/.exec(rf.error)?.[1] ?? "a treasury rule").toLowerCase()}, and today's cap is used up. The rule doing its job: the payout above was not affected, and refills resume when the 24-hour window clears.` : `Refill failed: ${rf.error}`) : rf.auto_approved ? `Fystack's policy approves small refills to the anchor's account, so no person signs this ${c.usdc} USDC refill (status when checked: ${rf.status.replaceAll("_", " ").toLowerCase()}).` : `Refill of ${c.usdc} USDC is ${rf.status.replaceAll("_", " ").toLowerCase()}: Fystack waits for the approval group before treasury money moves.`, ok: !rf.error || /blocked by workspace policy/.test(rf.error), link: ["/api/treasury", "treasury"] });
      }

      // last: give the test wallet's leftover USDC back to the demo seller, so the next run finds liquidity
      const left = (await h.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance;
      if (left && Number(left) > 0) {
        const back = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
          .addOperation(Operation.payment({ destination: offer.seller, asset: usdc, amount: left }))
          .setTimeout(60).build();
        back.sign(kp);
        const sent = await submitTx(h, back);
        add({ title: "Recycle", text: `The test wallet's ${Number(left)} leftover USDC went back to the demo seller, so the next run finds the same liquidity.`, ok: true, link: [`${EXPERT}/tx/${sent.hash}`, "transaction"] });
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <button type="button" className="btn light wide" disabled={busy} onClick={run}>{t(busy ? "Running on testnet…" : rows.length ? "Run it again" : "Run the whole tour")}</button>
      <ol className="checks mt" aria-live="polite">
        {rows.map((r, k) => (
          <li key={k} className={r.ok === false ? "no" : r.ok ? "yes" : undefined}>
            <b>{t(r.title)}</b> {r.text}{" "}
            {r.link && <a href={r.link[0]} target="_blank" rel="noreferrer">{t(r.link[1])}</a>}
          </li>
        ))}
      </ol>
      {busy && <p className="note">{t("Each step waits for Stellar testnet; the whole tour takes about two minutes.")}</p>}
      {err && <p className="err" role="alert">{err}</p>}
    </section>
  );
}
