// What Titian does when a partner's sandbox is down.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

Object.assign(process.env, {
  KV_REST_API_URL: "https://kv.test", KV_REST_API_TOKEN: "t", FYSTACK_TREASURY: "w1", FYSTACK_KEY: "k", GAIAN_KEY: "k", GAIAN_SECRET: "s",
  FYSTACK_PRIVATE_KEY: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});
const { treasuryAddress } = await import("../src/lib/treasury.ts");
const { call } = await import("../src/lib/gaian.ts");

test("the treasury's address is remembered: a server that starts during a Fystack outage still has it", async (t) => {
  const store = new Map<string, string>();
  let up = false;
  t.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith("https://kv.test")) return up ? Response.json({ data: { address: "GTREASURY" } }) : new Response("", { status: 503 });
    return Response.json((JSON.parse(String(init!.body)) as string[][]).map(([op, k, v]) => ({ result: op === "SET" ? (store.set(k, v), "OK") : store.get(k) ?? null })));
  });
  await assert.rejects(treasuryAddress(), /503/); // never seen yet, and Fystack is down
  up = true;
  assert.equal(await treasuryAddress(), "GTREASURY");
  up = false;
  const fresh = (await import(`../src/lib/treasury.ts?${"fresh"}`)) as { treasuryAddress: typeof treasuryAddress }; // another instance: nothing in memory
  assert.equal(await fresh.treasuryAddress(), "GTREASURY");
});

test("a country Gaian has switched off is named in plain words", async (t) => {
  let message = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { message } }, { status: 400 }));
  for ([message] of [["No PSP enabled for BR"], ["Payments are temporarily unavailable for this destination"]])
    await assert.rejects(call("POST", "/api/v2/quote", { country: "BR" }), /cannot pay QR codes in BR right now/);
  message = "invalid QR";
  await assert.rejects(call("POST", "/api/v2/quote", { country: "BR" }), /Gaian \/api\/v2\/quote: invalid QR/);
});
