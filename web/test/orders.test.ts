import assert from "node:assert/strict";
import { test } from "node:test";
import { Address, SorobanDataBuilder, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { CONTRACT_ID } from "../src/lib/config.ts";
import { makeRoomAhead } from "../src/lib/orders.ts";

const key = (name: string, id: bigint) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: new Address(CONTRACT_ID).toScAddress(), durability: xdr.ContractDataDurability.persistent,
  key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), nativeToScVal(id, { type: "u64" })]),
}));
const named = (d: xdr.SorobanTransactionData) => d.resources.footprint.readWrite.map((k) => "contractData" in k ? scValToNative(k.contractData.key) : null);

test("an order also names the numbers other orders may leave it", () => {
  const d = new SorobanDataBuilder().setFootprint([], [key("Intent", 7n), key("Offer", 2n)]).setResources(1000, 10, 20).setResourceFee(100).build();
  const r = makeRoomAhead(d, 3);
  // added after the simulated ones: a transaction's restore list points at positions
  assert.deepEqual(named(r), [["Intent", 7n], ["Offer", 2n], ["Intent", 8n], ["Intent", 9n], ["Intent", 10n]]);
  assert.ok(r.resources.writeBytes > 20 && BigInt(r.resourceFee) > 100n);
  assert.throws(() => makeRoomAhead(new SorobanDataBuilder().setFootprint([], [key("Offer", 2n)]).build()), /opened no order/);
});
