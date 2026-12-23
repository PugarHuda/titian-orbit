// Asks a Reclaim attestor to sign one claim about a public page and checks the signature: is it ready for a Titian rail?
// usage: npm i --no-save @reclaimprotocol/agent@0.2.17 && node scripts/attestor-check.mjs wss://attestor.example.com/ws
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const url = process.argv[2];
if (!/^wss?:\/\//.test(url ?? "")) throw new Error("usage: node scripts/attestor-check.mjs wss://<host>/ws");
const load = (name, file) => import(process.env.RECLAIM_PKGS ? pathToFileURL(process.env.RECLAIM_PKGS + file).href : name);
const core = await load("@reclaimprotocol/attestor-core", "attestor-core/lib/index.js");
const agent = await load("@reclaimprotocol/agent/proof", "agent/lib/proof/index.js");
agent.ensureAttestorCrypto();
await agent.ensureZkFiles();
const start = Date.now();
const res = await core.createClaimOnAttestor({
  name: "http",
  ownerPrivateKey: `0x${randomBytes(32).toString("hex")}`,
  context: { contextAddress: "0x0", contextMessage: "attestor-check" },
  params: { url: "https://titian-orbit.vercel.app/api/fair?c=EUR", method: "GET", responseMatches: [{ type: "regex", value: '"fair":(?<fair>[0-9.]+)' }], responseRedactions: [] },
  secretParams: { headers: { accept: "application/json" } },
  client: { url },
  zkEngine: "stwo",
});
if (res.error) throw new Error(`the attestor refused: ${JSON.stringify(res.error)}`);
await core.assertValidClaimSignatures(res);
console.log(`ok: signed in ${Date.now() - start} ms by ${res.signatures.attestorAddress}`);
process.exit(); // the client keeps its socket open
