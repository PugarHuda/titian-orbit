import assert from "node:assert/strict";
import test from "node:test";
import { CONTRACT_ID, USDC_ISSUER } from "../src/lib/config.ts";
import { paidUnder } from "../src/lib/treasury.ts";

test("a QR is paid only from USDC the escrow sent for that very order", () => {
  const hot = "GHOT";
  const c = { type: "transfer", asset_code: "USDC", asset_issuer: USDC_ISSUER, from: CONTRACT_ID, to: hot, amount: "4.9875000", destination_muxed_id: "7" };
  assert.equal(paidUnder([c, { ...c, amount: "0.0125000" }], "7", hot, CONTRACT_ID), 5);
  for (const bad of [{ destination_muxed_id: "8" }, { destination_muxed_id: undefined }, { from: "GSTRANGER" }, { to: "GOTHER" }, { asset_issuer: "GFAKE" }, { asset_code: "EURC" }, { type: "mint" }]) {
    assert.equal(paidUnder([{ ...c, ...bad }], "7", hot, CONTRACT_ID), 0, JSON.stringify(bad));
  }
});
