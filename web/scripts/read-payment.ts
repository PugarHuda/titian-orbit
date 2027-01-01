// Asks the standalone verifier (contracts/verifier) what a real PayPal sandbox payment proof says, then offers it the same
// proof edited. No keys: both calls are simulated against the network's RPC, and the contract stores nothing.
// usage: node scripts/read-payment.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import { edited, type SavedProof } from "../src/lib/probe.ts";
import { readPayment } from "../src/lib/readPayment.ts";

const saved: SavedProof & { attestor: string } = JSON.parse(fs.readFileSync(new URL("../../docs/paypal-proof-38.json", import.meta.url), "utf8"));
const paid = await readPayment(saved, "paypal");
console.log(`paid ${paid.amount} ${paid.currency} at ${paid.paidAt} for order "${paid.message}", payment ${paid.id.slice(0, 16)}…`);
assert.equal(paid.amount, 2);
assert.equal(paid.message, "38");
const no = await readPayment(edited(saved), "paypal").then(() => "accepted", (e) => String(e.message ?? e));
assert.match(no, /#1\)|UnknownAttestor|not from one of/, no.slice(0, 200));
console.log("the same proof with the amount edited: refused, no trusted attestor signed it");
