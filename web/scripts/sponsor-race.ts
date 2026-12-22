// Five visitors ask for a test wallet at once, as the buy page does, while the anchor may be relaying orders.
// Each must get an account with a USDC trustline within a few ledgers. usage: node scripts/sponsor-race.ts [site]
import assert from "node:assert/strict";
import { Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE } from "../src/lib/config.ts";
import { submitTx } from "../src/lib/submit.ts";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const h = new Horizon.Server(HORIZON_URL);
const took = await Promise.all([0, 1, 2, 3, 4].map(async () => {
  const kp = Keypair.random(), t0 = Date.now();
  for (let tries = 0; ; tries++) {
    const r = await (await fetch(`${base}/api/sponsor`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: kp.publicKey() }) })).json();
    assert.ok(r.xdr, r.error);
    const tx = TransactionBuilder.fromXDR(r.xdr, PASSPHRASE);
    tx.sign(kp);
    try { await submitTx(h, tx); break; } catch (e) { if (tries >= 3) throw e; await new Promise((x) => setTimeout(x, 1000 + Math.random() * 3000)); }
  }
  const a = await h.loadAccount(kp.publicKey());
  assert.ok(a.balances.some((b) => "asset_code" in b && b.asset_code === "USDC"));
  return Math.round((Date.now() - t0) / 1000);
}));
console.log(`five test wallets at once, seconds each: ${took.join(", ")}`);
