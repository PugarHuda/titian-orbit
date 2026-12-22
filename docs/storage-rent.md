# When testnet's storage rent rose past what a transaction can pay

What happened to our contract on 2026-12-22, what we changed, and how to check yours. Written for anyone with a Soroban contract.

## What happened

The network prices storage by the total size of all contract state. Above a target (7 GB on testnet) the price climbs 5,000
times as steeply as below it. Testnet crossed the target on 2026-12-22, and every contract paid the new price at once:

| Our contract | Cost of one order |
|---|---|
| Before | about 2 XLM |
| Three hours later | over 100 XLM |
| Six hours after that | 449 XLM for one call, and orders stopped |

Nothing in our code had changed. No error said "rent" either: accounts ran out of XLM, then the SDK refused to build the transaction.

## What stops working, in order

1. **Fee accounts run dry.** An account that held 20 XLM was plenty the day before.
2. **429 XLM is a wall.** A transaction's own fee field is a 32-bit number of stroops, so it ends at 429 XLM.
3. **Another contract's bill lands on your user.** A contract that extends its own storage when little time is left makes the
   next caller pay. Our CCTP hook put 7,719 XLM on one buyer's call.

## What fixed it

- **Ask for less time.** We extended records by 120 days on every write. The network's minimum is 7 days, and v1.7 uses it: about 17
  times cheaper. Expired persistent records are archived, not deleted. The next call that names one restores it, so a used payment
  id still cannot be used twice. Temporary storage is different: it is deleted.
- **Put the expensive call in a fee bump.** A fee bump's fee is a 64-bit number, and the network accepts a larger resource fee inside
  one. The SDK will not build it for you: see `resign` in [`ramp.ts`](../web/src/lib/ramp.ts), with a check in
  [`seq-race.ts`](../web/scripts/seq-race.ts) that sends a 450 XLM bid.
- **Prepay code and instance yourself**, so no user meets that bill: `node scripts/deploy.ts <CONTRACT_ID>` in `web/`
  ([`deploy.ts`](../web/scripts/deploy.ts)) works for any contract.
- **Refill fee accounts automatically** on testnet ([`channels.ts`](../web/src/lib/channels.ts)).

After these changes a call that had cost 395 to 584 XLM cost 6 to 45 XLM, at the same network price.

## Check your contract

```
cd web && npm ci && node scripts/rent.ts <CONTRACT_ID>
```

It reads the network's own settings and prints the size of the state, the rent rate against the rate at the target, where the rate goes if
the state stops growing now, and how many days your contract's instance and code are paid for.

The price uses an average of recent sizes, so it keeps rising for a while after the state stops growing.
