// End-to-end check on testnet, every path the contract has:
// 1. a buyer with 0 XLM gets a sponsored USDC trustline, buys with a proof
// 2. a remittance: the USDC becomes a BRL cash-out offer in the sender's name
// 3. a dispute with evidence, decided 2-of-3 by the panel, with the seller's bond slashed
// usage: node scripts/smoke.ts
import fs from "node:fs";
import { Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) {
  const [k, v] = l.split(/=(.*)/s);
  process.env[k] = v;
}
const { HORIZON_URL, PASSPHRASE, fmtFiat } = await import("../src/lib/config.ts");
const { keyClient, listOffers, voteCommitment } = await import("../src/lib/ramp.ts");
const { signDemoClaim } = await import("../src/lib/demoAttest.ts");
const { drawJurors } = await import("../src/lib/relay.ts");
const { openPayee, sealPayee } = await import("../src/lib/seal.ts");
const { sponsorTrustline } = await import("../src/lib/sponsor.ts");

const horizon = new Horizon.Server(HORIZON_URL);
const usdcOf = async (a: string) => (await horizon.loadAccount(a)).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance;

// 1. sponsored account: the anchor pays for the account and its trustline
const buyer = Keypair.random();
const stx = TransactionBuilder.fromXDR(await sponsorTrustline(buyer.publicKey()), PASSPHRASE);
stx.sign(buyer);
await horizon.submitTransaction(stx);
const acct = await horizon.loadAccount(buyer.publicKey());
console.log(`sponsored buyer: ${acct.balances.find((b) => b.asset_type === "native")?.balance} XLM, USDC trustline: ${acct.balances.length > 1}`);

const offer = (await listOffers()).find((o) => o.provider === "demo" && o.currency === "EUR")!;
const payee = openPayee(offer.payee_box as Buffer, offer.payee_hash as Buffer)!;
const anchor = await keyClient(process.env.ANCHOR_SECRET!);
const anchorPub = Keypair.fromSecret(process.env.ANCHOR_SECRET!).publicKey();
const open = async (recipient: string, amount: bigint, onward?: unknown) =>
  (await (await anchor.signal_intent({ caller: anchorPub, recipient, offer_id: BigInt(offer.id), amount, sep24_ref: undefined, onward })).signAndSend()).result as bigint;
const prove = async (id: bigint) => {
  const i = (await anchor.intent({ intent_id: id })).result;
  const proof = await signDemoClaim({ intentId: id, amount: fmtFiat(i.fiat_due), currency: offer.currency, recipient: payee });
  return (await (await anchor.fulfill({ intent_id: id, p: proof })).signAndSend()).sendTransactionResponse?.hash;
};

const i1 = await open(buyer.publicKey(), 5n * 10_000_000n);
console.log(`intent ${i1} fulfill tx:`, await prove(i1));
console.log("buyer USDC:", await usdcOf(buyer.publicKey()));

// 2. remittance: pay EUR, the family is paid BRL by Pix from the resulting cash-out offer
const sender = Keypair.random().publicKey(); // needs no account at all: nothing lands in a wallet
const { hash, box } = sealPayee("pix:familia.souza@titian.demo");
const i2 = await open(sender, 4n * 10_000_000n, { currency: "BRL", provider: "demo", payee_hash: hash, payee_box: box });
console.log(`remittance intent ${i2} fulfill tx:`, await prove(i2));
const cash = (await listOffers()).find((o) => o.seller === sender)!;
console.log(`cash-out offer #${cash.id}: ${Number(cash.available) / 1e7} USDC for BRL @ ${Number(cash.price_e7) / 1e7}, pays ${openPayee(cash.payee_box as Buffer, cash.payee_hash as Buffer)}`);

// 3. dispute: evidence, then two of three panel members rule for the buyer
const i3 = await open(buyer.publicKey(), 10n * 10_000_000n);
await (await anchor.dispute({ by: anchorPub, intent_id: i3 })).signAndSend();
await (await anchor.add_evidence({ by: anchorPub, intent_id: i3, note: Buffer.from("paid 9.44 EUR at 10:02, bank ref 5521") })).signAndSend();
console.log(`intent ${i3} disputed, evidence notes:`, (await anchor.evidence({ intent_id: i3 })).result.length);
const before = Number((await anchor.offer({ offer_id: BigInt(offer.id) })).result.bond) / 1e7;
// drand draws the panel from the staked pool, about 30 seconds after the dispute; vote with the first two members we hold keys for
await drawJurors(Number(i3), 60);
const panel: string[] = (await anchor.panel({ intent_id: i3 })).result;
const held = Object.keys(process.env).filter((k) => k.endsWith("_SECRET")).map((k) => ({ k, kp: Keypair.fromSecret(process.env[k]!) }));
console.log("panel drawn:", panel.map((m) => held.find((h) => h.kp.publicKey() === m)?.k ?? m).join(", "));
// commit-reveal: every member we hold seals a vote; reveals open once the whole panel has sealed
const mine = held.filter((h) => panel.includes(h.kp.publicKey()));
const salt = Buffer.alloc(32, 9);
for (const { k, kp } of mine) {
  const r = await (await (await keyClient(kp.secret())).commit_vote({ arbiter: kp.publicKey(), intent_id: i3, commitment: voteCommitment(kp.publicKey(), i3, true, salt) })).signAndSend();
  console.log(`sealed by ${k}:`, r.sendTransactionResponse?.hash);
}
for (const { k, kp } of mine.slice(0, 2)) {
  const r = await (await (await keyClient(kp.secret())).reveal_vote({ arbiter: kp.publicKey(), intent_id: i3, to_buyer: true, salt })).signAndSend();
  console.log(`revealed by ${k}:`, r.sendTransactionResponse?.hash);
}
const after = Number((await anchor.offer({ offer_id: BigInt(offer.id) })).result.bond) / 1e7;
console.log(`seller bond ${before} -> ${after} USDC; buyer USDC after panel: ${await usdcOf(buyer.publicKey())}`);
