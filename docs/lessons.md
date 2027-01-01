# Things we learned the hard way

Notes for the next team building on Soroban:

- **The PRNG seed differs between simulation and execution.** Our first jury draw wrote only the jurors it drew.
  Simulation drew one set, the real run drew another, and the transaction failed with
  `INVOKE_HOST_FUNCTION_RESOURCE_LIMIT_EXCEEDED` because it wrote entries outside its footprint. Keep the
  footprint independent of `env.prng()`: `draw_panel` now updates every eligible juror and only the values depend
  on the draw. The pool is capped at 30 so that footprint stays bounded.
- **`signAndSend` in stellar-sdk 17 resolves when the transaction FAILED.** Only reading `.result` throws, so code
  that keeps just the hash reports success. `web/src/lib/ramp.ts` patches it once for every client.
- **Reflector's `twap()` and cross-price functions are gone** from the live contracts (`MissingValue`). Average
  `prices(asset, n)` yourself. Ours weights each record by how long it was current.
- **Reclaim moved to Builder** (build.reclaimprotocol.org). New accounts use an org token and signed callbacks, and
  proofs arrive as a JWS whose payload holds `results[].requests[].proof`. The claim format the contract verifies is
  unchanged.
- **Why there is no SNARK yet.** Protocol 25 brought BN254 pairings to Soroban (testnet runs protocol 30), so a
  Groth16 verifier fits in a contract. The useful circuit, though, would check the attestor's secp256k1 signature
  and keccak digest over the TLS claim, millions of constraints, so that the settlement transaction no longer
  carries the transfer record. A toy circuit would add a checkbox, not privacy, so the contract verifies the
  attestation directly, and we say so.
- **Testnet per-transaction limits** (200 reads, 200 writes, 400 footprint entries) are what bound the juror pool
  and the open-intent scan, not gas.

## A 504 is not a "no" (2026-12-22)

Our own live check found this one. Horizon answered 504 to a QR payment, the anchor took that as "nothing was paid" and
refunded the buyer. That time the payment never landed. Had it landed, the anchor would have paid twice. Now the
payment's hash and time bound are written down before it goes out, and a refund goes out only when the ledger shows the
payment failed or can no longer land (`fate` in `web/src/lib/submit.ts`, with a test). The same run showed two orders reserved at
once breaking each other, so the anchor's key now sends one transaction at a time (`turn` in `web/src/lib/ramp.ts`). That queue then became
the bottleneck: at one transaction per ledger, a buyer waited over 90 seconds for a release while others reserved. Calls
that need nobody's signature in particular (`fulfill`, `finalize`, escrow proofs) now go out from channel accounts
(`web/src/lib/channels.ts`), and only calls the anchor must sign still queue.

## A broken hook could still block a payout (2026-12-31)

The escrow promises that when an order's hook fails, the buyer gets all of the USDC. The contract does that. Our server could not
deliver it: the simulation leaves out what the failed hook wrote before it was rolled back, the ledger counts it, and order #91
failed five times on 5,076 bytes written where 4,860 were allowed. Sending it again with a fresh simulation gave the same number. Now
a call that failed on-chain goes out again with room to spare (`roomy` in `web/src/lib/ramp.ts`), and order #92 paid its buyer
in [`2ccdc592…`](https://stellar.expert/explorer/testnet/tx/2ccdc592dba53f10c51051e19f23f2af53c63c9e273a6793ea4da7f9e41656cb). We found it through a bug of our own: the new Soroswap hook passed the current time as its deadline, which
Soroswap refuses, and our mock router was too kind to say so. The mock is now as strict as the real one.

## Several orders in one ledger (2027-01-01)

We had written that only one order per ledger could land, because each takes its number from one counter in the contract. Our
scheduled test of six visitors at once then failed: four were served, the slowest after 89 seconds, and two gave up. The
counter was not the limit. A Soroban transaction names the storage it touches before it is sent, and the order is stored under its
number, so two orders prepared together named the same place. Now each transaction also names the next twelve numbers
(`web/src/lib/orders.ts`), eight channel accounts send them, and the anchor signs only the call. In our test six at once
took 4 to 14 seconds, and up to three landed in one ledger. The contract did not change.
