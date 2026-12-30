// Six visitors arrive at once: each asks for a test wallet, signs in, reserves 2 USDC and pays, all through the live API.
// Nobody may be left without an answer. usage: node scripts/crowd.ts [site]
import assert from "node:assert/strict";
import { Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE } from "../src/lib/config.ts";
import { submitTx } from "../src/lib/submit.ts";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const h = new Horizon.Server(HORIZON_URL);
const call = async (path: string, body?: object) => {
  const r = await fetch(base + path, { signal: AbortSignal.timeout(90_000), ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const j = await r.json();
  assert.ok(r.ok, `${path}: ${j.error}`);
  return j;
};
const { offers } = await call("/api/offers");
const offer = offers.filter((o: { provider: string; currency: string; available: number; min: number; max: number }) => o.provider === "demo" && o.currency === "EUR" && Number(o.available) >= 12 && o.min <= 2 && (!o.max || o.max >= 2))[0];
assert.ok(offer, "no EUR demo offer with 12 USDC left");

const runs = await Promise.allSettled([...Array(6)].map(async () => {
  const kp = Keypair.random(), t0 = Date.now(), took: string[] = [];
  const mark = (what: string) => took.push(`${what} ${Math.round((Date.now() - t0) / 1000)}s`);
  const sign = (x: string) => { const tx = TransactionBuilder.fromXDR(x, PASSPHRASE); tx.sign(kp); return tx; };
  try {
    for (let tries = 0; ; tries++) {
      const tx = sign((await call("/api/sponsor", { account: kp.publicKey() })).xdr);
      try { await submitTx(h, tx); break; } catch (e) { if (tries >= 3) throw e; await new Promise((x) => setTimeout(x, 1000 + Math.random() * 3000)); }
    }
    mark("wallet");
    const { token } = await call("/auth", { transaction: sign((await call(`/auth?account=${kp.publicKey()}`)).transaction).toXDR() });
    const order = await call("/api/reserve", { token, offerId: offer.id, amount: "2" });
    mark("reserved");
    await call("/api/prove-demo", { intentId: order.intentId });
    mark("paid");
  } catch (e) { mark("FAILED"); throw e; } finally { console.log(took.join(", ")); }
}));
const lost = runs.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
assert.deepEqual(lost, []);
console.log("six at once: all paid");
process.exit(); // the SDK's keep-alive sockets
