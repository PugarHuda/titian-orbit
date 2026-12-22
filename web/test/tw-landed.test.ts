import assert from "node:assert/strict";
import test from "node:test";
import { Address } from "@stellar/stellar-sdk";
import { CONTRACT_ID } from "../src/lib/config.ts";
import { landed } from "../src/lib/tw.ts";

const late = new Error("Transaction rejected by Stellar: Your transaction submission request has timed out.");
const ledger = (...states: object[]) => ({ getTransaction: async () => (states.length > 1 ? states.shift() : states[0]) }) as never;

test("an escrow step that timed out counts as done only once the ledger shows it", async () => {
  assert.deepEqual(await landed("h", late, ledger({ status: "NOT_FOUND" }, { status: "SUCCESS" }), 0), {});
  assert.deepEqual(await landed("h", late, ledger({ status: "SUCCESS", returnValue: new Address(CONTRACT_ID).toScVal() }), 0), { contractId: CONTRACT_ID });
  await assert.rejects(landed("h", late, ledger({ status: "FAILED" }), 0), /timed out/);
  await assert.rejects(landed("h", late, ledger({ status: "NOT_FOUND" }), 0), /timed out/);
  await assert.rejects(landed("h", new Error("Milestone already approved"), ledger({ status: "SUCCESS" }), 0), /already approved/);
});
