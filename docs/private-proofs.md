# Private payment proofs: an experiment

Not in the app, not in any deployed contract, not reviewed by anyone else. Code: [`zk/`](../zk). Measured on 2026-12-30.

**The problem.** Settling an order publishes the attestor's whole claim, so the seller's PayPal email and the payment id are on
the ledger for good. Before that, the offer stores `keccak256(payee)` with no salt: anyone who guesses the email can confirm it.

**The idea.** The attestor signs a hash of the claim's text, not the text. So the contract can keep checking that signature
while the text arrives with the payee and payment id blanked out. A Groth16 proof (BLS12-381) shows what the blanks hide:

1. filled in, the text has the hash the attestor signed;
2. the payee is the one in the offer's salted hash, `keccak256(salt | payee)`;
3. the nullifier is `keccak256(payee | payment id)`, so one payment still settles one order;
4. no blank hides a quote, a backslash or a control character, so it cannot change the JSON around it.

The contract reads amount, currency, time and order number from the same text, with the parser it uses today. It hashes the
public blocks itself: of the 14 blocks in our PayPal claim, the proof only covers the 4 with blanks.

## What we measured

| | Short claim, made up | PayPal claim of order 38 |
|---|---|---|
| Constraints | 467,912 | 939,723 |
| Making a proof, 8 threads, native | 6.8 s | **not run**: this computer had 1.4 GB of memory free |
| Checking it in WASM, SDK's estimate | 82 million instructions | 126 million (testnet allows 400 million per transaction) |
| Sent with the transaction | | 2,754 bytes, plus the attestor's signature |

The short claim ran end to end: a real proof, accepted by the contract code, which rebuilt the right hash. For the PayPal
claim the circuit and its public inputs are checked, and the cost comes from real text with made-up key points. About twice the
short claim's time is our guess for its proof. Changed amounts, payees, states, nullifiers and proofs were refused.

## Before it could hold money

- **A setup ceremony.** Whoever makes the keys alone can forge proofs. Ours come from one laptop.
- **An audit** of the circuit and of the contract around it.
- **A way to prove on a buyer's device.** In a browser or on a phone it will be slower; we have not tried. Handing it to our
  server works, but then our server sees what the ledger does not.
- **Its own rail.** The nullifier differs from today's, so one rail must not accept both kinds, or a payment could settle twice.
- **The payment id elsewhere.** The contract also stores it in the order's receipt, for reversals.

Still public either way: both Stellar addresses, the amount, the time and which rail. The attestor and the seller know the rest.

## Run it

```
cd zk
cargo test --release --test circuit -- --test-threads=1     # the circuit, and the forgeries it refuses
cargo run --release --features small                        # keys and a proof for the short claim (about 1.1 GB of memory)
cargo run --release -- --dry                                # the PayPal claim as a contract would get it
cargo test --release -p titian-zk-onchain -- --nocapture    # the contract side; WASM=<file> measures the built contract
```
