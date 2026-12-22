// Check for keepFunded in src/lib/channels.ts: a drained account comes back over its floor, and a new address is opened.
// usage: node scripts/keep-funded.ts
import assert from "node:assert/strict";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { keepFunded } from "../src/lib/channels.ts";
import { HORIZON_URL, PASSPHRASE } from "../src/lib/config.ts";
const h = new Horizon.Server(HORIZON_URL), kp = Keypair.random(), bal = (a: Horizon.AccountResponse) => Number(a.balances.find((b) => b.asset_type === "native")!.balance);
assert.ok(bal(await keepFunded(kp.publicKey(), 1000)) >= 1000);
const sink = Keypair.random(); await keepFunded(sink.publicKey(), 1);
const t = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).addOperation(Operation.payment({ destination: sink.publicKey(), asset: Asset.native(), amount: "9997" })).setTimeout(60).build();
t.sign(kp); await h.submitTransaction(t);
assert.ok(bal(await h.loadAccount(kp.publicKey())) < 5);
const after = bal(await keepFunded(kp.publicKey(), 1000)); assert.ok(after >= 1000); console.log("drained, then", after);
