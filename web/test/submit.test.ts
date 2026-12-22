import assert from "node:assert/strict";
import test from "node:test";
import { submitTx } from "../src/lib/submit.ts";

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
  await assert.rejects(run(server([504, 504, 504, 504, 504, "ok"])), /504/);
});
