# One-click PayPal proof

A Chrome extension that proves a PayPal (sandbox) payment to a Titian order. It does what
`web/scripts/paypal.ts prove` does, without Node, remote debugging or a transaction id to copy.

1. It reads the order (amount, currency, opening time) from Titian.
2. It looks through your recent PayPal activity for the one completed payment that fits (`find.js`, tested).
3. It proves that payment with Reclaim's public attestor, in the browser, and sends the proof to Titian's public
   relay. The contract checks everything again.

**What it can reach.** PayPal's sandbox and Titian, nothing else. Your session cookie goes to the prover frame, which
is sandboxed: it cannot read any site or the extension, and its only network access is Reclaim's attestor, which
sees the cookie as encrypted, redacted bytes.

**Tested.** The finder has unit tests, and the proof itself was made in a separate Chromium against a public page: 13
seconds, signed by the public attestor. The whole path with a logged-in PayPal sandbox account has not been run yet.

Install: unzip [titian-paypal-extension.zip](../web/public/titian-paypal-extension.zip), then `chrome://extensions` →
Developer mode → Load unpacked. Build it yourself: `npm ci --ignore-scripts && npm run build`.
