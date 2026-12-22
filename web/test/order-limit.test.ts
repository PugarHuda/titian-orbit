// A settled order gives its place in the hourly limit back, once. Redis is replaced by a small in-memory one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OPEN_ORDERS, limited, noteOrder, settledOrder } from "../src/lib/http.ts";

test("only orders left open count towards the limit", async () => {
  const db = new Map<string, string>();
  const run = ([op, k, v]: string[]) => {
    const old = db.get(k) ?? null;
    if (op === "SET") return db.set(k, v), "OK";
    if (op === "GETDEL") return db.delete(k), old;
    if (op === "INCR" || op === "DECR") { const n = Number(old ?? 0) + (op === "INCR" ? 1 : -1); db.set(k, String(n)); return n; }
    return 1; // EXPIRE
  };
  const real = globalThis.fetch;
  Object.assign(process.env, { KV_REST_API_URL: "http://redis.test", KV_REST_API_TOKEN: "t" });
  globalThis.fetch = (async (_: string, o: RequestInit) => Response.json((JSON.parse(String(o.body)) as string[][]).map((c) => ({ result: run(c) })))) as typeof fetch;
  try {
    const order = async (id: number) => { const over = await limited("new-ip:1.2.3.4", OPEN_ORDERS, 3600); if (!over) await noteOrder(id, "1.2.3.4"); return !over; };
    for (let id = 0; id < 30; id++) { assert.ok(await order(id), `order ${id}`); await settledOrder(id); }
    for (let id = 100; id < 100 + OPEN_ORDERS; id++) assert.ok(await order(id));
    assert.equal(await order(200), false);
    await settledOrder(5); // settled before: no second place back
    assert.equal(db.get("titian:rl:new-ip:1.2.3.4"), String(OPEN_ORDERS + 1));
  } finally {
    globalThis.fetch = real;
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  }
});
