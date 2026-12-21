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
12/12 checks passed
```

Every line prints its testnet link. [`CLAIMS.md`](CLAIMS.md) maps each claim in this README to a transaction, a
contract function or a test; [`AGENTS.md`](AGENTS.md) has the build, test and deploy commands.

| Part | Status |
|---|---|
| Soroban escrow + on-chain proof check (v1.5.0, attested build, in the Stellar Registry) | **Real**, Stellar testnet |
| Second oracle: USDC peg on RedStone + Reflector CEX, EUR cross-checked on Reflector's EURC pipeline | **Real**, testnet feeds |
| Pay by bank, receive USDC on Base Sepolia or Arc (Circle CCTP v2 + forwarding service) | **Real**, testnet |
| USDC from Arc or Base into a Stellar account (Circle CCTP v2 + Circle's CctpForwarder) | **Real**, testnet |
| Payout to an exchange deposit (muxed `M…` address) | **Real**, testnet |
| Passkey smart wallet (Smart Account Kit) + SEP-45 sign-in | **Real**, testnet; the kit itself is unaudited |
| SEP-1/6/10/12/24/31/38 anchor | **Real**, SDF's anchor test suite runs against it on a schedule ([live.yml](.github/workflows/live.yml)) |
| Reflector FX (price band), Trustless Work escrow | **Real**, testnet |
| Fystack MPC treasury + policy, Gaian QR payouts (PIX, VietQR, QRIS, QR Ph, PromptPay) | **Real APIs**, sandbox money |
| PayPal rail proven by Reclaim's public attestor | **Real**, PayPal sandbox |
| "Titian Demo Bank" rail (the one `npm run judge` uses) | **Simulated**: a test attestor key, trusted only for that rail |
| Order book liquidity | Seeded by the team (testnet) |

Honest labels: the proofs are zkTLS attestations (Reclaim) verified on-chain with secp256k1 recovery, not a ZK
circuit verified on Soroban; the passkey wallet derives a Stellar key with WebAuthn PRF, not a smart wallet.

- Live app: https://titian-orbit.vercel.app (Stellar testnet). Judge mode, the whole product in one button:
  https://titian-orbit.vercel.app/judge
- Anchor home domain for wallets: `titian-orbit.vercel.app`
- Escrow contract (v1.5, the app's): [`CAYBCZ5M6JYWWTDIACO5SXGHNKXDDO5DW727KOZJJRS6ZX5HVLSTOWNL`](https://stellar.expert/explorer/testnet/contract/CAYBCZ5M6JYWWTDIACO5SXGHNKXDDO5DW727KOZJJRS6ZX5HVLSTOWNL).
  Its WASM (sha256 `17b0e266…8d93be11`) is the one the release workflow built from tag
  [`v1.5.0`](https://github.com/PugarHuda/titian-orbit/releases/tag/v1.5.0), with `source_repo` in its metadata:
  `stellar contract fetch --id CAYBCZ5M… --network testnet -o x.wasm && sha256sum x.wasm`. Its build provenance is signed:
  `gh attestation verify titian-ramp_v1.5.0.wasm -R PugarHuda/titian-orbit`. New in v1.5:
  [docs/v15.md](docs/v15.md); played on testnet: [docs/v15-testnet.md](docs/v15-testnet.md).
- Named in the Stellar Registry: contract `unverified/titian-ramp` → `CAYBCZ5M…`, WASM `titian-ramp@1.5.0` → `17b0e266…`
  (https://testnet.rgstry.xyz/contracts/unverified/titian-ramp). Check it: `stellar registry fetch-contract-id unverified/titian-ramp --network testnet`.
- The previous release's contract, v1.4 [`CAZOT6X7…`](https://stellar.expert/explorer/testnet/contract/CAZOT6X7PXNCGSGPYICAKTTIPWVBGZ6HJYROKKFMZXY2JQFUJRGM6JF4)
  (tag [`v1.4.0`](https://github.com/PugarHuda/titian/releases/tag/v1.4.0), attested).
- Demo video (2:14, v1.5 on the live site: passkey wallet, CCTP to Arc and back, proof verifier): https://youtu.be/slmZGCnSxmA
- Older recordings (v1.4, same product): 3:55 https://youtu.be/i2C5Jz8aRuI ·
  judge mode in 86 s https://youtu.be/nLsOD7AY-Z4

## What is new in v1.5

| What | Where |
|---|---|
| `npm run judge`: one command from a clean clone re-checks the anchor, the five forged-proof refusals and one on-chain settlement | [`web/scripts/judge.ts`](web/scripts/judge.ts) |
| Its own deployment, home domain and scheduled live checks (judge run, SDF anchor tests, wallet journeys) | https://titian-orbit.vercel.app, [`live.yml`](.github/workflows/live.yml) |
| **Pay by bank, receive USDC on Base.** A CCTP hook contract the escrow calls at settlement burns the buyer's USDC through Circle CCTP v2; Circle's forwarder mints it on Base Sepolia, so the buyer needs no EVM gas. Played through the live escrow: settlement [`e51cd5db…`](https://stellar.expert/explorer/testnet/tx/e51cd5db8c140f63d5df723ef950e28403f3e034375e9d8fa415b0953e10c1bb), Base mint [`0x38689e69…`](https://sepolia.basescan.org/tx/0x38689e690d6054b96e04dfc1fa2c80ad5a8ac9633827af75aea3dd847f21c269). `npm run cctp` replays it. On https://titian-orbit.vercel.app/buy, after reserving, open **Receive the USDC on Base instead**: it works from the 0-XLM test wallet, because the anchor relays both calls and the buyer signs only their authorizations | [`contracts/cctp-hook`](contracts/cctp-hook), [`docs/cctp.md`](docs/cctp.md), hook [`CBBLIPVP…`](https://stellar.expert/explorer/testnet/contract/CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q) |
| **And USDC in from Arc or Base.** A seller holding USDC on another chain burns it towards Stellar with Circle's CctpForwarder as mint recipient and caller and their Stellar address in the hook data. Once Iris attests it, Titian's anchor submits the forwarder's `mint_and_forward` (it needs no one's signature), so a wallet with no XLM receives it too. The server reads the destination, caller and recipient from the message bytes it submits. `npm run cctp:in` plays a round trip with no keys and no faucet: order #22 on v1.5 settled to Arc [`bf6324ff…`](https://stellar.expert/explorer/testnet/tx/bf6324ff66f03018ce1ea10baf5237166e9de1609864f04207ae7b7ce26d62d7), Arc mint [`0x445bfbdd…`](https://testnet.arcscan.app/tx/0x445bfbddc696856c7a6065ead887f0712b4b5d28077ee467f7121475922478e8), burned back on Arc [`0xd2ecb42d…`](https://testnet.arcscan.app/tx/0xd2ecb42d4f681d424ae386a198a16ec196e661621b997b59f5c36d9897eb7580), received on Stellar [`1c00ea63…`](https://stellar.expert/explorer/testnet/tx/1c00ea635539d78adc2c2a0aafa7dd498c6c9f2cf13b40196fb66232da27fe50): 4.759315 USDC. On `/sell`, open **Bring USDC from Arc or Base** (an EVM wallet signs the burn) | [`cctp.ts`](web/src/lib/cctp.ts), [`/api/cctp`](web/src/app/api/cctp/route.ts), [`cctp-in.ts`](web/scripts/cctp-in.ts), [`docs/cctp.md`](docs/cctp.md) |
| **Escrow v1.5: a second oracle.** Every order checks the USDC peg on RedStone and Reflector CEX (every fresh source within 1% of 1.00, at least one fresh), and EUR against a second Reflector pipeline (EURC, 2%). A missing quorum, a divergence or a depeg refuses new orders and listings (errors 47-49); settlement of an order already paid never waits on a feed. On testnet: a 1 bps bound refused a reservation with error 48 ([guard `0c201c75…`](https://stellar.expert/explorer/testnet/tx/0c201c750cc803cf45fbdb50aebf77e34b06b690e81b878f5503bd40db146029)) | [`oracle.rs`](contracts/ramp/src/oracle.rs), [docs/v15-testnet.md](docs/v15-testnet.md) |
| **Paid straight to an exchange deposit (CAP-67 muxed).** `set_payout` names an `M…` address; the USDC transfer event carries its memo id: [`8a96305d…`](https://stellar.expert/explorer/testnet/tx/8a96305d989a9f2333352b01c08153590fa123ad0be505aa499301daa7d30987) (id 424242). On the buy page, after reserving, open **Send the USDC to an exchange deposit instead**; it works from the 0-XLM test wallet too: settlement [`4a3b2ee9…`](https://stellar.expert/explorer/testnet/tx/4a3b2ee9e9671986e9d6788ba3d027d066803b821c06367e5725e4ded38941da) | [`lib.rs` `set_payout`](contracts/ramp/src/lib.rs), [`/api/payout`](web/src/app/api/payout/route.ts) |
| **Fuzzing.** cargo-fuzz drives random action sequences against four invariants (escrow balance fully accounted for, no negative offer, USDC conserved, no order while the oracle refuses); CI runs it 240 s on every push, and 12 seeded runs play in `cargo test` | [`harness.rs`](contracts/ramp/src/harness.rs), [`fuzz/`](contracts/ramp/fuzz) |
| **No wallet app: a passkey smart wallet.** "Passkey wallet" on `/buy` creates an OpenZeppelin smart account (Smart Account Kit, stellar-accounts v0.8.0) whose signer is the device's passkey; the anchor pays its deployment, and a `C…` account holds USDC with no trustline and no XLM. Sign-in is SEP-45 against SDF's reference web-auth contract ([`CCQYB3NT…`](https://stellar.expert/explorer/testnet/contract/CCQYB3NTEDFRFKQ7X3AYKWA3BDMQTRAFELSZV6J3BXWUAUKABDQPGV44), release v0.1.3, the wasm hash deployed on pubnet). The CCTP route and the exchange-deposit payout are passkey-signed too. On the live site: wallet deployed [`309bd5b4…`](https://stellar.expert/explorer/testnet/tx/309bd5b4e2346abf0068553726f9acc4ce47ed5588934b215800883c637b6b6a), its passkey-signed order paid to an `M…` address [`05b772f7…`](https://stellar.expert/explorer/testnet/tx/05b772f79e86cb48e4871fd574faf6641fa94469f74a49e17f3f3d8b10a29583). Smart Account Kit is unaudited: testnet only | [`smartwallet.ts`](web/src/lib/smartwallet.ts), [`sep45.ts`](web/src/lib/sep45.ts), [`/api/smartwallet`](web/src/app/api/smartwallet/route.ts) |
| `AGENTS.md` and `CLAIMS.md` | [`AGENTS.md`](AGENTS.md), [`CLAIMS.md`](CLAIMS.md) |

**At a glance**
- **Buy:** pay a seller from your own bank or PayPal; a zkTLS proof of that transfer, checked on-chain, releases the USDC.
- **Sell or withdraw:** your USDC becomes a cash-out offer in your own name; a local buyer pays your bank and takes it.
  Through SEP-24 withdraw too, with no custody by the anchor.
- **When a proof is impossible:** a staked, randomly drawn 2-of-3 jury with appeals, bonds and slashing decides.
- **Any Stellar wallet** sees an ordinary anchor: SDF's anchor test suite runs against the live site every 6 hours
  on SEP-1, 6, 10, 12, 24, 31 and 38: 128 pass, 0 fail.
- **Real rail:** a PayPal (sandbox) payment, proven by Reclaim's public attestor, settled on contract v1.3.1 (order #7, before the v1.4 switch).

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

![Buy page](docs/buy.png)

## Three minutes, for judges

**One minute instead:** https://titian-orbit.vercel.app/judge → **Run the whole tour**. It plays a new user on testnet:
a test wallet reserves a seller's USDC, tries the five attacks below (the contract refuses each and names the
check), settles with a proof, opens a dispute on a second order, cashes out through SEP-6, and spends USDC on a
Brazilian PIX QR code through Gaian, twice: once straight from the wallet, once through the anchor's Fystack MPC
treasury (deposit, Gaian payout, policy-governed refill), linking every transaction. It first asks the anchor to top
up the EUR float from a demo seller when it runs low, and at the end the test wallet pays its leftover USDC back to the
seller, so judges running it at the same time do not drain the book. A recording of one run (86 s, no narration): https://youtu.be/nLsOD7AY-Z4 (also [`docs/judge-mode.mp4`](docs/judge-mode.mp4)). The steps
below do the same by hand.

1. https://titian-orbit.vercel.app/buy → **Test wallet** → **Reserve 10 USDC**.
2. Open **Try to cheat the contract first** and press each attack: the contract names the check that failed.
3. **Send … and prove it**: the USDC arrives, and the page links the settlement transaction and the signed record.
4. Back on the card, **Large order? Lock it in a Trustless Work escrow**: open one, then **prove it and release**.
5. `/stats` checks live that the contract holds every USDC it owes; `/disputes` shows the jury and its appeals.
   `/verify` re-checks any Reclaim claim in your browser (hash, signature, and the rail the contract has on record):
   press **Try the real PayPal proof**.
6. `cargo test` in `contracts/ramp` (52 tests) verifies three real Reclaim proofs. Two of them were made on 2026-12-20
   against Reclaim's public attestor, and one of those is a PayPal payment.
7. **A real rail, end to end** (on contract v1.3.1, the app's until 2026-12-20; v1.4's offer #2 is the same PayPal rail): offer #2 sold USDC for PayPal (sandbox) dollars. Order #7
   was paid with a real 2.00 USD sandbox payment (`6KU7280522920972N`). Reclaim's public attestor proved it, the proof
   went through the site's public relay (`/api/reclaim/callback`, which holds no say over the result), and the
   contract checked it and released the USDC in tx
   [`d9bcbe70…`](https://stellar.expert/explorer/testnet/tx/d9bcbe708d936bbb2d9f30a881b36ddebbb72a3cf4d058a054881d174937014a).
   A signed claim for that payment is in [`docs/paypal-proof-7.json`](docs/paypal-proof-7.json); `/verify` checks it
   in the browser. (The first PayPal order, #0 on the previous deployment, settled in
   [`97f4e674…`](https://stellar.expert/explorer/testnet/tx/97f4e674899856cb5083e8c747f4347c6b4b8a538dc5e5d10837c69f1935343d).)
8. **Cash out, the way a wallet does it:** https://titian-orbit.vercel.app/withdraw → **Try it with a test wallet**. The page
   plays the wallet (Friendbot, 20 USDC from the DEX, SEP-10, SEP-24 withdraw), then you list the USDC as a cash-out
   offer to any account. The status line is what a wallet's `/transaction` poll returns; the next buyer in that
   currency is matched to your offer.

## The problem

Stellar wallets already know how to deposit fiat through anchors (SEP-24). In most countries, though, there is no
anchor. Running one takes a licence, banking partners and working capital. Meanwhile people in those countries
already hold bank and payment-app accounts, and some of them would happily sell USDC for local money.

Peer-to-peer trading fills that gap today on Telegram and in exchange P2P desks. Those desks have one weak point:
someone, either the counterparty or a moderator, has to decide whether the bank transfer really happened.

Titian moves that decision into a contract. The contract does not trust a screenshot. It accepts a signed record of
the transfer, taken straight from the payment provider's own TLS session.

## Who it is for

Three people the live build serves today, each on a rail that millions already use:

| Who | What they do on Titian | The rail |
|---|---|---|
| A worker in Europe sending money home | pays a seller in EUR and proves it; the USDC becomes a BRL offer the next local buyer pays straight to the family's Pix key | SEPA in, Pix out |
| A freelancer paid in USDC | pays a shop's QR code from a Stellar wallet (`/cashout`), no exchange account, no local buyer needed | PIX, VietQR, Indonesian QRIS, Philippine QR Ph, Thai PromptPay through Gaian |
| Anyone with spare USDC and a bank app | sells it to local buyers at the oracle rate plus a premium they choose, with no counterparty risk on their side | any bank a zkTLS provider covers |

Why these rails:

- Sending money abroad still costs about **6.4% of a $200 transfer** on average
  ([World Bank, Remittance Prices Worldwide](https://remittanceprices.worldbank.org)). Titian's contract fee is
  0.25%, and a seller's price must stay within 3% of the Reflector oracle rate.
- **Pix**: 142 million Brazilians, 93% of adults, made a Pix payment in April 2026
  ([Banco Central do Brasil via Mobile Time](https://www.mobiletime.com.br/noticias/14/05/2026/pix-142-mi-brasileiros/)).
  **QRIS**: 65.8 million users and 44.9 million merchants by June 2026, 97% of them small businesses
  ([Bank Indonesia via Antara](https://en.antaranews.com/news/428168/qris-reaches-6577-mln-users-accepted-by-4486-mln-merchants-bi)).
  A cash-out that ends in one of these QR codes reaches nearly every shop in both countries.
- People already trade stablecoins peer to peer: Brazil tops Chainalysis' 2026 adoption index, and coverage of the
  report puts stablecoins at about 96% of domestic P2P activity
  ([Crypto Briefing](https://cryptobriefing.com/brazil-first-chainalysis-crypto-adoption-index/)). Titian keeps that
  market and removes its weak point: the moderator who decides whether a transfer happened.

## How it works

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
| Private payee | The seller's IBAN / PIX key is not stored on-chain in the clear. The offer stores `keccak256(payee)`, which the contract matches against the proof, plus the payee sealed with AES-256-GCM for the anchor. The anchor reveals it only to the buyer who reserved. The settlement transaction does carry the buyer's transfer record, which names the recipient: hiding that as well needs the claim checked inside a SNARK, which is the next step (see below). |
| `seller_release` | If the proof service is down, the seller confirms the money arrived and releases the USDC by hand. |
| `dispute` / `vote` | The buyer (through the anchor), the caller or the seller freezes an open order. Both sides can attach notes on-chain (`add_evidence`: a bank reference, a payment time, a receipt's sha256). A panel of arbiters votes, and k matching votes (2 of 3 on testnet) execute. The panel can only send the order to the buyer or back to the seller, and a late valid proof still settles it. If the panel has not decided 7 days after expiry, anyone can return it to the seller, so a dispute cannot freeze liquidity forever. Open disputes, votes and notes are public at `/disputes`. Test: `panel_votes_and_slashes_the_bond`. |
| Seller bond | Listing an offer locks a bond on top of it (5% on testnet). When the panel rules for the buyer, 10% of the order moves from the seller's bond to the buyer, capped at the bond. A seller who ignores real payments pays for it, and their "disputes lost" count shows next to every offer. |
| Order rules per offer | Sellers set a minimum and maximum order size, and can require that every order is co-signed by the anchor (`gate`, as in ZKP2P's gating service). The anchor co-signs only after SEP-10 sign-in and a per-IP and per-account rate limit (shared across server instances in Upstash Redis), so bots cannot lock the seller's liquidity from fresh accounts. Test: `offer_rules_size_and_gate`. |
| Escrow invariant | A randomised test runs 600 steps of every entry point (offers, orders, proofs, releases, disputes, votes, expiries, withdrawals, remittances) and checks after each step that the contract's USDC balance equals the sum of every offer's available, locked and bond amounts plus juror stakes and the insurance pool. `/stats` runs the same check live against testnet. Test: `escrow_always_backs_every_offer`. |
| Juror pool | Anyone with a clean record can stake USDC (`join_panel`, 10 USDC on testnet) to sit on dispute panels. Each dispute draws 3 jurors with the Soroban PRNG, in proportion to stake, never the buyer, the caller or the seller, and the standing arbiters only fill empty seats. A juror is drawn only after an hour in the pool (days in production), so nobody can join just before disputing their own order, and a ruling always needs a majority of the drawn panel. A pool juror who votes against the ruling loses 10% of their stake to the pool jurors who voted with it (Kleros-style coherence), so the honest vote is the paying one. A juror cannot withdraw the stake while on an open case. The pool holds 30 jurors, so a dispute's ledger footprint stays bounded. When it is full, a stake at least 10% higher replaces the lowest-staked juror with no open case, who is refunded. Every stake stays locked for the warmup, so cheap accounts can neither lock the pool nor flush honest jurors out of it. Test: `staked_jurors_are_drawn_for_disputes`. |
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

<img src="docs/remit.png" width="380" alt="Send to someone's bank"> <img src="docs/pay.png" width="380" alt="Pay card with SEPA QR">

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

1. The seller deploys and funds the escrow through the Trustless Work API, then calls `register_escrow` on the
   Titian contract with the payment terms: rail, keccak(payee), currency and fiat due. The terms are keyed by the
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
the deploy, the funding and `register_escrow`, then gives you the buyer's link. Code: `web/src/lib/tw.ts`,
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

![Receipts page](docs/receipts.png)

### A stateless anchor (SEP-1, 6, 10, 12, 24, 31, 38)

Moved to [`docs/anchor.md`](docs/anchor.md) to keep this README short.


## Stellar features used

| Feature | Where |
|---|---|
| Soroban smart contract (escrow, intents, panel disputes, seller bonds, reputation, buyer limits, remittances, SEP-24 status) | `contracts/ramp` |
| Sponsored reserves (CAP-33) | new buyers get a USDC trustline with 0 XLM (`web/src/lib/sponsor.ts`) |
| Contract events | `/receipts`, read with `getEvents` |
| Soroban host crypto: `keccak256`, `secp256k1_recover` | zkTLS claim verification, payee hash |
| Reflector oracle (forex feed: `prices` time-weighted average, `lastprice` fallback, `decimals`) | price band on offers and intents; `fair_price` view |
| Stellar Asset Contract for Circle testnet USDC (`transfer`, `try_transfer`) | escrow transfers, protocol fee |
| Trustless Work single-release escrows (REST API, XDR signed by each role; contract-to-contract `get_escrow` and `resolve_dispute`) | large orders, released after `prove_escrow`, disputes settled by `resolve_escrow` (`web/src/lib/tw.ts`, `contracts/ramp/src/tw.rs`) |
| SEP-1 `stellar.toml`, SEP-10 web auth, SEP-12 customer, SEP-24 interactive deposit, SEP-38 quotes | `web/src/app/.well-known`, `auth`, `kyc`, `sep24`, `sep38` |
| Classic path payments on the DEX | "Get testnet USDC" for sellers |
| Stellar Wallets Kit (Varial, formerly Freighter, xBull, Albedo, Lobstr, Hana, …) | sellers sign `create_offer`, `close_offer`, `seller_release`, `dispute`, `add_evidence`; jurors sign `join_panel`, `leave_panel` and `vote` |
| SEP-31 receive, classic payments with hash memos, account data entries | `web/src/app/sep31`, `web/src/lib/sep31.ts` |
| Fystack MPC wallet on Stellar testnet (Ed25519 API key, policies, approvals, webhooks) | the anchor's treasury: cash-out USDC lands in MPC custody, refills of the hot account follow a written policy (`web/src/lib/fystack.ts`, `web/src/lib/treasury.ts`) |
| Gaian v2 API (PIX QR, `chainId` 148, USDC on Stellar) | spend the USDC at any PIX merchant: Gaian builds the Stellar payment, the buyer signs it (`web/src/lib/gaian.ts`) |
| Fee and reserve sponsorship | a buyer never pays a Soroban fee: the anchor submits the reserve, proof and dispute transactions, and CAP-33 sponsors a new buyer's trustline. In judge mode the test wallet signs only its SEP-10 challenge and classic payments |
| The anchor's SEP-1 `SIGNING_KEY` as an attestation key | `/api/attest?a=G…`: an account's seller and buyer record, signed, so another app can check it without reading Soroban |

**Any anchor can gate an offer.** `gate` is just an address: a seller can name another SEP-10 anchor instead of
Titian's, and that anchor co-signs (and rate-limits) the orders on it with its own KYC. The contract does not know or
care which anchor it is, so Titian's escrow can sit behind several anchors at once without any change.

**Oracle coverage, checked on 2026-12-20:** `/api/fair` returns a live Reflector rate for all eight corridors (EUR
0.934, GBP 0.782, BRL 5.67, MXN 19.99, ARS 1623, CHF 0.868, CAD 1.443, THB 34.2 per USDC). IDR has no feed, which is
why there is no IDR rail.

## Try it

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

## Gaian: pay any PIX QR code with the USDC (sponsored track)

A buyer who got USDC on Titian can spend it at a shop without selling it back first: Titian quotes a PIX QR code
through [Gaian](https://gaian.network)'s v2 API and the buyer's wallet signs the USDC payment Gaian builds.

1. `POST /api/v2/users`, `/users/{id}/wallets` (the buyer's Stellar address), `/users/{id}/kyc`, then poll
   `/users/{id}/markets` until `BR` is `APPROVED`. One Gaian user per Stellar account, cached for 30 days.
2. `POST /api/v2/quote` with the QR string, `chainId: 148` (Stellar) and `settlementCurrency: "USDC"`, then
   `POST /api/v2/orders`, which returns an unsigned Stellar transaction with Gaian's memo.
3. The wallet signs and submits it; `POST /api/v2/orders/{id}/verify` with the hash, then `GET /api/v2/orders/{id}`
   until it is `completed`.

Every request is HMAC-SHA256 signed ([`web/src/lib/gaian.ts`](web/src/lib/gaian.ts), test in
[`web/test/rules.test.ts`](web/test/rules.test.ts)); the route is [`/api/gaian`](web/src/app/api/gaian/route.ts),
behind a SEP-10 session and a rate limit. Judge mode runs it as its last step. On 2026-12-20 it paid Gaian's 25 BRL
sandbox PIX code with 4.79 USDC in
[`153fed9f…`](https://stellar.expert/explorer/testnet/tx/153fed9f4e8013dbfebbb4e6339a3d4726e5ceffb10a606233e6ae756336b5e4),
and Gaian reported the order `completed`. **Simulated:** Gaian's sandbox fakes the PIX payout and the KYC (the app
sends Gaian's test identity, and refuses to outside the sandbox, where the user goes through Gaian's hosted KYC).

## Fystack + Gaian: cash out to any QR code through the anchor's treasury (sponsored track)

https://titian-orbit.vercel.app/cashout (75 s recording of one full run, no narration: https://youtu.be/2umRwpUBtz8). Paste a PIX, VietQR, Indonesian QRIS, Philippine QR Ph or Thai PromptPay code (or leave it empty for a sample code) and
pay it with USDC. No local buyer is needed, and the anchor never holds the user's USDC in a hot key:

```
wallet ──USDC + memo──▶ Fystack MPC treasury ──(policy)──▶ anchor hot account ──Gaian order XDR──▶ Gaian ──▶ PIX / VietQR
        1. quote          2. deposit, credited            4. refill             3. payout
