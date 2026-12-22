// One event without an order number (insurance_paid) once emptied /stats and broke every page that reads history.
import assert from "node:assert/strict";
import test from "node:test";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { decodeEvent } from "../src/lib/events.ts";

test("an event is read with or without an order number", () => {
  const base = { value: nativeToScVal({ amount: 5n }), txHash: "ab", ledgerClosedAt: "2026-12-22T00:00:00Z" };
  const kind = (s: string) => nativeToScVal(s, { type: "symbol" });
  assert.equal(decodeEvent({ ...base, topic: [kind("intent_fulfilled"), nativeToScVal(7n, { type: "u64" })] }).id, 7);
  const e = decodeEvent({ ...base, topic: [kind("insurance_paid")] });
  assert.ok(e.kind === "insurance_paid" && Number.isNaN(e.id) && e.v.amount === 5n);
});
