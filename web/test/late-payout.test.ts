// A payout Gaian had not finished after 20 seconds was recorded as "processing" and never looked at again: one that
// failed later kept the buyer's USDC.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

const user = Keypair.random().publicKey();
Object.assign(process.env, { KV_REST_API_URL: "https://kv.test", KV_REST_API_TOKEN: "t", FYSTACK_TREASURY: "w1", FYSTACK_KEY: "k", GAIAN_KEY: "k", GAIAN_SECRET: "s", NEXT_PUBLIC_SITE_URL: "https://site.test", VERCEL_ENV: "production", ANCHOR_SECRET: Keypair.random().secret() });
const { finishLate, sweepCashouts } = await import("../src/lib/treasury.ts");
const { countriesOff, call, webhookOk, webhookSecret } = await import("../src/lib/gaian.ts");

const memo = "tq-0123456789ab", k = `titian:cashout:${memo}`;
function world(t: { mock: { method: (o: object, m: string, f: unknown) => unknown } }, gaian: () => Response) {
  const store = new Map<string, string>([[k, JSON.stringify({ account: user, usdc: "5.0000000" })]]);
  t.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith("https://kv.test")) return gaian();
    return Response.json((JSON.parse(String(init!.body)) as string[][]).map(([op, key, v, ...rest]) => {
      if (op === "SET") return { result: rest.includes("NX") && store.has(key) ? null : (store.set(key, v), "OK") };
      if (op === "DEL") return { result: Number(store.delete(key)) };
      if (op === "HGETALL") return { result: [...store].filter(([x]) => x.startsWith(`${key}/`)).flatMap(([x, y]) => [x.slice(key.length + 1), y]) };
      if (op === "HDEL") return { result: Number(store.delete(`${key}/${v}`)) };
      if (op === "MGET") return { result: [key, v, ...rest].filter(Boolean).map((x) => store.get(x) ?? null) };
      return { result: store.get(key) ?? null };
    }));
  });
  return store;
}
const out = { memo, account: user, status: "processing", orderId: "order-1", received: "5.0000000" };

test("a payout that completes late becomes paid", async (t) => {
  const store = world(t, () => Response.json({ data: { status: 10, statusLabel: "completed" } }));
  assert.equal((await finishLate(memo, out)).status, "paid");
  assert.equal(JSON.parse(store.get(`${k}:done`)!).status, "paid");
});

for (const statusLabel of ["failed", "refunded", "cancelled", "expired"])
  test(`a payout that ends ${statusLabel} late is refunded, once`, async (t) => {
    const store = world(t, () => Response.json({ data: { statusLabel } }));
    let sent = 0;
    const pay = async () => { sent++; await new Promise((r) => setTimeout(r, 20)); return { refunded: "5.0000000", refund: "ab", as: "payment", reason: "r" }; };
    // the webhook and the buyer's own page ask at the same moment
    await Promise.all([finishLate(memo, out, pay), finishLate(memo, out, pay)]);
    assert.equal(sent, 1);
    const d = JSON.parse(store.get(`${k}:done`)!);
    assert.equal(d.status, "refunded");
    assert.equal((await finishLate(memo, d, pay)).status, "refunded");
    assert.equal(sent, 1);
  });

test("a payout that fails after its quote has expired is still refunded", async (t) => {
  const store = world(t, () => Response.json({ data: { statusLabel: "failed" } }));
  store.delete(k);
  const next = await finishLate(memo, out, async (p) => { assert.equal(p.account, user); return { refunded: "5.0000000", refund: "ab", as: "payment", reason: "r" }; });
  assert.equal(next.status, "refunded");
});

test("the sweep ends what nobody looked at, forgets it, and leaves the rest", async (t) => {
  const store = world(t, () => Response.json({ data: { statusLabel: "completed" } })), open = "titian:cashouts:open";
  store.set(`${k}:done`, JSON.stringify(out));
  store.set(`${open}/${memo}`, "aa");
  const busy = "tq-00000000beef"; // someone is settling this one right now
  store.set(`${open}/${busy}`, "bb");
  store.set(`titian:cashout:${busy}:lock`, "1");
  assert.deepEqual(await sweepCashouts(), { open: 2, ended: 1 });
  assert.equal(JSON.parse(store.get(`${k}:done`)!).status, "paid");
  assert.ok(!store.has(`${open}/${memo}`) && store.has(`${open}/${busy}`));
  assert.equal(await sweepCashouts(), null); // at most one sweep every five minutes
});

test("still processing, or Gaian unreachable: nothing changes", async (t) => {
  for (const r of [() => Response.json({ data: { statusLabel: "processing" } }), () => new Response("", { status: 503 })]) {
    const store = world(t, r);
    assert.equal((await finishLate(memo, out, async () => assert.fail("refunded"))).status, "processing");
    assert.equal(store.has(`${k}:done`), false);
  }
});

test("Gaian's webhook signature covers the raw body and its time", () => {
  const body = '{"orderId":"order-1","status":"failed"}', now = 1_800_000_000;
  const sig = (ts: number, b: string) => "sha256=" + createHmac("sha256", "whsec").update(`${ts}.${b}`).digest("hex");
  assert.ok(webhookOk("whsec", body, String(now), sig(now, body), now));
  assert.ok(!webhookOk("other", body, String(now), sig(now, body), now));
  assert.ok(!webhookOk("whsec", body + " ", String(now), sig(now, body), now));
  assert.ok(!webhookOk("whsec", body, String(now - 86_400), sig(now - 86_400, body), now));
  assert.ok(!webhookOk("whsec", body, String(now), "", now));
});

test("the live site registers its webhook once, and nothing else does", async (t) => {
  const hooks: { url: string; secret: string }[] = [{ url: "https://someone.else/hook", secret: "no" }];
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    if (init.method === "POST") hooks.push({ url: JSON.parse(String(init.body)).url, secret: "mine" });
    return Response.json({ data: init.method === "POST" ? hooks.at(-1) : hooks });
  });
  process.env.VERCEL_ENV = "preview";
  await assert.rejects(webhookSecret());
  assert.equal(hooks.length, 1);
  process.env.VERCEL_ENV = "production";
  assert.equal(await webhookSecret(), "mine");
  assert.equal(await webhookSecret(), "mine");
  assert.deepEqual(hooks.map((h) => h.url), ["https://someone.else/hook", "https://site.test/api/gaian/webhook"]);
});

test("a country Gaian refused is listed as off until a quote there works again", async (t) => {
  let ok = false;
  world(t, () => (ok ? Response.json({ data: { quoteId: "q" } }) : Response.json({ error: { message: "No PSP enabled for ID" } }, { status: 400 })));
  assert.deepEqual(await countriesOff(), []);
  await assert.rejects(call("POST", "/api/v2/quote", { country: "ID" }));
  assert.deepEqual(await countriesOff(), ["ID"]);
  ok = true;
  await call("POST", "/api/v2/quote", { country: "ID" });
  assert.deepEqual(await countriesOff(), []);
});