```

1. **Quote** (`POST /api/cashout {action:"quote"}`, SEP-10 session): Gaian `parseQr` decodes who the QR pays
   (the sandbox PIX code reads `FULANO DE TAL`, São Paulo) and `quote` prices it in USDC on Stellar (`chainId` 148).
   The answer is the treasury's Stellar address (from Fystack `GET /wallets/{id}/deposit-address`), a one-time
   `tq-…` memo and the USDC to send (Gaian's quote plus 1% for the minutes until payout).
2. **Deposit**: the wallet pays the treasury with that memo. On settle the server checks the payment on Horizon
   (sender, receiver, asset, amount, memo) and looks for Fystack's own record of it
   (`GET /workspaces/{ws}/transactions?direction=in&search={hash}`, or the `deposit.confirmed` webhook).
3. **Payout**: the anchor's hot account opens a Gaian order for the QR, signs the XDR Gaian returns (memo
   included), submits it, and calls `verify` until Gaian reports `completed`.
4. **Refill**: the server asks Fystack to move the same USDC from the treasury to the hot account
   (`POST /wallets/{id}/request-withdrawal`, idempotency key derived from the memo, so a retried settle cannot
   refill twice). Fystack's policy **Titian anchor refills** decides it:
   - ALLOW: the anchor's API key, USDC, to the hot account, at most 25 USDC;
   - DENY: the anchor's API key sending treasury money to any other address;
   - DENY: more than 200 USDC out of the treasury in 24 hours.
   Anything the policy does not allow waits for the approval group (threshold 1), and stays on hold in the
   treasury until then. A leaked anchor API key can therefore only top up the anchor's own account, in small steps.

When something goes wrong the user is never left waiting on a person:

- **Refunds:** if Gaian refuses the order, or reports the payout `failed` or `refunded`, the hot account sends the
  USDC straight back to the user (memo `refund tq-…`), and the treasury refills the hot account under the same policy.
  A sender who has no USDC trustline (paid with XLM, or removed it since) gets the refund as a claimable balance only
  they can claim, instead of a payment that would bounce.
- **Float check:** a quote is refused when the hot account cannot cover it, so USDC is never taken in that cannot be
  paid out.
- **Screening:** a sender whose deposit Fystack's KYT rejects (webhook) is flagged and cannot cash out again until the
  screening is approved.
- **Any asset in:** a path payment counts. A wallet holding only XLM pays the QR, the DEX converts, and the treasury
  still receives exactly the USDC. The app asks Horizon for the best XLM→USDC path, then checks it against Reflector's
  CEX/DEX XLM price ([`/api/fair?c=XLM`](https://titian-orbit.vercel.app/api/fair?c=XLM)): the user pays at most 2% over
  the best path and 3% over the oracle, and nothing at all if the book is more than 3% worse than the oracle. The DEX
  cannot vouch for its own price; the oracle can.
- **Pay from a phone:** a SEP-7 `web+stellar:pay` link and QR for the quote. Any wallet holding the signed-in account
  pays it, and the anchor finds the memo on the ledger (live CI pays the QRIS run from the parsed link).
- **Settles without the browser:** Fystack's `deposit.confirmed` webhook settles the cash-out itself, so closing the
  tab after paying is fine; the wallet's own settle call and the webhook can arrive together and get the same result.
- **Rate limits per person:** six cash-outs an hour per SEP-10 account, thirty per address.
- **Concurrent use:** the anchor key signs SEP-10, SEP-31, refunds and payouts. Two of those at once used to race on
  its sequence number. Every key-signed Soroban send is now rebuilt on the fresh sequence with a 45 s time bound just
  before it goes out, and rebuilt again on `tx_bad_seq`, `TRY_AGAIN_LATER` (the queue holds one transaction per
  account), `DUPLICATE`, or a transaction dropped from the queue (once its bound has passed it can never land, so a
  resend cannot pay twice); classic payments resequence on `tx_bad_seq` ([`web/src/lib/ramp.ts`](web/src/lib/ramp.ts)).
  Live CI forces the race and sends five transactions from one key at once
  ([`web/scripts/seq-race.ts`](web/scripts/seq-race.ts)).

The same cash-out is a **SEP-6 withdrawal** for any Stellar wallet: `GET /sep6/withdraw?funding_method=QR_BR&dest=<PIX
code>&dest_extra=<BRL>` (or `QR_VN`, `QR_ID` for Indonesian QRIS, `QR_PH`, `QR_TH`) answers with the treasury as `account_id` and the `tq-` memo, and polling
`/sep6/transaction` settles it once the payment is on the ledger (`pending_user_transfer_start` → `pending_anchor` →
`completed`, or `refunded`). Live CI plays it, paid in XLM.

**Proof of reserves and policy as code.** [`/api/treasury`](https://titian-orbit.vercel.app/api/treasury) returns a payload
signed with the anchor's key (`titian.reserves.v2`): the assets (the treasury's USDC on the ledger and per Fystack, any
indexer lag shown, not hidden, and the hot float) and the liabilities (USDC held for sellers in their own Fystack
vaults, which is theirs, not the anchor's). `/cashout` checks it in the browser: the signer must be the stellar.toml
`SIGNING_KEY`, the ed25519 signature must hold, and every balance is re-read from Horizon and must match exactly. The refill policy lives in the repo ([`web/src/lib/fystack-policy.json`](web/src/lib/fystack-policy.json));
[`/api/treasury?check=policy`](https://titian-orbit.vercel.app/api/treasury?check=policy) runs each rule through Fystack's
`POST /policies/rules/validate` and checks that the live policy is the active one, and live CI fails if not.

**Seller vaults.** On `/sell`, a seller can open a Fystack MPC wallet of their own (created through the API, its USDC
trustline MPC-signed) to keep USDC between sales outside a hot key. A withdrawal can only go back to the seller's own
account, which the server fixes, and waits for the approval group ([`web/src/lib/vault.ts`](web/src/lib/vault.ts),
journey [`web/scripts/vault-wallet.ts`](web/scripts/vault-wallet.ts)). The page follows the withdrawal's Fystack status
until the USDC lands, then hands the seller straight to listing it. To be plain about custody: the vault is an MPC
wallet in the anchor's Fystack workspace, so the anchor's approval group, not the seller, signs its withdrawals. It is
custody by the anchor with a policy around it, which is why the reserves list it as a liability, not as the anchor's.

The anchor's hot account is saved in the workspace's Fystack address book ("Titian anchor hot account"), so the one
address the policy lets the anchor key refill without approval is also the named, trusted recipient in the dashboard.

**No wallet needed:** `/cashout` scans a QR with the camera (the browser's own `BarcodeDetector`), and a passkey can
stand in for a wallet: WebAuthn's PRF extension derives the account's ed25519 seed from the passkey, so the same
fingerprint always opens the same testnet account and no key is stored ([`web/src/lib/passkey.ts`](web/src/lib/passkey.ts)).

What else is Fystack's here: the treasury is an MPC wallet created through the API (`POST /wallets`,
`wallet_type: mpc`, Stellar testnet); its USDC trustline was opened by an MPC-signed `PUT /wallets/{id}/asset/{asset}`
([`127e5dcd…`](https://stellar.expert/explorer/testnet/tx/127e5dcd648d669994fc5190b5fbfc8f371befe424134e72ffcfbc77248ee73d));
every API call is signed with an Ed25519 client key (`ACCESS-SIGN` over `method/path/timestamp/body`);
[`/api/fystack`](web/src/app/api/fystack/route.ts) receives the workspace's webhooks and verifies each against the
workspace's Ed25519 verification key before recording it (deduplicated by `idempotency_key`);
[`/api/treasury`](https://titian-orbit.vercel.app/api/treasury) shows the treasury's balances, on-hold amounts, policy,
last movements and Gaian's reference rates for its nine markets (IDR, VND, PHP, BRL, THB, ARS, PEN, BOB, COP).
Tests for both signing schemes and the webhook check: [`web/test/partners.test.ts`](web/test/partners.test.ts).
The journey runs in [live CI](.github/workflows/live.yml) as [`web/scripts/cashout-wallet.ts`](web/scripts/cashout-wallet.ts).

One run, 2026-12-20: 4.8388440 USDC into the treasury
([`9e01e141…`](https://stellar.expert/explorer/testnet/tx/9e01e14157b21e542319b27ac692f7d721e060109f21035a64c5d95f131f50cc)),
the anchor paid the 25 BRL PIX code with 4.7909346 USDC
([`b5dd2c91…`](https://stellar.expert/explorer/testnet/tx/b5dd2c91cdd136ba4d04d17930b1fd7ee4cb3290ff78b5b7f3c8101bccfc75af)),
Gaian `completed`; that refill waited for the approval group, because the policy itself was not yet approved.
After its approval, the next run was the full loop with no human step: deposit
[`0cdf36cd…`](https://stellar.expert/explorer/testnet/tx/0cdf36cd0236c9bec9c1d7bde7283c46c50b0e0254d73ee74885ca0c142d3dd4),
Gaian payout [`a4cb45c4…`](https://stellar.expert/explorer/testnet/tx/a4cb45c42f4d4fc2c3b73927bc71a017560a1359137342dc3cc9e00d19f8c500),
and Fystack auto-approved the 4.79 USDC refill by policy and its MPC signers sent it, 15 s later
([`1bacf2c4…`](https://stellar.expert/explorer/testnet/tx/1bacf2c48d3cefe664d25360003e95dff259853d29e7238e7c2a38448284b95b)). **Simulated:** Gaian's sandbox fakes the PIX payout and KYC; Fystack's sandbox is a test
environment. Gaian's direct bank transfer payouts are production-only, so QR codes are the payout here.

## What is real and what is simulated

- **Simulated: the bank, on the demo rail.** On testnet, the "Titian Demo Bank" rail is signed by a test attestor
  key that the app server holds. That key signs claims in exactly the format Reclaim attestors use (via the Reclaim
  js-sdk's own `createSignDataForClaim`), so the contract runs the same verification path. The contract trusts this
  key **only** for the `demo` rail, so it can never sign for a real payment rail. The flip side, stated plainly: on the
  demo rail anyone can produce a "proof" (`/api/prove-demo` signs one for any open demo order, which is what makes
  judge mode one click), so any USDC listed on that rail, including testnet withdrawals the anchor lists for test
  wallets, can be taken by any tester. That is acceptable only because the rail is testnet-only and its fiat is
  imaginary. Demo fills still raise a buyer's on-chain limit, so on a real rail the anchor holds every buyer to the
  base limit until the contract counts fills per rail (v1.5).
- **Real: the PayPal (sandbox) rail.** The payments are real PayPal transactions in PayPal's sandbox, which uses test
  money and no KYC. The attestor is Reclaim's public one (`0x2448…9072`), and the contract verifies its signature and
  every field of the claim.
  - The provider recipe is in [`web/scripts/paypal.ts`](web/scripts/paypal.ts), and its hash is pinned with
    `set_provider`. The recipe reads the payment page `sandbox.paypal.com` shows the payer.
  - The claim states the transaction id, the payee's email, the amount, the currency and the time. The recipe also
    requires `"status":"COMPLETED"` and `"moneyFlowDirection":"DEBIT"`, so a payment the buyer *received* does not
    count.
  - `node web/scripts/paypal.ts prove <order> <transaction id>` reads the buyer's session cookies from their own Chrome
    over the DevTools protocol, never printing or storing them. It runs the claim through the attestor with the order
    id as `contextMessage`, then hands the proof to the public relay, which calls `fulfill`. It needs no Titian
    secret and runs from a fresh clone (Node 23.6+, Chrome with remote debugging on, on Windows, macOS or Linux):
    `cd web && npm ci && npm i --no-save @reclaimprotocol/agent@0.2.17 && node scripts/paypal.ts prove <order> <id>`.
    The buy page shows the same command for the open order.
  - It is a script rather than a button because Reclaim's hosted verification flow sets its own context for builder
    providers.
  - Real PayPal works the same way with `www.paypal.com` in the recipe. Chargebacks are the seller's risk there, as
    on every P2P market.
- **Wise and Revolut are wired but not enabled.** `/api/reclaim/start` opens a Reclaim Builder
  verification session, with the intent id as `contextMessage`. Builder posts the signed result to
  `/api/reclaim/callback`, which reads the intent from each proof and submits the proof to `fulfill`. The deployment
  has a Builder org key and a registered callback. Two things are still missing:
  - A provider for each rail. Reclaim's public Revolut and Wise providers prove a balance or an amount, but not the
    recipient, payment time and payment id the contract checks. A rail needs its own provider recorded from a real
    account.
  - On-chain registration of the rail with `set_provider`, giving Reclaim's attestor addresses (from Builder's JWKS)
    and that provider's `providerHash`.
- **"zkTLS" means an attestor's signature here, not an on-chain SNARK.** The TLS session is proven to the Reclaim
  attestor network. On-chain, the contract verifies that attestor's ECDSA signature and the claim contents.
- **The juror pool on testnet is five keys held by the team** (seeded so disputes can be demoed). Anyone can join it
  with a stake, and the draw is random, but with only five members a determined attacker could join with several
  accounts. Production needs a bigger pool and stake weighting. Their power is bounded by the contract: k of them can only decide
  between the buyer and the seller of a frozen order.
- **Reserving is free, so liquidity can be griefed.** Anyone can open an account and lock a seller's USDC for an hour.
  The contract strikes a buyer for each order left to expire (three in a day: 24 hours off) and caps new accounts at
  the base limit; the anchor adds two orders an hour for an account with no completed purchase, eight per IP, and one
  open order per account (SEP-6 deposits go through the same checks). The real fix is a small refundable buyer deposit,
  like Bisq's and Peach's, forfeited to the seller when an order expires unpaid: written and tested in the contract
  source (see roadmap), not deployed, because redeploying would change the contract id every live record points at.
- **SEP-24 withdraw asks the wallet to sign an offer, not to send a payment.** The user signs their own cash-out offer
  rather than sending USDC to the anchor, so the anchor never takes custody. A wallet that can sign in the page
  (Varial, xBull, Lobstr…) does it there; any other gets a SEP-7 `web+stellar:tx` link with the simulated
  transaction, which it signs and submits as is (tested: tx `e2e919dd…`). The link is too big for a QR code. A wallet
  that only knows the classic flow picks "My wallet only sends USDC to the anchor": `/transaction` then gives
  `withdraw_anchor_account` and a hash memo, and the payment goes through the SEP-31 payout path (listed as a
  one-buyer cash-out offer, refunded to the wallet after two days unpaid). That option is the one place the anchor
  holds USDC, for the seconds between the payment and the listing, and the page says so. End to end:
  `node web/scripts/sep24-classic-withdraw.ts https://titian-orbit.vercel.app`.
