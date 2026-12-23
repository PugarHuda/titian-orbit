"use client";
// Stake USDC behind a seller (contracts/vouch), or give notice and take it back.
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { EXPERT, VOUCH_ID } from "@/lib/config";
import { readClient, walletClient } from "@/lib/ramp";
import { useNow } from "@/lib/useNow";
import { connectWallet, signWith } from "@/lib/wallet";
import { useT } from "./Lang";

type State = { total: number; mine: number; leaves: number };

async function read(seller: string, me: string): Promise<State> {
  const c = await readClient(VOUCH_ID);
  const [total, mine] = await Promise.all([c.backing({ seller }), me ? c.stake({ backer: me, seller }) : null]);
  return { total: Number(total.result) / 1e7, mine: mine ? Number(mine.result[0]) / 1e7 : 0, leaves: mine ? Number(mine.result[1]) : 0 };
}

export function Back() {
  const t = useT(), now = useNow();
  const [seller, setSeller] = useState(useSearchParams().get("seller") ?? "");
  const [me, setMe] = useState("");
  const [amount, setAmount] = useState("10");
  const [got, setGot] = useState<{ of: string; s: State } | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const [round, setRound] = useState(0);
  const valid = StrKey.isValidEd25519PublicKey(seller), key = `${seller}:${me}`;
  const s = got?.of === key ? got.s : null;

  useEffect(() => {
    if (valid) read(seller, me).then((x) => setGot({ of: key, s: x }), (e) => setMsg({ ok: false, text: (e as Error).message }));
  }, [valid, seller, me, key, round]);

  async function run(name: string, f: () => Promise<{ text: string; hash?: string } | void>) {
    setBusy(name); setMsg(null);
    try { const r = await f(); if (r) setMsg({ ok: true, ...r }); setRound((n) => n + 1); } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setBusy("");
  }
  const call = (name: string, method: string, args: object, text: string) => run(name, async () => {
    const c = await walletClient(me, (x) => signWith(me, x), VOUCH_ID);
    const sent = await (await c[method]({ backer: me, seller, ...args })).signAndSend();
    return { text, hash: sent.sendTransactionResponse?.hash };
  });
  const day = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);

  return (
    <section className="panel" style={{ maxWidth: "40rem" }}>
      <div className="field"><label htmlFor="bk-s">{t("Seller's Stellar account")}</label>
        <input id="bk-s" value={seller} placeholder="G…" spellCheck={false} onChange={(e) => setSeller(e.target.value.trim())} /></div>
      {seller && !valid && <p className="err">{t("That is not a Stellar account.")}</p>}
      {s && <p role="status"><b>{t("{n} USDC behind this seller", { n: s.total.toLocaleString("en-US") })}</b>{me && s.mine > 0 && <>. {t("Yours: {n} USDC", { n: s.mine.toLocaleString("en-US") })}</>}</p>}
      {!me ? (
        <button type="button" className="btn mt" disabled={!!busy || !valid} onClick={() => run("c", async () => setMe(await connectWallet()))}>{t("Connect a wallet")}</button>
      ) : (
        <>
          <div className="field"><label htmlFor="bk-a">USDC</label><input id="bk-a" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <button type="button" className="btn mt" disabled={!!busy || !valid || !(Number(amount) >= 1) || seller === me}
            onClick={() => call("b", "back", { amount: BigInt(Math.round(Number(amount) * 1e7)) }, t("Your USDC now backs this seller."))}>
            {busy === "b" ? t("Sign in your wallet…") : t("Back this seller")}
          </button>{" "}
          {s && s.mine > 0 && s.leaves === 0 && (
            <button type="button" className="btn ghost mt" disabled={!!busy} onClick={() => call("n", "notice", {}, t("Notice given. Until you take it out, your stake still backs this seller."))}>{t("Give 14 days' notice")}</button>
          )}
          {s && s.leaves > 0 && (now >= s.leaves
            ? <button type="button" className="btn ghost mt" disabled={!!busy} onClick={() => call("l", "leave", {}, t("Your USDC is back in your wallet."))}>{t("Take my USDC out")}</button>
            : <p className="note">{t("You can take it out from {d}. Backing again cancels the notice.", { d: day(s.leaves) })}</p>)}
        </>
      )}
      {msg && <p className={msg.ok ? "ok" : "err"} role={msg.ok ? "status" : "alert"}>{msg.text} {msg.hash && <a href={`${EXPERT}/tx/${msg.hash}`} target="_blank" rel="noreferrer">{t("transaction")}</a>}</p>}
      <p className="note">{t("Backing is a vote of trust, not an investment: it pays only what the seller chooses to add to it. It does not refund a buyer; the seller's own bond on each offer does.")}</p>
    </section>
  );
}
