import assert from "node:assert/strict";
import { test } from "node:test";
import { webhookDigest, webhookFresh } from "../src/lib/fystack.ts";

test("a replayed Fystack event is refused by its own clock", () => {
  const now = Date.parse("2026-12-22T10:00:00Z");
  assert.equal(webhookFresh({ event: "deposit.confirmed", payload: {} }, now), true); // no timestamp: digest de-dup covers it
  assert.equal(webhookFresh({ payload: { created_at: "2026-12-22T09:30:00Z" } }, now), true);
  assert.equal(webhookFresh({ payload: { created_at: "2026-12-22T07:00:00Z" } }, now), false);
  assert.equal(webhookFresh({ timestamp: Math.floor(now / 1000) - 7200 }, now), false); // seconds
  assert.equal(webhookFresh({ timestamp: now + 3_600_000 }, now), false); // future
  assert.equal(webhookFresh({ created_at: "not a date" }, now), false);
});

test("the digest ignores key order and changes with any field", () => {
  assert.equal(webhookDigest({ a: 1, b: { c: 2 } }), webhookDigest({ b: { c: 2 }, a: 1 }));
  assert.notEqual(webhookDigest({ a: 1 }), webhookDigest({ a: 2 }));
});
