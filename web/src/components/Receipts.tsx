"use client";

import { useEffect, useState } from "react";
import { ANCHOR_ACCOUNT, EXPERT } from "@/lib/config";
import { useT } from "./Lang";

type Ev = { kind: string; intentId: number; tx: string; at: string; recipient: string | null; amount: number | null; by: string | null; toBuyer: boolean | null };
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** One line per event, in plain words. `by` is the payment id for releases. */
function describe(e: Ev, t: ReturnType<typeof useT>): string {
  switch (e.kind) {
    case "intent_fulfilled":
      if (e.by === "seller") return t("released by the seller: {n} USDC to {a}", { n: e.amount!, a: short(e.recipient!) });
      if (e.by === "panel") return t("released by panel ruling: {n} USDC to {a}", { n: e.amount!, a: short(e.recipient!) });
      return t("released against a bank proof (payment {p}…): {n} USDC to {a}", { p: e.by!.slice(0, 10), n: e.amount!, a: short(e.recipient!) });
    case "bond_slashed":
      return t("seller {a} lost {n} USDC of bond to the buyer", { a: short(e.by!), n: e.amount! });
    case "vote_cast":
      return t(e.toBuyer ? "panel member {a} voted to pay the buyer" : "panel member {a} voted to return it to the seller", { a: short(e.by!) });
    case "intent_disputed":
      return e.by === ANCHOR_ACCOUNT ? t("frozen by the buyer (sent through the anchor's relayer)") : t("frozen by {a}", { a: short(e.by!) });
    case "ruled":
      return t(e.toBuyer ? "panel ruled to pay the buyer: open to appeal for 24 hours" : "panel ruled to return it to the seller: open to appeal for 24 hours");
    case "appealed":
      return t("appealed by {a} with a {n} USDC bond: a new panel rules", { a: short(e.by!), n: e.amount! });
    default:
      return e.kind;
  }
}

export function Receipts() {
  const t = useT();
  const [list, setList] = useState<Ev[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch("/api/receipts").then((r) => r.json()).then((j) => setList(j.events ?? [])).catch(() => setErr("Could not read the contract events."));
  }, []);
  return (
    <section className="panel">
      {list === null && !err && <p className="sub">{t("Reading events from Stellar…")}</p>}
      {list?.length === 0 && <p className="sub">{t("Nothing settled in the last week.")}</p>}
      {err && <p className="err">{t(err)}</p>}
      {list?.map((e) => (
        <div key={`${e.tx}${e.kind}${e.intentId}`} className="order">
          <div className="top-line">
            <span>{t("Order #{id}", { id: e.intentId })}: {describe(e, t)}</span>
            <a className="tag" href={`${EXPERT}/tx/${e.tx}`} target="_blank" rel="noreferrer">tx {e.tx.slice(0, 8)}</a>
          </div>
          <span style={{ fontSize: "0.78rem", color: "#9ba19f" }}>{new Date(e.at).toUTCString()}</span>
        </div>
      ))}
    </section>
  );
}
