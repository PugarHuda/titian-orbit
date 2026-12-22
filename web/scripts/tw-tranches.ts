// A buyer's side of a two-tranche Trustless Work escrow on the live site: open, then pay, prove and release each half.
// usage: node scripts/tw-tranches.ts [site]
import assert from "node:assert/strict";
import { Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE } from "../src/lib/config.ts";
import { submitTx } from "../src/lib/submit.ts";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const kp = Keypair.random(), h = new Horizon.Server(HORIZON_URL);
const post = async (path: string, body: unknown) => {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${j.error}`);
  return j;
};
const sign = (xdr: string) => { const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE); tx.sign(kp); return tx; };
const usdc = async () => Number((await h.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance);

await submitTx(h, sign((await post("/api/sponsor", { account: kp.publicKey() })).xdr));
const ch = await (await fetch(`${base}/auth?account=${kp.publicKey()}`)).json();
const { token } = await post("/auth", { transaction: sign(ch.transaction).toXDR() });
const e = await post("/api/escrow", { token, action: "open", usdc: 2, tranches: true });
console.log(`escrow ${e.escrow}: two tranches of ${e.fiatDue} ${e.currency}, funded in ${e.txs.fundTx}`);
let last = 0;
for (const index of [0, 1]) {
  const r = await post("/api/escrow", { token, action: "prove", escrow: e.escrow, index });
  const now = await usdc();
  assert.ok(now > last + 0.9, `tranche ${index} paid ${now - last} USDC`);
  console.log(`tranche ${index}: proven in ${r.proveTx}, released in ${r.releaseTx}, buyer holds ${last = now} USDC`);
}
await assert.rejects(post("/api/escrow", { token, action: "prove", escrow: e.escrow, index: 0 }), /already released/);
console.log("a released tranche cannot be released again");
