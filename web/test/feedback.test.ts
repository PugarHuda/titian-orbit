// Feedback: saved without who sent it, refused when empty, and readable only with the server's key.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";


test("feedback", async () => {
  const db: string[] = [];
  const real = globalThis.fetch;
  Object.assign(process.env, { KV_REST_API_URL: "http://redis.test", KV_REST_API_TOKEN: "t", TITIAN_MAC_KEY: "k" });
  globalThis.fetch = (async (_: string, o: RequestInit) => Response.json((JSON.parse(String(o.body)) as string[][]).map(([op, , v]) => ({
    result: op === "LPUSH" ? db.unshift(v) : op === "LRANGE" ? db : 1 })))) as typeof fetch;
  try {
    const { GET, POST } = await import("../src/app/api/feedback/route.ts");
    const post = (b: string) => POST(new Request("http://x/api/feedback", { method: "POST", headers: { "x-real-ip": "1.2.3.4", "user-agent": "me" }, body: b }));
    assert.equal((await post("{}")).status, 400);
    assert.equal((await post("not json")).status, 400);
    assert.equal((await post(JSON.stringify({ stuck: " the QR step ", trust: 5, extra: "x" }))).status, 200);
    assert.deepEqual({ ...JSON.parse(db[0]), day: "" }, { day: "", purpose: "", stuck: "the QR step", trust: "", today: "" });
    const get = (h: Record<string, string>) => GET(new Request("http://x/api/feedback", { headers: h }));
    assert.equal((await get({})).status, 401);
    const key = createHmac("sha256", createHash("sha256").update("k").digest()).update("feedback").digest("hex");
    assert.equal((await (await get({ authorization: `Bearer ${key}` })).json()).length, 1);
  } finally {
    globalThis.fetch = real;
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "TITIAN_MAC_KEY"]) delete process.env[k];
  }
});
