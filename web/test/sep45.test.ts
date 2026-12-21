// SEP-45's authorization_entries: an XDR list of entries, encoded and decoded without loss.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Contract, Keypair, Networks, authorizeEntry, xdr, nativeToScVal } from "@stellar/stellar-sdk";
import { decodeEntries, encodeEntries } from "../src/lib/authlist.ts";

test("an entry list round-trips through base64, count first", async () => {
  const kp = Keypair.random();
  const op = new Contract("CCQYB3NTEDFRFKQ7X3AYKWA3BDMQTRAFELSZV6J3BXWUAUKABDQPGV44").call("web_auth_verify", nativeToScVal({ account: "C" }));
  assert.ok("invokeHostFunctionOp" in op.body);
  const fn = op.body.invokeHostFunctionOp.hostFunction;
  assert.ok("invokeContract" in fn);
  // an unsigned address entry, then the same entry signed
  const unsigned = xdr.SorobanAuthorizationEntry.fromXdrObject({
    credentials: { type: 1, address: { address: Address.fromString(kp.publicKey()).toScAddress().toXdrObject(), nonce: 7n, signatureExpirationLedger: 0, signature: { type: 1 } } },
    rootInvocation: { function: { type: 0, contractFn: fn.invokeContract.toXdrObject() }, subInvocations: [] },
  } as never);
  const signed = await authorizeEntry(unsigned, kp, 1000, Networks.TESTNET);
  const b64 = encodeEntries([unsigned, signed]);
  assert.equal(Buffer.from(b64, "base64").readUInt32BE(0), 2);
  const back = decodeEntries(b64);
  assert.equal(back.length, 2);
  assert.equal(Buffer.from(back[1].toXDR()).toString("hex"), Buffer.from(signed.toXDR()).toString("hex"));
  assert.equal(decodeEntries(encodeEntries([])).length, 0);
});
