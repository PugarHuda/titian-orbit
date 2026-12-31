// Backing a seller on the live network, with accounts made for the run: stake, reward, notice, and an early exit refused.
// usage: node scripts/vouch.ts [ruled]
// `ruled` goes on: the seller lists USDC, an order is disputed, the drawn jurors rule for the buyer, and a quarter of the
// backing burns. It needs the jurors' keys in .secrets.env. We play every part, the jurors included.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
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

if (process.argv[2] === "ruled") {
  const { execFileSync } = await import("node:child_process"), { readFileSync } = await import("node:fs");
  for (const l of readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }
  const { sealPayee } = await import("../src/lib/seal.ts");
  type Tx = Promise<{ signAndSend(): Promise<{ result: unknown; sendTransactionResponse?: { hash: string } }> }>;
  const send = async (what: string, tx: Tx) => { const x = await (await tx).signAndSend(); console.log(`${what}: ${x.sendTransactionResponse?.hash}`); return x.result; };
  const buyer = Keypair.random(), buy = buyer.publicKey();
  assert.ok((await fetch(`https://friendbot.stellar.org?addr=${buy}`)).ok, "friendbot");
  const tx = new TransactionBuilder(await h.loadAccount(buy), { fee: "10000", networkPassphrase: PASSPHRASE }).addOperation(Operation.changeTrust({ asset: usdc })).setTimeout(60).build();
  tx.sign(buyer);
  await h.submitTransaction(tx);
  const usdcOf = async (a: string) => (await h.loadAccount(a)).balances.find((x) => "asset_code" in x && x.asset_code === "USDC")!.balance;
  const [sell, purchase, escrow] = await Promise.all([keyClient(seller.secret()), keyClient(buyer.secret()), readClient()]);
  const { hash: payee_hash, box: payee_box } = sealPayee("pix:ruled@titian.demo");
  // gated to this buyer, so no visitor meets a seller who is about to lose
  const offer_id = BigInt(String(await send("seller lists 10 USDC for this buyer only", sell.create_offer({ seller: who.seller, amount: 10n * U, currency: "EUR", price_e7: 0n, provider: "demo", payee_hash, payee_box, terms: { min_order: 0n, max_order: 0n, gate: buy, premium_bps: 0 } }))));
  const intent_id = BigInt(String(await send("buyer orders 5 USDC", purchase.signal_intent({ caller: buy, recipient: buy, offer_id, amount: 5n * U, sep24_ref: undefined, onward: undefined }))));
  await send(`order #${intent_id} disputed by the buyer`, purchase.dispute({ by: buy, intent_id }));
  console.log(execFileSync(process.execPath, [fileURLToPath(new URL("vote.ts", import.meta.url)), String(intent_id), "buyer", "2"], { encoding: "utf8" }).trim());
  assert.equal((await escrow.reputation({ seller: who.seller })).result.lost, 1, "the ruling is on the seller's record");
  // 5 USDC less the 0.25% fee, plus a tenth of the order from the seller's bond
  console.log(`buyer holds ${await usdcOf(buy)} USDC`);
  assert.ok(Number(await usdcOf(buy)) > 5.4);
  await send("backers' quarter burned", b.slash({ seller: who.seller }));
  assert.equal((await stakeNow())[0], 9n * U, "12 USDC less a quarter, although the backer had given notice");
  await send("seller closes the offer", sell.close_offer({ offer_id }));
  console.log("ok");
}
