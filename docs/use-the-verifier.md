# Take a PayPal payment in your own Soroban contract

Try it first, with nothing to install: [`/verify`](https://titian-orbit.vercel.app/verify) asks the verifier about a real PayPal proof, then
about the same proof with the amount changed.

[`contracts/verifier`](../contracts/verifier/src/lib.rs) reads a zkTLS payment proof and tells your contract what was paid. This page
takes you from an empty folder to a deployed contract that sells a 30-day membership for a PayPal payment.

**Before you rely on it:** testnet only, PayPal's sandbox only, and no outside audit. You trust Reclaim's attestor to have read
PayPal's page honestly. As far as we know, only we have used it so far.

## The call

```rust
let paid = verifier::Client::new(&env, &verifier_address).read(&proof, &rules);
```

- `rules` is what you trust: the attestors' addresses, how many must sign, and the recipe that read the payment page.
- `paid` is what they signed: `amount`, `currency`, `payee_hash`, `paid_at`, `message`, and `id`.
- The call fails if the proof was edited, was signed by someone else, or was made with another recipe.

The verifier has no admin and no storage, so nobody can change it, and it cannot know what you are selling. **You check these
yourself:**

| Check | If you skip it |
|---|---|
| `message` names your contract and this order | a proof made for another order, or for another contract, passes |
| `payee_hash` is your account | a payment to anyone passes |
| `amount` and `currency` | one cent passes |
| `paid_at` is not older than the order | an old payment passes |
| `id` was never used; then store it | one payment pays twice |

Use a payment account that no other contract is paid through. Each contract keeps its own list of used ids, so two contracts with
one account would both accept the same payment.

## Build it

You need Rust with the `wasm32v1-none` target, the [`stellar` CLI](https://developers.stellar.org/docs/tools/cli) and Node 22.18+.

```
git clone https://github.com/PugarHuda/titian-orbit
mkdir -p my-pass/src && cd my-pass
cp ../titian-orbit/contracts/pass/src/*.rs src/
sed 's/{ workspace = true }/"30.1.0"/; s/workspace = true/version = "30.1.0"/' ../titian-orbit/contracts/pass/Cargo.toml > Cargo.toml
sed -n '/^\[profile.release\]/,$p' ../titian-orbit/Cargo.toml >> Cargo.toml
stellar contract fetch --id CAAXU7G2HU3S5JEVHJOGMPUJUHVVQE7VXZXKKQVASMUIUMFYP44ZV4RA --network testnet --out-file titian_verifier.wasm
cargo test
```

The fetched file is the code that runs on testnet. The build stops if it is not the code the example names, by SHA-256. The tests
run your contract against it, with a test attestor key. [`src/lib.rs`](../contracts/pass/src/lib.rs) is about 130 lines: change what a payment buys, and
keep the checks.

## Deploy it

`club` prints the constructor argument for your own sandbox business account and price, here 2.00 USD. Write the address exactly
as PayPal shows it to the payer.

```
(cd ../titian-orbit/web && npm ci && node scripts/pass.ts club you@business.example.com 200) > club.json
stellar keys generate me --network testnet --fund
stellar contract build
stellar contract deploy --wasm target/wasm32v1-none/release/titian_pass_example.wasm --source me --network testnet -- --club-file-path club.json
```

## Prove a payment

All in `titian-orbit/web`, where `<YOUR ID>` is the contract you deployed and `<G…>` the member's account:

1. `PASS_ID=<YOUR ID> node scripts/pass.ts message <G…>` prints the message the proof must carry.
2. Pay the business account from a sandbox personal account, with no shipping address, and note the transaction id.
3. With that personal account signed in to Chrome and remote debugging on, run `npm i --no-save @reclaimprotocol/agent@0.2.17`, then
   `node scripts/paypal.ts sign "<the message>" <transaction id> proof.json`. It reads the PayPal session from your Chrome
   and does not print or store it.
4. `PASS_ID=<YOUR ID> node scripts/pass.ts join <G…> proof.json` sends it and prints when the pass ends.

Our run of these steps: [payment proof](paypal-proof-pass.json), [transaction](https://stellar.expert/explorer/testnet/tx/a5d264131e79f202d20d01dfae91dbcbc8493b2e63ab74ccedf4fb18bc80b97b).

## Another payment app

The verifier is not tied to PayPal, but each app needs its own recipe, and it must state the payee, a payment id, the time, the
amount and the currency. Many public recipes leave out the payee or the id: those cannot be used safely. Start from
[`paypal-recipe.json`](../extension/paypal-recipe.json).

Stuck, or built something with it? [Open an issue](https://github.com/PugarHuda/titian-orbit/issues).
