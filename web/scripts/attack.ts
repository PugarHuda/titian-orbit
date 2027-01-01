// Attacks our own API from the outside: broken bodies, forged tokens, odd amounts, two requests at once,
// another buyer's order, a payment claimed twice. Prints one line per check and exits 1 if any attack works.
//   node scripts/attack.ts [https://titian-orbit.vercel.app]
import { encodeMuxedAccount, encodeMuxedAccountToAddress, Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE } from "../src/lib/config.ts";
import { submitTx } from "../src/lib/submit.ts";

const base = process.argv[2] ?? "https://titian-orbit.vercel.app";
type Res = { s: number; t: string; j: Record<string, unknown> };
const call = async (method: string, path: string, body?: string, token?: string): Promise<Res> => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body, signal: AbortSignal.timeout(90_000) });
  const t = await r.text();
  let j = {};
  try { j = JSON.parse(t) ?? {}; } catch { /* not JSON */ }
  return { s: r.status, t: t.slice(0, 160), j };
};
const post = (path: string, b: unknown) => call("POST", path, JSON.stringify(b));
let bad = 0;
const check = (name: string, ok: boolean, got: unknown = "") => { if (!ok) bad++; console.log(ok ? "held  " : "BROKE ", name, ok ? "" : JSON.stringify(got)); };
/** Refused by a rule of ours: a 4xx with a reason, not a crash and not the rate limit, which would hide the answer. */
const refused = (r: Res) => r.s >= 400 && r.s < 500 && r.s !== 429 && !!r.j.error;

// 1. bodies no page of ours sends
const routes = ["cashout", "cctp", "claim", "dispute", "escrow", "evidence", "feedback", "gaian", "med", "payout", "prove-demo", "reclaim/start", "refund", "reserve", "seal", "tamper", "vault", "withdraw-classic", "xlm", "sponsor"];
for (const b of ["{oops", "null", "[]", '{"token":{"a":1},"withdraw":7,"intentId":{},"attack":"constructor"}']) {
  const r = await Promise.all(routes.map(async (p) => [p, await call("POST", `/api/${p}`, b)] as const));
  const broke = r.filter(([, x]) => x.s < 400 || (x.s >= 500 && x.s !== 503)) // 503: a sponsor key is missing on this deployment
    .map(([p, x]) => `${p} ${x.s} ${x.t.slice(0, 60)}`);
  check(`${routes.length} endpoints refuse ${b}`, !broke.length, broke);
}

// 2. two buyers with their own wallets
const horizon = new Horizon.Server(HORIZON_URL);
const wallet = async () => {
  const kp = Keypair.random(), sign = (x: string) => { const tx = TransactionBuilder.fromXDR(x, PASSPHRASE); tx.sign(kp); return tx; };
  await submitTx(horizon, sign(String((await post("/api/sponsor", { account: kp.publicKey() })).j.xdr)));
  const ch = await call("GET", `/auth?account=${kp.publicKey()}`);
  return { account: kp.publicKey(), token: String((await post("/auth", { transaction: sign(String(ch.j.transaction)).toXDR() })).j.token) };
};
const buyer = await wallet(), thief = await wallet();
const offers = (await call("GET", "/api/offers")).j.offers as { id: number; provider: string; currency: string; available: number; gated: boolean }[];
const offer = offers.find((o) => o.provider === "demo" && o.currency === "EUR" && o.available > 20)!.id;
check("every offer a buyer sees can be ordered here", offers.every((o) => o.gated), offers.filter((o) => !o.gated));
const reserve = (b: object) => post("/api/reserve", { token: buyer.token, offerId: offer, amount: "2", ...b });

const [head, load, sig] = buyer.token.split("."), b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
const claims = JSON.parse(Buffer.from(load, "base64url").toString());
for (const [name, token] of Object.entries({ "unsigned (alg none)": `${b64({ alg: "none", typ: "JWT" })}.${load}.`, "with another account in it": `${head}.${b64({ ...claims, sub: thief.account })}.${sig}`, "that never expires": `${head}.${b64({ ...claims, exp: 9e9 })}.${sig}` })) {
  const r = await reserve({ token });
  check(`a token ${name}`, r.s === 403, r);
}
for (const amount of ["-1", "0", "NaN", "1e9", "0x10", "2.00000001", "Infinity", "9999999999999999999999", null, [], {}]) {
  const r = await reserve({ amount });
  check(`an order of ${JSON.stringify(amount)}`, refused(r), r);
}
for (const offerId of [-1, 1.5, "abc", 1e30, null, 99_999_999]) {
  const r = await reserve({ offerId });
  check(`offer ${JSON.stringify(offerId)}`, refused(r), r);
}

