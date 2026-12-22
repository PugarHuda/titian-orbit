// The PayPal (sandbox) rail, proven by Reclaim's public attestor.
//
//   node scripts/paypal.ts hash                      provider hash to register with set_provider
//   node scripts/paypal.ts prove <intentId> <txId>   prove a sent payment and settle the order
//
// A buyer needs no Titian secret: the claim's owner key is made on the spot unless the project
// .env has RECLAIM_PRIVATE_KEY, and the proof goes to the site's public relay
// (/api/reclaim/callback), which submits it to `fulfill`. The contract re-checks everything, so
// the relay is trusted with nothing. `--local` submits it with the team's anchor key instead.
//
// `prove` reads the buyer's sandbox.paypal.com session cookies straight from their Chrome over
// the DevTools protocol (remote debugging on, see chrome://inspect) and hands them to the
// attestor client as secret headers: they are never printed or written anywhere, and the
// attestor itself never sees them (TLS records holding them are redacted). The claim context
// carries the intent id, so the proof can settle that order and no other.
//
// Needs Node 23.6+ and Reclaim's client: `npm i --no-save @reclaimprotocol/agent@0.2.17`.
// ponytail: not a web dependency, it is only needed here. Move into the buy flow once Reclaim's
// verification client can set our context for a builder provider.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

// team secrets are optional: a buyer needs none (see `prove`)
const readEnv = (u: URL) => (fs.existsSync(u) ? fs.readFileSync(u, "utf8") : "");
const env: Record<string, string> = Object.fromEntries(
  readEnv(new URL("../../.secrets.env", import.meta.url)).trim().split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)),
);
Object.assign(process.env, env);
const SITE = process.env.TITIAN_URL ?? "https://titian-orbit.vercel.app";

/** The recipe. Its hash (url, method, matches, redactions) is what the contract pins. */
export const PARAMS = {
  method: "GET",
  url: "https://www.sandbox.paypal.com/myaccount/activities/details/inline/{{paymentId}}",
  // not part of the hash: what a browser sends, so the bank's bot screen lets the attestor in
  headers: {
    Accept: "application/json",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
    "accept-language": "en-US,en;q=0.9",
    "sec-ch-ua": '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
    "sec-ch-ua-mobile": "?0",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
  },
  responseMatches: [
    { type: "contains", value: '"transactionId":"{{paymentId}}"' },
    { type: "contains", value: '"email":"{{payee}}"' },
    { type: "contains", value: '"gross":{"value":"{{amount}}","currencyCode":"{{currency}}"}' },
    { type: "contains", value: '"timeCreatedInISO":"{{paidAt}}"' },
    // a completed payment the logged-in account sent, not one it received
    { type: "contains", value: '"status":"COMPLETED"' },
    { type: "contains", value: '"moneyFlowDirection":"DEBIT"' },
  ],
  responseRedactions: [
    { jsonPath: "$.data.transactionId", regex: '"transactionId":"(?<paymentId>[A-Z0-9]+)"' },
    { jsonPath: "$.data.p2pRedirect.repeatTxn.email", regex: '"email":"(?<payee>[^"<>\\n]+)"' },
    { jsonPath: "$.data.amount.rawAmounts.gross", regex: '"gross":\\{"value":"(?<amount>[0-9.]+)","currencyCode":"(?<currency>[A-Z]{3})"\\}' },
    { jsonPath: "$.data.timeCreatedInISO", regex: '"timeCreatedInISO":"(?<paidAt>[^"<>\\n]+)"' },
    { jsonPath: "$.data.status" },
    { jsonPath: "$.data.moneyFlowDirection" },
  ],
};

// Reclaim's client, from node_modules (`npm i --no-save @reclaimprotocol/agent@0.2.17`, which brings
// attestor-core), else from RECLAIM_PKGS or the Reclaim MCP's npx cache
const pkgs = process.env.RECLAIM_PKGS ?? `${process.env.LOCALAPPDATA}/npm-cache/_npx/9408b9bbc75f2757/node_modules/@reclaimprotocol/`;
const load = (name: string, file: string) =>
  (process.env.RECLAIM_PKGS ? Promise.reject() : import(`@reclaimprotocol/${name}`)).catch(() =>
    import(pathToFileURL(pkgs + file).href).catch(() => {
      throw new Error("install Reclaim's client first: npm i --no-save @reclaimprotocol/agent@0.2.17");
    }),
  );
const core = await load("attestor-core", "attestor-core/lib/index.js");
const [cmd, intentArg, txId] = process.argv.slice(2);

