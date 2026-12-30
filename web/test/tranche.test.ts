import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

const anchor = Keypair.random(), seller = Keypair.random().publicKey(), buyer = Keypair.random().publicKey();
process.env.ANCHOR_SECRET = anchor.secret();
const { allOk, consistency, partOf, partsOf } = await import("../src/lib/escrow.ts");
const { chainFlags, splitUsdc, termsText } = await import("../src/lib/tw.ts");
const { payeeHash } = await import("../src/lib/seal.ts");
const { USDC_ISSUER } = await import("../src/lib/config.ts");

// what Trustless Work answers for a multi-release escrow
const a = anchor.publicKey(), arbiter = "CARBITER";
const milestone = (x = {}) => ({ description: termsText("0.95", "EUR", "pix:a@b"), amount: 1, receiver: buyer, flags: { released: false, disputed: false, resolved: false }, ...x });
const escrow = (milestones: object[], x = {}) => ({
  type: "multi-release", signer: seller, engagementId: `titian:${seller}`, description: "2 tranches", platformFee: 0.25, balance: 2,
  roles: { approver: a, serviceProvider: a, platformAddress: a, releaseSigner: a, disputeResolver: arbiter }, trustline: { address: USDC_ISSUER }, milestones, ...x,
});
const terms = { payee_hash: payeeHash("pix:a@b"), currency: "EUR", fiat_due: 95n, spec: { provider_hash: Buffer.alloc(0) } };
const safe = (st: object, i: number) => allOk(consistency(partOf(st, i)!, terms, arbiter));

test("each tranche is checked on its own terms, receiver and money", () => {
  const st = escrow([milestone(), milestone({ description: termsText("9.50", "EUR", "pix:a@b") })]);
  assert.equal(partsOf(st), 2);
  assert.ok(safe(st, 0));
  assert.ok(!safe(st, 1), "its description asks for another amount");
  assert.equal(partOf(st, 0)!.roles!.receiver, buyer);
  assert.equal(partOf(st, 2), null);
});

test("a tranche is funded only if the escrow still covers every open one", () => {
  const released = milestone({ flags: { released: true } });
  assert.ok(safe(escrow([released, milestone()], { balance: 1 }), 1), "the first was paid out");
  assert.ok(!safe(escrow([milestone(), milestone()], { balance: 1 }), 0));
  assert.ok(!safe(escrow([milestone(), milestone()], { balance: 0 }), 1));
});

test("a tranche the contract sent back does not hold up the other one", () => {
  // Trustless Work's API still called it disputed: Titian's contract resolved it without going through the API
  const st = escrow([milestone(), milestone({ flags: { released: false, disputed: true, resolved: false } })], { balance: 1 });
  assert.ok(!safe(st, 0));
  const chain = { milestones: [{ flags: { released: false, disputed: false, resolved: false } }, { flags: { released: false, disputed: false, resolved: true } }] };
  assert.ok(safe(chainFlags(st, chain), 0));
  assert.equal(partOf(chainFlags(st, chain), 1)!.flags!.resolved, true);
  assert.equal(chainFlags(escrow([], { flags: { disputed: true } }) as { flags?: { resolved?: boolean } }, { flags: { resolved: true } }).flags!.resolved, true, "a single-release escrow keeps its flags on itself");
});

test("a single-release escrow is its own only part", () => {
  const st = escrow([{ description: "x" }], { type: "single-release", description: termsText("0.95", "EUR", "pix:a@b"), amount: 2 });
  assert.equal(partsOf(st), 1);
  assert.equal(partOf(st, 0), st);
});

test("halves add up to whole cents of USDC", () => {
  assert.deepEqual(splitUsdc(500), [250, 250]);
  assert.deepEqual(splitUsdc(5.01), [2.51, 2.5]);
});
