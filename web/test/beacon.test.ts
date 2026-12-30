// The jurors of a dispute are drawn by drand's signature for a round: the contract wants it as an uncompressed point.
import assert from "node:assert/strict";
import { test } from "node:test";
import { beaconSig, QUICKNET_KEY } from "../src/lib/beacon.ts";

test("round 1000 of quicknet, as the contract's own test has it", async (t) => {
  let asked = "";
  t.mock.method(globalThis, "fetch", async (u: string) => { asked = u; return Response.json({ round: 1000, signature: "b44679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e39" }); });
  assert.equal((await beaconSig(1000n)).toString("hex"), "144679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e3911f92e4521ef54f047b64b85fa98db2d46f0f44add1f60b93f8a0dbddd63b34f238657c2d93aed18b90bddd60a01b6d2");
  assert.match(asked, /52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971\/public\/1000$/);
  assert.equal(QUICKNET_KEY.length, 192);
  assert.equal(QUICKNET_KEY.toString("hex").slice(0, 16), "03cf0f2896adee7e");
});
