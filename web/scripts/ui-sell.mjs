// The sell page, clicked through as a new seller: connect, get test USDC, list PayPal dollars for first-time buyers, open a
// two-transfer escrow for one buyer, see the offer marked on /buy, back another seller on /back, close the offer again. The wallet is a stand-in that answers the extension's own messages
// (@stellar/freighter-api), so nobody has to click. usage: node scripts/ui-sell.mjs <site>   (needs playwright)
import assert from "node:assert/strict";
import { Keypair, TransactionBuilder, Networks, hash } from "@stellar/stellar-sdk";
import { chromium } from "playwright";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const kp = Keypair.random(), me = { publicKey: kp.publicKey(), signerAddress: kp.publicKey() };
assert.ok((await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`)).ok, "friendbot");
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const ctx = await browser.newContext({ locale: "en-US" });
await ctx.exposeFunction("standInWallet", (m) => {
  if (m.type === "SUBMIT_AUTH_ENTRY") return { ...me, signedAuthEntry: Buffer.from(kp.sign(hash(Buffer.from(m.entryXdr, "base64")))).toString("base64") };
  if (m.type === "SUBMIT_TRANSACTION") { const tx = TransactionBuilder.fromXDR(m.transactionXdr, Networks.TESTNET); tx.sign(kp); return { ...me, signedTransaction: tx.toXDR() }; }
  return { ...me, isConnected: true, isAllowed: true, network: "TESTNET", networkPassphrase: Networks.TESTNET };
});
await ctx.addInitScript(() => addEventListener("message", async (e) => {
  if (e.data?.source === "FREIGHTER_EXTERNAL_MSG_REQUEST") postMessage({ ...(await window.standInWallet(e.data)), source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: e.data.messageId }, location.origin);
}));
const page = await ctx.newPage();
try {
  await page.goto(`${base}/sell`);
  await page.getByRole("button", { name: "Connect a wallet" }).click();
  await page.getByText("Varial", { exact: true }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Get 200 testnet USDC" }).click({ timeout: 30_000 });
  await page.getByText(/holds 200 USDC/).waitFor({ timeout: 60_000 });
  await page.getByLabel("How you get paid").selectOption("paypal");
  assert.equal(await page.getByLabel("Currency you want to receive").inputValue(), "USD", "PayPal proofs are in dollars");
  await page.locator("#amt").fill("30");
  await page.getByLabel("Your account on that rail").fill("seller-check@titian.invalid");
  await page.getByLabel(/Welcome first-time buyers/).check();
  await page.getByText(/Oracle rate 1\.0000/).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Lock 30 USDC and list it" }).click();
  await page.getByText(/Offer #\d+ is live/).waitFor({ timeout: 90_000 });
  const { offers } = await (await fetch(`${base}/api/offers`)).json();
  const mine = offers.find((o) => o.seller === kp.publicKey());
  assert.deepEqual([mine?.provider, mine?.currency, mine?.min, mine?.max, mine?.available], ["paypal", "USD", 1, 20, 30]);
  // the seller stands in for their own manager: the contract only looks at the address
  await page.getByText("Price managers", { exact: true }).click();
  await page.getByLabel("Manager's address").fill(kp.publicKey());
  await page.getByLabel(/^Your floor/).fill("0.2");
  await page.getByRole("button", { name: "Let them price it" }).click();
  await page.getByText(/They can now price offer #\d+/).waitFor({ timeout: 60_000 });
  await page.getByLabel("Offer number").fill(String(mine.id));
  await page.getByLabel(/^Price, %/).fill("0.1");
  await page.getByRole("button", { name: "Set the price" }).click();
  await page.getByText(/under the seller's floor/).waitFor({ timeout: 60_000 });
  await page.getByLabel(/^Price, %/).fill("0.5");
  await page.getByRole("button", { name: "Set the price" }).click();
  await page.getByText(/now sells at the oracle rate \+0\.5%/).waitFor({ timeout: 60_000 });
  console.log("sell: a price manager moved the price, and could not go under the floor");
  await page.getByLabel(/^Start, %/).fill("1.5");
  await page.getByLabel(/^End, %/).fill("0.1");
  await page.getByLabel("Over how many hours").fill("0.5");
  await page.getByRole("button", { name: "Let the price fall" }).click();
  await page.getByText(/now starts at \+1\.5% and falls to \+0\.1%/).waitFor({ timeout: 120_000 });
  const listed = async () => (await (await fetch(`${base}/api/offers?seller=${kp.publicKey()}`)).json()).offers.find((o) => o.id === mine.id).premiumBps;
  const opening = await listed();
  assert.ok(opening <= 150 && opening > 10, `premium ${opening}`);
  // looking at the offers is what moves the price: at most once a minute, so this waits for two looks
  let now = opening;
  for (let n = 0; n < 18 && now >= opening; n++) { await new Promise((r) => setTimeout(r, 5000)); now = await listed(); }
  assert.ok(now < opening, "the price did not fall");
  console.log(`sell: the price falls by itself, ${opening / 100}% then ${now / 100}% over the oracle rate`);
  // a large order in two bank transfers: five wallet signatures, then the page its buyer gets
  await page.getByText("Large order for one buyer: Trustless Work escrow").click();
  await page.getByLabel("Buyer's Stellar account").fill(offers.find((o) => o.seller !== kp.publicKey()).seller);
  await page.locator("#se-u").fill("2.01");
  await page.getByLabel(/^Your payee, as listed/).fill("seller-check@titian.invalid");
  await page.getByLabel(/^Two bank transfers/).check();
  await page.getByRole("button", { name: "Open the escrow" }).click();
  await page.getByText(/^Escrow funded/).waitFor({ timeout: 180_000 });
  const order = await ctx.newPage();
  await order.goto(await page.locator('a[href*="/escrow/C"]').getAttribute("href"));
  for (const [n, usdc] of [[1, "1.01"], [2, "1"]]) {
    await order.getByRole("button", { name: `Transfer ${n} of 2` }).click({ timeout: 60_000 });
    await order.getByText(`2.01 USDC, ${usdc} of it for this transfer`).waitFor({ timeout: 60_000 });
    assert.equal(await order.locator(".checks li.no").count(), 0, `transfer ${n} is safe to pay`);
    assert.equal(await order.locator(".checks li.yes").count(), 6);
  }
  console.log("sell: 2.01 USDC locked for one buyer, released in two bank transfers");
  const buy = await ctx.newPage();
  await buy.goto(`${base}/buy`);
  await buy.getByRole("button", { name: "Pay in USD" }).click({ timeout: 30_000 });
  await buy.getByRole("button", { name: /Compare all/ }).click();
  await buy.getByText("good first order").first().waitFor({ timeout: 10_000 });
  const back = await ctx.newPage(), friend = Keypair.random().publicKey();
  await back.goto(`${base}/back?seller=${friend}`);
  await back.getByText("0 USDC behind this seller").waitFor({ timeout: 30_000 });
  await back.getByRole("button", { name: "Connect a wallet" }).click();
  await back.getByText("Varial", { exact: true }).click({ timeout: 30_000 });
  await back.getByRole("button", { name: "Back this seller" }).click();
  await back.getByText(/^10 USDC behind this seller/).waitFor({ timeout: 90_000 });
  console.log("back: 10 USDC staked behind another seller");
  console.log(`sell: offer #${mine.id} listed for PayPal dollars, orders of 1 to 20 USDC, marked on /buy`);
} catch (e) {
  await page.screenshot({ path: "ui-sell.png", fullPage: true });
  console.error(`sell: ${e.message}\non the page: ${await page.locator(".err, .okmsg").allTextContents()}`);
  process.exitCode = 1;
}
// take it down, whatever happened above: nobody can be paid at that address
await page.reload();
await page.getByRole("button", { name: "Connect a wallet" }).click();
await page.getByText("Varial", { exact: true }).click({ timeout: 30_000 });
const close = page.getByRole("button", { name: /close|withdraw/i }).first();
if (await close.waitFor({ timeout: 20_000 }).then(() => true, () => false)) {
  await close.click();
  await page.getByText(/Closed offer #\d+/).waitFor({ timeout: 60_000 });
  console.log("sell: offer closed, USDC and bond back");
}
await browser.close();
