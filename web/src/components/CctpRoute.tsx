"use client";
// "Receive on Base instead": the buyer names the CCTP hook and an EVM address for this order before
// proving it. At settlement the escrow hands the USDC to the hook, which burns it through Circle CCTP;
// Circle's forwarder mints it on the chosen chain. The anchor relays both calls, so a wallet with no
// XLM works too: the buyer signs only the two authorizations.
import { useEffect, useState } from "react";
import { useT } from "./Lang";
import { EXPERT, PASSPHRASE } from "@/lib/config";

const CHAINS = [{ domain: 6, name: "Base Sepolia", tx: "https://sepolia.basescan.org/tx/" }, { domain: 26, name: "Arc Testnet", tx: "https://testnet.arcscan.app/tx/" }];

/** Signs each authorization entry with the test wallet's key or the connected wallet. */
export async function signEntries(list: string[], validUntil: number, account: string, testSecret?: string) {
  const { Keypair, authorizeEntry, xdr } = await import("@stellar/stellar-sdk");
  const { signAuthWith } = await import("@/lib/wallet");
  const { isContract, signWithPasskey } = await import("@/lib/smartwallet");
  if (isContract(account)) {
    // a passkey smart wallet signs through its own __check_auth; the kit sets the expiry
    return (await signWithPasskey(list.map((b) => xdr.SorobanAuthorizationEntry.fromXDR(b, "base64")), account)).map((e) => e.toXDR("base64"));
  }
  const signer = testSecret ? Keypair.fromSecret(testSecret) : async (preimage: { toXDR: (f: "base64") => string }) => signAuthWith(account, preimage.toXDR("base64"));
  return Promise.all(list.map(async (b) => (await authorizeEntry(xdr.SorobanAuthorizationEntry.fromXDR(b, "base64"), signer as never, validUntil, PASSPHRASE)).toXDR("base64")));
}

async function post<T>(data: unknown, path = "/api/cctp"): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

export function CctpRoute({ intentId, token, account, testSecret, onRouted }: {
  intentId: number; token: string; account: string; testSecret?: string; onRouted: (domain: number) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [evm, setEvm] = useState("");
  const [domain, setDomain] = useState(6);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ hook: string; dest: string } | null>(null);

  async function route() {
    setBusy(true); setErr("");
    try {
      const p = await post<{ maxFee: string; hook: string[]; dest: string[]; validUntil: number }>({ step: "prepare", token, intentId, domain, evm });
      const sign = (list: string[]) => signEntries(list, p.validUntil, account, testSecret);
      const r = await post<{ hook: string; dest: string }>({ step: "send", token, intentId, domain, evm, maxFee: p.maxFee, hook: await sign(p.hook), dest: await sign(p.dest) });
      setDone(r);
      onRouted(domain);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  if (done) {
    const chain = CHAINS.find((c) => c.domain === domain)!;
    return (
      <p className="sub">
        This order now settles to <b>{evm.slice(0, 6)}…{evm.slice(-4)}</b> on {chain.name} through Circle CCTP.{" "}
        <a href={`${EXPERT}/tx/${done.hook}`} target="_blank" rel="noreferrer" className="dot">hook named</a>{" · "}
        <a href={`${EXPERT}/tx/${done.dest}`} target="_blank" rel="noreferrer" className="dot">destination set</a>
      </p>
    );
  }
  return (
    <details className="card" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{t("Receive the USDC on Base instead (Circle CCTP)")}</summary>
      <p className="sub">
        At settlement the escrow burns your USDC through Circle CCTP and Circle mints it to your address on the
        chain you pick. You need no gas there; Circle&apos;s forwarding fee (a few cents) comes out of the amount.
      </p>
      <select value={domain} onChange={(e) => setDomain(Number(e.target.value))} disabled={busy}>
        {CHAINS.map((c) => <option key={c.domain} value={c.domain}>{c.name}</option>)}
      </select>
      <input placeholder="0x… your address on that chain" value={evm} onChange={(e) => setEvm(e.target.value.trim())} disabled={busy} />
      <button className="btn light wide" disabled={busy || !/^0x[0-9a-fA-F]{40}$/.test(evm)} onClick={route}>
        {busy ? "Signing and sending…" : "Send this order's USDC there"}
      </button>
      {err && <p className="err">{err}</p>}
    </details>
  );
}

/** After settlement: where the burn stands at Circle, then the mint on the destination chain. */
export function CctpStatus({ hash, domain }: { hash: string; domain: number }) {
  const [s, setS] = useState<{ status?: string; forwardState?: string; forwardTxHash?: string } | null>(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const j = await fetch(`/api/cctp?tx=${hash}`).then((r) => r.json()).catch(() => null);
      if (stop) return;
      if (j) setS(j);
      if (!j?.forwardTxHash) setTimeout(tick, 8000);
    };
    tick();
    return () => { stop = true; };
  }, [hash]);
  const chain = CHAINS.find((c) => c.domain === domain)!;
  return (
    <p className="sub">
      {s?.forwardTxHash ? (
        <>Minted on {chain.name}: <a href={`${chain.tx}${s.forwardTxHash}`} target="_blank" rel="noreferrer" className="dot">see the mint</a></>
      ) : (
        <>Burned on Stellar; Circle is attesting it ({s?.status ?? "pending"}{s?.forwardState ? `, ${s.forwardState}` : ""}). This takes a minute or two.</>
      )}
    </p>
  );
}

