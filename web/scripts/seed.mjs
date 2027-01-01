// Seeds a freshly deployed Titian ramp on testnet: registers the demo rail, gives the
// demo sellers testnet USDC (swapped from XLM on the testnet DEX) and opens their offers.
// usage: node scripts/seed.mjs <CONTRACT_ID>
import fs from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder, contract } from "@stellar/stellar-sdk";
import { sealPayee } from "../src/lib/seal.ts";

const CID = process.argv[2];
const env = Object.fromEntries(
  fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)),
);
process.env.ANCHOR_SECRET = env.ANCHOR_SECRET; // payee boxes are sealed for the anchor
process.env.TITIAN_SEAL_KEY = env.TITIAN_SEAL_KEY;
const RPC = "https://soroban-testnet.stellar.org";
const PASS = Networks.TESTNET;
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const b = (s) => Buffer.from(s, "utf8");
const hex = (h) => Buffer.from(h.replace(/^0x/, ""), "hex");

const client = (secret) => {
  const kp = Keypair.fromSecret(secret);
  return contract.Client.from({ contractId: CID, rpcUrl: RPC, networkPassphrase: PASS, publicKey: kp.publicKey(), ...contract.basicNodeSigner(kp, PASS) });
};

async function classic(secret, ops) {
  const kp = Keypair.fromSecret(secret);
  const acct = await horizon.loadAccount(kp.publicKey());
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASS }).setTimeout(60);
  ops.forEach((o) => tx.addOperation(o));
  const t = tx.build();
  t.sign(kp);
  return horizon.submitTransaction(t);
}

const admin = await client(env.ADMIN_SECRET);
const demo = {
  provider_hash: b(env.DEMO_PROVIDER_HASH),
  attestors: [hex(env.DEMO_ATTESTOR_ADDR)],
  amount_key: b("amount"),
  recipient_key: b("recipient"),
  payment_id_key: b("paymentId"),
  currency_key: b("currency"),
  time_key: b("timestamp"),
  fiat_decimals: 2,
  threshold: 1,
};
await (await admin.set_provider({ name: "demo", spec: demo })).signAndSend();
// how the demo bank says a transfer was clawed back (contract v1.6, `prove_reversal`)
await (await admin.set_reversal({ name: "demo", spec: { ...demo, provider_hash: b(`${env.DEMO_PROVIDER_HASH}-reversal`) } })).signAndSend();
console.log("demo rail registered, with its reversal recipe");

// PayPal (sandbox): real payments, proven by Reclaim's public attestor (scripts/paypal.ts).
// The hash pins the recipe; `node scripts/paypal.ts hash` recomputes it.
await (
  await admin.set_provider({
    name: "paypal",
    spec: {
      provider_hash: b("0x0428106820d0845e778d89ed4f767952fec371f3a49b2897f2882b29aecddeea"),
      attestors: [hex("0x244897572368eadf65bfbc5aec98d8e5443a9072")],
      amount_key: b("amount"),
      recipient_key: b("payee"),
      payment_id_key: b("paymentId"),
      currency_key: b("currency"),
      time_key: b("paidAt"),
      fiat_decimals: 2,
      threshold: 1,
    },
  })
).signAndSend();
// PayPal payments can be clawed back: half of a buyer's limit
await (await admin.set_rail_risk({ name: "paypal", limit_bps: 5_000 })).signAndSend();
console.log("paypal rail registered (Reclaim attestor 0x2448…9072), half limits");

// dispute panel: 2 of 3 (admin + two arbiter keys), 5% seller bond, 0.25% fee
const pk = (s) => Keypair.fromSecret(s).publicKey();
await (
  await admin.set_policy({
    fee_bps: 25,
    fee_to: pk(env.ADMIN_SECRET),
    arbiters: [pk(env.ADMIN_SECRET), pk(env.ARB1_SECRET), pk(env.ARB2_SECRET)],
    arbiter_k: 2,
    bond_bps: 500,
    base_limit: 100n * 10_000_000n,
    max_limit: 1_000n * 10_000_000n,
  })
).signAndSend();
console.log("policy: 2-of-3 panel, 5% bond");

// Trustless Work's platform address (read from one of its release_funds calls): escrows expect
// it when the Titian contract, their dispute resolver, settles them by rule
await (await admin.set_tw_platform({ platform: "GA6KH5VWPCHBOEF63X57SPX6T4H366YFFKKGCVDBTXT2N7JVL6PJCK7G" })).signAndSend();
console.log("Trustless Work platform set");

// the protocol fee goes to the admin account, which needs a USDC trustline to receive it
const adminPub = Keypair.fromSecret(env.ADMIN_SECRET).publicKey();
if (!(await horizon.loadAccount(adminPub)).balances.some((x) => x.asset_code === "USDC")) {
  await classic(env.ADMIN_SECRET, [Operation.changeTrust({ asset: USDC })]);
  console.log("admin USDC trustline added");
}

