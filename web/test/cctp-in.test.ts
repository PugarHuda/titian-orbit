// Inbound CCTP: the hook data Circle's CctpForwarder reads to pick the Stellar recipient.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { FORWARDER, forwardHookData, forwarderBytes32, hookRecipient } from "../src/lib/cctp.ts";

test("hook data: 24 zero bytes, version 0, the strkey's length, then the strkey", () => {
  const g = Keypair.random().publicKey();
  const h = forwardHookData(g);
  assert.equal(h.length, 32 + 56);
  assert.ok(h.subarray(0, 28).every((x) => x === 0));
  assert.equal(h.readUInt32BE(28), 56);
  assert.equal(h.subarray(32).toString("utf8"), g);
  assert.equal(hookRecipient("0x" + h.toString("hex")), g);
  assert.equal(hookRecipient("0x" + Buffer.from(FORWARDER).toString("hex")), null); // not zero-prefixed
  assert.throws(() => forwardHookData("0x2f76B79bF3B57737259836B9A1b11359e636697D"));
});

test("the forwarder is both mint recipient and caller, as its 32-byte contract id", () => {
  assert.match(forwarderBytes32(), /^0x[0-9a-f]{64}$/);
});
