"use client";
// Checks the anchor's proof of reserves in the browser, trusting nothing the server says: the
// signer must be the SIGNING_KEY in this anchor's stellar.toml, the ed25519 signature must cover
// the exact payload, and every address in it is read again from Horizon, here, and compared.
import { useState } from "react";
import { Keypair } from "@stellar/stellar-sdk";
import { useT } from "./Lang";

const HORIZON = "https://horizon-testnet.stellar.org";
type Line = { ok: boolean; text: string };

async function usdcOf(address: string, issuer: string) {
  const a = await fetch(`${HORIZON}/accounts/${address}`).then((r) => r.json()) as { balances?: Array<{ asset_code?: string; asset_issuer?: string; balance: string }> };
  return Number(a.balances?.find((b) => b.asset_code === "USDC" && b.asset_issuer === issuer)?.balance ?? 0);
}

export function ReservesCheck() {
  const t = useT();
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function check(again = false) {
    setBusy(true);
    try {
      const [tr, toml] = await Promise.all([fetch("/api/treasury").then((r) => r.json()), fetch("/.well-known/stellar.toml").then((r) => r.text())]);
      const { payload, signer, signature } = tr.reserves as { payload: string; signer: string; signature: string };
      const key = toml.match(/SIGNING_KEY\s*=\s*"([^"]+)"/)?.[1];
      const sig = Keypair.fromPublicKey(signer).verify(new TextEncoder().encode(payload) as unknown as Buffer, Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)) as unknown as Buffer);
      const p = JSON.parse(payload);
      const issuer = String(p.asset).split(":")[1];
      const rows: Array<[string, string, number]> = [
        ["treasury", p.assets.treasury.address, p.assets.treasury.on_ledger],
        ["hot float", p.assets.hot_float.address, p.assets.hot_float.on_ledger],
        ...p.liabilities.seller_vaults.map((v: { address: string; on_ledger: number }) => ["seller vault", v.address, v.on_ledger] as [string, string, number]),
      ];
      const seen = await Promise.all(rows.map(([, a]) => usdcOf(a, issuer)));
      // a payment that landed between the signature and this look is not a shortfall: look once more
      if (!again && rows.some(([, , said], i) => Math.abs(seen[i] - said) >= 1e-7)) { await new Promise((r) => setTimeout(r, 4000)); return await check(true); }
      const own = seen[0] + seen[1], owed = seen.slice(2).reduce((n, x) => n + x, 0);
      setLines([
        { ok: signer === key, text: `${t("signer is this anchor's SIGNING_KEY (stellar.toml)")}` },
        { ok: sig, text: t("ed25519 signature covers the payload") },
        ...rows.map(([what, a, said], i) => ({ ok: Math.abs(seen[i] - said) < 1e-7, text: `${t(what)} ${a.slice(0, 6)}…${a.slice(-4)}: ${t("signed")} ${said}, ${t("ledger now")} ${seen[i]}` })),
        { ok: true, text: `${t("anchor's own USDC")} ${own.toFixed(7)} · ${t("held for sellers, apart")} ${owed.toFixed(7)}` },
      ]);
    } catch (e) {
      setLines([{ ok: false, text: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="btn light wide mt" disabled={busy} onClick={() => check()}>{t(busy ? "Checking…" : "Check the reserves myself (signature + ledger)")}</button>
      {lines && <ul className="checks mt" aria-live="polite">{lines.map((l, i) => <li key={i} className={l.ok ? "yes" : "no"}>{l.text}</li>)}</ul>}
    </>
  );
}
