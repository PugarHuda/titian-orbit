"use client";
// Tamper demo: each button builds a dishonest transfer record for this order and asks the
// contract (by simulation, nothing is sent) whether it would release the USDC.
import { useState } from "react";
import { useT } from "./Lang";

const ATTACKS = [
  ["underpay", "Pay 1 cent less"],
  ["stranger", "Pay someone else"],
  ["other", "Reuse another order's proof"],
  ["old", "Replay yesterday's transfer"],
  ["forge", "Edit the signed amount"],
] as const;

export function TamperPanel({ intentId, token }: { intentId: number; token: string }) {
  const t = useT();
  const [rows, setRows] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  async function run(a: string) {
    setBusy(a);
    const r = await fetch("/api/tamper", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intentId, attack: a, token }) })
      .then((x) => x.json()).catch((e) => ({ error: String(e) }));
    setRows((s) => ({ ...s, [a]: r.verdict ?? r.error }));
    setBusy("");
  }
  return (
    <details className="tamper">
      <summary>{t("Try to cheat the contract first")}</summary>
      <p className="note">Each attack signs a dishonest transfer record and submits it to the escrow in a simulation. Nothing is sent.</p>
      <ul className="attacks">
        {ATTACKS.map(([a, label]) => (
          <li key={a}>
            <button type="button" className="btn ghost plain" disabled={!!busy} onClick={() => run(a)}>
              {busy === a ? "Asking the contract…" : label}
            </button>
            {rows[a] && <span className={/rejected/.test(rows[a]) ? "rejected" : "err"} role="status">{rows[a]}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
