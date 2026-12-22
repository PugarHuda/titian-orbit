// The Fystack and Gaian signing schemes, and the Fystack webhook check, against fresh keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";

const { canonicalFy, canonicalJson, signFy, webhookValid } = await import("../src/lib/fystack.ts");
const { sign: gaianSign, call, waitOf } = await import("../src/lib/gaian.ts");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pubHex = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12).toString("hex");

test("Fystack request signature is Ed25519 over the canonical string", () => {
  const msg = canonicalFy("POST", "/api/v1/wallets", "1700000000", '{"a":1}');
  assert.equal(msg, 'method=POST&path=/api/v1/wallets&timestamp=1700000000&body={"a":1}');
  const sig = Buffer.from(signFy(pem, msg), "base64");
  assert.equal(sig.length, 64);
});

test("Fystack webhook: valid signature passes, any change fails", () => {
  const event = { event: "deposit.confirmed", payload: { tx_hash: "ab", amount: "5", nested: { z: 1, a: 2 } } };
  const sig = edSign(null, Buffer.from(canonicalJson(event)), privateKey).toString("hex");
  assert.equal(webhookValid(pubHex, event, sig), true);
  assert.equal(webhookValid(pubHex, { ...event, payload: { ...event.payload, amount: "500" } }, sig), false);
  assert.equal(webhookValid(pubHex, event, "00".repeat(64)), false);
  // key order does not matter: the JSON is canonicalized before checking
  assert.equal(webhookValid(pubHex, { payload: { nested: { a: 2, z: 1 }, amount: "5", tx_hash: "ab" }, event: "deposit.confirmed" }, sig), true);
});

test("Gaian signature keeps base64 padding and depends on the query", () => {
  const a = gaianSign("k", "s", "GET", "/api/v2/exchange-rate", "", "1700000000");
  const b = gaianSign("k", "s", "GET", "/api/v2/exchange-ratecountry=BR", "", "1700000000");
  assert.match(a, /=$/);
  assert.doesNotMatch(a, /[+/]/);
  assert.notEqual(a, b);
});

test("the refill policy in the repo names no real key, and denies the anchor key every other destination", async () => {
  const { default: p } = await import("../src/lib/fystack-policy.json", { with: { type: "json" } });
  const all = p.rules.map((r: { condition: string }) => r.condition).join(" ");
  assert.doesNotMatch(all, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/); // ids are placeholders
  assert.match(all, /\{ANCHOR_KEY\}/);
  const deny = p.rules.find((r: { effect: string; condition: string }) => r.effect === "DENY" && r.condition.includes("!= '{HOT}'"));
  assert.ok(deny, "a DENY rule must block the anchor key from any address but the hot account");
  const allow = p.rules.find((r: { effect: string }) => r.effect === "ALLOW")!;
  assert.match(allow.condition, /withdrawal\.amount <= \d+/); // auto-approval is capped
});

test("Gaian's rate limit is waited out, any other refusal is not", async (t) => {
  assert.equal(waitOf("Gaian /api/v2/orders: Too many transactions: at most 4 per 60 seconds. Try again in 12 seconds."), 12);
  assert.equal(waitOf("Gaian /api/v2/orders: quote expired"), null);
  Object.assign(process.env, { GAIAN_KEY: "k", GAIAN_SECRET: "s" });
  const answers = [[429, { message: "Too many transactions. Try again in 0 seconds." }], [200, { data: { orderId: "a" } }], [400, { message: "quote expired" }]] as const;
  let n = 0;
  t.mock.method(globalThis, "fetch", async () => { const [status, body] = answers[n++]; return new Response(JSON.stringify(body), { status }); });
  assert.deepEqual(await call("POST", "/api/v2/orders", { quoteId: "q" }), { orderId: "a" });
  await assert.rejects(call("POST", "/api/v2/orders", { quoteId: "q" }), /quote expired/);
  assert.equal(n, 3);
});
