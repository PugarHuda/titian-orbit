"use client";

import { useState } from "react";
import { keccak256, toUtf8Bytes, verifyMessage } from "ethers";
import { askEscrow, edited, VERDICTS } from "@/lib/probe";
import { type Payment, readPayment } from "@/lib/readPayment";
import { listOffers, readClient } from "@/lib/ramp";
import { EXPERT, VERIFIER_ID } from "@/lib/config";
import { useT } from "./Lang";

type Claim = { provider: string; parameters: string; context: string; owner: string; timestampS: number; epoch: number };
type Check = { ok: boolean; text: string };

/** Accepts the shapes in circulation: Titian's saved proofs ({claim, signature}), the flat test
 *  fixtures, and the Reclaim SDK's ({claimData, signatures}). */
export function parse(raw: string): { claim: Claim; signatures: string[] } {
  const j = JSON.parse(raw);
  const claim = j.claim ?? j.claimData ?? j;
  // saved proofs keep bare hex; ethers wants 0x
  const signatures = ((j.signatures ?? (j.signature ? [j.signature] : [])) as string[]).map((s) => (s.startsWith("0x") ? s : `0x${s}`));
  for (const k of ["provider", "parameters", "context", "owner", "timestampS", "epoch"]) {
    if (claim[k] === undefined) throw new Error(`the claim has no "${k}"`);
  }
  if (!signatures.length) throw new Error("no signature found");
  return { claim, signatures };
}

