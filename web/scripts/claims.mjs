// Re-checks the evidence our docs point at: every testnet transaction exists and succeeded, every contract was created
// on testnet, and every link to a file in this repo leads somewhere. A hash shortened with "…" is skipped. Needs no install: node web/scripts/claims.mjs
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = execSync("git rev-parse --show-toplevel", { encoding: "utf8" }).trim();
const docs = execSync("git ls-files *.md **/*.md", { cwd: root, encoding: "utf8" }).trim().split("\n");
const txs = new Map(), contracts = new Map(), problems = [];
let files = 0;
for (const doc of docs) {
  const text = readFileSync(join(root, doc), "utf8");
  for (const [, hash] of text.matchAll(/testnet\/tx\/([0-9a-f]+)(?![0-9a-f…])/g)) txs.set(hash, doc);
  for (const [, id] of text.matchAll(/testnet\/contract\/([A-Z0-9]+)/g)) contracts.set(id, doc);
  for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(https?:|mailto:|#)/.test(link)) continue;
    files++;
    if (!existsSync(join(root, dirname(doc), decodeURI(link.split("#")[0])))) problems.push(`${doc}: no file at ${link}`);
  }
}

/** The status and body of a GET, with a few more tries when the server is busy. */
async function get(url) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res && res.status < 500 && res.status !== 429) return { status: res.status, body: await res.json().catch(() => ({})) };
    if (i === 4) return { status: res?.status ?? "no answer", body: {} };
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
}

const checks = [
  ...[...txs].map(([hash, doc]) => async () => {
    const { status, body } = await get(`https://horizon-testnet.stellar.org/transactions/${hash}`);
    if (status !== 200) problems.push(`${doc}: transaction ${hash} (${status})`);
    else if (!body.successful) problems.push(`${doc}: transaction ${hash} failed on-chain`);
  }),
  ...[...contracts].map(([id, doc]) => async () => {
    const { status } = await get(`https://api.stellar.expert/explorer/testnet/contract/${id}`);
    if (status !== 200) problems.push(`${doc}: contract ${id} (${status})`);
  }),
];
await Promise.all(Array.from({ length: 6 }, async () => { while (checks.length) await checks.pop()(); }));

for (const p of problems) console.log("PROBLEM ", p);
console.log(`${docs.length} documents: ${txs.size} transactions, ${contracts.size} contracts, ${files} links to files, ${problems.length} problems`);
process.exitCode = problems.length ? 1 : 0;
