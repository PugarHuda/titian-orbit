// Contract v1.8 on testnet: the rail's hourly cap and canary, a price manager, and a dispute whose jurors drand draws.
// The draw needs at least 4 eligible jurors, so run `draw` an hour after seeding (JUROR_WARMUP).
// usage: NEXT_PUBLIC_CONTRACT_ID=<v1.8 id> node scripts/v18-testnet.ts <rails|draw>
import assert from "node:assert/strict";
import fs from "node:fs";
import { Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
// config.ts falls back to the contract the app runs: this script changes admin settings, so it must be told which one
assert.match(process.env.NEXT_PUBLIC_CONTRACT_ID ?? "", /^C[A-Z2-7]{55}$/, "set NEXT_PUBLIC_CONTRACT_ID");
for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }
const { HORIZON_URL, PASSPHRASE, CONTRACT_ID, fmtFiat } = await import("../src/lib/config.ts");
const { keyClient, listOffers } = await import("../src/lib/ramp.ts");
const { signDemoClaim } = await import("../src/lib/demoAttest.ts");
const { beaconSig, roundTime } = await import("../src/lib/beacon.ts");
const { contractError, drawJurors } = await import("../src/lib/relay.ts");
const { openPayee } = await import("../src/lib/seal.ts");
const { sponsorTrustline } = await import("../src/lib/sponsor.ts");

const env = process.env as Record<string, string>;
const [admin, anchor, seller] = await Promise.all([env.ADMIN_SECRET, env.ANCHOR_SECRET, env.SELLER_EUR_SECRET].map((s) => keyClient(s)));
const anchorPub = Keypair.fromSecret(env.ANCHOR_SECRET).publicKey();
const horizon = new Horizon.Server(HORIZON_URL);
type Sent = { result: unknown; sendTransactionResponse?: { hash: string } };
const send = async (what: string, tx: Promise<{ signAndSend(): Promise<Sent> }>) => { const r = await (await tx).signAndSend(); console.log(`${what}: ${r.sendTransactionResponse?.hash}`); return r.result; };
const refused = async (what: string, tx: Promise<{ signAndSend(): Promise<Sent> }>, why: RegExp) => {
  const m = await tx.then((t) => t.signAndSend()).then(() => "accepted", contractError);
  assert.match(m, why); console.log(`${what}: ${m}`);
};
async function buyer() {
  const kp = Keypair.random(), tx = TransactionBuilder.fromXDR(await sponsorTrustline(kp.publicKey()), PASSPHRASE);
  tx.sign(kp);
  await horizon.submitTransaction(tx);
  return kp.publicKey();
}
const o = (await listOffers()).find((x) => x.provider === "demo" && x.currency === "EUR")!, offer_id = BigInt(o.id);
const signal = (recipient: string, usdc: bigint) => anchor.signal_intent({ caller: anchorPub, recipient, offer_id, amount: usdc * 10_000_000n, sep24_ref: undefined, onward: undefined });
const guard = (cap: bigint, canary?: bigint) => admin.set_rail_guard({ name: "demo", hourly_cap: cap * 10_000_000n, canary });
console.log(`contract ${CONTRACT_ID}, offer ${o.id}`);

if (process.argv[2] === "rails") {
  const [a, b] = [await buyer(), await buyer()];
  try {
    await send("cap of 1 USDC an hour set", guard(1n));
    await refused("a 5 USDC order past the cap", signal(a, 5n), /hourly limit/);
    await send("this offer made the demo rail's canary, no cap", guard(0n, offer_id));
    const id = (await send("canary offer reserved", signal(a, 2n))) as bigint;
    const i = (await anchor.intent({ intent_id: id })).result;
    const p = await signDemoClaim({ intentId: id, amount: fmtFiat(i.fiat_due), currency: o.currency, recipient: openPayee(o.payee_box as Buffer, o.payee_hash as Buffer)! });
    await send("canary taken with a proof", anchor.fulfill({ intent_id: id, p }));
    assert.equal((await admin.rail_halted({ name: "demo" })).result, true);
    await refused("the next order on that rail", signal(b, 2n), /are stopped/);
  } finally {
    await send("rail resumed", admin.resume_rail({ name: "demo" }));
    await send("guard back to the seeded cap", guard(5_000n));
  }
  await send("order after the resume", signal(b, 2n));
  await send("price manager set, floor -0.5%", seller.set_manager({ offer_id, manager: { who: anchorPub, min_premium_bps: -50 } }));
  await send("manager moves the premium to +0.8%", anchor.manage_premium({ offer_id, premium_bps: 80 }));
  await refused("manager below the seller's floor", anchor.manage_premium({ offer_id, premium_bps: -60 }), /oracle band/);
  await send("manager removed", seller.set_manager({ offer_id, manager: undefined }));
  await send("premium back to +1%", seller.set_premium({ offer_id, premium_bps: 100 }));
} else {
  const id = (await send("order reserved", signal(await buyer(), 2n))) as bigint;
  await send("disputed", anchor.dispute({ by: anchorPub, intent_id: id }));
  const d = (await anchor.pending_draw({ intent_id: id })).result as { round: bigint; jurors: string[] } | undefined;
  assert.ok(d, "the panel was seated at once: fewer than 4 jurors are past their first hour");
  console.log(`${d.jurors.length} jurors wait for drand round ${d.round}, due ${new Date(roundTime(d.round) * 1000).toISOString()}`);
  assert.deepEqual((await anchor.panel({ intent_id: id })).result, []);
  await refused("an older round's signature", anchor.draw_jurors({ intent_id: id, signature: await beaconSig(d.round - 100n) }), /not the drand signature/);
  assert.ok(await drawJurors(Number(id), 90));
  const panel = (await anchor.panel({ intent_id: id })).result as string[];
  assert.equal(panel.length, 3);
  assert.ok(panel.every((x) => d.jurors.includes(x) && x !== o.seller));
  console.log(`drawn: ${panel.join(", ")}`);
  await send("seller releases, jurors freed", seller.seller_release({ intent_id: id }));
}
console.log("ok");
