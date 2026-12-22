import assert from "node:assert/strict";
import test from "node:test";
import { Titian } from "./index.js";

const reply = (o, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => o, text: async () => o });
test("picks fillable offers, signs in with SEP-10, passes the anchor's refusals on", async () => {
  const seen = [];
  const o = (id, x) => ({ id, currency: "EUR", price: 0.95, available: 50, min: 1, max: 0, paused: false, depositBps: 0, ...x });
  globalThis.fetch = async (url, init) => {
    seen.push([url, init?.body && JSON.parse(init.body)]);
    if (url.endsWith("stellar.toml")) return reply('WEB_AUTH_ENDPOINT = "https://a.test/auth"');
    if (url.includes("/auth?")) return reply({ transaction: "XDR" });
    if (url.endsWith("/auth")) return reply({ token: "T" });
    if (url.endsWith("/api/offers")) return reply({ offers: [o(1, { price: 0.96 }), o(2), o(3, { available: 4 }), o(4, { paused: true }), o(5, { currency: "BRL" }), o(6, { max: 5 }), o(7, { depositBps: 500 })] });
    return reply({ error: "this account already has an open order" }, false);
  };
  const t = new Titian("https://a.test/");
  await t.signIn("GABC", (x) => `${x}-signed`);
  assert.deepEqual(seen.at(-1), ["https://a.test/auth", { transaction: "XDR-signed" }]);
  assert.deepEqual((await t.offers({ usdc: 10, currency: "EUR" })).map((x) => x.id), [2, 1]);
  await assert.rejects(t.reserve(2, 10), /already has an open order/);
  assert.deepEqual(seen.at(-1)[1], { token: "T", offerId: 2, amount: "10" });
});