if (cmd === "hash") {
  console.log(core.hashProviderParams(PARAMS));
} else if (cmd === "prove") {
  if (!intentArg || !/^[A-Z0-9]{10,20}$/.test(txId ?? "")) throw new Error("usage: prove <intentId> <PayPal transaction id>");
  const cookie = await sandboxCookies();
  const { Wallet } = await import("ethers");
  const ownerKey = readEnv(new URL("../../../.env", import.meta.url)).match(/^RECLAIM_PRIVATE_KEY=(.+)$/m)?.[1].trim() ?? Wallet.createRandom().privateKey;
  // the values the claim states: read from the same page the attestor will fetch
  const page = await fetch(PARAMS.url.replace("{{paymentId}}", txId), { headers: { ...PARAMS.headers, cookie } });
  type Pp = { transactionId: string; status: string; moneyFlowDirection: string; timeCreatedInISO: string; p2pRedirect: { repeatTxn: { email: string } }; amount: { rawAmounts: { gross: { value: string; currencyCode: string } } } };
  const d = ((await page.json()) as { data: Pp }).data;
  const paramValues = {
    paymentId: d.transactionId,
    payee: d.p2pRedirect.repeatTxn.email,
    amount: d.amount.rawAmounts.gross.value,
    currency: d.amount.rawAmounts.gross.currencyCode,
    paidAt: d.timeCreatedInISO,
  };
  console.log("payment", paramValues, d.status, d.moneyFlowDirection);
  const agent = await load("agent/proof", "agent/lib/proof/index.js");
  agent.ensureAttestorCrypto();
  await agent.ensureZkFiles();
  const res = await core.createClaimOnAttestor({
    name: "http",
    params: { ...PARAMS, paramValues },
    secretParams: { headers: { cookie } },
    context: { contextAddress: "0x0", contextMessage: String(intentArg) },
    ownerPrivateKey: ownerKey,
    client: { url: "wss://attestor.reclaimprotocol.org:444/ws" },
    zkEngine: "stwo",
  });
  if (res.error) throw new Error(`attestor: ${JSON.stringify(res.error)}`);
  const c = res.claim;
  console.log("attestor", res.signatures.attestorAddress, "signed", c.context);
  const { toProofArg } = await import("../src/lib/demoAttest.ts");
  const { keyClient } = await import("../src/lib/ramp.ts");
  const proof = toProofArg(c, [Buffer.from(res.signatures.claimSignature).toString("hex")]);
  fs.writeFileSync(new URL(`../../docs/paypal-proof-${intentArg}.json`, import.meta.url), JSON.stringify({ claim: c, signature: proof.signatures[0].toString("hex"), attestor: res.signatures.attestorAddress }, null, 1));
  if (process.argv.includes("--local")) {
    const tx = await (await (await keyClient(env.ANCHOR_SECRET)).fulfill({ intent_id: BigInt(intentArg), p: proof })).signAndSend();
    console.log("fulfill", tx.getTransactionResponse?.status, tx.sendTransactionResponse?.hash);
  } else {
    const r = await fetch(`${SITE}/api/reclaim/callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claimData: c, signatures: ["0x" + proof.signatures[0].toString("hex")] }),
    });
    console.log("relay", r.status, await r.text());
    if (!r.ok) process.exitCode = 1;
  }
  process.exit(); // the attestor client keeps its socket open, so Node would never exit by itself
} else {
  throw new Error("usage: hash | prove <intentId> <txId>");
}

/** Cookie header Chrome would send to www.sandbox.paypal.com, read over CDP. */
async function sandboxCookies(): Promise<string> {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const dirs = [
    process.env.CHROME_USER_DATA,
    `${process.env.LOCALAPPDATA}/Google/Chrome/User Data`, // Windows
    `${home}/Library/Application Support/Google/Chrome`, // macOS
    `${home}/.config/google-chrome`, // Linux
  ].filter(Boolean);
  const file = dirs.map((d) => `${d}/DevToolsActivePort`).find((f) => fs.existsSync(f));
  if (!file) throw new Error("Chrome's remote debugging is off: turn it on at chrome://inspect/#remote-debugging (or set CHROME_USER_DATA)");
  const port = fs.readFileSync(file, "utf8").split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${port[0].trim()}${port[1].trim()}`);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  const reply = new Promise<{ result: { cookies: { name: string; value: string; domain: string; path: string; expires: number }[] } }>((ok) => (ws.onmessage = (m) => ok(JSON.parse(String(m.data)))));
  ws.send(JSON.stringify({ id: 1, method: "Storage.getCookies" }));
  const { cookies } = (await reply).result;
  ws.close();
  const host = "www.sandbox.paypal.com";
  const now = Date.now() / 1000;
  const sent = cookies.filter((k) => {
    const d = k.domain.replace(/^\./, "");
    return (host === d || host.endsWith(`.${d}`)) && "/myaccount/activities/".startsWith(k.path) && (k.expires <= 0 || k.expires > now);
  });
  if (!sent.length) throw new Error("not logged in to sandbox.paypal.com in Chrome");
  return sent.map((k) => `${k.name}=${k.value}`).join("; ");
}
