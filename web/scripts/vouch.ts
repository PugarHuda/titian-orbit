// Backing a seller on the live network, with accounts made for the run: stake, reward, notice, and an early exit refused.
// usage: node scripts/vouch.ts
import assert from "node:assert/strict";
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE, USDC_ISSUER, VOUCH_ID } from "../src/lib/config.ts";
import { keyClient, readClient } from "../src/lib/ramp.ts";

const h = new Horizon.Server(HORIZON_URL), usdc = new Asset("USDC", USDC_ISSUER), [backer, seller] = [Keypair.random(), Keypair.random()];
await Promise.all([backer, seller].map(async (k) => {
  assert.ok((await fetch(`https://friendbot.stellar.org?addr=${k.publicKey()}`)).ok, "friendbot");
  const tx = new TransactionBuilder(await h.loadAccount(k.publicKey()), { fee: "10000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "2000", destination: k.publicKey(), destAsset: usdc, destAmount: "20" })).setTimeout(60).build();
  tx.sign(k);
  await h.submitTransaction(tx);
}));
const who = { backer: backer.publicKey(), seller: seller.publicKey() }, U = 10_000_000n;
const [b, s, r] = await Promise.all([keyClient(backer.secret(), VOUCH_ID), keyClient(seller.secret(), VOUCH_ID), readClient(VOUCH_ID)]);
const stakeNow = async () => (await r.stake(who)).result as [bigint, bigint];
const staked = await (await b.back({ ...who, amount: 10n * U })).signAndSend();
assert.equal((await r.backing({ seller: who.seller })).result, 10n * U);
await (await s.reward({ from: who.seller, seller: who.seller, amount: 2n * U })).signAndSend();
assert.equal((await stakeNow())[0], 12n * U, "the only backer gets the whole reward");
await (await b.notice(who)).signAndSend();
assert.ok(Number((await stakeNow())[1]) > Date.now() / 1000 + 13 * 86_400, "two weeks' notice");
const early = await b.leave(who).then((x) => (x.result as { isErr?: () => boolean })?.isErr?.() ?? false, () => true);
assert.ok(early, "leaving before the notice is up must be refused");
console.log(`backed ${who.seller.slice(0, 6)}… with 10 USDC (${staked.sendTransactionResponse?.hash}), reward shared, early exit refused`);
