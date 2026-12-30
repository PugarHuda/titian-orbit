# How Titian works

```mermaid
flowchart TD
  S[Seller locks USDC] -->|create_offer| E[(Soroban escrow)]
  W[Any SEP-24 wallet] -->|deposit or withdraw| A[Titian anchor]
  A -->|signal_intent| E
  B[Buyer's bank or PayPal] -->|transfer| S
  B -.->|TLS session| R[Reclaim attestor]
  R -->|signed claim| E
  E -->|proof checks out| U[USDC to buyer]
  E -->|no proof| J[Staked jury and appeals]
  E -->|large order| T[Trustless Work escrow]
```

```
 seller                     Soroban escrow                         buyer
   │  create_offer(USDC, price,│                                     │
   │  rail, keccak(payee),     │ checks price vs Reflector (±3%)     │
   │  sealed payee) ─────────▶ │ copies the rail's rules into offer  │
   │                           │ ◀─── signal_intent(amount)          │  locks USDC for 1 hour,
   │                           │      re-checks price, buyer limit   │  anchor reveals the payee
   │ ◀──────────── bank transfer of the quoted fiat amount ───────── │
   │                           │ ◀─── fulfill(intent, zkTLS claim)   │
   │                           │  1. rebuilds the claim hash         │
   │                           │  2. recovers k-of-n attestors       │
   │                           │  3. checks amount, keccak(recipient)│
   │                           │     currency, time, provider,       │
   │                           │     intent id, payment never reused │
   │                           │ ───── USDC minus 0.25% fee ───────▶ │
   │                                                                 │
   │  no proof possible? seller_release, or dispute → 2-of-3 panel   │
```

### What the contract verifies, and why it matters

Reclaim's own Soroban verifier only checks that a witness signed *some* 32-byte digest. Whatever the caller says the
digest means is trusted, so a caller could claim that the signed payment was larger than it was. Titian's
`verify_claim` (`contracts/ramp/src/lib.rs`) does three things instead:

1. It rebuilds the digest itself: `keccak256(provider \n parameters \n context)`, then the claim message, then
   EIP-191, using Soroban's keccak and `secp256k1_recover` host functions.
2. It recovers every signer and requires at least `threshold` **distinct** attestors trusted for that payment rail
   (k-of-n). Each rail has its own attestor set and `providerHash`, and each offer **copies those rules when it is
   created**, so a later admin change cannot touch existing offers.
3. Once the signature is valid, every byte of the claim is attested. Only then does it read the fields:

| Check | Stops |
|---|---|
| `providerHash` equals the rail's | a look-alike provider pointed at a server the attacker controls |
| `contextMessage` equals the intent id | copying someone's proof from the mempool into your own intent |
| `keccak(recipient)` equals the offer's payee hash | paying somebody else, then claiming |
| amount ≥ fiat due, currency matches | underpaying, or paying in another currency |
| payment time ≥ intent creation | replaying an old, unrelated transfer |
| nullifier `keccak(providerHash ‖ paymentId)` is unused | settling two intents with one transfer |

The test `verifies_real_reclaim_attestor_signature` feeds the contract a **real production Reclaim proof**, signed
by live attestor `0x2448…9072`. The proof verifies, and changing one byte of it makes verification fail. So the
on-chain digest matches what Reclaim attestors actually sign. A second test,
`verifies_a_fresh_proof_from_the_live_attestor`, uses a proof we made ourselves on 2026-12-20 against
`wss://attestor.reclaimprotocol.org` (a public CoinGecko price, with our own `contextMessage`): the network's live
signature verifies unchanged, and changing the context breaks it.

### Safety nets and trust model

