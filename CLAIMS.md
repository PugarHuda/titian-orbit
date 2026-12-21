# Claims and how to check each one

Every claim in the README, with the transaction, function or test that backs it. Transactions are on Stellar
testnet. The **When** column says whether the evidence was made during Stellar Hacks: Full Orbit (after tag
`byb-submission`) or earlier, during Build Your Bridge.

## Re-check everything at once

`cd web && npm ci && npm run judge` makes a new wallet and re-creates the evidence for claims 1–5 against the live
anchor, printing a link for each step. It also runs in [`live.yml`](.github/workflows/live.yml) on a schedule.

## The escrow checks the payment proof itself

| # | Claim | Evidence | When |
|---|---|---|---|
| 1 | The contract releases USDC only against a proof of the fiat payment, which it checks on-chain | `fulfill` in [`contracts/ramp/src/lib.rs`](contracts/ramp/src/lib.rs): it rebuilds the claim identifier from the claim JSON, recovers the attestor's secp256k1 key (EIP-191), and compares amount, recipient, currency, payment time and intent id to the order. Judge run settlement [`bfde3398…`](https://stellar.expert/explorer/testnet/tx/bfde3398ddf7d9f2d64a1023195741bfdf4cfa85e510047cd59b133e5916d7c0) | Full Orbit |
| 2 | A proof for 1 cent less is refused | error #16 "payment amount too low", from `npm run judge` (simulation; nothing is sent) | Full Orbit |
| 3 | A payment to someone else is refused | error #14 "payment went to the wrong recipient", `npm run judge` | Full Orbit |
| 4 | A proof made for another order is refused | error #13 "proof was made for another intent", `npm run judge` | Full Orbit |
| 5 | A replayed older transfer, and an edited signed record, are refused | error #17 "payment is older than the intent" and #11 "proof not signed by a trusted attestor", `npm run judge` | Full Orbit |
| 6 | The same payment cannot be used twice | error #18 "this payment was already used"; contract tests in [`contracts/ramp/src/test.rs`](contracts/ramp/src/test.rs) | Build Your Bridge |
| 7 | Real Reclaim proofs verify, including a PayPal sandbox payment | `cargo test verifies_real_reclaim_attestor_signature` and `verifies_a_real_paypal_sandbox_payment_proof`; proof files in [`docs/paypal-proof-7.json`](docs/paypal-proof-7.json) | Build Your Bridge |
| 8 | A real-rail order settled end to end: a 2.00 USD PayPal sandbox payment proven by Reclaim's public attestor | order #7 on contract v1.3.1, tx [`d9bcbe70…`](https://stellar.expert/explorer/testnet/tx/d9bcbe708d936bbb2d9f30a881b36ddebbb72a3cf4d058a054881d174937014a) | Build Your Bridge |

## Anchor and wallets

| # | Claim | Evidence | When |
|---|---|---|---|
| 9 | Any SEP-24 wallet can deposit: SEP-1, SEP-10, SEP-24 | `npm run judge` steps 1–3 and the final "SEP-24 transaction completed" | Full Orbit |
| 10 | SDF's anchor test suite passes on SEP-1/6/10/12/24/31/38 | `anchor-tests` job in [`live.yml`](.github/workflows/live.yml) against `titian-orbit.vercel.app`; config [`docs/anchor-tests.json`](docs/anchor-tests.json) | Full Orbit (scheduled runs) |
| 11 | SEP-6 and SEP-31 work from a wallet's and a sending anchor's side | `node web/scripts/sep6-wallet.ts` and `sep31-sender.ts` against the live site, also in `live.yml` | Full Orbit (scheduled runs) |

## Disputes, prices, partners

| # | Claim | Evidence | When |
|---|---|---|---|
| 12 | Disputes are decided by a staked, randomly drawn panel with commit-reveal votes, appeals and slashing | `commit_vote`, `reveal_vote`, `appeal`, `execute_ruling` in `lib.rs`; testnet run in [`docs/v14-testnet.md`](docs/v14-testnet.md) | Build Your Bridge |
| 13 | Offer prices must sit inside a band around the Reflector forex rate | `fair_price_opt` and error #3 in `lib.rs`; Reflector FX feed `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | Build Your Bridge |
| 14 | Large orders can be locked in a Trustless Work escrow and released on a proof | `register_escrow`, `prove_escrow`, `resolve_escrow` in `lib.rs`; `web/scripts/tw-e2e.ts` | Build Your Bridge |
| 15 | Cash-out to QR codes (PIX, VietQR, QRIS, QR Ph, PromptPay) through Gaian, from a Fystack MPC treasury under a policy | `web/scripts/cashout-wallet.ts`; [`/api/treasury?check=policy`](https://titian-orbit.vercel.app/api/treasury?check=policy) | Build Your Bridge |
| 16 | The deployed v1.4 WASM is the one CI built from tag `v1.4.0` | `gh attestation verify titian-ramp_v1.4.0.wasm -R PugarHuda/titian` | Build Your Bridge |

## Not claimed

- The proofs are zkTLS attestations checked with secp256k1 recovery, not a ZK circuit verified on Soroban.
- The "Titian Demo Bank" rail is simulated: its attestor is a test key the contract trusts for that rail only.
- Fystack and Gaian move sandbox money. Nothing here runs on mainnet.
