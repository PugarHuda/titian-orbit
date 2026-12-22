// Plays contract v1.6's new entry points on testnet and writes every transaction to
// docs/v16-testnet.md: a partial release, a claim signed by two attestors in their own sessions, a
// proven chargeback that blocks its buyer until they repay, and a Trustless Work escrow paid in
// tranches. Team keys (.secrets.env). usage: node scripts/v16-testnet.ts <CONTRACT_ID>
import assert from "node:assert/strict";
import fs from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { Wallet } from "ethers";
for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }
const CID = process.argv[2];
assert.match(CID ?? "", /^C[A-Z2-7]{55}$/, "usage: node scripts/v16-testnet.ts <CONTRACT_ID>");
process.env.NEXT_PUBLIC_CONTRACT_ID = CID;
const { HORIZON_URL, PASSPHRASE, USDC_ISSUER, EXPERT, fmtFiat } = await import("../src/lib/config.ts");
const { keyClient, submitFresh } = await import("../src/lib/ramp.ts");
const { signDemoClaim } = await import("../src/lib/demoAttest.ts");
const { sealPayee } = await import("../src/lib/seal.ts");
const { contractError } = await import("../src/lib/relay.ts");
const tw = await import("../src/lib/tw.ts");

const h = new Horizon.Server(HORIZON_URL), USDC = new Asset("USDC", USDC_ISSUER);
const seller = Keypair.fromSecret(process.env.SELLER_BRL_SECRET!), anchor = Keypair.fromSecret(process.env.ANCHOR_SECRET!);
const out: string[] = [];
const log = (s: string) => { out.push(s); console.log(s); };
const link = (hash?: string) => `[\`${hash?.slice(0, 8)}…\`](${EXPERT}/tx/${hash})`;
type Sent = { result: unknown; sendTransactionResponse?: { hash: string } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const go = async (tx: any, what: string) => { const s = (await tx.signAndSend()) as Sent; log(`- ${what}: ${link(s.sendTransactionResponse?.hash)}`); return s.result; };
// an SDK call the contract refuses throws on signing, or carries an Err result
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const refused = async (make: () => Promise<any>, want: RegExp, what: string) => {
  const why = await make().then(async (t) => { const r = t.result as { isErr?: () => boolean; unwrapErr?: () => { message: string } }; if (r?.isErr?.()) throw new Error(JSON.stringify(t.simulation?.error ?? r.unwrapErr?.())); return ""; }).catch((e: Error) => contractError(e));
  assert.match(why, want, what);
  log(`- ${what}: refused, "${why}"`);
};
const classic = async (kp: Keypair, ops: Parameters<TransactionBuilder["addOperation"]>[0][]) => {
  const b = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).setTimeout(60);
  ops.forEach((o) => b.addOperation(o));
  const t = b.build(); t.sign(kp);
  return submitFresh(kp, t);
};
const fund = async () => {
  const kp = Keypair.random();
  assert.ok((await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`)).ok, "friendbot");
  await classic(kp, [Operation.changeTrust({ asset: USDC })]);
  return kp;
};
const U = 10_000_000n;

log(`# Contract v1.6 on testnet\n`);
log(`Played by \`web/scripts/v16-testnet.ts\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Contract [\`${CID}\`](${EXPERT}/contract/${CID}).`);
log(`What changed: [v16.md](v16.md). The bank is the simulated demo rail; everything else is live testnet.\n`);

const [buyer, twin] = await Promise.all([fund(), fund()]);
const cs = await keyClient(seller.secret()), cb = await keyClient(buyer.secret()), admin = await keyClient(process.env.ADMIN_SECRET!);
const PAYEE = "pix:v16@titian.demo";
const { hash: ph, box } = sealPayee(PAYEE);
const terms = { min_order: 0n, max_order: 0n, gate: undefined, premium_bps: 0 };
const offer = BigInt(String(await go(await cs.create_offer({ seller: seller.publicKey(), amount: 12n * U, currency: "EUR", price_e7: 0n, provider: "demo", payee_hash: ph, payee_box: box, terms }), "Seller lists 12 USDC for EUR on the demo rail, no gate")));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const reserve = async (c: any, who: Keypair, amount: bigint, of = offer) => {
  const id = BigInt(String(await go(await c.signal_intent({ caller: who.publicKey(), recipient: who.publicKey(), offer_id: of, amount, sep24_ref: undefined, onward: undefined }), `Buyer reserves ${Number(amount) / 1e7} USDC`)));
  return { id, due: BigInt((await c.intent({ intent_id: id })).result.fiat_due) };
};
const claim = (intentId: bigint, minor: bigint, more = {}) => signDemoClaim({ intentId, amount: fmtFiat(minor), currency: "EUR", recipient: PAYEE, ...more });

log(`\n## An underpaid order\n`);
const a = await reserve(cb, buyer, 4n * U);
const short = await claim(a.id, (a.due * 3n) / 4n);
await refused(() => cb.fulfill({ intent_id: a.id, p: short }), /amount too low/, "`fulfill` with a proof for 75% of what is due");
await go(await cb.fulfill_partial({ intent_id: a.id, p: short }), "`fulfill_partial` releases that share and returns the rest to the offer");

log(`\n## A chargeback, proven on-chain\n`);
const b = await reserve(cb, buyer, 2n * U);
const pid = "v16-" + Date.now().toString(36);
await go(await cb.fulfill({ intent_id: b.id, p: await claim(b.id, b.due, { paymentId: pid }) }), `Order #${b.id} settles on a full payment (\`${pid}\`)`);
log(`- \`rail_limit(buyer, demo)\` = ${Number((await cb.rail_limit({ recipient: buyer.publicKey(), provider: "demo" })).result) / 1e7} USDC, \`rail_limit(buyer, paypal)\` = ${Number((await cb.rail_limit({ recipient: buyer.publicKey(), provider: "paypal" })).result) / 1e7} USDC: history on one rail does not count on another`);
const rev = (id: string) => claim(b.id, b.due, { contextMessage: `reversal:${b.id}`, paymentId: id, reversal: true });
await refused(async () => cs.prove_reversal({ intent_id: b.id, p: await rev("another-payment") }), /another intent/, "A reversal of some other payment");
await go(await cs.prove_reversal({ intent_id: b.id, p: await rev(pid) }), "The seller proves that payment was reversed; the insurance pool pays what the seller's own sales put in");
await refused(() => cb.signal_intent({ caller: buyer.publicKey(), recipient: buyer.publicKey(), offer_id: offer, amount: U, sep24_ref: undefined, onward: undefined }), /reversed/, "The same buyer tries to reserve again");
await go(await cb.repay_reversal({ by: buyer.publicKey(), intent_id: b.id }), "The buyer repays the seller 2 USDC on-chain");
const c = await reserve(cb, buyer, U);
await go(await cb.cancel_intent({ intent_id: c.id }), "…and can order again (cancelled)");

log(`\n## Two attestors, two sessions, one claim\n`);
const second = Wallet.createRandom();
const spec = (await admin.provider({ name: "demo" })).result;
await go(await admin.set_provider({ name: "demo2of2", spec: { ...spec, attestors: [...spec.attestors, Buffer.from(second.address.slice(2), "hex")], threshold: 2 } }), "Admin registers a test rail that needs 2 of 2 attestors (both test keys)");
const of2 = BigInt(String(await go(await cs.create_offer({ seller: seller.publicKey(), amount: 2n * U, currency: "EUR", price_e7: 0n, provider: "demo2of2", payee_hash: ph, payee_box: box, terms }), "Seller lists 2 USDC on it")));
const ct = await keyClient(twin.secret());
const d = await reserve(ct, twin, 2n * U, of2);
const first = await claim(d.id, d.due);
await refused(() => ct.fulfill({ intent_id: d.id, p: first }), /trusted attestor/, "One attestor's claim alone");
// the second attestor states the same claim five seconds later, so it signs another digest
const { createSignDataForClaim } = await import("@reclaimprotocol/js-sdk");
const at = first.timestamp_s + 5;
const sig = await second.signMessage(createSignDataForClaim({ provider: first.provider.toString(), parameters: first.parameters.toString(), context: first.context.toString(), owner: first.owner.toString(), timestampS: at, epoch: 1, identifier: "" } as never));
await go(await ct.fulfill_multi({ intent_id: d.id, ps: [first, { ...first, timestamp_s: at, signatures: [Buffer.from(sig.slice(2), "hex")] }] }), "`fulfill_multi` with both");
for (const o of [offer, of2]) await go(await cs.close_offer({ offer_id: o }), `Seller closes offer ${o}`);

log(`\n## A Trustless Work escrow in two tranches\n`);
const m = await tw.openMilestones({ seller: seller.publicKey(), sellerKey: seller, anchor: anchor.publicKey(), arbiter: CID, buyer: twin.publicKey(), title: "Titian large order", tranches: [{ usdc: 1, terms: tw.termsText("0.95", "EUR", PAYEE) }, { usdc: 1, terms: tw.termsText("0.95", "EUR", PAYEE) }] });
log(`- Multi-release escrow [\`${m.contractId.slice(0, 8)}…\`](${EXPERT}/contract/${m.contractId}) deployed ${link(m.deployTx)} and funded with 2 USDC ${link(m.fundTx)}`);
for (const index of [0, 1]) await go(await cs.register_milestone({ seller: seller.publicKey(), escrow: m.contractId, index, provider: "demo", payee_hash: ph, currency: "EUR", fiat_due: 95n }), `Seller registers the terms of tranche ${index}: 0.95 EUR`);
const tranche = (index: number) => claim(0n, 95n, { contextMessage: `${m.contractId}:${seller.publicKey()}:${index}` });
const one = await tranche(0);
await refused(() => ct.prove_milestone({ seller: seller.publicKey(), escrow: m.contractId, index: 1, p: one }), /another intent/, "Tranche 0's proof offered for tranche 1");
await go(await ct.prove_milestone({ seller: seller.publicKey(), escrow: m.contractId, index: 0, p: one }), "The buyer proves tranche 0's transfer");
const rel = await tw.releaseMilestone(m.contractId, 0, anchor, "proven on Titian");
log(`- The anchor marks it done ${link(rel.statusTx)}, approves ${link(rel.approveTx)} and releases 1 USDC to the buyer ${link(rel.releaseTx)}`);
log(`- Tranche 1 is frozen ${link((await tw.disputeMilestone(m.contractId, 1, anchor)).hash)}`);
await go(await ct.prove_milestone({ seller: seller.publicKey(), escrow: m.contractId, index: 1, p: await tranche(1) }), "The buyer proves tranche 1's transfer");
await go(await ct.resolve_milestone({ seller: seller.publicKey(), escrow: m.contractId, index: 1 }), "Anyone calls `resolve_milestone`: the Titian contract, the escrow's dispute resolver, sends it to the buyer");
const bal = (await h.loadAccount(twin.publicKey())).balances.find((x) => "asset_code" in x && x.asset_code === "USDC")?.balance;
log(`- The buyer's wallet holds ${bal} USDC`);
fs.writeFileSync(new URL("../../docs/v16-testnet.md", import.meta.url), out.join("\n") + "\n");
