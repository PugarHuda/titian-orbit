// Clicks through /buy as a visitor does, in a real browser: a test wallet, a plain order on a phone-sized
// screen, and a PIX QR code paid from a bank transfer on a desktop one. Fails on any page error.
//   npm i --no-save playwright && npx playwright install chromium && node scripts/ui-buy.mjs <site>
// CHROME=<path to a Chromium> skips the download.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });

async function buy(name, viewport, toQr, start = "/buy", xlm = false) {
  const page = await (await browser.newContext({ viewport, locale: "en-US" })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (text) => page.getByRole("button", { name: text });
  try {
    await page.goto(base + start);
    if (start !== "/buy") {
      // "pay my QR": the link made on /request opens /buy with the code already filled in
      await page.getByRole("button", { name: "Make the link" }).click();
      await page.goto(await page.locator("#ask-link").getAttribute("href"));
      await page.getByText("Someone asks you to pay").waitFor({ timeout: 30_000 });
    }
    await button(/^Test wallet$/).click();
    await page.getByText("Test wallet ready").waitFor({ timeout: 60_000 });
    if (toQr) {
      if (start === "/buy") await button(/^Pay a QR code/).click();
      await button("Price this QR").click();
      await page.getByText(/25 BRL to .* takes [\d.]+ USDC/).waitFor({ timeout: 60_000 });
    } else await page.getByLabel("USDC to buy").fill(xlm ? "3" : "2");
    await button(/^Reserve [\d.]+ USDC/).click();
    await page.getByRole("heading", { name: "Pay the seller" }).waitFor({ timeout: 90_000 });
    if (toQr) await page.getByText(/the USDC pays your QR: 25 BRL/).waitFor({ timeout: 90_000 });
    if (xlm) {
      await page.getByText("Take 1 USDC of it as XLM").click();
      await button("Add XLM to this order").click();
      await page.getByText("1 USDC of this order will arrive as XLM").waitFor({ timeout: 90_000 });
    }
    // a reload in the middle keeps the order (and its XLM or QR route), and so does coming back from another page
    await page.reload();
    await page.getByRole("heading", { name: "Pay the seller" }).waitFor({ timeout: 30_000 });
    if (toQr) await page.getByText(/the USDC pays your QR: 25 BRL/).waitFor({ timeout: 10_000 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 1, `the page scrolls sideways by ${wide}px`);
    await button(/and prove it$/).click();
    await page.getByRole("link", { name: "See the settlement on Stellar Expert" }).waitFor({ timeout: 90_000 });
    if (toQr) await page.getByText("The QR is paid: 25 BRL.").waitFor({ timeout: 120_000 });
    if (xlm) await page.getByText(/1 USDC of it arrived as [\d.]+ XLM/).waitFor({ timeout: 30_000 });
    assert.deepEqual(errors, []);
    console.log(`${name}: ${(await page.locator(".done-amt").textContent()).trim()}${toQr ? ", QR paid" : ""}, ${await page.getByRole("link", { name: "See the settlement on Stellar Expert" }).getAttribute("href")}`);
  } catch (e) {
    await page.screenshot({ path: `ui-${xlm ? "xlm" : toQr ? "qr" : "phone"}.png`, fullPage: true });
    console.error(`${name}: ${e.message}\non the page: ${await page.locator(".err").allTextContents()}`);
    process.exitCode = 1;
  }
}

/** /bounty: a forged PayPal claim, right in every field but its signature, must come back refused. */
async function bounty() {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" })).newPage();
  try {
    await page.goto(`${base}/bounty`);
    await page.getByText(/USDC in the pot, 0 USDC won/).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: /^Lock \d+ USDC for me$/ }).click();
    await page.getByRole("button", { name: "Send it to the contract" }).click({ timeout: 120_000 });
    await page.getByText("proof not signed by a trusted attestor").waitFor({ timeout: 60_000 });
    console.log("bounty: the forged claim was refused by the contract, the prize is still there");
  } catch (e) {
    await page.screenshot({ path: "ui-bounty.png", fullPage: true });
    console.error(`bounty: ${e.message}\non the page: ${await page.locator(".err").allTextContents()}`);
    process.exitCode = 1;
  }
}
/** The example shop, served from another site: titian-sdk has to work across origins. */
async function shop() {
  const page = await (await browser.newContext()).newPage();
  try {
    const html = await (await fetch(`${base}/shop.html`)).text();
    await page.route("https://shop.example/", (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto("https://shop.example/");
    await page.getByRole("button", { name: "Pay by bank" }).click();
    await page.getByText(/wallet now holds [\d.]+ USDC/).waitFor({ timeout: 90_000 });
    console.log("shop: a page on another site took a bank transfer and got USDC");
  } catch (e) {
    console.error(`shop: ${e.message}\non the page: ${await page.locator("#log").allTextContents()}`);
    process.exitCode = 1;
  }
}
/** A visitor gets their browser's language, and a language they picked themselves stays picked. */
async function language() {
  const page = await (await browser.newContext({ locale: "id-ID" })).newPage();
  try {
    await page.goto(`${base}/buy`);
    await page.getByRole("button", { name: /^Wallet uji$/ }).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "EN", exact: true }).click();
    await page.reload();
    await page.getByRole("button", { name: /^Test wallet$/ }).waitFor({ timeout: 30_000 });
    console.log("language: Indonesian from the browser, English once picked");
  } catch (e) {
    console.error(`language: ${e.message}`);
    process.exitCode = 1;
  }
}
/** /verify: the verifier contract reads a real PayPal proof, and refuses it with one digit changed. */
async function verify() {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US" })).newPage();
  try {
    await page.goto(`${base}/verify`);
    await page.getByRole("button", { name: "Try the real PayPal proof" }).click();
    await page.getByText(/^Paid 2\.00 USD on 2026-12-22, for order 38/).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Now change the amount" }).click({ timeout: 60_000 });
    await page.getByText("Refused.", { exact: true }).waitFor({ timeout: 60_000 });
    console.log("verify: the verifier contract read a real proof and refused it edited");
  } catch (e) {
    await page.screenshot({ path: "ui-verify.png", fullPage: true });
    console.error(`verify: ${e.message}`);
    process.exitCode = 1;
  }
}

// ONLY=<name> runs that one alone: a small computer cannot hold them all at once
const all = {
  language, verify, shop, bounty,
  xlm: () => buy("phone, 1 USDC as XLM", { width: 390, height: 844 }, false, "/buy", true),
  phone: () => buy("phone, plain order", { width: 390, height: 844 }, false),
  qr: () => buy("desktop, bank to QR", { width: 1280, height: 900 }, true, "/request"),
};
await Promise.all((process.env.ONLY ? [all[process.env.ONLY]] : Object.values(all)).map((f) => f()));
await browser.close();
