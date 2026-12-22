# Similar projects

Titian is not the first way to buy USDC from a person with a bank transfer, on Stellar or elsewhere. These are the closest ones we
know, read on 2026-12-23 from their own repositories. If we describe yours wrongly, open an issue and we will fix it.

| Project | How the payment is proven | What the contract checks | Where it is ahead of Titian |
|---|---|---|---|
| [ZKP2P](https://github.com/zkp2p) (EVM chains) | attested payment records | the attestation | It started this model and runs in production |
| [Pactlane](https://github.com/vmichalik/stellar-p2p) (HackMeridian 2026) | TLSNotary, Revolut | a release signed by Pactlane's own payment service, which matched the payment to the order | A **mainnet** trade with a real Revolut payment, 26 October 2026 |
| [AnyRamp](https://github.com/eseslabs/anyramp) (Stellar Hacks: ZK) | Reclaim zkTLS from an attestor AnyRamp hosts, QRIS | the proof | Rupiah through QRIS, the way most Indonesians pay |
| [Verne](https://github.com/NotAditya01/Verne) (December 2026) | Reclaim zkTLS, Wise | the proof, in a separate verifier contract | A compliance policy contract that can refuse a buyer |
| [No Fake Alert](https://github.com/Gbangbolaoluwagbemiga/no-fake-alert) (this hackathon) | a zero-knowledge proof of the bank's DKIM-signed email, naira | the proof and the bank's key, from an on-chain registry | The seller proves, so the buyer installs nothing; one real GTBank transfer verified |
| [Proof of Wire](https://github.com/umutdelek1/proof-of-wire) (Build Your Bridge) | records the bank itself signed, SPEI and Faster Payments | the bank's signature | No attestor to trust, and proof is needed only in a dispute (its public demo uses made-up bank keys) |

## What Titian does differently

- **It is an anchor.** A wallet that speaks SEP-24, SEP-6 or SEP-31 can use it with no Titian code. SDF's anchor test suite and
  SDF's demo wallet run against it ([anchor.md](anchor.md)).
- **The contract checks the attestor's signature and reads the payment itself**: amount, currency, recipient, time, and a payment id that works
  once. On the PayPal rail our server cannot release
  USDC by saying that an order was paid. On the "Titian Demo Bank" rail it can: that rail's attestor is our own test key.
- **It covers what happens after the payment**: underpaid orders, a jury for disputes, a proven chargeback that blocks the buyer.
- **The USDC can go on**: to Base or Arc through CCTP, to an exchange deposit, or to a local QR code.

## Where Titian is behind

- Testnet only. PayPal is proven against its sandbox, and no real money has moved.
- It trusts Reclaim's attestor. The contract takes claims from several, but no live rail has a second one.
- The buyer proves the payment, so a buyer on PayPal needs our extension.

More limits: [real-vs-simulated.md](real-vs-simulated.md).
