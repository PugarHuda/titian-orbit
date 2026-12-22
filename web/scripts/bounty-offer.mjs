// Lists the /bounty prize on a contract that is already seeded (scripts/seed.mjs lists it on a fresh one).
// Prints the offer id for NEXT_PUBLIC_BOUNTY_OFFER / config.ts BOUNTY. usage: node scripts/bounty-offer.mjs
import fs from "node:fs";
const env = Object.fromEntries(fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)));
Object.assign(process.env, env);
const { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
const { BOUNTY, CONTRACT_ID, HORIZON_URL, PASSPHRASE, USDC_ISSUER } = await import("../src/lib/config.ts");
const { keyClient } = await import("../src/lib/ramp.ts");
const { sealPayee } = await import("../src/lib/seal.ts");

const kp = Keypair.fromSecret(env.SELLER_BRL_SECRET), seller = kp.publicKey();
const c = await keyClient(env.SELLER_BRL_SECRET);
const n = Number((await c.offer_count()).result);
for (let id = 0; id < n; id++) {
  const o = (await c.offer({ offer_id: BigInt(id) })).result;
  if (o.seller === seller && o.provider === "paypal" && !o.closed) { console.log(`already listed: offer ${id} on ${CONTRACT_ID}`); process.exit(0); }
}
const h = new Horizon.Server(HORIZON_URL), usdc = new Asset("USDC", USDC_ISSUER);
const a = await h.loadAccount(seller);
const held = Number(a.balances.find((b) => b.asset_code === "USDC")?.balance ?? 0);
if (held < 30) {
  const tx = new TransactionBuilder(a, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "1000", destination: seller, destAsset: usdc, destAmount: (30 - held).toFixed(7) })).setTimeout(60).build();
  tx.sign(kp);
  await h.submitTransaction(tx);
}
const { hash, box } = sealPayee(BOUNTY.payee), prize = BigInt(BOUNTY.prize) * 10_000_000n;
const sent = await (await c.create_offer({ seller, amount: 5n * prize, currency: "USD", price_e7: (await c.fair_price({ currency: "USD" })).result, provider: "paypal", payee_hash: hash, payee_box: box,
  terms: { min_order: prize, max_order: prize, gate: Keypair.fromSecret(env.ANCHOR_SECRET).publicKey(), premium_bps: null } })).signAndSend();
console.log(`offer ${sent.result} on ${CONTRACT_ID}, tx ${sent.sendTransactionResponse?.hash}`);
