"use client";
// "Receive on Base instead": the buyer names the CCTP hook and an EVM address for this order before
// proving it. At settlement the escrow hands the USDC to the hook, which burns it through Circle CCTP;
// Circle's forwarder mints it on the chosen chain. The anchor relays both calls, so a wallet with no
// XLM works too: the buyer signs only the two authorizations.
import { useEffect, useState } from "react";
import { EXPERT, PASSPHRASE } from "@/lib/config";

const CHAINS = [{ domain: 6, name: "Base Sepolia", tx: "https://sepolia.basescan.org/tx/" }, { domain: 26, name: "Arc Testnet", tx: "https://testnet.arcscan.app/tx/" }];

async function post<T>(data: unknown): Promise<T> {
  const r = await fetch("/api/cctp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

export function CctpRoute({ intentId, token, account, testSecret, onRouted }: {
  intentId: number; token: string; account: string; testSecret?: string; onRouted: (domain: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [evm, setEvm] = useState("");
  const [domain, setDomain] = useState(6);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ hook: string; dest: string } | null>(null);

  async function route() {
    setBusy(true); setErr("");
    try {
      const { Keypair, authorizeEntry, xdr } = await import("@stellar/stellar-sdk");
      const p = await post<{ maxFee: string; hook: string[]; dest: string[]; validUntil: number }>({ step: "prepare", token, intentId, domain, evm });
      const kp = testSecret ? Keypair.fromSecret(testSecret) : null;
      const { signAuthWith } = await import("@/lib/wallet");
      const signer = kp ?? (async (preimage: { toXDR: (f: "base64") => string }) => signAuthWith(account, preimage.toXDR("base64")));
      const sign = (list: string[]) => Promise.all(list.map(async (b) =>
        (await authorizeEntry(xdr.SorobanAuthorizationEntry.fromXDR(b, "base64"), signer as never, p.validUntil, PASSPHRASE)).toXDR("base64")));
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
      <summary>Receive the USDC on Base instead (Circle CCTP)</summary>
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
