# Titian

[![ci](https://github.com/PugarHuda/titian-orbit/actions/workflows/ci.yml/badge.svg)](https://github.com/PugarHuda/titian-orbit/actions/workflows/ci.yml)
[![live: judge run + SDF anchor tests + wallet journeys](https://github.com/PugarHuda/titian-orbit/actions/workflows/live.yml/badge.svg)](https://github.com/PugarHuda/titian-orbit/actions/workflows/live.yml)

**Get USDC with the bank app you already use.** Titian is a peer-to-peer USDC anchor on Stellar. Sellers lock USDC in
a Soroban escrow. A buyer pays a seller with an ordinary bank transfer, proves the transfer with a zkTLS attestation,
and the contract checks that proof on-chain before it releases the USDC. To any Stellar wallet, Titian looks like a
normal SEP-24 anchor. The money behind it comes from people instead of a licensed company.

*Titian* is Indonesian for the narrow plank bridge you cross a river on.

## Check it yourself in one command

No keys, no accounts, no `.env`: a brand-new testnet wallet plays against the live anchor (Node 22.18+ or 24).

```bash
git clone https://github.com/PugarHuda/titian-orbit && cd titian-orbit/web && npm ci && npm run judge
```

```
PASS  SEP-1 stellar.toml lists SEP-10 and SEP-24 endpoints
PASS  SEP-10 challenge signed, session token issued
PASS  SEP-24 interactive deposit opened
PASS  order reserved in the escrow  intent #40: pay 4.72 EUR  https://stellar.expert/explorer/testnet/tx/913a3ad1…
PASS  forged proof refused: Pay 1 cent less than the order  contract rejected: payment amount too low
PASS  forged proof refused: Pay someone else, claim it anyway  contract rejected: payment went to the wrong recipient
PASS  forged proof refused: Reuse a proof made for another order  contract rejected: proof was made for another intent
PASS  forged proof refused: Replay a transfer from yesterday  contract rejected: payment is older than the intent
PASS  forged proof refused: Edit one byte of a signed record  contract rejected: proof not signed by a trusted attestor
PASS  honest proof verified on-chain, order settled  https://stellar.expert/explorer/testnet/tx/bfde3398…
PASS  USDC released to the wallet  4.9875000 USDC
PASS  SEP-24 transaction completed  completed
PASS  real PayPal proof: Reclaim's signature accepted by the contract  signature and recipe accepted; refused because the proof belongs to another order
PASS  same proof, one digit changed: refused  refused at the signature: no attestor trusted on this rail signed these bytes
14/14 checks passed
```

The first twelve use a demo bank whose test key is ours. The last two do not: Reclaim's public attestor signed that proof of a
PayPal sandbox payment, and your machine asks the live contract about it directly. [`CLAIMS.md`](CLAIMS.md) maps each claim to a transaction, a contract function or a
test. In a browser, https://titian-orbit.vercel.app/judge plays the whole product in one button.

![Buy page](docs/buy.png)

## Who built what, and when

Titian was first submitted to the **Build Your Bridge** hackathon, up to contract v1.4. That submission is the tag
[`byb-submission`](https://github.com/PugarHuda/titian-orbit/tree/byb-submission) and stays online unchanged. Everything
below was built after it, during **Stellar Hacks: Full Orbit**:
**[see the diff](https://github.com/PugarHuda/titian-orbit/compare/byb-submission...main)**.

- **Pay by bank, receive on another chain.** The escrow's settlement burns the USDC through a Circle CCTP v2 hook and it
  arrives on Base or Arc. USDC comes back the other way too, with fast transfer.
- **A wallet with no app.** A passkey smart account (`C…`) with no XLM and no trustline, SEP-45 sign-in, a recovery key.
- **Pay a QR code from your bank.** The USDC a bank transfer releases pays a local QR (PIX, QRIS, VietQR…) straight from
  the escrow: 4.60 EUR in, 25 BRL out, released in [`6feda47d…`](https://stellar.expert/explorer/testnet/tx/6feda47dd246fc045b544cbde115fe47c8db636fcf6cd5753d0c4e1d10457488) and paid in [`b52a0b5d…`](https://stellar.expert/explorer/testnet/tx/b52a0b5d135fe6663fa502d57d039c7daee912bb1a3aab8fb6e713f004a07fec).
- **Contract v1.8.** Up to v1.7 a contract that raised a dispute could retry until its own jurors were drawn. We found it,
  wrote the attack as a test, and now a [drand](https://drand.love) round nobody has seen yet draws them. Also: a rail that
  stops itself when a forged proof takes its canary offer, an hourly cap per rail, and price managers ([docs/v18.md](docs/v18.md)).
- **A large order in two bank transfers, from a seller's own wallet**, through a Trustless Work escrow that releases,
  refunds and checks each half by itself ([docs/how-it-works.md](docs/how-it-works.md#large-orders-trustless-work-escrows-released-by-a-titian-proof)).
- **An experiment: private payment proofs.** A ZK circuit that hides the payee and payment id while the contract still
  checks the attestor's signature. Measured, not used by the app ([docs/private-proofs.md](docs/private-proofs.md)).
- **Contract v1.7.** The rules of v1.6 with storage that costs 17 times less, made on the day testnet's rent rose past what
  one transaction can pay ([docs/roadmap.md](docs/roadmap.md#storage-rent-and-why-orders-cost-more-on-testnet-since-2026-12-22)).
- **Contract v1.6.** Chargebacks proven on-chain that block the buyer until they repay, underpaid orders released in
  part, limits per payment rail, one claim from several attestors, Trustless Work escrows in tranches ([docs/v16.md](docs/v16.md)).
- **PayPal proof in the browser.** An [extension](extension) finds the payment and proves it, with no terminal: order #130 settled
  37 seconds after one click, in [`d96d8d0b…`](https://stellar.expert/explorer/testnet/tx/d96d8d0bf6bda08f1a1ceb0f507ad667d9af47e5fa9dc42921b406e6f2cb214f).
- **Contract v1.5.** A second oracle (RedStone and Reflector) that pauses orders on a depeg, payout to an exchange
  deposit (`M…`/`W…`), cargo-fuzz in CI, an attested build named in the Stellar Registry.
- **Buy USDC on any website:** one script tag, [`embed.js`](web/public/embed.js).
- **PayPal, for real.** A PayPal sandbox payment proven by Reclaim's public attestor settled order #79 on v1.8 in
  [`e47c4f11…`](https://stellar.expert/explorer/testnet/tx/e47c4f112b88496ac87f163f5710ed72b87a3d185a3fc2e1fd8d9a46cf7c0306).

- **Pay my QR.** [`/request`](https://titian-orbit.vercel.app/request) turns a PIX, QRIS or VietQR code into a link; whoever
  opens it pays from their own bank, and the code gets paid.
- **Who you trust, rail by rail.** [`/rails`](https://titian-orbit.vercel.app/rails) says who signs each rail's proofs, what a proof
  shows, what can still go wrong, and puts a real PayPal proof in front of the live contract on every load ([`contracts/probe`](contracts/probe/src/lib.rs)).
- **Back a seller you know.** On [`/back`](https://titian-orbit.vercel.app/back) people put USDC behind a new seller, and buyers see it. Each panel
  ruling against that seller burns a quarter, paid to nobody, so a staged dispute earns nothing ([`contracts/vouch`](contracts/vouch/src/lib.rs)).
- **A shop in one file.** [`shop.html`](https://titian-orbit.vercel.app/shop.html) takes a bank transfer and gets USDC with [`titian-sdk`](sdk), from any site.
- **Take a bank payment in your own contract.** [`contracts/verifier`](contracts/verifier/src/lib.rs) ([`CAAXU7G2…`](https://stellar.expert/explorer/testnet/contract/CAAXU7G2HU3S5JEVHJOGMPUJUHVVQE7VXZXKKQVASMUIUMFYP44ZV4RA)) reads a zkTLS payment proof for any
  Soroban contract: who was paid, how much, when, for which order. No admin and no storage; you name the attestors you trust. Example: a membership paid with PayPal,
  [`contracts/pass`](contracts/pass/src/lib.rs) ([`CA5VWFPI…`](https://stellar.expert/explorer/testnet/contract/CA5VWFPIZD6R4RGO5XNV7BNMLBVGUUWHDETO4DPBB657WXOMITO2PFFS)). Both are new, and only we have used them.
- **Plug-in contracts.** The escrow did not change for these two: an offer whose price falls until somebody buys ([`contracts/dutch`](contracts/dutch/src/lib.rs), [`CDTINLQP…`](https://stellar.expert/explorer/testnet/contract/CDTINLQPVWIZFDOCJKXYRAC4IIV4YKDKIMZCGRKPLZQP43EBOZ4SCK5H)),
  and an order that pays out USDC plus some XLM for fees, swapped on Soroswap ([`contracts/swap-hook`](contracts/swap-hook/src/lib.rs), [`CD6N32TA…`](https://stellar.expert/explorer/testnet/contract/CD6N32TAOMDXK5YUVMHQAFX4NDTYBBUUTPSUVUNR7DCBBUNFWGALJHSJ)). A seller starts the first under "Price managers" on [`/sell`](https://titian-orbit.vercel.app/sell); the second is an option on [`/buy`](https://titian-orbit.vercel.app/buy).
- **Break it and keep the money.** [`/bounty`](https://titian-orbit.vercel.app/bounty) holds 25 testnet USDC for anyone who
  gets a false payment claim past the contract, on a rail whose signing key we do not have.

Each item with its code and transactions: [docs/whats-new.md](docs/whats-new.md).

## How it works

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

- **Buy:** pay a seller from your own bank or PayPal. The contract rebuilds the attested claim, recovers the attestor's
  key, and checks the amount, payee, currency, time, order id and that the payment was never used, then releases the USDC.
- **Sell or withdraw:** your USDC becomes a cash-out offer in your own name; a local buyer pays your bank and takes it.
- **When a proof is impossible:** a staked, randomly drawn 2-of-3 jury with sealed votes, appeals and slashing decides.
- **Any Stellar wallet** sees an ordinary anchor: SDF's anchor test suite runs against the live site every 6 hours.

Trust model, limits, disputes and remittances in detail: [docs/how-it-works.md](docs/how-it-works.md).

## What is real

| Part | Status |
|---|---|
| Soroban escrow + on-chain proof check (v1.8.0, attested build, in the Stellar Registry) | **Real**, Stellar testnet |
| Jurors drawn by a drand round, checked on-chain (BLS12-381) | **Real**, testnet; the juror pool is the team's |
| Second oracle: USDC peg on RedStone + Reflector CEX, EUR cross-checked on Reflector's EURC pipeline | **Real**, testnet feeds |
| Pay by bank, receive USDC on Base Sepolia or Arc (Circle CCTP v2 + forwarding service) | **Real**, testnet |
| USDC from Arc or Base into a Stellar account (Circle CCTP v2 + Circle's CctpForwarder) | **Real**, testnet |
| Payout to an exchange deposit (muxed `M…` account or `W…` contract address, CAP-67/CAP-84) | **Real**, testnet |
| Passkey smart wallet (Smart Account Kit) + SEP-45 sign-in | **Real**, testnet; the kit itself is unaudited |
| SEP-1/6/10/12/24/31/38 anchor | **Real**, SDF's anchor test suite runs against it on a schedule ([live.yml](.github/workflows/live.yml)) |
| Reflector FX (price band), Trustless Work escrow | **Real**, testnet |
| Fystack MPC treasury + policy, Gaian QR payouts (PIX, VietQR, QRIS, QR Ph, PromptPay) | **Real APIs**, sandbox money |
| PayPal rail proven by Reclaim's public attestor | **Real**, PayPal sandbox |
| Pay by bank, and the USDC pays a local QR code (Gaian) | Escrow release **real**, testnet; QR payout is Gaian's **sandbox** |
| Chargeback proof (`prove_reversal`) | Contract **real**; the bank's reversal record is **simulated** (demo rail only) |
| "Titian Demo Bank" rail (the one `npm run judge` uses) | **Simulated**: a test attestor key, trusted only for that rail |
| Order book liquidity | Seeded by the team (testnet) |

The proofs are zkTLS attestations (Reclaim) checked on-chain with secp256k1 recovery, **not** a ZK circuit (the one in [`zk/`](zk) is an experiment the app does not use). Known limits and
open risks: [docs/real-vs-simulated.md](docs/real-vs-simulated.md).

## On-chain

- App and anchor home domain: `titian-orbit.vercel.app` (Stellar testnet)
- Escrow v1.8: [`CB34DL53APIQVU3TPM3AAXO2ESZN4RQOAODGPEL7X7QZTW4TRTA3UDB7`](https://stellar.expert/explorer/testnet/contract/CB34DL53APIQVU3TPM3AAXO2ESZN4RQOAODGPEL7X7QZTW4TRTA3UDB7),
  Registry name `unverified/titian-ramp`, WASM built and signed by CI from tag
  [`v1.8.0`](https://github.com/PugarHuda/titian-orbit/releases/tag/v1.8.0):
  `gh attestation verify titian-ramp_v1.8.0.wasm -R PugarHuda/titian-orbit`
- Escrow v1.7, until 2026-12-30: [`CBHIDPNA…`](https://stellar.expert/explorer/testnet/contract/CBHIDPNA2ZPH5YHLXFFEBHEMBR7GTCNEPKRMWNYAGIXQOQE3CTI6IJBK)
- Escrow v1.6, until 2026-12-22, with that week's orders: [`CCNG43OD…`](https://stellar.expert/explorer/testnet/contract/CCNG43ODYFTWANQTSDJJEANOV22DHSSDMEIIC6IFWCURLUNMHJNO3GYB)
- Demo video (2:01): https://youtu.be/OrrhOFZodB0

## Run it

```bash
cargo test                                   # contract tests
cd web && npm ci && npm test                 # web unit tests
node scripts/env-local.mjs && npm run dev    # http://localhost:3000 with fresh testnet keys
```

Build, deploy and journey commands: [`AGENTS.md`](AGENTS.md) and [docs/try-it.md](docs/try-it.md).

## Read more

| | |
|---|---|
| [Try every feature](docs/try-it.md) | three-minute tour, by hand or by script |
| [Test it for us](docs/testers.md) ([Indonesian](docs/testers.id.md)) | ten minutes, six tasks, what to write down |
| [Take a PayPal payment in your own contract](docs/use-the-verifier.md) | from an empty folder to a deployed contract that uses the verifier |
| [Run the second attestor](docs/run-an-attestor.md) | one container, so no single signer has to be trusted |
| [Who it is for](docs/users.md) | the problem, the users, the numbers behind them |
| [Similar projects](docs/similar.md) | who else does this, and where they are ahead |
| [How it works](docs/how-it-works.md) | contract checks, safety nets, who can do what |
| [Stellar features used](docs/stellar-features.md) | SEPs, CAPs and partner protocols |
| [CCTP](docs/cctp.md) · [Fystack and Gaian](docs/fystack-gaian.md) · [Anchor](docs/anchor.md) | integration details |
| [Contract v1.6](docs/v16.md) and its [testnet run](docs/v16-testnet.md); [v1.5](docs/v15.md) and [its run](docs/v15-testnet.md) | what changed, with transactions |
| [Security review](docs/security-review.md) · [Lessons](docs/lessons.md) · [Surviving a storage-rent spike](docs/storage-rent.md) · [Roadmap](docs/roadmap.md) | findings, notes, what is left |

```
contracts/ramp/        Soroban escrow (Rust, soroban-sdk 30) + 74 tests
  src/lib.rs           offers, intents, fulfill, panel disputes, bonds, remittances, limits, fee, Reflector band, SEP-24 status
  src/proof.rs         claim digest, JSON field reader, decimal parser (pure, no_std)
  src/test.rs          signed-claim tests incl. a real Reclaim production proof, and the escrow invariant fuzz test
web/                   Next.js 16 app: buyer + seller UI and the SEP-1/6/10/12/24/31/38 anchor
  src/lib/anchor.ts    SEP-10 challenges, JWT, stateless SEP-24 transactions
  src/lib/quotes.ts    SEP-38 pricing from live offers
  src/lib/seal.ts      payee hash + AES-GCM sealing for the anchor
  src/lib/demoAttest.ts demo-rail attestor (Reclaim-format claims)
  src/lib/sponsor.ts   sponsored account + trustline (CAP-33)
  src/lib/payQr.ts     SEPA (EPC) and Pix QR payloads
  scripts/             seed, smoke test, SEP-24 wallet simulator, panel vote
extension/             Chrome extension: the PayPal proof in one click
contracts/vouch/       USDC staked behind sellers, burned in part when the panel rules against them
contracts/verifier/    reads a payment proof for any other contract
contracts/pass/        example that uses the verifier: a membership paid with PayPal
contracts/dutch/       an offer whose price falls until somebody buys
contracts/swap-hook/   part of an order's USDC becomes XLM for fees, on Soroswap
contracts/probe/       asks the live escrow about a proof, in simulation only
sdk/                   a small JavaScript client for wallets and apps
scripts/deploy-testnet.sh   build, test, deploy, seed
```

Stellar testnet, December 2026 and January 2027.

## Licence

[MIT](LICENSE)