- **Open risks.** Anyone can reserve liquidity and never pay. That is bounded by the 1-hour expiry, one open order per
  (caller, recipient), SEP-10 sign-in on the web, and buyer limits that start at 100 USDC. A production version would
  add a small buyer deposit. Seller KYC and AML are out of scope for this prototype.
- **Not built, and why:**
  - Yield on idle seller USDC (Blend): lent-out USDC can be stuck when the pool is fully used, and the escrow must
    always pay a buyer who proves payment. The invariant test above would fail by design.
  - An IDR rail: Reflector's testnet forex feed has no IDR, so the price band cannot be checked.
  - Passkey smart wallets: they need SEP-45 auth for contract accounts.
  - A second attestation network next to Reclaim: the k-of-n threshold is in the contract, but it needs an account
    with a second network.
  - A full reverse auction: sellers compete by repricing (`set_price`), and buyers see the cheapest offer first.
  - A Telegram bot: the Atom feed covers notifications without a bot token.
  - Encrypted buyer–seller chat: browser wallets do not expose a key for encryption, and a chat needs storage, which
    this anchor avoids. On-chain evidence notes cover disputes.
  - Splitting one order across several sellers: each part would be a separate bank transfer and a separate proof,
    which is worse for the buyer than picking the one cheapest seller that can fill it.
  - A buyer deposit: web orders are opened by the anchor for wallets that only sign SEP-10, so the buyer cannot post a
    deposit without a second signature. Buyer limits and the no-show cooldown bound the same griefing.
  - SEP-31 callbacks and SEP-6: both need a process that runs on its own or stored state, which this anchor avoids.
    Sending anchors poll `GET /sep31/transactions/:id`, which is what moves a payout forward.
  - Web push for sellers: needs stored subscriptions. Instead, every new order is pushed to the seller's
    [ntfy](https://ntfy.sh) topic, so the free ntfy phone app
    rings with no account and no stored state. Sellers also get browser notifications while `/sell` is open, and an
    Atom feed. The topic is a MAC of the seller's account under the anchor's key, so it cannot be guessed from the
    public address; `/sell` shows it only after a SEP-10 sign-in as that account (`/api/ntfy`).
- **Languages.** English by default. Navigation, the landing page and the buy flow switch to Bahasa Indonesia or
  Portuguese (Brazil).

## Security review

Moved to [`docs/security-review.md`](docs/security-review.md) to keep this README short.


## Things we learned the hard way

Moved to [`docs/lessons.md`](docs/lessons.md) to keep this README short.


## Roadmap

### Left out on purpose, and why

- **Findings from the last QA pass we did not close before the deadline** (all testnet, none moves real money):
  reserving is free, so many fresh accounts could lock the order book for an hour (rate limits per IP and per new
  account slow it; a buyer deposit needs the buyer's own signature, see below); wallet links carry the session token
  in the URL as SEP-24 does (Referrer-Policy keeps it out of Referer headers); Fystack webhooks are de-duplicated by
  idempotency key but not by timestamp, so a captured KYT event could be replayed (it moves no money: settlement
  re-checks the payment on the ledger). Fixed the same evening: cash-out history needs the account's session, a
  stranger's dust payment cannot block memo settlement, late SEP-31 payments are still found, partner-built
  transactions (Gaian, Trustless Work) are checked before the anchor key signs them, and real-rail orders are capped
  at the base limit.

- **Buyer deposits on the demo offers.** v1.4 supports them, but every order on the site is reserved by the anchor
  for the buyer (it screens buyers and pays their fees), and a deposit has to come from the buyer's own signature. The
  demo offers therefore ask none; a deposit-taking offer needs the buyer to sign the reserve, which is the next step.
- **Trustless Work multi-release (milestones).** The contract records one set of terms per escrow and `prove_escrow`
  marks it paid once, so a milestone escrow would need terms per milestone in the contract: a v1.5 change, with the
  same timing problem. A buyer who wants tranches today opens one single-release escrow per tranche: each is paid,
  proven and released on its own.
- **Passkey smart wallets (passkey-kit, secp256r1 on Soroban).** `/cashout` already signs with a passkey (the PRF
  extension derives an ed25519 key, tested with a virtual authenticator in Chrome). A contract wallet changes how
  every order, SEP-10 challenge and claim is signed (SEP-45 instead of SEP-10), which is a project of its own.
- **Muxed (M…) addresses instead of memos for cash-outs.** A memo works with every wallet and with Fystack's deposit
  matching today; a muxed destination is cleaner, but not every wallet sends to M-addresses and Fystack's crediting of
  them is not documented, so the memo stays.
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

### Next

- **Reputation on-chain for other contracts.** `/api/attest` already gives a signed copy for apps; a contract that
  wants it can read `reputation` and `buyer_stats` directly today. A soulbound token is only worth it once a second
  protocol asks for one.
- **Encrypted chat per order** (buyer and seller exchange X25519 keys derived from their wallets and post ciphertext
  to the anchor). Not built: the sealed payee box already covers the one secret an order needs, and chat adds
  moderation questions a hackathon should not answer in a hurry.
- **Dutch-auction pricing and a Soroswap hook.** Offers float today (`premium_bps` over the oracle); a premium that
  falls over time is a small change to `price_of`, and a Soroswap swap is one `on_settle` contract for v1.4's hooks.
- **zk-email (DKIM) proofs** of bank notification emails, for banks that no attestor can log in to.
- **A second, self-hosted attestor**, so rails can require 2-of-2 instead of trusting Reclaim alone.
- **Mainnet checklist:** an external audit; an admin key in a multisig or behind a timelock; a juror pool that the
  team does not run; mainnet Reflector feeds for every corridor; and Redis made required (without it the anchor's rate
  limits fall back to per-server memory).

## Repository

`contracts/ramp` on `main` is v1.4.0, the contract the app talks to; clients are built from its on-chain spec.

```
contracts/ramp/        Soroban escrow (Rust, soroban-sdk 30) + 52 tests
  src/lib.rs           offers, intents, fulfill, panel disputes, bonds, remittances, limits, fee, Reflector band, SEP-24 status
  src/proof.rs         claim digest, JSON field reader, decimal parser (pure, no_std)
  src/test.rs          signed-claim tests incl. a real Reclaim production proof, and the escrow invariant fuzz test
web/                   Next.js 16 app: buyer + seller UI and the SEP-1/10/12/24/38 anchor
  src/lib/anchor.ts    SEP-10 challenges, JWT, stateless SEP-24 transactions
  src/lib/quotes.ts    SEP-38 pricing from live offers
  src/lib/seal.ts      payee hash + AES-GCM sealing for the anchor
  src/lib/demoAttest.ts demo-rail attestor (Reclaim-format claims)
  src/lib/sponsor.ts   sponsored account + trustline (CAP-33)
  src/lib/payQr.ts     SEPA (EPC) and Pix QR payloads
  scripts/             seed, smoke test, SEP-24 wallet simulator, panel vote
scripts/deploy-testnet.sh   build, test, deploy, seed
```

### How to run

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
values, in [`web/.env.example`](web/.env.example); Gaian and Fystack are optional (their pages say so when unset).

Journey scripts in `web/scripts/` (all public HTTP, no Titian keys): `sep24-wallet.ts`, `sep31-sender.ts`,
`sep24-classic-withdraw.ts`, `sep6-wallet.ts`, `cashout-wallet.ts` (Fystack + Gaian, then SEP-6 to a QR paid in XLM),
`vault-wallet.ts` (a seller's MPC vault).

Stellar testnet, December 2026.
