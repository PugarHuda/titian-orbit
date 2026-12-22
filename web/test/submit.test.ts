import assert from "node:assert/strict";
import test from "node:test";
import { Unsure, fate, submitTx } from "../src/lib/submit.ts";

const tx = { hash: () => new Uint8Array([0xab]) };
const err = (status: number) => Object.assign(new Error(`Server responded: ${status}`), { response: { status } });
const server = (replies: (number | "ok")[], landedAfter = Infinity) => {
  let sent = 0;
  return {
    count: () => sent,
    submitTransaction: async () => { const r = replies[sent++]; if (r === "ok") return { hash: "ab" }; throw err(r); },
    transactions: () => ({ transaction: () => ({ call: async () => { if (sent >= landedAfter) return { successful: true }; throw err(404); } }) }),
  };
};
const run = (s: ReturnType<typeof server>) => submitTx(s as never, tx as never, 0);

test("a 504 is sent again, a refusal is not, and one that landed anyway counts", async () => {
  const again = server([504, 504, "ok"]);
  assert.deepEqual(await run(again), { hash: "ab" });
  assert.equal(again.count(), 3);
  const refused = server([400, "ok"]);
  await assert.rejects(run(refused), /400/);
  assert.equal(refused.count(), 1);
  assert.deepEqual(await run(server([504, 400], 2)), { hash: "ab" }); // the retry is refused because the first one landed
  await assert.rejects(run(server([504, 504, 504, 504, 504, "ok"])), Unsure);
});

test("a payment is only given up for dead when it cannot land any more", async () => {
  const h = (r: object | number) => ({ transactions: () => ({ transaction: () => ({ call: async () => { if (typeof r === "number") throw err(r); return r; } }) }) }) as never;
  assert.equal(await fate(h({ successful: true }), "ab", 100, 999), "landed");
  assert.equal(await fate(h({ successful: false }), "ab", 100, 50), "dead");
  assert.equal(await fate(h(404), "ab", 100, 110), "waiting"); // just past its bound: Horizon may lag
  assert.equal(await fate(h(404), "ab", 100, 131), "dead");
  assert.equal(await fate(h(404), "ab", 0, 1e12), "waiting"); // no bound: it could always land
  await assert.rejects(fate(h(504), "ab", 100, 999), /504/);
});
