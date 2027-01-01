// What contracts/verifier says a payment proof shows. A simulated call: no keys, and the contract stores nothing.
import { VERIFIER_ID } from "./config.ts";
import type { SavedProof } from "./probe.ts";
import { toProofArg } from "./proof.ts";
import { readClient } from "./ramp.ts";

export type Payment = { amount: number; currency: string; paidAt: string; message: string; id: string };

/** The recipe and the attestors to trust come from the escrow's own rail, not from the proof. */
export async function readPayment(p: SavedProof, railName: string): Promise<Payment> {
  const rail = (await (await readClient()).provider({ name: railName })).result;
  const b = (s: string) => Buffer.from(s), text = (u: Uint8Array) => Buffer.from(u).toString();
  const rules = { provider_hash: rail.provider_hash, attestors: rail.attestors, threshold: 1, amount_key: b("amount"), payee_key: b("payee"), payment_id_key: b("paymentId"), currency_key: b("currency"), time_key: b("paidAt"), decimals: 2 };
  const { result } = await (await readClient(VERIFIER_ID)).read({ proof: toProofArg(p.claim, [p.signature]), rules });
  const r = result.unwrap ? result.unwrap() : result;
  return { amount: Number(r.amount) / 100, currency: text(r.currency), paidAt: new Date(Number(r.paid_at) * 1000).toISOString(), message: text(r.message), id: Buffer.from(r.id).toString("hex") };
}