// the standard endpoints a wallet calls: broken bodies, odd amounts, another account's record
for (const b of ["{oops", "null", "[]"]) for (const path of ["/sep24/transactions/deposit/interactive", "/sep24/transactions/withdraw/interactive", "/sep38/quote", "/sep31/transactions", "/auth"]) {
  const r = await call("POST", path, b, buyer.token);
  check(`${path} refuses ${b}`, refused(r), r);
}
for (const kind of ["deposit", "withdraw"]) for (const amount of ["-5", "0", "1e9", "abc"]) {
  const r = await call("POST", `/sep24/transactions/${kind}/interactive`, JSON.stringify({ asset_code: "USDC", amount }), buyer.token);
  check(`a SEP-24 ${kind} of ${amount}`, refused(r), r);
}
const wipe = await call("DELETE", `/kyc/customer/${buyer.account}`, undefined, thief.token);
check("a stranger deletes the buyer's customer record", refused(wipe), wipe);
for (const qr of ["hello, not a QR", "00020126380014br.gov.bcb.pix0116test@example.com520400005303986540599.005802BR5913FULANO DE TAL6009SAO PAULO62070503***6304EC18"]) {
  const r = await Promise.all([call("POST", "/api/cashout", JSON.stringify({ action: "quote", country: "BR", qr }), buyer.token), call("POST", "/api/gaian", JSON.stringify({ action: "order", country: "BR", qr }), buyer.token),
    call("GET", `/sep6/withdraw?asset_code=USDC&funding_method=QR_BR&dest=${encodeURIComponent(qr)}`, undefined, buyer.token)]);
  check(`paying a QR code that ${qr.startsWith("0002") ? "had its amount edited" : "is not one"}`, r.every(refused), r);
}
const huge = await call("GET", `/api/intent?id=${"9".repeat(50)}`);
check("an order number with fifty digits", refused(huge), huge);

// 3. two reservations at the same moment give one order
const two = await Promise.all([reserve({}), reserve({})]);
const ids = new Set(two.map((r) => r.j.intentId).filter((x) => x !== undefined)), id = Number([...ids][0]);
check(`two reservations at once open one order (#${id})`, ids.size === 1, two);

// 4. someone else's order
const note = "this is not mine";
const muxed = encodeMuxedAccountToAddress(encodeMuxedAccount(thief.account, "7"));
for (const [path, b] of Object.entries({
  "xlm": { step: "prepare" }, "payout": { step: "prepare", to: muxed }, "cctp": { step: "prepare", domain: 6, evm: `0x${"1".repeat(40)}` },
  "dispute": {}, "claim": { action: "claim" }, "evidence": { note }, "tamper": { attack: "forge" },
})) {
  const r = await call("POST", `/api/${path}`, JSON.stringify({ token: thief.token, intentId: id, ...b }), thief.token);
  check(`a stranger calls ${path} on it`, refused(r) && /not your|only the seller|your own/.test(r.t), r);
}
const seen = await call("GET", `/api/intent?id=${id}`);
check("a stranger reads who to pay on it", !seen.j.payee, seen);
for (const min of ["0", "-5", "9".repeat(40)]) {
  const r = await post("/api/xlm", { token: buyer.token, intentId: id, step: "send", min, hook: [], swap: [] });
  check(`an XLM swap with a minimum of ${min.slice(0, 5)} and no signatures`, refused(r), r);
}

// 5. paying: too little, twice at once, and again
for (const share of [0, -1, 2, "x", null]) { const r = await post("/api/prove-demo", { intentId: id, share }); check(`paying a share of ${share}`, refused(r), r); }
const twice = await Promise.all([0, 1].map(() => post("/api/prove-demo", { intentId: id })));
check("one payment proven twice at once counts once", twice.filter((r) => r.j.ok).length === 1, twice);
const again = await post("/api/prove-demo", { intentId: id });
check("and not again later", refused(again), again);
// a seller's report of a reversed transfer keeps a buyer out for 30 days, so only that order's seller may file one
const smear = await call("POST", "/api/med", JSON.stringify({ intentId: id, note }), thief.token);
const filed = (await call("GET", `/api/med?buyer=${buyer.account}`)).j.reports as unknown[];
check("a stranger reports the paid order as reversed", refused(smear) && filed.length === 0, [smear, filed]);
console.log("       answer:", smear.j.error);
const usdc = (await horizon.loadAccount(buyer.account)).balances.find((b) => "asset_code" in b && b.asset_code === "USDC")?.balance;
check(`the buyer holds 2 USDC less the fee (${usdc})`, Number(usdc) > 1.9 && Number(usdc) < 2, usdc);

console.log(bad ? `${bad} attacks worked` : "every attack was refused");
process.exit(bad ? 1 : 0);
