# Claims and how to check each one

Every claim in the README, with the transaction, function or test that backs it. Transactions are on Stellar
testnet. The **When** column says which release the evidence was made on.

## Re-check everything at once

`cd web && npm ci && npm run judge` makes a new wallet and re-creates the evidence for claims 1–5 against the live
anchor, printing a link for each step. It also runs in [`live.yml`](.github/workflows/live.yml) on a schedule.

`node web/scripts/claims.mjs` (no install, about ten seconds) looks up every transaction and contract these documents link to and
fails if one is missing or did not succeed. CI runs it weekly and on every change to a document.

## The escrow checks the payment proof itself

| # | Claim | Evidence | When |
|---|---|---|---|
| 1 | The contract releases USDC only against a proof of the fiat payment, which it checks on-chain | `fulfill` in [`contracts/ramp/src/lib.rs`](contracts/ramp/src/lib.rs): it rebuilds the claim identifier from the claim JSON, recovers the attestor's secp256k1 key (EIP-191), and compares amount, recipient, currency, payment time and intent id to the order. Judge run settlement [`bfde3398…`](https://stellar.expert/explorer/testnet/tx/bfde3398ddf7d9f2d64a1023195741bfdf4cfa85e510047cd59b133e5916d7c0) | v1.5 |
| 2 | A proof for 1 cent less is refused | error #16 "payment amount too low", from `npm run judge` (simulation; nothing is sent) | v1.5 |
| 3 | A payment to someone else is refused | error #14 "payment went to the wrong recipient", `npm run judge` | v1.5 |
| 4 | A proof made for another order is refused | error #13 "proof was made for another intent", `npm run judge` | v1.5 |
| 5 | A replayed older transfer, and an edited signed record, are refused | error #17 "payment is older than the intent" and #11 "proof not signed by a trusted attestor", `npm run judge` | v1.5 |
| 6 | The same payment cannot be used twice | error #18 "this payment was already used"; contract tests in [`contracts/ramp/src/test.rs`](contracts/ramp/src/test.rs) | v1.4 |
| 7 | Real Reclaim proofs verify, including a PayPal sandbox payment | `cargo test verifies_real_reclaim_attestor_signature` and `verifies_a_real_paypal_sandbox_payment_proof`; proof files in [`docs/paypal-proof-7.json`](docs/paypal-proof-7.json) | v1.4 |
| 8 | A real-rail order settled end to end: a 2.00 USD PayPal sandbox payment proven by Reclaim's public attestor | order #38 on the app's contract v1.5, tx [`c3de54a8…`](https://stellar.expert/explorer/testnet/tx/c3de54a8264c810ff8a8fe9e6fed90d24128f3ab63e55c82d542e373cedbaa4b), claim in [`docs/paypal-proof-38.json`](docs/paypal-proof-38.json); earlier, order #7 on v1.3.1, tx [`d9bcbe70…`](https://stellar.expert/explorer/testnet/tx/d9bcbe708d936bbb2d9f30a881b36ddebbb72a3cf4d058a054881d174937014a) | v1.5 |

## Cross-chain

| # | Claim | Evidence | When |
|---|---|---|---|
| 17 | A buyer can pay by bank and receive the USDC on Base: the escrow's settlement burns it through Circle CCTP and Circle mints it on Base Sepolia | `on_settle` in [`contracts/cctp-hook/src/lib.rs`](contracts/cctp-hook/src/lib.rs); settlement [`e51cd5db…`](https://stellar.expert/explorer/testnet/tx/e51cd5db8c140f63d5df723ef950e28403f3e034375e9d8fa415b0953e10c1bb), Base Sepolia mint [`0x38689e69…`](https://sepolia.basescan.org/tx/0x38689e690d6054b96e04dfc1fa2c80ad5a8ac9633827af75aea3dd847f21c269); `cd web && npm run cctp` replays it | v1.5 |
| 18 | Only the escrow can make the hook burn, and without a destination the buyer is paid on Stellar as before | `cargo test -p titian-cctp-hook` (5 tests) | v1.5 |
| 25 | USDC burned on Arc (or Base) towards Stellar reaches a Stellar account: Circle's CctpForwarder mints it, and Titian's anchor submits the `mint_and_forward` | Arc burn [`0xd2ecb42d…`](https://testnet.arcscan.app/tx/0xd2ecb42d4f681d424ae386a198a16ec196e661621b997b59f5c36d9897eb7580), Stellar [`1c00ea63…`](https://stellar.expert/explorer/testnet/tx/1c00ea635539d78adc2c2a0aafa7dd498c6c9f2cf13b40196fb66232da27fe50); `cd web && npm run cctp:in` replays the round trip; `npm test` (`test/cctp-in.test.ts`: hook data, message bytes) | v1.5 |

## Anchor and wallets

| # | Claim | Evidence | When |
|---|---|---|---|
| 9 | Any SEP-24 wallet can deposit: SEP-1, SEP-10, SEP-24 | `npm run judge` steps 1–3 and the final "SEP-24 transaction completed" | v1.5 |
| 10 | SDF's anchor test suite passes on SEP-1/6/10/12/24/31/38 | `anchor-tests` job in [`live.yml`](.github/workflows/live.yml) against `titian-orbit.vercel.app`; config [`docs/anchor-tests.json`](docs/anchor-tests.json) | v1.5 (scheduled runs) |
| 11 | SEP-6 and SEP-31 work from a wallet's and a sending anchor's side | `node web/scripts/sep6-wallet.ts` and `sep31-sender.ts` against the live site, also in `live.yml` | v1.5 (scheduled runs) |

## Disputes, prices, partners

| # | Claim | Evidence | When |
|---|---|---|---|
| 12 | Disputes are decided by a staked, randomly drawn panel with commit-reveal votes, appeals and slashing | `commit_vote`, `reveal_vote`, `appeal`, `execute_ruling` in `lib.rs`; testnet run in [`docs/v14-testnet.md`](docs/v14-testnet.md) | v1.4 |
| 13 | Offer prices must sit inside a band around the Reflector forex rate | `fair_price_opt` and error #3 in `lib.rs`; Reflector FX feed `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | v1.4 |
| 14 | Large orders can be locked in a Trustless Work escrow and released on a proof | `register_escrow`, `prove_escrow`, `resolve_escrow` in `lib.rs`; `web/scripts/tw-e2e.ts` | v1.4 |
| 15 | Cash-out to QR codes (PIX, VietQR, QRIS, QR Ph, PromptPay) through Gaian, from a Fystack MPC treasury under a policy | `web/scripts/cashout-wallet.ts`; [`/api/treasury?check=policy`](https://titian-orbit.vercel.app/api/treasury?check=policy) | v1.4 |
| 16 | The deployed v1.4 WASM is the one CI built from tag `v1.4.0` | `gh attestation verify titian-ramp_v1.4.0.wasm -R PugarHuda/titian` | v1.4 |
| 19 | The app's contract v1.7 runs the WASM the release workflow built from tag `v1.7.0` | `stellar contract fetch --id CBHIDPNA2ZPH5YHLXFFEBHEMBR7GTCNEPKRMWNYAGIXQOQE3CTI6IJBK --network testnet -o x.wasm && sha256sum x.wasm` gives `d33ed946…5ab91926`, the hash in the [v1.7.0 release](https://github.com/PugarHuda/titian-orbit/releases/tag/v1.7.0); `gh attestation verify titian-ramp_v1.7.0.wasm -R PugarHuda/titian-orbit` checks its signed build provenance | v1.7 |
| 20 | A second oracle guards prices: the USDC peg on RedStone and Reflector CEX, EUR against Reflector's EURC pipeline; a missing quorum, divergence or depeg refuses new orders (errors 47-49) | `cargo test` tests `usdc_peg_guard_refuses_a_depeg_a_stale_source_and_a_missing_quorum`, `eur_is_cross_checked_against_a_second_pipeline`; testnet refusal in [`docs/v15-testnet.md`](docs/v15-testnet.md) | v1.5 |
| 21 | A buyer can have the USDC paid to a muxed `M…` address (an exchange deposit) or a muxed `W…` contract address (CAP-84) | test `a_buyer_can_have_the_usdc_paid_to_a_muxed_address`; testnet tx [`8a96305d…`](https://stellar.expert/explorer/testnet/tx/8a96305d989a9f2333352b01c08153590fa123ad0be505aa499301daa7d30987) | v1.5; `W…`: [`3a59856f…`](https://stellar.expert/explorer/testnet/tx/3a59856fd0c76b43106b448800199012079dc473cef4f232f87de654697cf0b2) |
| 22 | Random action sequences keep the escrow's balance, offers and USDC supply consistent | `fuzz` job in [`ci.yml`](.github/workflows/ci.yml); `cargo test` plays 12 seeded runs of the same harness | v1.5 |
| 23 | The contract and its WASM are named in the Stellar Registry (testnet) | `stellar registry fetch-contract-id unverified/titian-ramp --network testnet` returns `CBHIDPNA…`; `fetch-hash unverified/titian-ramp` returns `d33ed946…`; publish tx [`0af4cad3…`](https://stellar.expert/explorer/testnet/tx/0af4cad3f36b2437cfcd14643fad4b09d587275c1546f74f0848105220280040), address update tx [`c7466db9…`](https://stellar.expert/explorer/testnet/tx/c7466db9b1699e13f7762a3546637e188b68f20c96d8aee0553f0d960600a42a) | v1.7 |
| 24 | A buyer with no wallet app buys with a passkey: a smart account the anchor deploys, signed in over SEP-45, holding USDC without a trustline | wallet deployment [`309bd5b4…`](https://stellar.expert/explorer/testnet/tx/309bd5b4e2346abf0068553726f9acc4ce47ed5588934b215800883c637b6b6a); passkey-signed `set_payout` then settlement to an `M…` address [`05b772f7…`](https://stellar.expert/explorer/testnet/tx/05b772f79e86cb48e4871fd574faf6641fa94469f74a49e17f3f3d8b10a29583); `/.well-known/stellar.toml` lists `WEB_AUTH_FOR_CONTRACTS_ENDPOINT`; test `web/test/sep45.test.ts`. In a browser: `/buy`, "Passkey wallet" | v1.5 |
| 39 | `embed.js` puts the buy flow on another site and reports settlement to it | order #35 bought from a page on another origin, [`b08cda93…`](https://stellar.expert/explorer/testnet/tx/b08cda93a25ebf2c30da3ec90523f32d1b9f32d5cf9a9d378a234943c53e22f0); the host received `titian:settled` |
| 26 | Inbound CCTP can run as a fast transfer | `npm run cctp:in -- --fast`: Arc burn `0x5541d046…` with finality 1000, Stellar mint [`1263ee54…`](https://stellar.expert/explorer/testnet/tx/1263ee54916cf8d6c9f09db2a171551a265f9c159a6edadb22785e2383ed92d5) |
| 27 | A replayed or stale Fystack webhook is refused | `web/test/webhook.test.ts`; `/api/fystack` |
| 28 | A passkey wallet can add a recovery key (a G… account with its own context rule), fee paid by the anchor | passkey-signed in Chromium's virtual authenticator against the live site: [`d416c2e2…`](https://stellar.expert/explorer/testnet/tx/d416c2e2c66664676bb2480e2db21ab0222874ed9ec4b5553afc744aa8f5c246); relay checks in [`/api/smartwallet`](web/src/app/api/smartwallet/route.ts) |
| 29 | A bank transfer can pay a local QR code: the escrow releases the USDC to the anchor's payout account under the order's own muxed id, and the anchor pays the QR through Gaian (sandbox) | order #9: release [`6feda47d…`](https://stellar.expert/explorer/testnet/tx/6feda47dd246fc045b544cbde115fe47c8db636fcf6cd5753d0c4e1d10457488), QR payment [`b52a0b5d…`](https://stellar.expert/explorer/testnet/tx/b52a0b5d135fe6663fa502d57d039c7daee912bb1a3aab8fb6e713f004a07fec); `node web/scripts/buy-extras.ts` replays it with a new wallet and checks a stranger cannot reroute it; `web/test/qr-order.test.ts` | v1.6 |
| 30 | A chargeback proven to the contract blocks the buyer until they repay the seller (demo rail: the bank's record is simulated) | [`4703072e…`](https://stellar.expert/explorer/testnet/tx/4703072e638b86932f50d82e8a90e3544bcb0581f2a070c2864486971da78c89); tests `a_reversed_payment_blocks_the_buyer_until_they_repay`, `a_reversal_must_come_within_its_window`; [`docs/v16-testnet.md`](docs/v16-testnet.md) | v1.6 |
| 31 | An underpaid order releases the share that was paid | [`c22ceb32…`](https://stellar.expert/explorer/testnet/tx/c22ceb3218af96ef716302a1f897546381d716c824b4ff4b966a3ff5533a67ca); test `an_underpaid_order_releases_the_share_that_was_paid` | v1.6 |
| 32 | History on one rail does not raise the limit on another | test `a_rails_history_raises_the_limit_on_that_rail_only`; `/api/account?a=G…` lists each rail's limit | v1.6 |
| 33 | A rail can require claims from several attestors, each with its own session, and a Trustless Work escrow can be proven tranche by tranche | tests `attestors_with_their_own_sessions_reach_the_threshold_together`, `each_milestone_is_paid_proven_and_resolved_on_its_own`; played with test keys in [`docs/v16-testnet.md`](docs/v16-testnet.md) | v1.6 |
| 34 | The buy page works in a real browser, on a phone-sized screen and a desktop one | `buy-page` job in [`live.yml`](.github/workflows/live.yml), [`ui-buy.mjs`](web/scripts/ui-buy.mjs) | v1.6 |
| 35 | USDC on Arc or Base can pay a local QR code: Circle's forwarder mints it to the anchor's payout account under an id of that quote's own | QR payment [`c82f252b…`](https://stellar.expert/explorer/testnet/tx/c82f252b287920f7a523c54d8c281aee56f85396672e079515c871a8ca79fee7) (Gaian sandbox, 25 BRL); `arc-to-qr` job in [`live.yml`](.github/workflows/live.yml) | v1.6 |
| 36 | A QR payment whose outcome Horizon does not report is neither paid twice nor refunded while it may still land | `web/test/submit.test.ts`; [`docs/lessons.md`](docs/lessons.md) | v1.6 |
| 37 | Anyone can try to take 25 testnet USDC with a false payment claim; the rail's attestor key is Reclaim's, and the payee is at a reserved TLD, so no honest payment wins it | offer #3, listed in [`0aba30b9…`](https://stellar.expert/explorer/testnet/tx/0aba30b92ef704aa07c7ca22e6cf38b09a712d5314427bad26c1b687e543f019); [`/bounty`](https://titian-orbit.vercel.app/bounty); `buy-page` job in [`live.yml`](.github/workflows/live.yml) | v1.6 |
| 38 | A link asks someone else to pay a local QR code from their bank | [`/request`](https://titian-orbit.vercel.app/request); `web/test/ask-qr.test.ts`; `buy-page` job in [`live.yml`](.github/workflows/live.yml) | v1.6 |
| 40 | A large order can be paid in two tranches from the browser, each released on its own proof | [`tw-tranches.ts`](web/scripts/tw-tranches.ts) against the live site: releases [`b131eb82…`](https://stellar.expert/explorer/testnet/tx/b131eb82f931ba8037bf653ec18b778577172bb18c3f206624248abf1799bc95) and [`5da1fe2d…`](https://stellar.expert/explorer/testnet/tx/5da1fe2d8cb1901206d08220a01d9715498832f7ee9ce9df6ffee598b3b11fee) | v1.6 |
| 41 | The PayPal extension proves a payment in one click, from a logged-in sandbox account to USDC released | order #130, PayPal payment 2AU458321P798480B, [`d96d8d0b…`](https://stellar.expert/explorer/testnet/tx/d96d8d0bf6bda08f1a1ceb0f507ad667d9af47e5fa9dc42921b406e6f2cb214f), 37 s from click to settlement | v1.6 |
| 42 | The live contract accepts the signature Reclaim's public attestor put on a real PayPal sandbox payment, and refuses the same proof with one digit changed | the last two checks of `npm run judge`, or **Try the real PayPal proof** on [`/verify`](https://titian-orbit.vercel.app/verify): errors #13 (another order's proof, so signature and recipe passed) and #11 (signature). A simulation through [`contracts/probe`](contracts/probe/src/lib.rs), [`CACCCMRL…`](https://stellar.expert/explorer/testnet/contract/CACCCMRLELJ6OMRGDFEUV555I2VQVSWQZK3S6HLBHVDSJ5EFAYR3F6HI) | v1.7 |
| 43 | `titian-sdk` works from a page on another site | the `shop` check in [`ui-buy.mjs`](web/scripts/ui-buy.mjs), run by [`live.yml`](.github/workflows/live.yml) | v1.7 |
| 44 | People can stake USDC behind a seller; a panel ruling against the seller burns a quarter, and a stake leaves only after 14 days' notice | stake on the test network: [`e6ec1ce4…`](https://stellar.expert/explorer/testnet/tx/e6ec1ce48f7a75d5a6afa354cfd5f73ae0606eecfea9697d8695142620ad69e2), repeated by [`vouch.ts`](web/scripts/vouch.ts); the burn is covered by the contract's tests only (`cargo test -p titian-vouch`), since no panel has ruled against a backed seller | [`CDXSX44D…`](https://stellar.expert/explorer/testnet/contract/CDXSX44DCEFKUK3IB5JJHBXE55OEBEGGU3BGFEICEGZZ7CZXTWAH37IC) |

## Not claimed

- The proofs are zkTLS attestations checked with secp256k1 recovery, not a ZK circuit verified on Soroban.
- The "Titian Demo Bank" rail is simulated: its attestor is a test key the contract trusts for that rail only.
- The PayPal extension has been run end to end by us, once, in a test Chromium. Nobody outside the team has installed it.
- No live rail uses more than one attestor, and nobody outside the team runs one for Titian.
- Fystack and Gaian move sandbox money. Nothing here runs on mainnet.
