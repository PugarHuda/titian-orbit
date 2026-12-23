// The rail report: for each way to pay, who has to be honest, what a proof shows, and when one last worked. Rules, signers
// and proofs are read from the contract; `trust` and `risk` are ours to state.
import saved from "../../public/proofs/paypal.json" with { type: "json" };
import { RAILS } from "./config.ts";
import { contractEvents } from "./events.ts";
import { askEscrow } from "./probe.ts";
import { listOffers, readClient } from "./ramp.ts";

export const NOTES: Record<string, { trust: string; risk: string }> = {
  demo: {
    trust: "Titian. Our own test key signs these records, so this rail shows how the contract checks a proof, not that anyone paid.",
    risk: "Anyone can make a proof here, on purpose: it is what lets you try the whole flow without a bank account.",
  },
  paypal: {
    trust: "Reclaim's public attestor, to report what PayPal's own page showed the buyer. Titian cannot sign on this rail.",
    risk: "A buyer can reverse a PayPal payment weeks later. The contract cannot see that, so the seller carries the risk, as on every person-to-person market.",
  },
  wise: { trust: "Nobody yet: the contract refuses orders on this rail.", risk: "The public recipe does not show who was paid, when, or which payment it was. The contract needs all three." },
  revolut: { trust: "Nobody yet: the contract refuses orders on this rail.", risk: "The public recipe does not show who was paid, when, or which payment it was. The contract needs all three." },
};
// the last PayPal order before this contract; the newest one on this contract replaces it
const EARLIER: Record<string, { tx: string; at: string }> = { paypal: { tx: "d96d8d0bf6bda08f1a1ceb0f507ad667d9af47e5fa9dc42921b406e6f2cb214f", at: "2026-12-22" } };

export async function railReport() {
  const [c, events, offers] = await Promise.all([readClient(), contractEvents().catch(() => []), listOffers()]);
  const proven = events.filter((e) => e.kind === "intent_fulfilled" && !["seller", "panel", "optimistic"].includes(Buffer.from(e.v.payment_id as Uint8Array).toString("utf8"))).reverse();
  // ponytail: looks at the 60 newest proofs only; index by rail when one rail hides another
  const receipts = await Promise.all(proven.slice(0, 60).map((e) => c.receipt({ intent_id: BigInt(e.id) }).then((r) => ({ e, rail: String(r.result?.provider) }), () => null)));
  return Promise.all(Object.keys(RAILS).map(async (name) => {
    const spec = await c.provider({ name }).then((r) => r.result, () => null);
    if (!spec?.attestors) return { name, label: RAILS[name].label, open: false as const };
    const last = receipts.find((r) => r?.rail === name)?.e;
    const mine = offers.filter((o) => o.provider === name);
    const keys = { amount: spec.amount_key, currency: spec.currency_key, recipient: spec.recipient_key, "payment time": spec.time_key, "payment id": spec.payment_id_key };
    // a genuine proof kept from an earlier order: 13 means signature and recipe are still accepted today
    const check = name === "paypal" && mine[0]
      ? await askEscrow(saved, mine[0].id).catch(() => null) : null;
    return {
      name, label: RAILS[name].label, open: true as const,
      signers: spec.attestors.map((a: Buffer) => `0x${Buffer.from(a).toString("hex")}`) as string[],
      needed: Math.max(1, Number(spec.threshold)),
      proves: Object.entries(keys).filter(([, k]) => k?.length).map(([k]) => k),
      last: last ? { tx: last.tx, at: last.at.slice(0, 10) } : EARLIER[name] ?? null,
      offers: mine.length, usdc: mine.reduce((n, o) => n + Number(o.available), 0) / 1e7,
      check,
    };
  }));
}
