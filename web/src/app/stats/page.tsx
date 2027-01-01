import { connection } from "next/server";
import { contract } from "@stellar/stellar-sdk";
import { PASSPHRASE, RPC_URL } from "@/lib/config";
import { gaianRates } from "@/lib/gaian";
import { stats } from "@/lib/stats";
import { treasuryReady, treasuryStatus } from "@/lib/treasury";

export const metadata = { title: "The numbers, from the chain · Titian" };

// The app moved to v1.8 on 2026-12-30; the v1.7 contract keeps its history (every order,
// proof and ruling until then), shown here beside the live one.
const V17 = "CBHIDPNA2ZPH5YHLXFFEBHEMBR7GTCNEPKRMWNYAGIXQOQE3CTI6IJBK";
// corridors the Reflector forex oracle prices on testnet; Gaian's rates fill in the rest
const REFLECTOR = ["EUR", "GBP", "BRL", "MXN", "ARS", "CHF", "CAD", "THB"];

async function v13() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (await contract.Client.from({ contractId: V17, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE })) as any;
    const t = (await c.totals()).result as { orders: number; settled: number; disputes: number };
    return { offers: Number((await c.offer_count()).result), orders: Number(t.orders), settled: Number(t.settled), disputes: Number(t.disputes) };
  } catch {
    return null;
  }
}

const f = (x: number, d = 2) => x.toLocaleString("en", { maximumFractionDigits: d });