// both float at oracle +1%: a fixed price leaves the contract's 3% band when the rate moves, and `npm run judge` buys here
const sellers = [
  { secret: env.SELLER_EUR_SECRET, currency: "EUR", payee: "DE89-3704-0044-0532-0130-00", premium: 1.01, float: 100 },
  { secret: env.SELLER_BRL_SECRET, currency: "BRL", payee: "pix:loja-da-ana@titian.demo", premium: 1.01, float: 100 },
  // paid in PayPal sandbox dollars to the sandbox business account, at 1.00 USD per USDC
  { secret: env.SELLER_EUR_SECRET, currency: "USD", payee: "sb-3r5va54676617@business.example.com", premium: 1, float: null, provider: "paypal", amount: 50 },
  // the /bounty prize: a PayPal payee at a reserved TLD, which no honest payment can reach (config.ts BOUNTY)
  { secret: env.SELLER_BRL_SECRET, currency: "USD", payee: "nobody@titian-bounty.invalid", premium: 1, float: null, provider: "paypal", amount: 25, order: 5 },
];
// re-runnable: a seller who already has an offer in that currency on this contract is skipped
const reader = await client(env.ADMIN_SECRET);
const existing = [];
for (let id = 0n; id < (await reader.offer_count()).result; id++) existing.push((await reader.offer({ offer_id: id })).result);
for (const s of sellers) {
  const pub = Keypair.fromSecret(s.secret).publicKey();
  if (existing.some((o) => o.seller === pub && o.currency === s.currency && !o.closed)) {
    console.log(`${s.currency} offer already listed by ${pub}`);
    continue;
  }
  const acct = await horizon.loadAccount(pub);
  const held = acct.balances.find((x) => x.asset_code === "USDC");
  // for sale + the 5% bond + 10 to stake as a juror; top up from the DEX when short
  const amount = s.amount ?? 280;
  const need = Math.ceil(amount * 1.05 + 20);
  if (!held || Number(held.balance) < need) {
    await classic(s.secret, [
      ...(held ? [] : [Operation.changeTrust({ asset: USDC })]),
      Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "3000", destination: pub, destAsset: USDC, destAmount: String(Math.ceil(need + 10 - Number(held?.balance ?? 0))) }),
    ]);
  }
  const c = await client(s.secret);
  const fair = (await c.fair_price({ currency: s.currency })).result;
  const price = BigInt(Math.round(Number(fair) * s.premium));
  const { hash, box } = sealPayee(s.payee);
  const tx = await c.create_offer({ seller: pub, amount: BigInt(amount) * 10_000_000n, currency: s.currency, price_e7: price, provider: s.provider ?? "demo", payee_hash: hash, payee_box: box,
    // orders of 1 to 200 USDC, screened by the anchor (it co-signs every intent)
    terms: { min_order: BigInt(s.order ?? 1) * 10_000_000n, max_order: BigInt(s.order ?? 200) * 10_000_000n, gate: pk(env.ANCHOR_SECRET), premium_bps: s.float } });
  const sent = await tx.signAndSend();
  if (sent.getTransactionResponse?.status !== "SUCCESS") throw new Error(`${s.currency} offer failed: ${sent.getTransactionResponse?.status} ${JSON.stringify(sent.sendTransactionResponse?.errorResult ?? "")}`);
  const result = sent.result;
  console.log(`offer ${result} ${s.currency} @ ${Number(price) / 1e7}${s.float ? ` (floating, +${s.float / 100}%)` : ""} by ${pub}`);
}

// the alarm: a proof that takes the /bounty offer is forged by definition, and stops new PayPal orders by itself.
// The caps bound what a broken rail could release in an hour
for (const [name, cap] of [["paypal", 200n], ["demo", 5_000n]]) {
  let canary;
  for (let id = 0n; id < (await reader.offer_count()).result; id++) {
    const o = (await reader.offer({ offer_id: id })).result;
    if (o.provider === name && o.max_order === 5n * 10_000_000n && o.min_order === o.max_order && !o.closed) canary = id;
  }
  await (await admin.set_rail_guard({ name, hourly_cap: cap * 10_000_000n, canary })).signAndSend();
  console.log(`${name}: at most ${cap} USDC an hour${canary === undefined ? "" : `, canary offer ${canary}`}`);
}

// juror pool: the three standing arbiters and both sellers stake 10 USDC each. Disputes draw
// 3 of them at random, never a party to the order.
for (const secret of [env.ADMIN_SECRET, env.ARB1_SECRET, env.ARB2_SECRET, env.SELLER_EUR_SECRET, env.SELLER_BRL_SECRET]) {
  const pub = pk(secret);
  const acct = await horizon.loadAccount(pub);
  const usdc = acct.balances.find((x) => x.asset_code === "USDC");
  if (!usdc || Number(usdc.balance) < 10) {
    await classic(secret, [
      ...(usdc ? [] : [Operation.changeTrust({ asset: USDC })]),
      Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: pub, destAsset: USDC, destAmount: "20" }),
    ]);
  }
  const c = await client(secret);
  if ((await c.juror({ who: pub })).result) continue;
  await (await c.join_panel({ who: pub, stake: 10n * 10_000_000n })).signAndSend();
}
console.log("juror pool: 5 members, 10 USDC stake each");

// SEP-31: the anchor receives USDC from sending anchors and lists it as a cash-out offer,
// which needs a USDC trustline and a little USDC of its own for the 5% bond
const anchorPub = pk(env.ANCHOR_SECRET);
const ab = (await horizon.loadAccount(anchorPub)).balances.find((x) => x.asset_code === "USDC");
if (!ab || Number(ab.balance) < 30) {
  await classic(env.ANCHOR_SECRET, [
    ...(ab ? [] : [Operation.changeTrust({ asset: USDC })]),
    Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "1000", destination: anchorPub, destAsset: USDC, destAmount: "50" }),
  ]);
  console.log("anchor: USDC trustline and 50 USDC for SEP-31 bonds");
}
