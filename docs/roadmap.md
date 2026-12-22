# Roadmap

## Left out on purpose, and why

- **Findings from the last QA pass we did not close before the deadline** (all testnet, none moves real money):
  reserving is free, so many fresh accounts could lock the order book for an hour (rate limits per IP and per new
  account slow it; a buyer deposit needs the buyer's own signature, see below); wallet links carry the session token
  in the URL as SEP-24 does (Referrer-Policy keeps it out of Referer headers); Fystack webhooks were de-duplicated only by
  idempotency key; they are now also refused when their own timestamp is over an hour old and de-duplicated by digest
  for 30 days ([`webhook.test.ts`](../web/test/webhook.test.ts)). Fixed the same evening: cash-out history needs the account's session, a
  stranger's dust payment cannot block memo settlement, late SEP-31 payments are still found, partner-built
  transactions (Gaian, Trustless Work) are checked before the anchor key signs them, and real-rail orders are capped
  at the base limit.

- **Buyer deposits on the demo offers.** The contract supports them, but every order on the site is reserved by the anchor
  for the buyer (it screens buyers and pays their fees), and a deposit has to come from the buyer's own signature. The
  demo offers therefore ask none; a deposit-taking offer needs the buyer to sign the reserve, which is the next step.
- **Trustless Work multi-release (milestones).** The contract records one set of terms per escrow and `prove_escrow`
  marks it paid once, so a milestone escrow would need terms per milestone in the contract: a contract change, with the
  same timing problem. A buyer who wants tranches today opens one single-release escrow per tranche: each is paid,
  proven and released on its own.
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
  falls over time is a small change to `price_of`, and a Soroswap swap is one `on_settle` contract for the contract's hooks.
- **zk-email (DKIM) proofs** of bank notification emails, for banks that no attestor can log in to.
- **A second, self-hosted attestor**, so rails can require 2-of-2 instead of trusting Reclaim alone.
- **Mainnet checklist:** an external audit; an admin key in a multisig or behind a timelock; a juror pool that the
  team does not run; mainnet Reflector feeds for every corridor; and Redis made required (without it the anchor's rate
  limits fall back to per-server memory).
