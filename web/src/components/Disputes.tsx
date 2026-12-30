"use client";

import { useEffect, useState } from "react";
import { CONTRACT_ID, EXPERT } from "@/lib/config";
import { voteCommitment, walletClient } from "@/lib/ramp";
import { connectWallet, signWith } from "@/lib/wallet";
import { useT } from "./Lang";

type Order = { intentId: number; recipient: string; caller: string; seller: string; amount: string; fiatDue: string; currency: string; rail: string; created: number; expires: number };
type Ruling = { toBuyer: boolean; at: number; appellant: string | null; bond: number };
type Detail = { evidence: { by: string; note: string; at: number }[]; votes: { buyer: string[]; seller: string[] }; panel: string[]; ruling: Ruling | null; draw?: { round: number; at: number; from: number } | null };
const APPEAL_WINDOW = 86_400;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function Disputes() {
  const t = useT();
  const [list, setList] = useState<Order[] | null>(null);
  const [details, setDetails] = useState<Record<number, Detail>>({});
  const [panel, setPanel] = useState<{ arbiters: string[]; k: number; bondBps: number; pool: string[]; stake: number }>({ arbiters: [], k: 1, bondBps: 0, pool: [], stake: 0 });
  const [addr, setAddr] = useState("");
  const [busy, setBusy] = useState("");
  // set on each load, not during render, so the page can prerender
  const [now, setNow] = useState(0);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);

  const load = async () => {
    const [d, o] = await Promise.all([fetch("/api/intents?disputed=1").then((r) => r.json()), fetch("/api/offers").then((r) => r.json())]);
    const orders: Order[] = d.intents ?? [];
    setNow(Math.floor(Date.now() / 1000));
    setList(orders);
    setPanel({ arbiters: o.arbiters ?? [], k: o.arbiterK ?? 1, bondBps: o.bondBps ?? 0, pool: o.pool ?? [], stake: o.jurorStake ?? 0 });
    const ds = await Promise.all(orders.map((x) => fetch(`/api/evidence?intent=${x.intentId}`).then((r) => r.json())));
    setDetails(Object.fromEntries(orders.map((x, k) => [x.intentId, ds[k]])));
  };
  // RPC nodes can lag a ledger behind a fresh note or vote: refresh while the page is open
  useEffect(() => { const first = setTimeout(load, 0); const t = setInterval(load, 15000); return () => { clearTimeout(first); clearInterval(t); }; }, []);

  async function connect() {
    try {
      setAddr(await connectWallet());
    } catch (e) { setMsg({ ok: false, text: `Wallet: ${(e as Error).message ?? e}` }); }
  }

  async function pool(join: boolean) {
    setBusy(join ? "join" : "leave"); setMsg(null);
    try {
      const c = await walletClient(addr, (xdr) => signWith(addr, xdr));
      const tx = join ? await c.join_panel({ who: addr, stake: BigInt(Math.round(panel.stake * 1e7)) }) : await c.leave_panel({ who: addr });
      const sent = await tx.signAndSend();
      setMsg({ ok: true, text: join ? t("You staked {n} USDC and joined the juror pool.", { n: panel.stake }) : t("You left the pool; your stake is back in your wallet."), hash: sent.sendTransactionResponse?.hash });
      load();
    } catch (e) { setMsg({ ok: false, text: String((e as Error).message).slice(0, 240) }); }
    setBusy("");
  }

  // Commit-reveal: the vote is sealed first (only its hash goes on-chain) and shown once every
  // panel member has sealed one, or 12 hours after the first seal. The vote and salt stay in
  // this browser until the reveal: lose them and the juror cannot reveal.
  const sealKey = (o: Order) => `titian:seal:${CONTRACT_ID}:${o.intentId}:${addr}`;
  const sealed = (o: Order): { toBuyer: boolean; salt: string } | null => {
    try { return JSON.parse(localStorage.getItem(sealKey(o)) ?? "null"); } catch { return null; }
  };
  async function vote(o: Order, toBuyer: boolean) {
    setBusy(`${o.intentId}${toBuyer}`); setMsg(null);
    try {
      const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
      const c = await walletClient(addr, (xdr) => signWith(addr, xdr));
      const sent = await (await c.commit_vote({ arbiter: addr, intent_id: BigInt(o.intentId), commitment: voteCommitment(addr, BigInt(o.intentId), toBuyer, salt) })).signAndSend();
      localStorage.setItem(sealKey(o), JSON.stringify({ toBuyer, salt: salt.toString("hex") }));
      setMsg({ ok: true, text: t("Your vote on order #{id} is sealed ({v}). Come back to reveal it once the whole panel has sealed, or 12 hours after the first seal; keep this browser, it holds your salt.", { id: o.intentId, v: t(toBuyer ? "pay the buyer" : "return to the seller") }), hash: sent.sendTransactionResponse?.hash });
      load();
    } catch (e) { setMsg({ ok: false, text: String((e as Error).message).slice(0, 240) }); }
    setBusy("");
  }
  async function reveal(o: Order) {
    const s = sealed(o);
    if (!s) return;
    setBusy(`reveal${o.intentId}`); setMsg(null);
    try {
      const c = await walletClient(addr, (xdr) => signWith(addr, xdr));
      const sent = await (await c.reveal_vote({ arbiter: addr, intent_id: BigInt(o.intentId), to_buyer: s.toBuyer, salt: Buffer.from(s.salt, "hex") })).signAndSend();
      localStorage.removeItem(sealKey(o));
      setMsg({ ok: true, text: t("Revealed: {v} on order #{id}.", { v: t(s.toBuyer ? "pay the buyer" : "return to the seller"), id: o.intentId }), hash: sent.sendTransactionResponse?.hash });
      load();
    } catch (e) {
      const m = String((e as Error).message);
      setMsg({ ok: false, text: /#43\b|RevealNotOpen/.test(m) ? t("Reveals open once every panel member has sealed a vote, or 12 hours after the first seal.") : m.slice(0, 240) });
    }
    setBusy("");
  }

  async function act(o: Order, what: "appeal" | "execute") {
    setBusy(`${what}${o.intentId}`); setMsg(null);
    try {
      const c = await walletClient(addr, (xdr) => signWith(addr, xdr));
      const tx = what === "appeal" ? await c.appeal({ by: addr, intent_id: BigInt(o.intentId) }) : await c.execute_ruling({ intent_id: BigInt(o.intentId) });
      const sent = await tx.signAndSend();
      setMsg({ ok: true, text: what === "appeal" ? t("Appealed: a new panel, with none of the first jurors, will rule on order #{id}.", { id: o.intentId }) : t("The ruling on order #{id} is executed.", { id: o.intentId }), hash: sent.sendTransactionResponse?.hash });
      load();
    } catch (e) { setMsg({ ok: false, text: String((e as Error).message).slice(0, 240) }); }
    setBusy("");
  }

  const inPool = !!addr && panel.pool.includes(addr);
  const who = (o: Order, a: string) => (a === o.seller ? t("Seller") : a === o.recipient || a === o.caller ? t("Buyer") : short(a));
  return (
    <div className="two">
      <section className="panel">
        <h2>{t("Frozen orders")}</h2>
        {list === null && <p className="sub">{t("Loading from the contract…")}</p>}
        {list?.length === 0 && <p className="sub">{t("No order is in dispute right now.")}</p>}
        {list?.map((o) => {
          const d = details[o.intentId];
          const voted = d && addr && (d.votes.buyer.includes(addr) || d.votes.seller.includes(addr));
          const member = !!addr && !!d?.panel.includes(addr);
          return (
            <div key={o.intentId} className="order">
              <div className="top-line">
                <span>{t("#{id}: {f} {c} for {n} USDC", { id: o.intentId, f: o.fiatDue, c: o.currency, n: Number(o.amount) / 1e7 })}</span>
                <span className="tag hot">{o.rail}</span>
              </div>
              <span style={{ fontSize: "0.8rem", color: "#9ba19f" }}>
                {t("Buyer {b}, seller {s}, opened {d}", { b: short(o.recipient), s: short(o.seller), d: new Date(o.created * 1000).toUTCString() })}
              </span>
              {d && (
                <>
                  {d.draw ? (
                    <span style={{ fontSize: "0.82rem" }} role="status">
                      {t("Drawing 3 of {n} jurors with drand round {r}, published {d}. Nobody, not even us, can know or change the draw.", { n: d.draw.from, r: d.draw.round, d: new Date(d.draw.at * 1000).toLocaleTimeString() })}
                    </span>
                  ) : (<>
                  <span style={{ fontSize: "0.82rem" }}>
                    {t("Revealed votes: {b} pay the buyer, {s} return to the seller; sealed votes stay hidden until the reveal ({k} of {n} decide)", { b: d.votes.buyer.length, s: d.votes.seller.length, k: Math.min(panel.k, d.panel.length), n: d.panel.length })}
                  </span>
                  <span style={{ fontSize: "0.8rem", color: "#9ba19f" }}>
                    {t("Drawn for this order:")} {d.panel.map((a) => <code key={a} style={{ marginRight: 6 }}>{short(a)}</code>)}
                  </span>
                  </>)}
                  {d.evidence.map((x, k) => (
                    <p key={k} className="note-item"><b>{who(o, x.by)}:</b> {x.note}</p>
                  ))}
                  {d.evidence.length === 0 && <span style={{ fontSize: "0.8rem", color: "#9ba19f" }}>{t("No notes yet.")}</span>}
                  {d.ruling && (
                    <p className="note">
                      <b>{t(d.ruling.toBuyer ? "Ruled: pay the buyer." : "Ruled: return to the seller.")}</b>{" "}
                      {d.ruling.appellant
                        ? t("Appealed by the {w} (bond {b} USDC): the panel above is new, and its ruling is final.", { w: who(o, d.ruling.appellant).toLowerCase(), b: d.ruling.bond })
                        : now <= d.ruling.at + APPEAL_WINDOW
                          ? t(d.ruling.toBuyer ? "The seller can appeal until {d}." : "The buyer can appeal until {d}.", { d: new Date((d.ruling.at + APPEAL_WINDOW) * 1000).toLocaleString() })
                          : t("The appeal window is over: anyone can execute it.")}
                    </p>
                  )}
                  {d.ruling && !d.ruling.appellant && addr && (
                    <div className="actions">
                      {now <= d.ruling.at + APPEAL_WINDOW && (d.ruling.toBuyer ? addr === o.seller : addr === o.recipient) && (
                        <button className="btn ghost" disabled={!!busy} onClick={() => act(o, "appeal")}>{t("Appeal (post 5% of the order)")}</button>
                      )}
                      {now > d.ruling.at + APPEAL_WINDOW && (
                        <button className="btn light" disabled={!!busy} onClick={() => act(o, "execute")}>{t("Execute the ruling")}</button>
                      )}
                    </div>
                  )}
                </>
              )}
              {member && !voted && !sealed(o) && !(d?.ruling && !d.ruling.appellant) && (
                <div className="actions">
                  <button className="btn light" disabled={!!busy} onClick={() => vote(o, true)}>{t("Seal a vote: pay the buyer")}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => vote(o, false)}>{t("Seal a vote: return to the seller")}</button>
                </div>
              )}
              {member && !voted && sealed(o) && (
                <div className="actions">
                  <button className="btn light" disabled={!!busy} onClick={() => reveal(o)}>{t("Reveal my sealed vote")}</button>
                </div>
              )}
              {member && voted && <span style={{ fontSize: "0.8rem" }}>{t("You voted on this order.")}</span>}
            </div>
          );
        })}
        {msg && (
          <p className={msg.ok ? "okmsg" : "err"} role="status">
            {msg.text} {msg.hash && <a href={`${EXPERT}/tx/${msg.hash}`} target="_blank" rel="noreferrer">{t("View transaction")}</a>}
          </p>
        )}
      </section>
      <section className="panel light">
        <h2>{t("How a dispute is decided")}</h2>
        <ol className="steps-list">
          <li>{t("The buyer or the seller freezes the order before it expires.")}</li>
          <li>{t("Both add notes on-chain: the time they paid, a bank reference, a receipt's sha256.")}</li>
          <li>
            {t("The contract draws 3 jurors from the staked pool with drand, a public random beacon: the round is one nobody has seen when the dispute opens, and the contract checks its signature. Stake sets the odds; the buyer, the seller and anyone who joined in the last hour are left out. A majority ({k} of 3) executes: pay the buyer, or return the USDC to the seller. Nothing else is possible.", { k: Math.max(panel.k, 2) })}
          </li>
          <li>
            {t("Ruling for the buyer moves 10% of the order from the seller's bond ({b}% of each offer) to the buyer. If the bond is short, the insurance pool (20% of fees) pays the rest, up to what that seller's own sales paid into it, by rule: no one decides it.", { b: panel.bondBps / 100 })}
          </li>
          <li>
            {t("Orders of 100 USDC or more wait 24 hours after a ruling. The losing side can appeal once by posting 5% of the order: a new panel with none of the first jurors rules, and that ruling is final. Jurors of both rounds are judged against it, so a first panel that was overturned is the one that loses stake. The bond comes back if the appeal wins.")}
          </li>
          <li>{t("If the panel has not ruled 7 days after the order expired, anyone can return it to the seller. A valid proof settles it at any time.")}</li>
        </ol>
        <h2 className="mt">{t("The juror pool")}</h2>
        <p className="sub">
          {t("{n} members, each staking {s} USDC. Anyone who has not lost a dispute as a seller can join, and leave again once no open dispute they sit on is left. A juror who votes against the ruling loses 10% of their stake to the jurors who voted with it, so the honest vote pays. If the pool is too small, the standing arbiters fill the seats:", { n: panel.pool.length, s: panel.stake })}{" "}
          {panel.arbiters.map((a) => <code key={a} style={{ marginRight: 6 }}>{short(a)}</code>)}
        </p>
        <p className="sub">
          {!addr ? (
            <button type="button" className="linkish" style={{ color: "inherit" }} onClick={connect}>{t("Connect a wallet to vote or join")}</button>
          ) : inPool ? (
            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => pool(false)}>{t(busy === "leave" ? "Leaving…" : "Leave the pool, take my stake back")}</button>
          ) : (
            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => pool(true)}>{busy === "join" ? t("Staking…") : t("Stake {n} USDC and join", { n: panel.stake })}</button>
          )}
        </p>
      </section>
    </div>
  );
}
