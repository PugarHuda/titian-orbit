// Inbound CCTP: the hook data Circle's CctpForwarder reads to pick the Stellar recipient.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { FORWARDER, forwardHookData, forwarderBytes32, hookRecipient, parseBurnMessage } from "../src/lib/cctp.ts";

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

test("a CCTP v2 burn message is read from its bytes", () => {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const w = (n: bigint | string) => typeof n === "string" ? Buffer.from(n.slice(2), "hex") : Buffer.from(n.toString(16).padStart(64, "0"), "hex");
  const fwd = forwarderBytes32(), z = Buffer.alloc(32), g = Keypair.random().publicKey();
  const header = Buffer.concat([u32(1), u32(26), u32(27), z, z, z, w(fwd), u32(2000), u32(2000)]);
  const body = Buffer.concat([u32(1), z, w(fwd), w(4684692n), z, z, w(7n), z, forwardHookData(g)]);
  const p = parseBurnMessage("0x" + Buffer.concat([header, body]).toString("hex"));
  assert.equal(p.destinationDomain, 27);
  assert.equal(p.destinationCaller, fwd);
  assert.equal(p.mintRecipient, fwd);
  assert.equal(p.amount, "4684692");
  assert.equal(p.feeExecuted, "7");
  assert.equal(hookRecipient(p.hookData), g);
  assert.throws(() => parseBurnMessage("0x00"));
});