export default async function Stats() {
  await connection();
  const [s, rates, tr, v] = await Promise.all([
    stats(),
    gaianRates().catch(() => ({} as Awaited<ReturnType<typeof gaianRates>>)),
    treasuryReady() ? treasuryStatus().catch(() => null) : null,
    v13(),
  ]);
  const res = tr ? JSON.parse(tr.reserves.payload) : null;
  const w = s.week;
  const r = s.reserves;
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Last 7 days, from contract events</p>
        <h1 suppressHydrationWarning data-i18n="">Numbers</h1>
        <p className="lede" suppressHydrationWarning data-i18n="statsLede">Every figure here is read from the escrow contract on Stellar testnet when you load the page. Nothing is self-reported.</p>
      </div>
      <div className="stat-grid">
        <div className="stat"><b>{w.settled}</b><span><span suppressHydrationWarning data-i18n="statSettledA">orders settled, of</span> {w.orders} <span suppressHydrationWarning data-i18n="statSettledB">opened</span></span></div>
        <div className="stat"><b>{f(w.volume)}</b><span suppressHydrationWarning data-i18n="">USDC released to buyers</span></div>
        <div className="stat"><b>{w.medianMinutes === null ? "–" : `${f(w.medianMinutes, 1)} min`}</b><span suppressHydrationWarning data-i18n="">median time from reserving to release</span></div>
        <div className="stat"><b>{w.settled ? `${Math.round((w.byProof / w.settled) * 100)}%` : "–"}</b><span suppressHydrationWarning data-i18n="">released by a bank proof, no human involved</span></div>
        <div className="stat"><b>{w.disputes}</b><span><span suppressHydrationWarning data-i18n="statDisputesA">disputes;</span> {w.byPanel} <span suppressHydrationWarning data-i18n="statDisputesB">decided by the panel,</span> {f(w.slashed)} <span suppressHydrationWarning data-i18n="statDisputesC">USDC of bonds slashed;</span> {w.byClaim} <span suppressHydrationWarning data-i18n="statDisputesD">released after an unanswered &quot;I paid&quot;</span></span></div>
        <div className="stat"><b>{w.remittances}</b><span suppressHydrationWarning data-i18n="">remittances turned into cash-out offers</span></div>
        <div className="stat"><b>{s.withdrawals.count}</b><span><span suppressHydrationWarning data-i18n="statWithdrawA">SEP-24 withdrawals listed as cash-out offers (all time),</span> {f(s.withdrawals.sold)} <span suppressHydrationWarning data-i18n="statWithdrawB">USDC paid out to bank accounts</span></span></div>
        <div className="stat"><b>{s.live.offers}</b><span><span suppressHydrationWarning data-i18n="statOffersA">offers taking orders, from</span> {s.live.sellers} <span suppressHydrationWarning data-i18n="statOffersB">sellers</span></span></div>
        <div className="stat"><b>{s.live.jurors}</b><span suppressHydrationWarning data-i18n="">staked jurors in the dispute pool</span></div>
      </div>

      <p className="note">
        <span suppressHydrationWarning data-i18n="attestorA">Reclaim&apos;s public attestor (the PayPal rail&apos;s signer, 0x2448…9072):</span>{" "}
        <b className={s.attestor.up ? "okmsg" : "err"}>{s.attestor.up ? <><span suppressHydrationWarning data-i18n="">reachable</span>{`, ${s.attestor.ms} ms`}</> : <span suppressHydrationWarning data-i18n="">not reachable right now</span>}</b>.{" "}
        <span suppressHydrationWarning data-i18n="attestorB">If it is down, proofs wait and orders expire back to the seller; no USDC moves without a valid signature.</span>{" "}
        <a href="/rails" suppressHydrationWarning data-i18n="">Who you trust on each rail</a>
      </p>
      <p className="note">
        <span suppressHydrationWarning data-i18n="compatA">Wallet compatibility: SDF&apos;s anchor test suite (</span><code>@stellar/anchor-tests</code><span suppressHydrationWarning data-i18n="compatB">) runs against this site every 6 hours
        on SEP-1, 6, 10, 12, 24 (deposit and withdraw), 31 and 38, next to four wallet journeys played end to end: 128 of 138
        tests pass, none fail, 10 need a hand-picked transaction. Latest run:</span>{" "}
        {s.liveChecks ? (
          <a href={s.liveChecks.url} className={s.liveChecks.ok ? "okmsg" : "err"}>
            <span suppressHydrationWarning data-i18n="">{s.liveChecks.ok ? "passed" : "failed"}</span>, {new Date(s.liveChecks.at).toUTCString().slice(5, 22)} UTC
          </a>
        ) : <a href="https://github.com/PugarHuda/titian-orbit/actions/workflows/live.yml" suppressHydrationWarning data-i18n="">on GitHub</a>}.
      </p>
      <p className="note">
        <span suppressHydrationWarning data-i18n="codeA">Contract code: the bytes running on-chain have sha256</span> <code title={s.code.sha256 ?? ""}>{s.code.sha256 ? `${s.code.sha256.slice(0, 8)}…${s.code.sha256.slice(-8)}` : "–"}</code>.{" "}
        {s.code.attested === null ? <span suppressHydrationWarning data-i18n="codeUnknown">GitHub did not answer just now, so the build could not be checked.</span>
          : s.code.attested ? <b className="okmsg" suppressHydrationWarning data-i18n="codeOk">GitHub has a signed record that our public repository built exactly these bytes.</b>
            : <b className="err" suppressHydrationWarning data-i18n="codeBad">GitHub has no signed build record for these bytes.</b>}{" "}
        <a href="https://github.com/PugarHuda/titian-orbit/blob/main/docs/security-review.md" suppressHydrationWarning data-i18n="codeHow">Security notes</a>
      </p>
      <p className="note">
        <span suppressHydrationWarning data-i18n="sinceA">Since this contract was deployed:</span> {s.allTime.settled} <span suppressHydrationWarning data-i18n="sinceB">of</span> {s.allTime.orders} <span suppressHydrationWarning data-i18n="sinceC">orders settled,</span> {f(s.allTime.volume)} <span suppressHydrationWarning data-i18n="sinceD">USDC released,</span>
        {" "}{s.allTime.disputes} <span suppressHydrationWarning data-i18n="sinceE">disputes. These counters live in the contract (</span><code>totals</code><span suppressHydrationWarning data-i18n="sinceF">), so they do not depend on how
        much history the RPC keeps.</span>
      </p>

      <section className="panel mt">
        <h2 suppressHydrationWarning data-i18n="">Proof of reserves</h2>
        <p className="sub" suppressHydrationWarning data-i18n="reservesSub">What the contract owes, offer by offer and juror by juror, against the USDC it actually holds.</p>
        <table className="reserves">
          <tbody>
            <tr><td suppressHydrationWarning data-i18n="">USDC for sale</td><td>{f(r.available, 7)}</td></tr>
            <tr><td suppressHydrationWarning data-i18n="">USDC held for open orders</td><td>{f(r.locked, 7)}</td></tr>
            <tr><td suppressHydrationWarning data-i18n="">Seller bonds</td><td>{f(r.bonds, 7)}</td></tr>
            <tr><td suppressHydrationWarning data-i18n="">Juror stakes</td><td>{f(r.stakes, 7)}</td></tr>
            <tr><td suppressHydrationWarning data-i18n="">Insurance pool (20% of fees)</td><td>{f(r.insurance, 7)}</td></tr>
            <tr><td suppressHydrationWarning data-i18n="">Appeal bonds held</td><td>{f(r.appeals, 7)}</td></tr>
            <tr><td suppressHydrationWarning data-i18n="">Buyer deposits held</td><td>{f(r.deposits, 7)}</td></tr>
            <tr className="total"><td suppressHydrationWarning data-i18n="">Owed</td><td>{f(r.owed, 7)}</td></tr>
            <tr className="total"><td suppressHydrationWarning data-i18n="">Held by the contract</td><td>{f(r.held, 7)}</td></tr>
          </tbody>
        </table>
        <p className={r.ok ? "okmsg" : "err"} suppressHydrationWarning data-i18n="">
          {r.ok ? "They match to the last stroop. The randomised test escrow_always_backs_every_offer checks the same equality after every step." : "They differ in this reading. An order that settles while the page adds up does that: reload, and if they still differ, please report it."}
        </p>
      </section>

      {res && (
        <section className="panel mt">
          <h2 suppressHydrationWarning data-i18n="">The anchor&apos;s treasury (Fystack MPC)</h2>
          <p className="sub" suppressHydrationWarning data-i18n="treasurySub">Cash-outs to QR codes land here first; the hot account that pays Gaian is refilled from it under a Fystack policy.</p>
          <table className="reserves">
            <tbody>
              <tr><td suppressHydrationWarning data-i18n="">Treasury, on the ledger</td><td>{f(res.assets.treasury.on_ledger, 7)}</td></tr>
              <tr><td suppressHydrationWarning data-i18n="">Treasury, per Fystack</td><td>{f(res.assets.treasury.per_fystack, 7)}</td></tr>
              <tr><td suppressHydrationWarning data-i18n="">Hot payout float</td><td>{f(res.assets.hot_float.on_ledger, 7)}</td></tr>
              <tr className="total"><td suppressHydrationWarning data-i18n="">USDC on the ledger</td><td>{f(res.assets.total_on_ledger, 7)}</td></tr>
              <tr><td><span suppressHydrationWarning data-i18n="">Held for sellers in their own MPC vaults</span> ({res.liabilities.seller_vaults.length})</td><td>{f(res.liabilities.total, 7)}</td></tr>
            </tbody>
          </table>
          <p className="note">
            <span suppressHydrationWarning data-i18n="treasuryA">Signed by the anchor&apos;s key in</span> <a href="/api/treasury">/api/treasury</a><span suppressHydrationWarning data-i18n="treasuryB">; the refill policy is checked against Fystack&apos;s validator at</span>{" "}
            <a href="/api/treasury?check=policy">/api/treasury?check=policy</a>.{res.assets.treasury.fystack_lag ? <> <span suppressHydrationWarning data-i18n="lagA">Fystack&apos;s index trails the ledger by</span> {f(res.assets.treasury.fystack_lag, 7)} <span suppressHydrationWarning data-i18n="lagB">USDC right now.</span></> : ""}
          </p>
        </section>
      )}

      {Object.keys(rates).length > 0 && (
        <section className="panel mt">
          <h2 suppressHydrationWarning data-i18n="">Local currency per USDC (Gaian)</h2>
          <p className="sub" suppressHydrationWarning data-i18n="ratesSub">Gaian&apos;s reference rates for the markets it pays out to. Reflector, the oracle that bounds offer prices, does not carry the ones marked new.</p>
          <table className="reserves">
            <tbody>
              {Object.entries(rates).map(([c, x]) => (
                <tr key={c}><td>{x.fiat} ({c}){REFLECTOR.includes(x.fiat) ? "" : <> · <span suppressHydrationWarning data-i18n="">new</span></>}</td><td>{f(x.rate, 4)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {v && (
        <section className="panel mt">
          <h2 suppressHydrationWarning data-i18n="">Before the v1.8 switch</h2>
          <p className="sub">
            <span suppressHydrationWarning data-i18n="v13A">Until 2026-12-30 the app ran on contract v1.7,</span>{" "}
            <a href={`https://stellar.expert/explorer/testnet/contract/${V17}`}>{V17.slice(0, 6)}…{V17.slice(-4)}</a>: {v.offers} <span suppressHydrationWarning data-i18n="v13Offers">offers,</span> {v.orders} <span suppressHydrationWarning data-i18n="v13Orders">orders,</span>
            {" "}{v.settled} <span suppressHydrationWarning data-i18n="v13Settled">settled,</span> {v.disputes} <span suppressHydrationWarning data-i18n="v13B">disputes. Its history stays on-chain; the live contract above is v1.8, whose jurors are drawn by a public random beacon.</span>
          </p>
        </section>
      )}
    </div>
  );
}

// Request-time page: live numbers on every load.
export const instant = false;
