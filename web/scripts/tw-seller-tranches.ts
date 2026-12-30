// A seller's own wallet opens a two-transfer Trustless Work escrow through the API's code, on testnet: deploy, terms, then
// money. The buyer proves the first transfer as the demo bank does and the second through the Reclaim callback.
// usage: NEXT_PUBLIC_CONTRACT_ID=<id> node scripts/tw-seller-tranches.ts   (needs ../.secrets.env, no server)
import assert from "node:assert/strict";
import fs from "node:fs";
import * as nodeModule from "node:module";
import { Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
assert.match(process.env.NEXT_PUBLIC_CONTRACT_ID ?? "", /^C[A-Z2-7]{55}$/, "set NEXT_PUBLIC_CONTRACT_ID");
for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) { const [k, v] = l.split(/=(.*)/s); process.env[k] ??= v; }
// the routes import "@/lib/x", which only Next resolves
type Resolve = (s: string, c: object, next: (s: string, c: object) => object) => object;
// newer than our @types/node
(nodeModule as unknown as { registerHooks(h: { resolve: Resolve }): void }).registerHooks({ resolve: (s, c, next) => next(s.startsWith("@/") ? new URL(`../src/${s.slice(2)}.ts`, import.meta.url).href : s, c) });
const { HORIZON_URL, PASSPHRASE } = await import("../src/lib/config.ts");
const { keyClient, listOffers } = await import("../src/lib/ramp.ts");
const { openPayee } = await import("../src/lib/seal.ts");
const { sponsorTrustline } = await import("../src/lib/sponsor.ts");
const { signDemoClaim } = await import("../src/lib/demoAttest.ts");
const { settleEscrow } = await import("../src/lib/escrow.ts");
const route = await import("../src/app/api/escrow/route.ts"), callback = await import("../src/app/api/reclaim/callback/route.ts");

const began = Date.now(), at = (s: string) => console.log(`${((Date.now() - began) / 1000).toFixed(0)}s ${s}`);
const call = async (f: (r: Request) => Promise<Response>, body?: unknown, query = "") => {
  const r = await f(new Request(`http://localhost/api${query}`, body ? { method: "POST", body: JSON.stringify(body) } : {}));
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j as { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const kp = Keypair.fromSecret(process.env.SELLER_EUR_SECRET!), seller = kp.publicKey(), buyer = Keypair.random();
const h = new Horizon.Server(HORIZON_URL);
const sign = (xdr: string, k: Keypair) => { const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE); tx.sign(k); return tx; };
const usdc = async () => Number((await h.loadAccount(buyer.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance);
await h.submitTransaction(sign(await sponsorTrustline(buyer.publicKey()), buyer));
at("buyer has a trustline");

const o = (await listOffers()).find((x) => x.seller === seller && x.provider === "demo")!, payee = openPayee(o.payee_box as Buffer, o.payee_hash as Buffer)!;
const d = await call(route.POST, { action: "build-deploy", seller, buyer: buyer.publicKey(), usdc: 2.01, offerId: o.id, payee, tranches: true });
at("deploy built");
const { contractId: escrow } = await call(route.POST, { action: "submit", signedXdr: sign(d.xdr, kp).toXDR() });
const view = (index: number) => call(route.GET, undefined, `?escrow=${escrow}&seller=${seller}&index=${index}`);
console.log(`escrow ${escrow}, transfers of ${d.fiatDue.join(" and ")} cents`);
const c = await keyClient(process.env.SELLER_EUR_SECRET!);
for (const [index, due] of (d.fiatDue as string[]).entries()) await (await c.register_milestone({ seller, escrow, index, provider: d.provider, payee_hash: Buffer.from(d.payeeHash, "hex"), currency: d.currency, fiat_due: BigInt(due) })).signAndSend();
assert.equal((await view(0)).check.funded, false, "terms are in, money is not: the buyer is told not to pay");
at("terms registered");
const f = await call(route.POST, { action: "build-fund", contractId: escrow, seller, usdc: 2.01, tranches: true });
await call(route.POST, { action: "submit", signedXdr: sign(f.xdr, kp).toXDR() });

at("funded");
const both = [await view(0), await view(1)];
assert.deepEqual(both.map((v) => [v.usdc, v.parts, v.receiver, v.released]), [[1.01, 2, buyer.publicKey(), false], [1, 2, buyer.publicKey(), false]]);
for (const v of both) assert.ok(Object.values(v.check).every(Boolean), JSON.stringify(v.check));
await assert.rejects(settleEscrow(escrow, { receiver: buyer.publicKey() }), /not an escrow Titian can release/, "it must name a tranche");
await assert.rejects(settleEscrow(escrow, { index: 0, receiver: seller }), /not an escrow Titian can release/, "another account's escrow");

const first = await settleEscrow(escrow, { index: 0, receiver: buyer.publicKey() });
console.log("first transfer", first);
assert.equal(await usdc() > 0.99 && await usdc() < 1.02, true);
assert.deepEqual([(await view(0)).released, (await view(1)).released], [true, false]);
assert.ok(Object.values((await view(1)).check).every(Boolean), "the second is still safe to pay");
await assert.rejects(settleEscrow(escrow, { index: 0, receiver: buyer.publicKey() }), /already released/);

const p = await signDemoClaim({ intentId: 0, contextMessage: `${escrow}:${seller}:1`, amount: both[1].titian.fiatDue, currency: d.currency, recipient: payee });
const claimData = { provider: String(p.provider), parameters: String(p.parameters), context: String(p.context), owner: String(p.owner), timestampS: Number(p.timestamp_s), epoch: Number(p.epoch) };
console.log("second transfer", (await call(callback.POST, [{ claimData, signatures: p.signatures.map((s: Buffer) => "0x" + Buffer.from(s).toString("hex")) }])).settled[0]);
console.log(`buyer holds ${await usdc()} USDC`);
assert.ok(await usdc() > 1.99);
process.exit(0);
