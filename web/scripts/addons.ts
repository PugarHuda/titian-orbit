// Two contracts that plug into the live escrow, on accounts made for the run: an offer whose price falls until somebody buys
// (contracts/dutch), and an order that pays out USDC and some XLM for fees (contracts/swap-hook, through Soroswap).
// The bank is the simulated demo rail, so it needs DEMO_ATTESTOR_KEY and the seal key from .secrets.env. We play both sides.
// usage: node scripts/addons.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }
const { DUTCH_ID, HORIZON_URL, PASSPHRASE, SWAP_HOOK, USDC_ISSUER, fmtFiat } = await import("../src/lib/config.ts");
const { keyClient, readClient } = await import("../src/lib/ramp.ts");
const { signDemoClaim } = await import("../src/lib/demoAttest.ts");
const { sealPayee } = await import("../src/lib/seal.ts");

const h = new Horizon.Server(HORIZON_URL), usdc = new Asset("USDC", USDC_ISSUER), U = 10_000_000n, PAYEE = "iban:addons@titian.demo";
const [seller, buyer] = [Keypair.random(), Keypair.random()], [sell, buy] = [seller.publicKey(), buyer.publicKey()];
type Tx = Promise<{ signAndSend(): Promise<{ result: unknown; sendTransactionResponse?: { hash: string } }> }>;
const send = async (what: string, tx: Tx) => { const r = await (await tx).signAndSend(); console.log(`${what}: ${r.sendTransactionResponse?.hash}`); return r.result; };
const holds = async (a: string) => { const b = (await h.loadAccount(a)).balances; return { usdc: Number(b.find((x) => "asset_code" in x && x.asset_code === "USDC")!.balance), xlm: Number(b.find((x) => x.asset_type === "native")!.balance) }; };
await Promise.all([seller, buyer].map(async (k) => {
  assert.ok((await fetch(`https://friendbot.stellar.org?addr=${k.publicKey()}`)).ok, "friendbot");
  const b = new TransactionBuilder(await h.loadAccount(k.publicKey()), { fee: "10000", networkPassphrase: PASSPHRASE }).addOperation(Operation.changeTrust({ asset: usdc }));
  if (k === seller) b.addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "2000", destination: sell, destAsset: usdc, destAmount: "6" }));
  const tx = b.setTimeout(60).build();
  tx.sign(k);
  await h.submitTransaction(tx);
}));
const [s, b, auction, tick, hook] = await Promise.all([keyClient(seller.secret()), keyClient(buyer.secret()), keyClient(seller.secret(), DUTCH_ID), keyClient(buyer.secret(), DUTCH_ID), keyClient(buyer.secret(), SWAP_HOOK)]);

// a price that falls from 2% over the oracle rate to 0.5% under it, in two minutes
const { hash: payee_hash, box: payee_box } = sealPayee(PAYEE);
const offer_id = BigInt(String(await send("seller lists 5 USDC at +2%", s.create_offer({ seller: sell, amount: 5n * U, currency: "EUR", price_e7: 0n, provider: "demo", payee_hash, payee_box, terms: { min_order: 0n, max_order: 0n, gate: buy, premium_bps: 200 } }))));
await send("the auction contract may set the price, never under -0.5%", s.set_manager({ offer_id, manager: { who: DUTCH_ID, min_premium_bps: -50 } }));
await send("the fall starts", auction.start({ offer_id, from_bps: 200, to_bps: -50, secs: 120n }));
await new Promise((r) => setTimeout(r, 20_000));
const now = Number(await send("the buyer writes today's price into the escrow", tick.tick({ offer_id })));
assert.ok(now < 200 && now >= -50, `premium ${now}`);
assert.equal((await s.offer({ offer_id })).result.premium_bps, now);
console.log(`  premium ${now / 100}% instead of 2%`);

// the order: 1 of the 5 USDC becomes XLM
const intent_id = BigInt(String(await send("buyer orders 5 USDC", b.signal_intent({ caller: buy, recipient: buy, offer_id, amount: 5n * U, sep24_ref: undefined, onward: undefined }))));
await send("the swap contract is the order's hook", b.set_hook({ intent_id, hook: SWAP_HOOK }));
const cfg = (await hook.config()).result;
const quote = (await (await readClient(cfg.router)).router_get_amounts_out({ amount_in: U, path: [cfg.usdc, cfg.xlm] })).result.unwrap() as bigint[];
const min_xlm = (quote[1] * 98n) / 100n;
await send(`1 USDC to XLM, at least ${Number(min_xlm) / 1e7}`, hook.set_swap({ intent_id, buyer: buy, usdc: U, min_xlm }));
const due = (await b.intent({ intent_id })).result.fiat_due as bigint, before = await holds(buy);
// the seller submits the proof, so the buyer's XLM moves only by the swap
await send("settled on the proof", s.fulfill({ intent_id, p: await signDemoClaim({ intentId: intent_id, amount: fmtFiat(due), currency: "EUR", recipient: PAYEE }) }));
const after = await holds(buy), xlm = after.xlm - before.xlm;
console.log(`buyer got ${(after.usdc - before.usdc).toFixed(7)} USDC and ${xlm.toFixed(7)} XLM`);
assert.equal((after.usdc - before.usdc).toFixed(4), "3.9875", "5 USDC less the 0.25% fee and the swapped one");
assert.ok(xlm >= Number(min_xlm) / 1e7);
await send("seller closes the offer", s.close_offer({ offer_id }));
console.log("ok");
