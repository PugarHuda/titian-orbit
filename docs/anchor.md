# A stateless anchor (SEP-1, 6, 10, 12, 24, 31, 38)

(Moved out of the README to keep it short; links are relative to the repository root.)


The anchor server (`web/src/app/{.well-known,auth,kyc,sep6,sep24,sep31,sep38}`) implements SEP-1, SEP-6, SEP-10,
SEP-12, SEP-24, SEP-31 and SEP-38 without any database. The one exception is SEP-24 history: `/sep24/transactions` lists ids from a
short per-account list in Redis, and the status of each comes from the contract.

**SEP-6, for wallets and exchanges that call an API instead of opening a page.** `GET /sep6/deposit` reserves the
cheapest seller that can fill the order (the same checks and relay as the page) and returns that seller's account
and the exact amount in `instructions`; the buyer proves the transfer at the link in `how`. If nothing can be
reserved yet (no seller, no USDC trustline, an order already open), the transaction still exists, as
`incomplete`, and the link finishes it. `GET /sep6/withdraw` is the classic path: USDC to the anchor with a hash memo,
listed as a one-buyer cash-out offer to `dest`. Funding methods map to payout currencies (SEPA → EUR, PIX → BRL, …).
Status and history are the SEP-24 records. End to end: `node web/scripts/sep6-wallet.ts https://titian-orbit.vercel.app`.

The SDF anchor test suite, on SEP-1, 6, 10, 12, 24, 31 and 38 with deposit and withdraw: 128 of 138 tests pass and
none fail. The other 10 are skipped by the suite because they need a transaction id supplied by hand. The
[`live` workflow](../.github/workflows/live.yml) runs it against the deployment every 6 hours with a fresh key, next to
four wallet journeys (a SEP-24 deposit, a SEP-31 payout, a classic SEP-24 withdrawal and a SEP-6 deposit and withdrawal) played end to end on testnet:

```
npx @stellar/anchor-tests --home-domain titian-orbit.vercel.app --seps 1 6 10 12 24 31 38 -c docs/anchor-tests.json
```

(Put any funded testnet secret in `31.sendingAnchorClientSecret` first. SEP-10's challenge check compares the
challenge's start time with the tester's clock, so a clock running a second slow fails that one test.)
Getting there took these fixes:
- SEP-10 accepts non-master signers up to the account's medium threshold.
- The TOML gained `anchor_asset_type`.
- Transactions carry `to`.
- `/sep24/transactions` returns history.
- SEP-24 withdraw (below).
- SEP-38 prices both directions. USDC → fiat is the rate a cash-out offer lists at (the oracle's), with the 0.25%
  protocol fee shown as coming out of the sold USDC on release.
- SEP-12 answers `NEEDS_INFO` for a customer nobody has registered, with only optional fields: one `PUT` registers it.
  That one bit (that a `PUT` happened) is the only thing kept per customer, in Redis, for 30 days.

**SEP-24 withdraw, with no custody.** A wallet's withdrawal opens `/withdraw`, where the user's own wallet signs a
cash-out offer: their USDC stays in the escrow under their own name, and a local buyer who pays their bank and proves
it takes it. The anchor never holds the USDC. The withdrawal id is sealed with the payee in the offer's `payee_box`, so
`/sep24/transaction` finds the offer on-chain and reports `incomplete`, then `pending_external` while buyers fill it,
then `completed` (or `expired` if the user closes it). `node scripts/sep24-withdraw.ts https://titian-orbit.vercel.app`
runs it end to end on testnet: offer #8, settled in tx `a8bf17b4…`.

SEP-12 customers on one shared account are told apart by memo.

The anchor works without a database in these ways:

- SEP-24 transaction ids are HMAC-tagged, so the server can check them without storing them.
- Each deposit's status (`pending_user_transfer_start` → `completed` / `expired`) is written to the escrow contract
  under `sha256(id)`, namespaced by the anchor's address. `GET /sep24/transaction` reads it back from the chain.
- Anyone can audit every deposit this anchor has ever handled, straight from the contract. Fees show up as
  `amount_fee`, and a disputed deposit shows as `on_hold`.
- SEP-38 prices come from the cheapest live offer that can fill the order. A firm quote's id is a signed token that
  carries the quote, so nothing is stored. A SEP-24 deposit started with `quote_id` reserves exactly the quoted offer
  and size.
- **SEP-31 receive.** A sending anchor registers the receiver with SEP-12 (`sep31-receiver-brl` and so on, one type per
  corridor) and gets back an id that *is* the receiver's account, sealed for Titian. It posts the transaction, pays
  USDC with the given hash memo, and Titian lists that USDC as a cash-out offer at the oracle rate with the receiver as
  payee. The first local buyer pays the receiver and proves it to the escrow; the SEP-31 status moves from
  `pending_sender` to `pending_receiver` to `completed`. If no local buyer pays the receiver within 2 days, Titian
  closes the payout and returns the USDC to the sending anchor with the same memo (`refunded`, with a `refunds` object). The only state, which offer a payment became, is a data entry
  on the anchor's own account, claimed with a sequence-number check so two server instances cannot list one payment
  twice. On testnet the payouts list on the simulated demo rail, like every demo purchase; `SEP31_RAIL_<CUR>` points a
  corridor at a real Reclaim rail. `node web/scripts/sep31-sender.ts https://titian-orbit.vercel.app` runs the whole thing.
- SEP-12 answers `ACCEPTED` with no fields: on-chain buyer limits take the place of KYC at these sizes, and wallets
  that check SEP-12 before a deposit get a clear answer instead of a missing server.

This was tested end to end with **SDF's demo wallet**. It discovered Titian from `stellar.toml`, signed in with
SEP-10, opened the SEP-24 deposit, and showed the transfer as `completed` with the USDC in its balance:

![SDF demo wallet showing a completed Titian deposit](sdf-demo-wallet-completed.png)
