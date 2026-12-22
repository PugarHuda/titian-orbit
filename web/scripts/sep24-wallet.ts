// Acts as a Stellar wallet against a running Titian anchor: SEP-1 -> SEP-10 -> SEP-24 deposit,
// then drives the interactive page's API (reserve, demo proof) and polls the SEP-24 status.
// usage: node scripts/sep24-wallet.ts http://localhost:3100
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const base = process.argv[2] ?? "http://localhost:3100";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const toml = await (await fetch(`${base}/.well-known/stellar.toml`)).text();
const get = (k: string) => toml.match(new RegExp(`${k} = "([^"]+)"`))![1];
const AUTH = get("WEB_AUTH_ENDPOINT"), T24 = get("TRANSFER_SERVER_SEP0024");

const kp = Keypair.random();
await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
const a = await horizon.loadAccount(kp.publicKey());
const tl = new TransactionBuilder(a, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5") })).setTimeout(60).build();
tl.sign(kp);
await horizon.submitTransaction(tl);

const ch = await (await fetch(`${AUTH}?account=${kp.publicKey()}`)).json();
const tx = TransactionBuilder.fromXDR(ch.transaction, Networks.TESTNET);
tx.sign(kp);
const { token: jwt } = await (await fetch(AUTH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: tx.toXDR() }) })).json();
console.log("SEP-10 ok:", !!jwt);
const info = await (await fetch(`${T24}/info`)).json();
console.log("SEP-24 info deposit:", JSON.stringify(info.deposit));
const fd = new FormData();
fd.set("asset_code", "USDC"); fd.set("account", kp.publicKey()); fd.set("amount", "12");
const inter = await (await fetch(`${T24}/transactions/deposit/interactive`, { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: fd })).json();
console.log("interactive:", inter.type, inter.id);
const status = async () => (await (await fetch(`${T24}/transaction?id=${inter.id}`, { headers: { authorization: `Bearer ${jwt}` } })).json()).transaction;
console.log("status:", (await status()).status);

const token = new URL(inter.url).searchParams.get("token");
const offers: { id: number; provider: string; available: number; min: number; max: number }[] = (await (await fetch(`${base}/api/offers`)).json()).offers;
const offer = offers.find((o) => o.provider === "demo" && o.available >= 12 && o.min <= 12 && (!o.max || o.max >= 12));
if (!offer) throw new Error("no demo seller can fill 12 USDC");
const res = await (await fetch(`${base}/api/reserve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, offerId: offer.id, amount: "12" }) })).json();
if (res.error) throw new Error(`reserve: ${res.error}`);
console.log(`reserved intent ${res.intentId}: pay ${res.fiatDue} ${res.currency}`);
console.log("status:", (await status()).status);
const pr = await (await fetch(`${base}/api/prove-demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intentId: res.intentId }) })).json();
console.log("proof settled:", pr.ok, pr.hash ?? pr.error);
const final = await status();
console.log("status:", JSON.stringify(final));
if (final.status !== "completed") process.exitCode = 1;
const bal = (await horizon.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC");
console.log("wallet USDC:", bal?.balance);
