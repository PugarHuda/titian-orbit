// Panel votes from the command line, with the keys in .secrets.env (commit-reveal, v1.4).
// usage: node scripts/vote.ts <order> <buyer|seller> [how many votes, default 1]
// Every panel member we hold keys for seals the vote (same side); then the first n reveal it.
// Reveals open only once the whole panel has sealed, or 12 hours after the first seal.
import fs from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
for (const l of fs.readFileSync(new URL("../../.secrets.env", import.meta.url), "utf8").trim().split("\n")) {
  const [k, v] = l.split(/=(.*)/s);
  process.env[k] = v;
}
const { keyClient, readClient, voteCommitment } = await import("../src/lib/ramp.ts");
const { drawJurors } = await import("../src/lib/relay.ts");
const [intent, side, n = "1"] = process.argv.slice(2);
const id = BigInt(intent);
const r = await readClient();
await drawJurors(Number(id), 60);
const panel: string[] = (await r.panel({ intent_id: id })).result;
const v = (await r.votes({ intent_id: id })).result;
const voted = new Set([...v.buyer, ...v.seller]);
const keys = Object.keys(process.env).filter((k) => k.endsWith("_SECRET")).map((k) => ({ k, kp: Keypair.fromSecret(process.env[k]!) }));
let left = Number(n);
const salt = Buffer.alloc(32, 5);
const mine = panel.map((m) => keys.find((x) => x.kp.publicKey() === m)).filter((x) => x && !voted.has(x.kp.publicKey())) as { k: string; kp: Keypair }[];
for (const { k, kp } of mine) {
  const c = await keyClient(kp.secret());
  await (await c.commit_vote({ arbiter: kp.publicKey(), intent_id: id, commitment: voteCommitment(kp.publicKey(), id, side === "buyer", salt) })).signAndSend().catch((e: Error) => console.log(`${k}: ${e.message.slice(0, 80)}`));
}
for (const { k, kp } of mine) {
  if (left === 0) break;
  const res = await (await (await keyClient(kp.secret())).reveal_vote({ arbiter: kp.publicKey(), intent_id: id, to_buyer: side === "buyer", salt })).signAndSend();
  console.log(`${k} (${kp.publicKey().slice(0, 4)}…) revealed ${side} on #${intent}:`, res.sendTransactionResponse?.hash);
  left--;
}
if (left > 0) console.log(`no more panel members whose keys are here: ${panel.join(", ")}`);
