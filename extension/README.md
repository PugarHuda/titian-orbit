# One-click PayPal proof

A Chrome extension that proves a PayPal (sandbox) payment to a Titian order. It does what
`web/scripts/paypal.ts prove` does, without Node, remote debugging or a transaction id to copy.

1. It reads the order (amount, currency, opening time) from Titian.
2. It looks through your recent PayPal activity for the one completed payment that fits (`find.js`, tested).
3. It proves that payment with Reclaim's public attestor, in the browser, and sends the proof to Titian's public
   relay. The contract checks everything again.

**What it can reach.** PayPal's sandbox and Titian. It also reads the cookies PayPal sets for all of `paypal.com`, because
the sandbox keeps its login there, and sends the prover only those your browser would send to the sandbox. Your session cookie goes to the prover frame, which
is sandboxed: it cannot read any site or the extension, and its only network access is Reclaim's attestor, which
sees the cookie as encrypted, redacted bytes.

**Tested.** The finder has unit tests. The whole path ran on 2026-12-22 with a logged-in sandbox account: order #130
settled 37 seconds after the click, in [`d96d8d0b…`](https://stellar.expert/explorer/testnet/tx/d96d8d0bf6bda08f1a1ceb0f507ad667d9af47e5fa9dc42921b406e6f2cb214f).
That first real run also found a bug: the extension could not read the login cookies until 1.0.1.

Install: unzip [titian-paypal-extension.zip](../web/public/titian-paypal-extension.zip), then `chrome://extensions` →
Developer mode → Load unpacked. Build it yourself: `npm ci --ignore-scripts && npm run build`.
