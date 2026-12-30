// Registers this deployment for Gaian's order events, once. Needs GAIAN_KEY and GAIAN_SECRET in the environment.
// Writes the endpoint's secret to the file you name and never prints it: put it in Vercel as GAIAN_WEBHOOK_SECRET.
// usage: node scripts/gaian-webhook.ts https://titian-orbit.vercel.app <file for the secret>
import fs from "node:fs";
import { call } from "../src/lib/gaian.ts";

const [site, file] = process.argv.slice(2);
if (!site || !file) throw new Error("usage: node scripts/gaian-webhook.ts <site> <file for the secret>");
const url = `${site}/api/gaian/webhook`;
type Hook = { id: string; url: string; secret: string };
const list = await call<Hook[] | { items?: Hook[]; endpoints?: Hook[] }>("GET", "/api/v2/webhook-endpoints");
const all = Array.isArray(list) ? list : list.items ?? list.endpoints ?? [];
const hook = all.find((h) => h.url === url) ?? (await call<Hook>("POST", "/api/v2/webhook-endpoints", { url, eventTypes: ["order.status.updated"] }));
fs.writeFileSync(file, hook.secret, { mode: 0o600 });
console.log(`endpoint ${hook.id} -> ${url}; its secret is in ${file}`);