| Mechanism | What it does |
|---|---|
| Rules pinned per offer | An offer stores the attestors, threshold and field names it was listed with. A new rail config, or a stolen admin key, cannot release existing escrow. Test: `admin_cannot_swap_attestors_under_an_offer`. |
| Private payee | The seller's IBAN / PIX key is not stored on-chain in the clear. The offer stores `keccak256(payee)`, which the contract matches against the proof, plus the payee sealed with AES-256-GCM for the anchor. The anchor reveals it only to the buyer who reserved. The settlement transaction does carry the buyer's transfer record, which names the recipient: hiding that as well needs the claim checked inside a SNARK; we built and measured one, and the app does not use it yet ([private-proofs.md](private-proofs.md)). The hash has no salt, so someone who guesses the payee can confirm the guess. |
| `seller_release` | If the proof service is down, the seller confirms the money arrived and releases the USDC by hand. |
| `dispute` / `vote` | The buyer (through the anchor), the caller or the seller freezes an open order. Both sides can attach notes on-chain (`add_evidence`: a bank reference, a payment time, a receipt's sha256). A panel of arbiters votes, and k matching votes (2 of 3 on testnet) execute. The panel can only send the order to the buyer or back to the seller, and a late valid proof still settles it. If the panel has not decided 7 days after expiry, anyone can return it to the seller, so a dispute cannot freeze liquidity forever. Open disputes, votes and notes are public at `/disputes`. Test: `panel_votes_and_slashes_the_bond`. |
| Seller bond | Listing an offer locks a bond on top of it (5% on testnet). When the panel rules for the buyer, 10% of the order moves from the seller's bond to the buyer, capped at the bond. A seller who ignores real payments pays for it, and their "disputes lost" count shows next to every offer. |
| Order rules per offer | Sellers set a minimum and maximum order size, and can require that every order is co-signed by the anchor (`gate`, as in ZKP2P's gating service). The anchor co-signs only after SEP-10 sign-in and a per-IP and per-account rate limit (shared across server instances in Upstash Redis), so bots cannot lock the seller's liquidity from fresh accounts. Test: `offer_rules_size_and_gate`. |
| Escrow invariant | A randomised test runs 600 steps of every entry point (offers, orders, proofs, releases, disputes, votes, expiries, withdrawals, remittances) and checks after each step that the contract's USDC balance equals the sum of every offer's available, locked and bond amounts plus juror stakes and the insurance pool. `/stats` runs the same check live against testnet. Test: `escrow_always_backs_every_offer`. |
| Juror pool | Anyone with a clean record can stake USDC (`join_panel`, 10 USDC on testnet) to sit on dispute panels. Each dispute names a drand round nobody has seen yet, and its signature draws 3 jurors ([v1.8](v18.md); until v1.7 the Soroban PRNG did, and a contract could retry that draw), in proportion to stake, never the buyer, the caller or the seller, and the standing arbiters only fill empty seats. A juror is drawn only after an hour in the pool (days in production), so nobody can join just before disputing their own order, and a ruling always needs a majority of the drawn panel. A pool juror who votes against the ruling loses 10% of their stake to the pool jurors who voted with it (Kleros-style coherence), so the honest vote is the paying one. A juror cannot withdraw the stake while on an open case. The pool holds 30 jurors, so a dispute's ledger footprint stays bounded. When it is full, a stake at least 10% higher replaces the lowest-staked juror with no open case, who is refunded. Every stake stays locked for the warmup, so cheap accounts can neither lock the pool nor flush honest jurors out of it. Test: `staked_jurors_are_drawn_for_disputes`. |
| "I paid", without a proof (opt-in) | For rails that have no zkTLS provider yet, a seller can let an offer accept the buyer's word (`set_optimistic`, 1 hour to 7 days; 6 hours from `/sell`). The buyer's `claim_paid` starts the window, fixed at that moment. If the seller does not dispute it in time, anyone calls `finalize` and the USDC goes to the buyer. If they do, the panel decides as for any dispute. A claimed order can no longer be cancelled out from under the buyer, and it stays open until the window ends, so a claim made just before expiry still gives the seller the whole window to object. This is UMA's optimistic assertion, applied to one bank transfer. Test: `optimistic_claims_settle_unless_the_seller_objects`. |
| Insurance pool | 20% of every protocol fee stays in the contract (`insurance`). It pays by rule only: when the panel rules for a buyer and the seller's bond cannot cover the 10% owed, the pool pays the rest, up to what that seller's own sales paid into it. A seller and buyer acting together can only get back insurance they funded, never drain it. No admin can pay from it (`cover` was removed). `/stats` shows it in the proof of reserves. Tests: `insurance_tops_up_a_missing_bond_by_rule`, `colluding_pairs_cannot_drain_the_insurance_pool`. |
| Appeals (orders of 100 USDC or more) | A ruling on a large order waits 24 hours (`ruling`, event `ruled`). In that window the losing side can `appeal` once by posting 5% of the order. A new panel rules, at least as large as the first and sharing none of its jurors, and its ruling is final. Jurors of both rounds are judged against that final outcome, so a first panel that was overturned is the one that loses stake, and the bond comes back if the appeal wins. Nobody can end a ruled order around the ruling: the seller cannot release it by hand, and it is never refunded by timeout. Unappealed rulings are executed by anyone (`execute_ruling`). Tests: `large_orders_can_appeal_to_a_fresh_panel`, `an_overturned_first_panel_is_the_one_slashed`, `an_unappealed_ruling_executes_after_the_window`. |
| Cooldown for no-shows | An order that expires unpaid, or that the panel returns to the seller, is a strike on the buyer. Three strikes within 24 hours and the account cannot open orders until the window passes. Test: `buyers_who_never_pay_cool_down`. |
| Buyer limits | A new account can reserve up to 100 USDC. Each purchase settled by a proof or by the panel adds 100, up to 1,000. A seller's manual release does not count, so a seller cannot raise a sock-puppet buyer's limit. This bounds how much liquidity one fresh account can lock without paying. |
| Protocol fee | 0.25% of released USDC, capped at 1% in the contract. If the fee cannot be delivered (say `fee_to` loses its trustline), it is waived, so nothing the admin does can block a buyer's release. |
| Oracle average | The ±3% band uses a time-weighted average of the last 5 Reflector records (`prices`): each price counts for as long as it was the latest. One bad tick cannot move it, and a stale record does not count as much as a fresh one. Tests: `price_band_enforced`, `reference_price_is_time_weighted`. |
| Split server keys | The SEP-10 signing key, the HMAC key for transaction ids and the payee-sealing key are separate (`ANCHOR_SECRET`, `TITIAN_MAC_KEY`, `TITIAN_SEAL_KEY`), so leaking one does not give away the others. |
| Parser property tests | `parse_decimal` and the JSON field reader are checked against thousands of generated inputs, with `serde_json` as the reference. Escaped values are refused rather than misread. |

### Who you trust, and for what

| Party | Can | Cannot |
|---|---|---|
| Reclaim attestors (k of n per rail) | sign that a TLS session showed a transfer | release USDC for a transfer to someone else, for another order, below the amount, older than the order, or twice |
| The anchor (Titian's server) | reveal the payee to the buyer who reserved; rate-limit orders on gated offers; release a Trustless Work escrow (it holds the release roles, and does so after `prove_escrow`); freeze an unpaid escrow | move USDC in the Titian contract; send a Trustless Work escrow to anyone but its buyer; decide where a frozen escrow goes |
| The admin key | add rails and set fees (capped at 1%) | change the rules of an existing offer; take escrowed USDC |
| The dispute panel (k of the drawn jurors) | send a frozen order to its buyer or back to its seller | send it anywhere else |
| The seller | release by hand; dispute an order or an "I paid" | take back USDC under an open order |
| Nobody | | stop a buyer with a valid proof from being paid |

### Sending money home: two peer-to-peer legs

A buyer can choose **Send to someone's bank** instead of **USDC to my wallet**. They pay a EUR seller as usual and give
the recipient's Pix key. When the proof settles, the USDC does not go to a wallet. The contract turns it into a new
BRL cash-out offer in the sender's name, priced at the oracle rate, with the recipient's Pix key as payee. The next
BRL buyer pays the family directly, and their USDC comes from that offer. Neither leg needs a licensed company, and
if nobody buys within 2 days, anyone can refund the USDC to the sender (the tracking page has a button; the anchor pays
the fee). The payout leg can be any currency the Reflector forex feed prices: BRL, MXN, ARS, EUR, GBP, CHF, CAD or THB.
Sender and family follow the money at `/r/<order>`, and the link preview shows the live status. Before paying, the
sender sees what the recipient gets and how that compares with the World Bank's global average cost of sending
money (about 6.5%; Titian's cost is the 0.25% fee plus the EUR seller's premium). Test: `remittance_becomes_a_cash_out_offer`.

<img src="remit.png" width="380" alt="Send to someone's bank"> <img src="pay.png" width="380" alt="Pay card with SEPA QR">

### Large orders: Trustless Work escrows, released by a Titian proof

An offer caps its order size, and some trades are bigger than any one offer. For those, the seller locks the USDC
in a **[Trustless Work](https://trustlesswork.com) single-release escrow** instead, with the buyer as its receiver,
and Titian becomes the escrow's judge:

| Trustless Work role | Who | Why |
|---|---|---|
| signer (deploys, funds) | the seller | the USDC is theirs |
| receiver | the buyer | gets the USDC |
| approver, service provider, release signer, platform | the Titian anchor | acts only after the contract checked the transfer |
| dispute resolver | **the Titian contract itself** | settles a frozen escrow by rule (`resolve_escrow`), so no key decides |

1. The seller deploys the escrow through the Trustless Work API, calls `register_escrow` on the Titian contract with
   the payment terms (rail, keccak(payee), currency and fiat due), and funds it last: Titian can only return an unpaid
   escrow whose terms it knows, so a wallet that stops half way has locked nothing. The terms are keyed by the
   seller, so nobody can register an escrow before its seller does. The escrow's `engagementId` is
   `titian:<seller>`, fixed at deploy, so the escrow itself names the seller a refund may go to.
2. The buyer pays by bank transfer and makes the claim with **`<escrow id>:<seller>` as `contextMessage`**, so a
   look-alike registration of the same escrow under another key cannot consume the proof and burn its nullifier.
3. `prove_escrow` runs the same checks `fulfill` runs for an order (attestor signatures, provider, payee, currency,
   amount, payment time) and spends the same nullifier. One bank transfer can settle an order or an escrow, never
   both. It records the payment id and emits `EscrowProven`.
4. The anchor checks that the escrow is this seller's and this buyer's, then marks the milestone (evidence: the
   proof's tx), approves it and releases the funds through Trustless Work.

Safeguards around the escrow:

- **Terms check before paying.** The buyer's page (`/escrow/<id>?seller=…`) compares what Trustless Work shows
  (the payee, amount and currency in the escrow's description) with what Titian will check (`payee_hash`,
  `fiat_due`, currency), and checks that the escrow is fully funded. If anything differs it says *do not pay*, and
  the server refuses to prove it. A seller cannot advertise 100 EUR and register 200.
- **Disputes settled by the contract, not a key.** The seller can ask for a refund after 24 hours unpaid: the anchor
  freezes the escrow (`dispute-escrow`, as approver), and anyone calls `resolve_escrow(seller, escrow)`. The contract
  reads the escrow (`get_escrow`), checks that it is the dispute resolver, that the escrow is frozen, holds USDC and
  names this seller in its `engagementId`, then calls the escrow's `resolve_dispute` itself: everything to the buyer
  if a transfer is proven on Titian, otherwise (after 24 hours) back to the seller. A proof that arrives after the
  freeze still wins. Look-alike terms under another key cannot collect the refund. The 24 hours run from when the
  seller registers the terms, so the buyer's page shows the deadline and says *do not pay* when less than 2 hours are
  left to pay and prove. Tested on testnet: escrow
  `CB7YFXIA…` was frozen, proven and resolved by the contract (`node web/scripts/tw-e2e.ts frozen`). Test:
  `the_contract_resolves_escrow_disputes_by_rule`.
- **Real rails.** `/api/reclaim/start {escrow, seller}` opens a Reclaim session with `<escrow>:<seller>` as
  `contextMessage`; the callback sees an escrow id instead of an order number and runs the same settlement.

Two ways in. On the buy card after signing in, "Large order? Lock it in a Trustless Work escrow" opens one from the
demo seller (testnet, up to 10 USDC, demo bank). On `/sell`, "Large order for one buyer" has **your own wallet** sign
the deploy, `register_escrow` and the funding, then gives you the buyer's link. Either way the order can be split into
two bank transfers: a multi-release escrow, `register_milestone` for each half, and a page that checks, proves, releases
and refunds each half on its own (its claim names `<escrow>:<seller>:<index>`). Run on testnet through the API's code with
`node web/scripts/tw-seller-tranches.ts`. Code: `web/src/lib/tw.ts`,
`web/src/lib/escrow.ts`, `web/src/app/api/escrow/route.ts`. Test: `proves_payments_for_trustless_work_escrows`.

### Getting started without XLM

A new Stellar account needs XLM before it can hold USDC. Titian pays that reserve for the buyer with **sponsored
reserves** (CAP-33): `/api/sponsor` returns a transaction in which the anchor creates the account if needed and
sponsors its USDC trustline, and the user only adds their signature. The **Test wallet** on the home page is made
this way and holds 0 XLM.

### For sellers

- **Pay QR codes.** The pay screen shows a SEPA QR (EPC069-12) for EUR and a Pix *copia e cola* code (EMV, CRC16)
  for BRL, with the amount filled in, so a buyer scans instead of typing an IBAN.
- **Seller record.** Every offer shows the seller's sales, completion rate (sales over sales plus disputes lost, as
  P2P desks show it), average release time and disputes lost, all from the contract. The anchor's own testnet seller,
  topped up for judge mode, is labelled "demo liquidity".
- **Reversed transfers (like Brazil's Pix MED).** A bank transfer can be clawed back after the USDC was released.
  Within 72 hours of the release, the seller of that order can report it on `/disputes`; the report is checked
  against the contract's events (that order, that seller, released), is public at `/api/med?buyer=G…`, and keeps the
  buyer from reserving through this anchor for 30 days. No money moves: it is a record and a gate, not a chargeback.
- **Notifications.** `/sell` raises a browser notification when an order arrives, and `/api/feed?seller=G…` is an
  Atom feed of open orders that works with any feed reader, IFTTT or Zapier.
- **Receipts.** `/receipts` lists every release, panel vote and slashed bond from the last week, read straight from
  the contract's events, each linked to its transaction.
- **Floating price.** An offer can follow the oracle at a premium (`premium_bps`, say +1%) instead of a fixed price, so
  it never drifts out of the ±3% band. `set_premium` and `set_price` switch between the two.
- **Pause.** `set_paused` stops new orders while the seller is away, without closing the offer.
- **Lower bond for a good record.** Sellers with 10 sales and no lost dispute post half the bond. Test:
  `trusted_sellers_post_half_the_bond`.
- `close_offer` returns the unsold USDC and the bond once no order is open; `set_price` lets a seller reprice to
  compete.
- **Numbers.** `/stats` shows lifetime counters kept in the contract (`totals`: orders, settled, volume, disputes), last week's volume, settle time, share released by proof, disputes and slashed bonds, and
  a proof of reserves: what the contract owes, offer by offer and juror by juror, against the USDC it holds.

![Receipts page](receipts.png)
