// Asks the standalone verifier (contracts/verifier) what a real PayPal sandbox payment proof says, then offers it the same
// proof edited. No keys: both calls are simulated against the network's RPC, and the contract stores nothing.
// usage: node scripts/read-payment.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import { VERIFIER_ID } from "../src/lib/config.ts";
import { edited, type SavedProof } from "../src/lib/probe.ts";
import { toProofArg } from "../src/lib/proof.ts";
import { readClient } from "../src/lib/ramp.ts";

const saved: SavedProof & { attestor: string } = JSON.parse(fs.readFileSync(new URL("../../docs/paypal-proof-38.json", import.meta.url), "utf8"));
// the recipe and the attestor to trust come from the escrow's own PayPal rail, not from the proof
const rail = (await (await readClient()).provider({ name: "paypal" })).result;
const b = (s: string) => Buffer.from(s), text = (u: Uint8Array) => Buffer.from(u).toString();
const rules = { provider_hash: rail.provider_hash, attestors: rail.attestors, threshold: 1, amount_key: b("amount"), payee_key: b("payee"), payment_id_key: b("paymentId"), currency_key: b("currency"), time_key: b("paidAt"), decimals: 2 };
type Payment = { amount: bigint; currency: Uint8Array; paid_at: bigint; message: Uint8Array; id: Uint8Array };
const verifier = (await readClient(VERIFIER_ID)) as unknown as { read(a: { proof: unknown; rules: typeof rules }): Promise<{ result: Payment & { unwrap?: () => Payment } }> };
const read = async (p: SavedProof) => { const { result: r } = await verifier.read({ proof: toProofArg(p.claim, [p.signature]), rules }); return r.unwrap ? r.unwrap() : r; };

const paid = await read(saved);
console.log(`paid ${Number(paid.amount) / 100} ${text(paid.currency)} at ${new Date(Number(paid.paid_at) * 1000).toISOString()} for order "${text(paid.message)}", payment ${Buffer.from(paid.id).toString("hex").slice(0, 16)}…`);
assert.equal(paid.amount, 200n);
assert.equal(text(paid.message), "38");
const no = await read(edited(saved)).then(() => "accepted", (e) => String(e.message ?? e));
assert.match(no, /#1\)|UnknownAttestor|not from one of/, no.slice(0, 200));
console.log("the same proof with the amount edited: refused, no trusted attestor signed it");
