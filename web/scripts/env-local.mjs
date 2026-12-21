// Writes web/.env.local with fresh testnet keys (never overwrites one): a Friendbot-funded anchor
// key and a demo attestor key. With them `npm run dev` serves every page, SEP-1/10/12/38 and the
// wallet journeys against your own server. Reserving the live contract's offers needs the key the
// offers are gated by, so for the full flow deploy your own instance (bash scripts/deploy-testnet.sh)
// or point the journey scripts at https://titian-orbit.vercel.app.
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";

const out = new URL("../.env.local", import.meta.url);
if (fs.existsSync(out)) { console.log(".env.local exists, left as is"); process.exit(0); }
const anchor = Keypair.random();
await fetch(`https://friendbot.stellar.org?addr=${anchor.publicKey()}`);
const lines = fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8").split("\n")
  .map((l) => l.startsWith("ANCHOR_SECRET=") ? `ANCHOR_SECRET=${anchor.secret()}`
    : l.startsWith("DEMO_ATTESTOR_KEY=") ? `DEMO_ATTESTOR_KEY=0x${randomBytes(32).toString("hex")}`
    : l.startsWith("HOME_DOMAIN=") ? "HOME_DOMAIN=localhost:3000" : l);
fs.writeFileSync(out, lines.join("\n"));
console.log(`wrote .env.local; anchor ${anchor.publicKey()} funded by Friendbot`);
