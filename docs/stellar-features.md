# Stellar features used

| Feature | Where |
|---|---|
| Soroban smart contract (escrow, intents, panel disputes, seller bonds, reputation, buyer limits, remittances, SEP-24 status) | `contracts/ramp` |
| Sponsored reserves (CAP-33) | new buyers get a USDC trustline with 0 XLM (`web/src/lib/sponsor.ts`) |
| Contract events | `/receipts`, read with `getEvents` |
| Soroban host crypto: `keccak256`, `secp256k1_recover` | zkTLS claim verification, payee hash |
| Reflector oracle (forex feed: `prices` time-weighted average, `lastprice` fallback, `decimals`) | price band on offers and intents; `fair_price` view |
| Stellar Asset Contract for Circle testnet USDC (`transfer`, `try_transfer`) | escrow transfers, protocol fee |
| Trustless Work single- and multi-release escrows (REST API, XDR signed by each role; contract-to-contract `get_escrow` and `resolve_dispute`) | large orders, released after `prove_escrow`, disputes settled by `resolve_escrow` (`web/src/lib/tw.ts`, `contracts/ramp/src/tw.rs`) |
| SEP-1 `stellar.toml`, SEP-10 web auth, SEP-12 customer, SEP-24 interactive deposit, SEP-38 quotes | `web/src/app/.well-known`, `auth`, `kyc`, `sep24`, `sep38` |
| Classic path payments on the DEX | "Get testnet USDC" for sellers |
| Stellar Wallets Kit (Varial, formerly Freighter, xBull, Albedo, Lobstr, Hana, …) | sellers sign `create_offer`, `close_offer`, `seller_release`, `dispute`, `add_evidence`; jurors sign `join_panel`, `leave_panel` and `vote` |
| SEP-31 receive, classic payments with hash memos, account data entries | `web/src/app/sep31`, `web/src/lib/sep31.ts` |
| Fystack MPC wallet on Stellar testnet (Ed25519 API key, policies, approvals, webhooks) | the anchor's treasury: cash-out USDC lands in MPC custody, refills of the hot account follow a written policy (`web/src/lib/fystack.ts`, `web/src/lib/treasury.ts`) |
| Gaian v2 API (PIX QR, `chainId` 148, USDC on Stellar) | spend the USDC at any PIX merchant: Gaian builds the Stellar payment, the buyer signs it (`web/src/lib/gaian.ts`) |
| Fee and reserve sponsorship | a buyer never pays a Soroban fee: the anchor submits the reserve, proof and dispute transactions, and CAP-33 sponsors a new buyer's trustline. In judge mode the test wallet signs only its SEP-10 challenge and classic payments |
| Muxed addresses (CAP-67, CAP-84): the ledger's own record of what a payment is for | the escrow, or Circle's CctpForwarder, pays the anchor's account under an id of the order or quote, and that USDC pays the buyer's QR code (`web/src/lib/treasury.ts`) |
| Circle CCTP v2 in both directions, through a settlement hook and Circle's CctpForwarder | `contracts/cctp-hook`, `web/src/lib/cctp.ts` |
| SEP-45 and passkey smart accounts (Smart Account Kit) | `web/src/lib/sep45.ts`, `web/src/lib/smartwallet.ts` |
| Stellar Registry | contract and WASM named `unverified/titian-ramp`, version 1.7.0 |
| The anchor's SEP-1 `SIGNING_KEY` as an attestation key | `/api/attest?a=G…`: an account's seller and buyer record, signed, so another app can check it without reading Soroban |

**Any anchor can gate an offer.** `gate` is just an address: a seller can name another SEP-10 anchor instead of
Titian's, and that anchor co-signs (and rate-limits) the orders on it with its own KYC. The contract does not know or
care which anchor it is, so Titian's escrow can sit behind several anchors at once without any change.

**Oracle coverage, checked on 2026-12-20:** `/api/fair` returns a live Reflector rate for all eight corridors (EUR
0.934, GBP 0.782, BRL 5.67, MXN 19.99, ARS 1623, CHF 0.868, CAD 1.443, THB 34.2 per USDC). IDR has no feed, which is
why there is no IDR rail.
