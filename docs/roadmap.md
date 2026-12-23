# Roadmap

## Left out on purpose, and why

- **Findings from the last QA pass we did not close before the deadline** (all testnet, none moves real money):
  reserving is free unless the seller asks for a deposit, so many fresh accounts could lock the order book for an hour
  (rate limits per IP and per new account slow it); wallet links carry the session token
  in the URL as SEP-24 does (Referrer-Policy keeps it out of Referer headers); Fystack webhooks were de-duplicated only by
  idempotency key; they are now also refused when their own timestamp is over an hour old and de-duplicated by digest
  for 30 days ([`webhook.test.ts`](../web/test/webhook.test.ts)). Fixed the same evening: cash-out history needs the account's session, a
  stranger's dust payment cannot block memo settlement, late SEP-31 payments are still found, partner-built
  transactions (Gaian, Trustless Work) are checked before the anchor key signs them.

- **Buyer deposits on the demo offers.** Any seller can ask for one on `/sell` since v1.6. The team's demo offers do not,
  because a first-time visitor holds no USDC to put up.
- **Trustless Work tranches for a seller's own wallet.** On `/buy` the demo seller opens an escrow in two tranches; on
  `/sell` a seller's wallet still opens single-release escrows only. A seller gets the same staged release today by opening
  one escrow per instalment; one escrow with tranches would save a deploy and add two wallet signatures.
- **An Indonesian rupiah rail.** Reflector's testnet feed has no IDR price, and the contract refuses a currency it cannot
  price. Rupiah sellers are paid out by QRIS from `/cashout` instead.
- **A reversal recipe for PayPal.** `prove_reversal` works on the demo rail. On PayPal it cannot work yet: we looked at
  the same sandbox payment from both sides (2026-12-22), and each side has its own transaction id. The contract keeps the
  buyer's, and the page the seller can prove never shows it. A next contract version would have to match the two some
  other way, such as a note the buyer puts on the payment. Until then a PayPal seller files the 30-day report.
- **A daily spending limit on passkey wallets.** OpenZeppelin's policy adds a stricter rule beside the wallet's default
  one, which the passkey can still use: it would look like a limit and not be one.
- **Muxed addresses for the anchor's own cash-out deposits.** Payouts *from* the escrow already go to `M…` and `W…`
  addresses (v1.5 `set_payout`). Deposits *to* the anchor's Fystack treasury keep the memo: every wallet can send one,
  and Fystack does not document crediting a muxed destination.
- **Fystack features that live only in its dashboard.** Alerts (Telegram), extra cosigners and automations have no
  API; gas sponsorship covers EVM, Solana and TRON, not Stellar; a sweep can only be set when a wallet is created.
  The workspace owner turns these on in the dashboard; nothing in Titian has to change.

- **Reclaim's public Revolut provider (the one ZKP2P-style ramps use).** It proves only `amount`, `currency` and
  `code`: no recipient, no payment id, no time. Titian's contract refuses a claim without those three, because they are
  what stop "pay someone else", "replay an old transfer" and "reuse another order's proof". A Revolut rail needs a
  provider that reveals them; the buyer deposit ZKP2P uses is already in v1.4 (`set_buyer_deposit`).
- **MoneyGram Access as a cash-pickup fallback.** MoneyGram allowlists each wallet's home domain (SEP-10
  `client_domain`) after an onboarding form, so it cannot be switched on from code; until then the buy page points to
  the Stellar anchor directory.

## Next

- **Reputation on-chain for other contracts.** `/api/attest` already gives a signed copy for apps; a contract that
  wants it can read `reputation` and `buyer_stats` directly today. A soulbound token is only worth it once a second
  protocol asks for one.
- **Encrypted chat per order** (buyer and seller exchange X25519 keys derived from their wallets and post ciphertext
  to the anchor). Not built: the sealed payee box already covers the one secret an order needs, and chat adds
  moderation questions a hackathon should not answer in a hurry.
- **Dutch-auction pricing and a Soroswap hook.** Offers float today (`premium_bps` over the oracle); a premium that
  falls over time is a small change to `price_of`, so it waits for the next contract version. Today a seller lowers it by
  hand with `set_premium`. And a Soroswap swap is one `on_settle` contract for the contract's hooks.
- **zk-email (DKIM) proofs** of bank notification emails, for banks that no attestor can log in to. The escrow accepts
  attestor signatures (secp256k1) only, so an RSA-signed email needs a new contract version and an audit of its parser.
- **A second attestor run by someone else** ([how to run it](run-an-attestor.md)), so rails can require 2-of-2 instead of trusting Reclaim alone. The contract
  takes such claims since v1.6 (`fulfill_multi`).
- **Mainnet checklist:** an external audit; an admin key in a multisig or behind a timelock; a juror pool that the
  team does not run; mainnet Reflector feeds for every corridor; and Redis made required (without it the anchor's rate
  limits fall back to per-server memory).

## Storage rent, and why orders cost more on testnet since 2026-12-22

That day testnet's contract state passed its 7 GB target, and the protocol's rent price rose about 40 times in three
hours, for every contract. One order went from about 2 XLM in fees to over 100. The accounts that pay the fees now refill
themselves from Friendbot ([`channels.ts`](../web/src/lib/channels.ts)), and visitors still pay nothing. Six
hours later one call needed 449 XLM, more than a transaction's fee field can hold (429), and orders stopped. Two changes:

- A call that passes 429 XLM goes out inside a fee bump, whose fee is an int64 ([`ramp.ts`](../web/src/lib/ramp.ts)).
- Contract v1.7 keeps records for a week, the network's minimum, where v1.6 paid for 120 days on every write. That is about
  17 times less. A record that is not touched for a week is archived, not deleted, and the next call that names it
  restores it, so a spent payment id cannot be used twice.

How to check any contract, and what we learned: [storage-rent.md](storage-rent.md).

What remains: the code and the instance are prepaid for 30 days, to 2027-01-21 ([`deploy.ts`](../web/scripts/deploy.ts)).
After that, the first call restores them and pays for it. The CCTP hook shows why that
matters: its own code extends its storage when under 6 days are left, and on 2026-12-22 that put 7,719 XLM on one buyer's
call, which failed. It is prepaid too, and `deploy.ts <CONTRACT_ID>` does it for any contract. A mainnet deployment would extend them on a schedule.
