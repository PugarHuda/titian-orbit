# AGENTS.md

How to build, test, run and deploy Titian. Plain commands, Stellar testnet only.

## Layout

| Path | What |
|---|---|
| `contracts/ramp` | The Soroban escrow (Rust, soroban-sdk 30.1). `src/lib.rs` contract, `src/proof.rs` Reclaim claim check, `src/oracle.rs` price feeds, `src/tw.rs` Trustless Work, `src/test.rs` tests |
| `contracts/vouch` | USDC people stake behind a seller; reads the escrow's record and burns a quarter per ruling against them |
| `contracts/probe` | Simulation only: opens an order and offers it a proof in one call, so anyone can ask the live escrow about a real proof |
| `contracts/verifier` | Reads a payment proof for any other contract: no admin, storage or token. Not used by the app; `node web/scripts/read-payment.ts` tries it |
| `contracts/pass` | Example that uses the verifier: a 30-day membership paid with PayPal. `node web/scripts/pass.ts` tries it |
| `contracts/dutch` | Price manager for an offer whose premium falls over time; anyone may call `tick`, and `src/lib/dutch.ts` does. Started on `/sell`; `node web/scripts/addons.ts` tries it |
| `contracts/swap-hook` | Order hook: part of the USDC becomes XLM on Soroswap at settlement. An option on `/buy` (`src/app/api/xlm`); same script |
| `web` | Next.js 16 app: the SEP-1/6/10/12/24/31/38 anchor (`src/app/api`, `src/lib/anchor.ts`), the pages, the relayer |
| `web/scripts` | Journey scripts that act as a wallet or a sending anchor over public HTTP; `judge.ts` is the one-command check |
| `scripts` | Contract deploy scripts (`deploy-testnet.sh` for the current one) |
| `extension` | Chrome extension that proves a PayPal payment: `npm ci --ignore-scripts && npm run build && npm test` |
| `sdk` | A small JavaScript client over the public HTTP API: `node --test sdk/` |
| `docs` | Anchor notes, the SDF anchor-test config, the security review, testnet logs |

## Versions

- Node 22.18+ or 24. The scripts and tests run `.ts` files directly with Node's type stripping, which older Node lacks.
- Rust stable with the `wasm32v1-none` target, and Stellar CLI 30.1 (`stellar`), only for the contract.
- Protocol 30 testnet. `@stellar/stellar-sdk` 17.5.

## Check the live deployment (no keys)

```bash
cd web && npm ci && npm run judge                      # default target https://titian-orbit.vercel.app
npm run judge -- http://localhost:3000                 # or any other instance
```

It funds a new wallet with Friendbot, signs in with SEP-10, opens a SEP-24 deposit, reserves an order, has the
contract refuse five forged proofs in simulation, settles with the honest proof and checks the USDC arrived. Then it puts a
real PayPal proof, signed by Reclaim, in front of the same contract. Exit code 0 means all 14 checks passed.

## Tests

```bash
cargo test                                   # contract tests, from the repo root
cd web && npm ci && npx next typegen && npx tsc --noEmit && npm test
cd web && npm run lint
```

## Run locally

```bash
cd web && npm ci
node scripts/env-local.mjs        # writes web/.env.local with fresh testnet keys
npm run dev                       # http://localhost:3000
```

Every environment variable is listed, without values, in `web/.env.example`. Gaian and Fystack are optional: their
pages say so when the keys are unset. Reserving the live offers needs the live anchor's key, so a local instance
that should trade needs its own contract: `bash scripts/deploy-testnet.sh` (stellar CLI identities `titian-admin`,
`titian-anchor`, `titian-seller-eur`, `titian-seller-brl`) deploys, seeds and prints the id for
`NEXT_PUBLIC_CONTRACT_ID`.

## Wallet journeys (public HTTP, no Titian keys)

```bash
cd web
node scripts/sep24-wallet.ts https://titian-orbit.vercel.app
node scripts/sep6-wallet.ts https://titian-orbit.vercel.app
node scripts/sep31-sender.ts https://titian-orbit.vercel.app
node scripts/buy-extras.ts https://titian-orbit.vercel.app       # bank to QR, a partial release
node scripts/ui-buy.mjs https://titian-orbit.vercel.app          # the buy page in a browser (needs playwright)
node scripts/sep24-classic-withdraw.ts https://titian-orbit.vercel.app
node scripts/cashout-wallet.ts https://titian-orbit.vercel.app   # needs Fystack and Gaian configured on the target
npx @stellar/anchor-tests --home-domain titian-orbit.vercel.app --seps 1 6 10 12 24 31 38 -c docs/anchor-tests.json
```

Run them one at a time. Every live flow is submitted by the same anchor key, and parallel runs race for its
sequence number.

## On-chain references

- Escrow (v1.8, the app's contract): `CB34DL53APIQVU3TPM3AAXO2ESZN4RQOAODGPEL7X7QZTW4TRTA3UDB7`
- Escrow v1.7 (until 2026-12-30): `CBHIDPNA2ZPH5YHLXFFEBHEMBR7GTCNEPKRMWNYAGIXQOQE3CTI6IJBK`
- Example membership paid with PayPal: `CA5VWFPIZD6R4RGO5XNV7BNMLBVGUUWHDETO4DPBB657WXOMITO2PFFS`
- Payment proof verifier: `CAAXU7G2HU3S5JEVHJOGMPUJUHVVQE7VXZXKKQVASMUIUMFYP44ZV4RA`
- Vouch: `CDOLAB3VC2WI4WF6BAZCK27LBFJULLGHE2NVOHAPDOYEUW647LDK4BIX` (for v1.7: `CDXSX44DCEFKUK3IB5JJHBXE55OEBEGGU3BGFEICEGZZ7CZXTWAH37IC`)
- Probe: `CACCCMRLELJ6OMRGDFEUV555I2VQVSWQZK3S6HLBHVDSJ5EFAYR3F6HI`
- Escrow v1.6 (2026-12-22): `CCNG43ODYFTWANQTSDJJEANOV22DHSSDMEIIC6IFWCURLUNMHJNO3GYB` ([docs/v16-testnet.md](docs/v16-testnet.md))
- Escrow v1.5 (until 2026-12-22): `CAYBCZ5M6JYWWTDIACO5SXGHNKXDDO5DW727KOZJJRS6ZX5HVLSTOWNL`
- SEP-45 web auth (SDF sep45-reference v0.1.3, unmodified): `CCQYB3NTEDFRFKQ7X3AYKWA3BDMQTRAFELSZV6J3BXWUAUKABDQPGV44`
- Escrow v1.4: `CAZOT6X7PXNCGSGPYICAKTTIPWVBGZ6HJYROKKFMZXY2JQFUJRGM6JF4`
- Anchor account: `GC2TA6GEYIMV3XJGR5L2XGPMSGUW7PKLJ3LQBGHQZK4LUJBDQMZLK4AU` (this deployment's own since 2026-12-22)
- USDC (testnet): `USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- Reflector FX feed: `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W`

[`CLAIMS.md`](CLAIMS.md) maps each README claim to its transaction, function or test.

## What is real and what is simulated

The escrow, the on-chain proof check, the anchor, Reflector and Trustless Work are real on testnet. Fystack and
Gaian are real APIs moving sandbox money. The PayPal rail is proven by Reclaim's public attestor against a PayPal
sandbox payment. The "Titian Demo Bank" rail, which `npm run judge` uses, is simulated: its attestor is a test key
the contract trusts for that rail only.
