// Clicks through /buy as a visitor does, in a real browser: a test wallet, a plain order on a phone-sized
// screen, and a PIX QR code paid from a bank transfer on a desktop one. Fails on any page error.
//   npm i --no-save playwright && npx playwright install chromium && node scripts/ui-buy.mjs <site>
// CHROME=<path to a Chromium> skips the download.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.argv[2] ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });

async function buy(name, viewport, toQr) {
  const page = await (await browser.newContext({ viewport, locale: "en-US" })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (text) => page.getByRole("button", { name: text });
  try {
    await page.goto(`${base}/buy`);
    await button(/^Test wallet$/).click();
    await page.getByText("Test wallet ready").waitFor({ timeout: 60_000 });
    if (toQr) {
      await button(/^Pay a QR code/).click();
      await button("Price this QR").click();
      await page.getByText(/25 BRL to .* takes [\d.]+ USDC/).waitFor({ timeout: 60_000 });
    } else await page.getByLabel("USDC to buy").fill("2");
    await button(/^Reserve [\d.]+ USDC/).click();
    await page.getByRole("heading", { name: "Pay the seller" }).waitFor({ timeout: 90_000 });
    if (toQr) await page.getByText(/the USDC pays your QR: 25 BRL/).waitFor({ timeout: 90_000 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 1, `the page scrolls sideways by ${wide}px`);
    await button(/and prove it$/).click();
    await page.getByRole("link", { name: "See the settlement on Stellar Expert" }).waitFor({ timeout: 90_000 });
    if (toQr) await page.getByText("The QR is paid: 25 BRL.").waitFor({ timeout: 120_000 });
    assert.deepEqual(errors, []);
    console.log(`${name}: ${(await page.locator(".done-amt").textContent()).trim()}${toQr ? ", QR paid" : ""}, ${await page.getByRole("link", { name: "See the settlement on Stellar Expert" }).getAttribute("href")}`);
  } catch (e) {
    await page.screenshot({ path: `ui-${toQr ? "qr" : "phone"}.png`, fullPage: true });
    console.error(`${name}: ${e.message}\non the page: ${await page.locator(".err").allTextContents()}`);
    process.exitCode = 1;
  }
}
await Promise.all([buy("phone, plain order", { width: 390, height: 844 }, false), buy("desktop, bank to QR", { width: 1280, height: 900 }, true)]);
await browser.close();
