// Prints what testers wrote on /feedback. TITIAN_MAC_KEY=... node scripts/feedback.mjs [site]
import { createHash, createHmac } from "node:crypto";

if (!process.env.TITIAN_MAC_KEY) throw new Error("set TITIAN_MAC_KEY");
const key = createHmac("sha256", createHash("sha256").update(process.env.TITIAN_MAC_KEY).digest()).update("feedback").digest("hex");
const r = await fetch(`${process.argv[2] ?? "https://titian-orbit.vercel.app"}/api/feedback`, { headers: { authorization: `Bearer ${key}` } });
console.log(r.status, JSON.stringify(await r.json(), null, 2));
