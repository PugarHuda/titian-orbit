// Check for the shared-key fix in src/lib/ramp.ts: builds a Soroban call and a classic payment,
// spends their sequence number with another transaction first, then sends them. Without the fix
// both fail with txBadSeq; with it both land. usage: node scripts/seq-race.ts
import assert from "node:assert/strict";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, SorobanDataBuilder, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE } from "../src/lib/config.ts";
import { keyClient, submitFresh } from "../src/lib/ramp.ts";

const kp = Keypair.random();
const h = new Horizon.Server(HORIZON_URL);
assert.ok((await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`)).ok, "friendbot");
const bump = async () => {
  const t = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.bumpSequence({ bumpTo: "0" })).setTimeout(60).build();
  t.sign(kp);
  await h.submitTransaction(t); // uses the sequence number the transaction under test was built on
};

// Soroban: a read call sent as a transaction (force), built before the sequence moves
const call = await (await keyClient(kp.secret())).config();
await bump();
const sent = await call.signAndSend({ force: true });
assert.equal(sent.getTransactionResponse?.status, "SUCCESS");
console.log("soroban: resequenced and landed", sent.sendTransactionResponse?.hash);
// the resource fee is in the bid once, however often the transaction was rebuilt
assert.equal(Number(call.signed!.fee), Number(call.simulationData.transactionData.resourceFee) + 10_000);

// Soroban: the state a call reads moved between its simulation and its ledger (a new oracle price
// round, another order), so its footprint is stale and it traps on-chain: simulated again, it lands
const stale = await (await keyClient(kp.secret())).config();
const sim = stale.simulationData;
Object.assign(stale, { simulationTransactionData: new SorobanDataBuilder(sim.transactionData).setReadOnly([]).build() });
const fresh = await stale.signAndSend({ force: true });
assert.equal(fresh.getTransactionResponse?.status, "SUCCESS");
console.log("soroban: stale footprint simulated again and landed", fresh.sendTransactionResponse?.hash);

// a call whose simulated fee is above what a transaction's own fee field holds (429 XLM) goes out inside a fee bump
const dear = await (await keyClient(kp.secret())).config();
Object.assign(dear.simulation!, { minResourceFee: "4500000000" });
const paid = await dear.signAndSend({ force: true });
assert.equal(paid.getTransactionResponse?.status, "SUCCESS");
assert.ok((paid.getTransactionResponse as { feeBump?: boolean }).feeBump);
console.log("soroban: 450 XLM bid landed in a fee bump", paid.sendTransactionResponse?.hash);

// classic: a payment to itself, built before the sequence moves
const pay = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
  .addOperation(Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: "1" })).setTimeout(60).build();
pay.sign(kp);
await bump();
const r = await submitFresh(kp, pay);
assert.ok((await h.transactions().transaction(r.hash).call()).successful);
console.log("classic: resequenced and landed", r.hash);

// five Soroban sends from the one key at once: the queue holds one transaction per account, so
// the others are turned away (TRY_AGAIN_LATER / DUPLICATE) and must be resequenced until all land
const c5 = await keyClient(kp.secret());
const all = await Promise.all([0, 1, 2, 3, 4].map(async () => (await (await c5.config()).signAndSend({ force: true })).getTransactionResponse?.status));
assert.deepEqual(all, ["SUCCESS", "SUCCESS", "SUCCESS", "SUCCESS", "SUCCESS"]);
console.log("five at once: all landed");
