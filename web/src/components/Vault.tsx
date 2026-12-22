"use client";
// A seller's Fystack MPC vault: park USDC between sales outside a hot key. Deposits are a plain
// payment from the wallet; withdrawals go back to the same account only, after the approval group.
import { useState } from "react";
import { Asset, BASE_FEE, Horizon, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { EXPERT, HORIZON_URL, PASSPHRASE, USDC_ISSUER } from "@/lib/config";
import { connectWallet, signIn, signWith } from "@/lib/wallet";
import { useT } from "./Lang";
import { submitTx } from "@/lib/submit";

type V = { address: string; balance: string };

export function Vault() {
  const t = useT();
  const [s, setS] = useState<{ account: string; jwt: string } | null>(null);
  const [v, setV] = useState<V | null>(null);
  const [amt, setAmt] = useState("5");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [landed, setLanded] = useState<string | null>(null);

  const api = async <T,>(jwt: string, body?: unknown): Promise<T> => {
    const j = await fetch("/api/vault", { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
    if (j.error) throw new Error(j.error);
    return j;
  };
  const go = (label: string, f: () => Promise<void>) => async () => {
    setErr(""); setMsg(""); setBusy(label);
    try { await f(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(""); }
  };
  const sign = (account: string) => async (xdr: string) => (await signWith(account, xdr)).signedTxXdr;

  const connect = go(t("Connecting…"), async () => {
    const account = await connectWallet();
    const jwt = await signIn(account, sign(account));
    setS({ account, jwt });
    setV((await api<{ vault: V | null }>(jwt)).vault);
  });
  const open = go(t("Creating the MPC wallet…"), async () => setV((await api<{ vault: V }>(s!.jwt, { action: "open" })).vault));
  const deposit = go(t("Sending…"), async () => {
    const h = new Horizon.Server(HORIZON_URL);
    const tx = new TransactionBuilder(await h.loadAccount(s!.account), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.payment({ destination: v!.address, asset: new Asset("USDC", USDC_ISSUER), amount: amt }))
      .setTimeout(120).build();
    const sent = await submitTx(h, TransactionBuilder.fromXDR(await sign(s!.account)(tx.toXDR()), PASSPHRASE));
    setMsg(`${amt} USDC → vault: ${sent.hash.slice(0, 10)}…`);
    setV((await api<{ vault: V }>(s!.jwt)).vault);
  });
  const out = go(t("Requesting…"), async () => {
    const w = await api<{ withdrawal: { id: string; status: string } }>(s!.jwt, { action: "withdraw", amount: amt });
    const say = (st: string) => setMsg(t("Withdrawal of {n} USDC to your own account: {s}", { n: amt, s: st.replaceAll("_", " ").toLowerCase() }));
    say(w.withdrawal.status);
    // the approval group decides in Fystack's dashboard; follow it here, and once the USDC lands the
    // seller can list it straight away in the form above
    for (let n = 0; n < 120; n++) {
      await new Promise((r) => setTimeout(r, 5000));
      const st = await fetch(`/api/vault?withdrawal=${w.withdrawal.id}`, { headers: { authorization: `Bearer ${s!.jwt}` } }).then((r) => r.json()).catch(() => null);
      if (!st?.status) continue;
      say(st.status);
      if (st.status === "SUCCESS") { setLanded(st.hash ?? ""); setV((await api<{ vault: V }>(s!.jwt)).vault); return; }
      if (/FAIL|REJECT|CANCEL/.test(st.status)) return;
    }
  });

  return (
    <section className="panel mt" style={{ maxWidth: 640 }}>
      <h2>{t("Keep USDC between sales in an MPC vault")}</h2>
      <p className="note">{t("A Fystack MPC wallet of your own, run by the anchor: its key is split between signers and never sits in one place. Anything you take out can only go back to the account you signed in with, and waits for the approval group.")}</p>
      {!s ? (
        <button type="button" className="btn light mt" disabled={!!busy} onClick={connect}>{busy || t("Connect your wallet")}</button>
      ) : !v ? (
        <button type="button" className="btn light mt" disabled={!!busy} onClick={open}>{busy || t("Open my vault")}</button>
      ) : (
        <>
          <p className="mt"><b>{t("Vault")}</b> <a href={`${EXPERT}/account/${v.address}`} target="_blank" rel="noreferrer">{v.address.slice(0, 6)}…{v.address.slice(-4)}</a> · {v.balance} USDC</p>
          <div className="field">
            <label htmlFor="vault-amt">USDC</label>
            <input id="vault-amt" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} />
          </div>
          <div className="mt" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn light" disabled={!!busy} onClick={deposit}>{busy || t("Move into the vault")}</button>
            <button type="button" className="btn" disabled={!!busy} onClick={out}>{t("Take out to my account")}</button>
          </div>
        </>
      )}
      {msg && <p className="okmsg" role="status">{msg}</p>}
      {landed !== null && (
        <p className="note">
          {t("The USDC is back in your account.")}{landed && <> <a href={`${EXPERT}/tx/${landed}`} target="_blank" rel="noreferrer">tx</a></>}{" "}
          <button type="button" className="btn light" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>{t("List it for sale")}</button>
        </p>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </section>
  );
}
