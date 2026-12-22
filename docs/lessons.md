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
