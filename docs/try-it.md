# Try it

## Three minutes, for judges

**One minute instead:** https://titian-orbit.vercel.app/judge → **Run the whole tour**. It plays a new user on testnet:
a test wallet reserves a seller's USDC, tries the five attacks below (the contract refuses each and names the
check), settles with a proof, opens a dispute on a second order, cashes out through SEP-6, and spends USDC on a
Brazilian PIX QR code through Gaian, twice: once straight from the wallet, once through the anchor's Fystack MPC
treasury (deposit, Gaian payout, policy-governed refill), linking every transaction. It first asks the anchor to top
up the EUR float from a demo seller when it runs low, and at the end the test wallet pays its leftover USDC back to the
seller, so judges running it at the same time do not drain the book. A recording of one run (86 s, no narration): https://youtu.be/nLsOD7AY-Z4 (also [`docs/judge-mode.mp4`](judge-mode.mp4)). The steps
below do the same by hand.

1. https://titian-orbit.vercel.app/buy → **Test wallet** → **Reserve 10 USDC**.
2. Open **Try to cheat the contract first** and press each attack: the contract names the check that failed.
3. **Send … and prove it**: the USDC arrives, and the page links the settlement transaction and the signed record.
   Or start with **Pay a QR code**: the same bank transfer pays a PIX or QRIS code (Gaian's sandbox).
4. Back on the card, **Large order? Lock it in a Trustless Work escrow**: open one, then **prove it and release**.
5. `/stats` checks live that the contract holds every USDC it owes; `/disputes` shows the jury and its appeals.
   `/verify` re-checks any Reclaim claim in your browser (hash, signature, and the rail the contract has on record):
   press **Try the real PayPal proof**.
6. `cargo test` in `contracts/ramp` (62 tests) verifies three real Reclaim proofs. Two of them were made on 2026-12-20
   against Reclaim's public attestor, and one of those is a PayPal payment.
7. **A real rail, end to end** (on contract v1.5, 2026-12-22): offer #3 sells USDC for PayPal (sandbox) dollars. Order #38
   was paid with a 2.00 USD sandbox payment (`5KA25294KP0000708`). Reclaim's public attestor proved it, the proof
   went through the site's public relay (`/api/reclaim/callback`, which holds no say over the result), and the
   contract checked it and released the USDC 59 seconds after the payment, in tx
   [`c3de54a8…`](https://stellar.expert/explorer/testnet/tx/c3de54a8264c810ff8a8fe9e6fed90d24128f3ab63e55c82d542e373cedbaa4b).
   A signed claim for that payment is in [`docs/paypal-proof-38.json`](paypal-proof-38.json); `/verify` checks it
   in the browser. (Earlier PayPal orders on older deployments: #7 on v1.3.1 in
   [`d9bcbe70…`](https://stellar.expert/explorer/testnet/tx/d9bcbe708d936bbb2d9f30a881b36ddebbb72a3cf4d058a054881d174937014a), and #0 in
   [`97f4e674…`](https://stellar.expert/explorer/testnet/tx/97f4e674899856cb5083e8c747f4347c6b4b8a538dc5e5d10837c69f1935343d).)
8. **Cash out, the way a wallet does it:** https://titian-orbit.vercel.app/withdraw → **Try it with a test wallet**. The page
   plays the wallet (Friendbot, 20 USDC from the DEX, SEP-10, SEP-24 withdraw), then you list the USDC as a cash-out
   offer to any account. The status line is what a wallet's `/transaction` poll returns; the next buyer in that
   currency is matched to your offer.

## Every feature, by hand

1. **In the browser:** open https://titian-orbit.vercel.app, choose **Test wallet** (a sponsored account with 0 XLM)
   or connect any Stellar wallet, reserve some USDC, then press **Send … and prove it**. The web app signs in with SEP-10 too, so an
   order can only be opened by the account that will receive the USDC. The page shows the settlement transaction and the signed transfer record.
2. **From a real Stellar wallet:** at https://demo-wallet.stellar.org, generate a keypair, choose **Add asset** with
   `USDC` and home domain `titian-orbit.vercel.app`, add the trustline, then pick **SEP-24 Deposit**.
3. **As a seller, or to cash out:** open `/sell` and connect a wallet on testnet. **Get 200 testnet USDC** swaps XLM on
   the DEX. Then list an offer, or choose **Cash out to my bank** to offer USDC at the oracle rate. If your price is
   more than 3% from the oracle rate, the contract refuses the offer. Orders on your offers appear with **release**
   and **dispute** buttons.
4. **Send money home:** pick **Send to someone's bank**, enter a Pix key such as `pix:familia@banco.br`, pay in EUR
   and prove it. Switch to **Pay in BRL** and the new cash-out offer appears; buying from it shows the family's Pix
   key and a Pix QR code.
5. **Disputes:** on the buy screen, **I paid but the proof fails** freezes the order and lets you add notes for the
   panel. It shows up at `/disputes` with the three jurors drawn for it, who vote there with their wallet, or from a
   terminal: `node web/scripts/vote.ts <order> buyer`. Anyone can stake to join the pool on the same page.
6. **Large orders (Trustless Work):** signed in on the buy card, open **Large order? Lock it in a Trustless Work
   escrow** for the demo seller, or, as a seller on `/sell`, use **Large order for one buyer** to have your own wallet
   deploy, fund and register an escrow, and send the buyer its `/escrow/<id>` page.
7. **From a script:** `node web/scripts/sep24-wallet.ts https://titian-orbit.vercel.app` plays the wallet side of the
   protocol (SEP-1 → SEP-10 → SEP-24 → reserve → prove → poll status). `node web/scripts/smoke.ts` runs, on testnet, a
   purchase by a sponsored 0-XLM buyer, a remittance that becomes a BRL cash-out offer, and a dispute with a note,
   two panel votes and a slashed bond.

## How to run

Nothing to install to try it: everything runs on https://titian-orbit.vercel.app against Stellar testnet, and
https://titian-orbit.vercel.app/judge plays the whole product in one button.

Locally, against the live testnet contract (Node 22.18+ or 24, Rust + the `stellar` CLI only for the contract):

```bash
cd web && npm ci && npm run judge         # the whole claim set against the live anchor, no keys (12 checks)
cd .. && cargo test                         # contract tests (contracts/ramp)
cd web && npm ci && npm test                 # unit tests: sessions, sealing, signing schemes, webhook check
node scripts/env-local.mjs                   # writes web/.env.local with fresh testnet keys (see .env.example)
npm run dev                                  # http://localhost:3000
node scripts/cashout-wallet.ts https://titian-orbit.vercel.app   # any journey script, against live or http://localhost:3000
```

A fresh local key can sign in, quote and read everything, but the live offers are gated by the live anchor's key,
so reserving them needs your own instance: `bash scripts/deploy-testnet.sh` (stellar CLI identities
`titian-admin`, `titian-anchor`, `titian-seller-eur`, `titian-seller-brl`, and a `.secrets.env`; see the script)
deploys, seeds and prints the contract id to put in `NEXT_PUBLIC_CONTRACT_ID`. Every variable is listed, without
values, in [`web/.env.example`](../web/.env.example); Gaian and Fystack are optional (their pages say so when unset).

Journey scripts in `web/scripts/` (all public HTTP, no Titian keys): `sep24-wallet.ts`, `sep31-sender.ts`,
`sep24-classic-withdraw.ts`, `sep6-wallet.ts`, `cashout-wallet.ts` (Fystack + Gaian, then SEP-6 to a QR paid in XLM),
`vault-wallet.ts` (a seller's MPC vault).