export function Verify() {
  const t = useT();
  const [raw, setRaw] = useState("");
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [fields, setFields] = useState<Record<string, string> | null>(null);
  const [read, setRead] = useState<Payment | string | null>(null); // what contracts/verifier answers
  const [busy, setBusy] = useState(false);

  async function run(text = raw) {
    setBusy(true); setChecks(null); setFields(null); setRead(null);
    const out: Check[] = [];
    try {
      const { claim, signatures } = parse(text);
      // the same bytes the contract hashes: provider \n parameters \n context
      const identifier = keccak256(toUtf8Bytes(`${claim.provider}\n${claim.parameters}\n${claim.context}`)).toLowerCase();
      const message = `${identifier}\n${claim.owner.toLowerCase()}\n${claim.timestampS}\n${claim.epoch}`;
      const signers = signatures.map((s) => verifyMessage(message, s).toLowerCase());
      out.push({ ok: true, text: t("Claim hash rebuilt: {h}…", { h: identifier.slice(0, 18) }) });
      out.push({ ok: true, text: t("Signed by {s} (EIP-191, secp256k1)", { s: signers.join(", ") }) });
      const ctx = JSON.parse(claim.context);
      setFields({ order: ctx.contextMessage, ...ctx.extractedParameters, providerHash: ctx.providerHash });
      // which rail registered on the contract trusts this signer and this recipe?
      const c = await readClient();
      let matched = "";
      for (const name of ["paypal", "demo", "wise", "revolut"]) {
        const spec = await c.provider({ name }).then((r) => r.result).catch(() => null);
        if (!spec?.attestors) continue;
        const atts = spec.attestors.map((a: Buffer) => "0x" + Buffer.from(a).toString("hex"));
        const hash = Buffer.from(spec.provider_hash).toString("utf8").toLowerCase();
        if (signers.every((s) => atts.includes(s)) && hash === String(ctx.providerHash).toLowerCase()) matched = name;
      }
      out.push(matched
        ? { ok: true, text: t("Signer and recipe match the \"{r}\" rail registered on the Titian contract", { r: matched }) }
        : { ok: false, text: t("No rail on the Titian contract trusts this signer with this recipe: the contract would refuse it") });
      out.push(ctx.contextMessage
        ? { ok: true, text: t("Bound to order #{id} on the contract it was made for: it cannot settle any other order", { id: ctx.contextMessage }) }
        : { ok: false, text: t("No order id in the claim: the contract would refuse it") });
      // any project can call this one; the rail named here only says which attestors and recipe to trust
      if (signatures.length === 1) setRead(await readPayment({ claim, signature: signatures[0] }, matched || "paypal").catch((e) => String((e as Error).message ?? e)));
      // the checks above are ours; this one is the contract's own answer
      const offer = matched && signatures.length === 1 ? (await listOffers()).find((o) => o.provider === matched) : undefined;
      if (offer) {
        const n = await askEscrow({ claim, signature: signatures[0] }, offer.id, Number(offer.min_order) / 1e7 || 1);
        out.push({ ok: n === 0 || n === 13, text: t("The live contract, asked just now with a new order: {v}", { v: t(VERDICTS[n] ?? `error ${n}`) }) });
      }
    } catch (e) {
      out.push({ ok: false, text: (e as Error).message });
    }
    setChecks(out);
    setBusy(false);
  }

  async function example() {
    const t = await (await fetch("/proofs/paypal.json")).text();
    setRaw(t);
    run(t);
  }

  /** The pasted proof with one digit of the amount changed after signing. */
  async function tamper() {
    const { claim, signatures } = parse(raw), x = JSON.stringify(edited({ claim, signature: signatures[0] }), null, 1);
    setRaw(x);
    run(x);
  }

  return (
    <div className="two">
      <section className="panel">
        <label htmlFor="claim" style={{ display: "block", marginBottom: 8 }}>{t("Reclaim claim (JSON)")}</label>
        <textarea id="claim" rows={10} style={{ display: "block", width: "100%", boxSizing: "border-box", font: "12px/1.4 ui-monospace, Consolas, monospace" }} value={raw} onChange={(e) => setRaw(e.target.value)} placeholder='{"claim": {"provider": "http", "parameters": "…", "context": "…", …}, "signature": "0x…"}' />
        <div className="actions">
          <button className="btn light" disabled={busy || !raw.trim()} onClick={() => run()}>{t(busy ? "Checking…" : "Verify")}</button>
          <button className="btn ghost" disabled={busy} onClick={example}>{t("Try the real PayPal proof")}</button>
          {read !== null && typeof read !== "string" && <button className="btn ghost" disabled={busy} onClick={tamper}>{t("Now change the amount")}</button>}
        </div>
        <p className="note">{t("The example proves the PayPal sandbox payment behind order #38 on contract v1.5 (2026-12-22).")}</p>
        {checks && (
          <ul className="checks" role="status">
            {checks.map((c, k) => <li key={k} className={c.ok ? "yes" : "no"}>{c.text}</li>)}
          </ul>
        )}
      </section>
      <section className="panel light">
        <h2>{t("What the attestor signed")}</h2>
        {!fields && <p className="sub">{t("The claim's fields appear here.")}</p>}
        {fields && (
          <table className="kv" style={{ fontSize: "0.85rem", wordBreak: "break-all" }}>
            <tbody>{Object.entries(fields).map(([k, v]) => <tr key={k}><td>{k}</td><td><code>{String(v)}</code></td></tr>)}</tbody>
          </table>
        )}
        {read !== null && (
          <>
            <h2>{t("What your own contract would get")}</h2>
            {typeof read === "string"
              ? <p className="sub"><b>{t("Refused.")}</b> {t("The verifier contract found no trusted signature on these bytes, so your contract would stop here.")}</p>
              : <p className="sub">{t("Paid {a} {c} on {d}, for order {o}. Payment id {p}….", { a: read.amount.toFixed(2), c: read.currency, d: read.paidAt.slice(0, 10), o: read.message, p: read.id.slice(0, 12) })}</p>}
            <p className="sub">
              {t("Asked just now: a contract with no admin and no storage, which any Soroban contract can call.")}{" "}
              <a href={`${EXPERT}/contract/${VERIFIER_ID}`} target="_blank" rel="noreferrer">{VERIFIER_ID.slice(0, 8)}…</a>{" · "}
              <a href="https://github.com/PugarHuda/titian-orbit/blob/main/docs/use-the-verifier.md" target="_blank" rel="noreferrer">{t("Use it in your contract")}</a>
            </p>
          </>
        )}
        <p className="note">
          {t("On-chain the contract also checks the amount against the order, the payee against the seller's hashed account, the time against the order's creation, and that the payment id was never used before.")}
        </p>
      </section>
    </div>
  );
}
