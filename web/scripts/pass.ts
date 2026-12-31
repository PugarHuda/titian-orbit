// The example contract that takes PayPal through the verifier (contracts/pass), on testnet.
// usage: node scripts/pass.ts                          its terms, and a real proof of another payment refused (no keys, simulated)
//        node scripts/pass.ts message <G… or C…>       what the member must have signed into their proof
//        node scripts/pass.ts join <G… or C…> <proof.json>   sends it; the fee is paid by an account made for this
import assert from "node:assert/strict";
import fs from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { PASS_ID } from "../src/lib/config.ts";
import { toProofArg } from "../src/lib/proof.ts";
import { keyClient, readClient } from "../src/lib/ramp.ts";

type Tx<T> = Promise<{ result: T; signAndSend(): Promise<{ result: T; sendTransactionResponse?: { hash: string } }> }>;
type Pass = { club(): Tx<{ price: bigint; currency: Uint8Array; verifier: string }>; message(a: { member: string }): Tx<Uint8Array>; until(a: { member: string }): Tx<bigint>; join(a: { member: string; proof: unknown }): Tx<bigint> };
const [cmd, member, file] = process.argv.slice(2);
const pass = (await readClient(PASS_ID)) as unknown as Pass;
const load = (f: string | URL) => { const p = JSON.parse(fs.readFileSync(f, "utf8")); return toProofArg(p.claim, [p.signature]); };
/** Why the simulated call was refused, or null. The client hands back a contract's own error as a result, any other as an exception. */
const refusal = (r: unknown) => (r as { isErr?(): boolean })?.isErr?.() ? String((r as { unwrapErr(): { message?: string } }).unwrapErr().message || "the contract gave no reason") : null;
const day = (t: bigint) => new Date(Number(t) * 1000).toISOString().slice(0, 10);

if (cmd === "message") {
  console.log(Buffer.from((await pass.message({ member })).result).toString());
} else if (cmd === "join") {
  const payer = Keypair.random();
  assert.ok((await fetch(`https://friendbot.stellar.org?addr=${payer.publicKey()}`)).ok, "friendbot");
  const tx = await ((await keyClient(payer.secret(), PASS_ID)) as unknown as Pass).join({ member, proof: load(file) });
  assert.equal(refusal(tx.result), null, "refused, nothing was sent");
  const sent = await tx.signAndSend();
  console.log(`joined in ${sent.sendTransactionResponse?.hash}; the pass runs until ${day((await pass.until({ member })).result)}`);
} else {
  const { price, currency, verifier } = (await pass.club()).result;
  console.log(`${Number(price) / 100} ${Buffer.from(currency)} for 30 days, proofs read by ${verifier}`);
  // genuine, signed by Reclaim, paid to the same PayPal account, but for order 79 of the escrow
  const who = Keypair.random().publicKey();
  const why = await pass.join({ member: who, proof: load(new URL("../../docs/paypal-proof-79.json", import.meta.url)) }).then((t) => refusal(t.result) ?? "accepted", (e) => `no verdict: ${e.message ?? e}`);
  assert.match(why, /another member or another contract/, why.slice(0, 300));
  console.log("a real proof made for someone else's order: refused (WrongMember)");
}
