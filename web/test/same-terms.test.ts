import assert from "node:assert/strict";
import { test } from "node:test";
import { sameTerms } from "../src/lib/quotes.ts";

const o = (id: number, x = {}) => ({ id, seller: "GA", provider: "demo", gate: "GG", currency: "EUR", premium_bps: 100, price_e7: 0n, available: 50_0000000n, min_order: 1_0000000n, max_order: 0n, ...x });

test("a buyer who comes second only moves to the same seller's offer on the same terms", () => {
  const taken = o(0, { available: 1n });
  const others = [taken, o(1, { seller: "GB" }), o(2, { premium_bps: 300 }), o(3, { currency: "BRL" }), o(4, { available: 3_0000000n }), o(5, { provider: "paypal" }), o(6, { premium_bps: undefined }), o(7)];
  assert.deepEqual(sameTerms(others, taken, 0, 5_0000000n).map((x) => x.id), [7]);
});
