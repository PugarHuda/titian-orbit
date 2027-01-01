# Security review

We ran an independent review of the contract before the deadline. Every finding below is fixed and covered by a test,
and the contract was redeployed:

- **Critical: nested look-alike fields.** The claim parser took the first `"key":"` it found anywhere in the context.
  An attestor signs whatever context the claimant hands it, so a claimant could add
  `{"a":{"targetAmount":"99999",…}}` ahead of the real fields and settle any order with a 0.01 payment.
  - The parser now walks the JSON. `contextMessage` and `providerHash` are read only at the top level, and payment
    fields only inside `extractedParameters`. Duplicate keys are refused.
  - Test: `nested_lookalike_fields_cannot_shadow_the_real_ones`.
- **Medium: one transfer, two rail versions.** The nullifier was keyed by provider hash, so registering a new version
  of a rail let one transfer settle again. It is now keyed by the payee.
- **Medium: stale oracle.** A stalled Reflector feed kept pricing orders. Prices older than 3 days are now refused
  (forex feeds pause over weekends).
- **Medium: strangers spending a buyer's record.** Anyone could open orders in another buyer's name, earning that
  buyer strikes or borrowing their limit. The recipient now signs too, unless the offer's gate (the anchor, after
  SEP-10) opens the order.
- **High, addressed: jury capture.** Sock-puppet jurors could rule for each other's fake orders and ratchet up buyer
  limits.
  - A panel ruling no longer counts toward a buyer's limit.
  - Large orders can be appealed to a fresh panel, and a captured first panel that is overturned loses its stake.
  - Outstaking every honest juror in both rounds is still possible with enough money, so the testnet pool is called
    out as team-run above.
- **High, found on 2026-12-30, fixed in [v1.8](v18.md), which the app runs: choosing the jurors.** A disputer that is a
  contract could revert `dispute` until its own jurors were drawn. Test: `a_disputer_cannot_retry_until_its_friends_are_drawn`.
- **Second pass, on the appeal code itself**, all fixed and tested:
  - The insurance top-up could be drained by a colluding seller and buyer; it is now capped by the seller's own
    contributions.
  - A seller could dodge a ruling by releasing by hand.
  - An appeal bond could be stranded if a late proof settled the order.
  - An appeal panel could be smaller than the panel it overturns.
- **Fixed in v1.4, which runs on testnet as a second contract: votes were public while a panel was still voting.** A later
  juror could see the earlier votes and follow them, which weakens the coherence incentive. `main` now has
  commit-reveal voting as in Kleros: `commit_vote` posts sha256(juror ‖ order ‖ vote ‖ salt), and `reveal_vote` opens
  only once every juror has committed or 12 hours have passed, after which nobody can commit. The commitment names
  its juror, so copying someone else's does not work. Tests: `votes_stay_sealed_until_the_panel_has_committed`,
  `a_juror_who_never_commits_cannot_hold_the_panel_up`, and every earlier panel test now votes this way.
- **Same, for liquidity griefing: a refundable buyer deposit.** `set_buyer_deposit` lets a seller ask for up to 10% of
  each order, locked while it is open, returned when it ends any other way, and paid to the seller if the buyer lets
  it expire or loses it to the panel. Test: `a_buyer_deposit_is_returned_on_payment_and_forfeited_on_expiry`.
- **Both are live in the app's contract** (v1.8 since 2026-12-30; first shipped in v1.4). The contract has no upgrade function, by design, so v1.4 is a new
  deployment: first as a test instance,
  [`CCKT5L4Q…`](https://stellar.expert/explorer/testnet/contract/CCKT5L4QIH6ES4JGHNG5MYEG4RMX5DNKCLLDGH3Y2L7WNS6ZPIM73N2V),
  then, on 2026-12-20, as the app's contract (`CAZOT6X7…`, tag `v1.4.0`). Jurors on /disputes now seal a vote (only
  its hash goes on-chain; the salt stays in their browser, `voteCommitment` in `web/src/lib/ramp.ts` hashes exactly as
  the contract does, `web/test/vote.test.ts`) and reveal it once the panel has sealed. PayPal, a rail where payments
  can be clawed back, is limited to half of a buyer's limit (`set_rail_risk`).
  `scripts/v14-testnet.sh` played both features on the test instance, and
  [`docs/v14-testnet.md`](v14-testnet.md) links each of the 16 transactions. In that run a buyer who let an order
  expire lost the 0.50 USDC deposit to the seller. An early reveal was refused (error 43), and so was a juror who
  revealed a different vote than it committed (error 45). Two revealed votes then ruled for the buyer, and a second
  dispute ended by mediation (below) with no vote.
- **Also in v1.4, after Bisq, Peach and zkp2p:**
  - *Mediation before the panel* (`propose_split` / `accept_split`): either owner of a disputed order offers a split,
    the other accepts, and it settles with no vote, fee, slash or strike. Only the recipient and the seller can agree
    to one; an anchor acting for the buyer cannot give the buyer's money away. Played on testnet in the run above.
  - *Limits by rail risk* (`set_rail_risk`): a rail whose payments can be reversed gets a smaller share of each
    buyer's limit. Test: `risky_rails_get_a_smaller_share_of_the_buyer_limit`.
  - *Post-settlement hooks* (`set_hook`): the buyer names a contract (a swap, a vault) that may pull the USDC in
    `on_settle`; whatever it does not take, and everything if it fails, goes to the buyer, so a broken hook cannot
    hold up a settlement. Test: `a_buyer_can_route_the_usdc_into_a_contract_and_a_broken_hook_still_pays_them`.
    The first ones are live on testnet: Circle CCTP
    ([`contracts/cctp-hook`](../contracts/cctp-hook)) and a Soroswap swap ([`contracts/swap-hook`](../contracts/swap-hook)).
- **Remittances no longer need a live oracle to settle.** A proven payment into a remittance settles even if Reflector
  stalls. Its cash-out offer floats, so it prices itself once the feed returns. Test:
  `a_proven_remittance_settles_even_when_the_oracle_goes_stale`.
- **New in v1.6, and what each part trusts** ([v16.md](v16.md)): a reversal proof can block a buyer and pay a seller only
  their own insurance, never escrowed USDC; a partial release needs the buyer's signature and at least half the amount;
  claims from several attestors must carry identical parameters and context. The fuzz harness plays reversals and partial
  releases against the same invariants. This code has had our own tests and fuzzing, not an outside review.
- **QR codes paid from an order or from another chain** trust the anchor for the seconds between the USDC reaching its payout
  account and the QR being paid, as every cash-out here does. The ledger's muxed id decides which quote a payment belongs
  to, a lock stops a second payout, and a QR that cannot be paid is refunded to the signed-in account.
- **Last pass on the live site, 2027-01-01**, all fixed. 73 hostile requests are replayed by [`attack.ts`](../web/scripts/attack.ts), and all are refused.
  - An offer listed by a quick click could miss its `gate`. Nobody could order it through the site, yet it was offered to
    buyers first. Offers made here now always name the anchor, and buyers only see offers this site can order.
  - Any text was paid as if it were a QR code, because Gaian's sandbox prices anything. The code's checksum is now checked
    before any money moves.
  - Broken request bodies got a 500 from the SEP endpoints, and a SEP-24 amount could be negative. Both are now refused
    with a reason.
