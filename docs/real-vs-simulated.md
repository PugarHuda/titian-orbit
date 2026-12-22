# What is real and what is simulated

- **Simulated: the bank, on the demo rail.** On testnet, the "Titian Demo Bank" rail is signed by a test attestor
  key that the app server holds. That key signs claims in exactly the format Reclaim attestors use (via the Reclaim
  js-sdk's own `createSignDataForClaim`), so the contract runs the same verification path. The contract trusts this
  key **only** for the `demo` rail, so it can never sign for a real payment rail. The flip side, stated plainly: on the
  demo rail anyone can produce a "proof" (`/api/prove-demo` signs one for any open demo order, which is what makes
  judge mode one click), so any USDC listed on that rail, including testnet withdrawals the anchor lists for test
  wallets, can be taken by any tester. That is acceptable only because the rail is testnet-only and its fiat is
  imaginary. Demo fills raise a buyer's limit on the demo rail only (contract v1.6). The same key also signs
  the demo bank's "this payment was reversed" record, and only for the order's own seller.
- **Real: the PayPal (sandbox) rail.** The payments are real PayPal transactions in PayPal's sandbox, which uses test
  money and no KYC. The attestor is Reclaim's public one (`0x2448…9072`), and the contract verifies its signature and
  every field of the claim.
  - The provider recipe is in [`web/scripts/paypal.ts`](../web/scripts/paypal.ts), and its hash is pinned with
    `set_provider`. The recipe reads the payment page `sandbox.paypal.com` shows the payer.
  - The claim states the transaction id, the payee's email, the amount, the currency and the time. The recipe also
    requires `"status":"COMPLETED"` and `"moneyFlowDirection":"DEBIT"`, so a payment the buyer *received* does not
    count.
  - `node web/scripts/paypal.ts prove <order> <transaction id>` reads the buyer's session cookies from their own Chrome
    over the DevTools protocol, never printing or storing them. It runs the claim through the attestor with the order
    id as `contextMessage`, then hands the proof to the public relay, which calls `fulfill`. It needs no Titian
    secret and runs from a fresh clone (Node 23.6+, Chrome with remote debugging on, on Windows, macOS or Linux):
    `cd web && npm ci && npm i --no-save @reclaimprotocol/agent@0.2.17 && node scripts/paypal.ts prove <order> <id>`.
    The buy page shows the same command for the open order.
  - The [browser extension](../extension) does the same in one click: order #130 settled 37 s after it, with a logged-in
    sandbox account, in [`d96d8d0b…`](https://stellar.expert/explorer/testnet/tx/d96d8d0bf6bda08f1a1ceb0f507ad667d9af47e5fa9dc42921b406e6f2cb214f). Reclaim's hosted flow cannot be used: it sets its own
    context for builder providers.
  - Real PayPal works the same way with `www.paypal.com` in the recipe. Chargebacks are the seller's risk there, as
    on every P2P market.
- **Wise and Revolut are wired but not enabled.** `/api/reclaim/start` opens a Reclaim Builder
  verification session, with the intent id as `contextMessage`. Builder posts the signed result to
  `/api/reclaim/callback`, which reads the intent from each proof and submits the proof to `fulfill`. The deployment
  has a Builder org key and a registered callback. Two things are still missing:
  - A provider for each rail. Reclaim's public Revolut and Wise providers prove a balance or an amount, but not the
    recipient, payment time and payment id the contract checks. A rail needs its own provider recorded from a real
    account.
  - On-chain registration of the rail with `set_provider`, giving Reclaim's attestor addresses (from Builder's JWKS)
    and that provider's `providerHash`.
- **"zkTLS" means an attestor's signature here, not an on-chain SNARK.** The TLS session is proven to the Reclaim
  attestor network. On-chain, the contract verifies that attestor's ECDSA signature and the claim contents.
- **The juror pool on testnet is five keys held by the team** (seeded so disputes can be demoed). Anyone can join it
  with a stake, and the draw is random, but with only five members a determined attacker could join with several
  accounts. Production needs a bigger pool and stake weighting. Their power is bounded by the contract: k of them can only decide
  between the buyer and the seller of a frozen order.
- **Reserving is free, so liquidity can be griefed.** Anyone can open an account and lock a seller's USDC for an hour.
  The contract strikes a buyer for each order left to expire (three in a day: 24 hours off) and caps new accounts at
  the base limit; the anchor adds two orders an hour for an account with no completed purchase, eight per IP, and one
  open order per account (SEP-6 deposits go through the same checks). The contract also has
  a refundable buyer deposit (`set_buyer_deposit`, live since v1.4), like Bisq's and Peach's, forfeited to the seller when an
  order expires unpaid. A seller turns it on under `/sell`; the demo offers do not ask for one.
- **SEP-24 withdraw asks the wallet to sign an offer, not to send a payment.** The user signs their own cash-out offer
  rather than sending USDC to the anchor, so the anchor never takes custody. A wallet that can sign in the page
  (Varial, xBull, Lobstr…) does it there; any other gets a SEP-7 `web+stellar:tx` link with the simulated
  transaction, which it signs and submits as is (tested: tx `e2e919dd…`). The link is too big for a QR code. A wallet
  that only knows the classic flow picks "My wallet only sends USDC to the anchor": `/transaction` then gives
  `withdraw_anchor_account` and a hash memo, and the payment goes through the SEP-31 payout path (listed as a
  one-buyer cash-out offer, refunded to the wallet after two days unpaid). That option is the one place the anchor
  holds USDC, for the seconds between the payment and the listing, and the page says so. End to end:
  `node web/scripts/sep24-classic-withdraw.ts https://titian-orbit.vercel.app`.
- **Open risks.** Anyone can reserve liquidity and never pay. That is bounded by the 1-hour expiry, one open order per
  (caller, recipient), SEP-10 sign-in on the web, and buyer limits that start at 100 USDC. A seller can also ask
  for a deposit. Seller KYC and AML are out of scope for this prototype.
- **Not built, and why:**
  - Yield on idle seller USDC (Blend): lent-out USDC can be stuck when the pool is fully used, and the escrow must
    always pay a buyer who proves payment. The invariant test above would fail by design.
  - An IDR rail: Reflector's testnet forex feed has no IDR, so the price band cannot be checked.
  - A second attestation network next to Reclaim: the k-of-n threshold is in the contract, but it needs an account
    with a second network.
  - A full reverse auction: sellers compete by repricing (`set_price`), and buyers see the cheapest offer first.
  - A Telegram bot: the Atom feed covers notifications without a bot token.
  - Encrypted buyer–seller chat: browser wallets do not expose a key for encryption, and a chat needs storage, which
    this anchor avoids. On-chain evidence notes cover disputes.
  - Splitting one order across several sellers: each part would be a separate bank transfer and a separate proof,
    which is worse for the buyer than picking the one cheapest seller that can fill it.
  - SEP-31 callbacks: they need a process that runs on its own. Sending anchors poll `GET /sep31/transactions/:id`, which
    is what moves a payout forward.
  - Web push for sellers: needs stored subscriptions. Instead, every new order is pushed to the seller's
    [ntfy](https://ntfy.sh) topic, so the free ntfy phone app
    rings with no account and no stored state. Sellers also get browser notifications while `/sell` is open, and an
    Atom feed. The topic is a MAC of the seller's account under the anchor's key, so it cannot be guessed from the
    public address; `/sell` shows it only after a SEP-10 sign-in as that account (`/api/ntfy`).
- **Languages.** English by default. Navigation, the landing page and the buy flow switch to Bahasa Indonesia,
  Portuguese (Brazil), Spanish or Turkish.