/** The contract's `set_payout` (since v1.5): have this order's USDC paid to an exchange deposit (a muxed M… address,
 *  which carries the memo id) instead of the buyer's wallet. */
export function PayoutRoute({ intentId, token, account, testSecret, onRouted }: {
  intentId: number; token: string; account: string; testSecret?: string; onRouted: (to: string) => void;
}) {
  const t = useT();
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");

  async function route() {
    setBusy(true); setErr("");
    try {
      const p = await post<{ payout: string[]; validUntil: number }>({ step: "prepare", token, intentId, to }, "/api/payout");
      const r = await post<{ payout: string }>({ step: "send", token, intentId, to, payout: await signEntries(p.payout, p.validUntil, account, testSecret) }, "/api/payout");
      setDone(r.payout);
      onRouted(to);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  if (done) {
    return (
      <p className="sub">
        This order now pays <b>{to.slice(0, 6)}…{to.slice(-4)}</b>; the USDC transfer carries its memo id.{" "}
        <a href={`${EXPERT}/tx/${done}`} target="_blank" rel="noreferrer" className="dot">payout set</a>
      </p>
    );
  }
  return (
    <details className="card">
      <summary>{t("Send the USDC to an exchange deposit instead (M… or W… address)")}</summary>
      <p className="sub">
        Exchanges give each customer a muxed address: their account plus your memo id in one M… string. The escrow pays
        it directly, so the deposit is credited to you without a separate memo. A W… address does the same for a
        contract (CAP-84): the id rides on the USDC transfer event.
      </p>
      <input placeholder="M… or W… muxed deposit address" value={to} onChange={(e) => setTo(e.target.value.trim())} disabled={busy} />
      <button className="btn light wide" disabled={busy || !/^[MW][A-Z2-7]{68}$/.test(to)} onClick={route}>
        {busy ? "Signing and sending…" : "Pay this order there"}
      </button>
      {err && <p className="err">{err}</p>}
    </details>
  );
}

/** 1 USDC of this order arrives as XLM, swapped on Soroswap at settlement: a new wallet needs XLM to move its USDC. */
export function XlmRoute({ intentId, token, account, testSecret, onRouted }: {
  intentId: number; token: string; account: string; testSecret?: string; onRouted: () => void;
}) {
  const t = useT();
  const [xlm, setXlm] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");

  async function route() {
    setBusy(true); setErr("");
    try {
      const p = await post<{ min: string; hook: string[]; swap: string[]; validUntil: number }>({ step: "prepare", token, intentId }, "/api/xlm");
      const hook = await signEntries(p.hook, p.validUntil, account, testSecret), swap = await signEntries(p.swap, p.validUntil, account, testSecret);
      setDone((await post<{ swap: string }>({ step: "send", token, intentId, min: p.min, hook, swap }, "/api/xlm")).swap);
      onRouted();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  if (done) return <p className="okmsg">{t("1 USDC of this order will arrive as XLM.")} <a href={`${EXPERT}/tx/${done}`} target="_blank" rel="noreferrer" className="dot">{t("your signed choice")}</a></p>;
  return (
    <details className="card" onToggle={() => { if (xlm === null) fetch("/api/xlm").then((r) => r.json()).then((j) => setXlm(j.xlm ?? null), () => {}); }}>
      <summary>{t("Take 1 USDC of it as XLM, for network fees")}</summary>
      <p className="sub">
        {t("A new wallet cannot send its USDC without a little XLM. At settlement 1 USDC is swapped on Soroswap; if the price drops more than 2%, you get all of it in USDC.")}
        {xlm !== null && ` ${t("Right now that is about {n} XLM.", { n: xlm.toFixed(2) })}`}
      </p>
      <button className="btn light wide" disabled={busy} onClick={route}>{busy ? t("Signing and sending…") : t("Add XLM to this order")}</button>
      {err && <p className="err">{err}</p>}
    </details>
  );
}

/** After settlement: what the swap really paid, read from the transaction. */
export function XlmStatus({ hash }: { hash: string }) {
  const t = useT();
  const [xlm, setXlm] = useState<number | null | undefined>();
  useEffect(() => { fetch(`/api/xlm?tx=${hash}`).then((r) => r.json()).then((j) => setXlm(j.error ? undefined : j.xlm), () => {}); }, [hash]);
  if (xlm === undefined) return null;
  return <p className="sub">{xlm === null ? t("The swap to XLM did not go through, so all of it came as USDC.") : t("1 USDC of it arrived as {n} XLM, swapped on Soroswap.", { n: xlm.toFixed(2) })}</p>;
}
