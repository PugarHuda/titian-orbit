# Demo video script (about 2 minutes 30, contract v1.8)

Record at 1440×900, browser zoom 100%, interface in English, on https://titian-orbit.vercel.app. No wallet app or key is needed.
Do one full practice run first: it warms the pages up and tops up the demo sellers.

## 0:00 – 0:20  The problem

**Screen:** home page.

> "Most countries have no Stellar anchor. People buy USDC from each other in chat groups, and someone has to trust a
> screenshot of a bank transfer. Titian replaces the screenshot with a proof that a contract checks."

## 0:20 – 1:05  Buy, and try to cheat

**Screen:** `/buy`.

1. **Test wallet**, then **Reserve 10 USDC**.
2. Open **Try to cheat the contract first** and press two or three attacks. Each refusal names the check that failed.
3. **Send … and prove it**. Open **See the settlement on Stellar Expert**.

> "The seller's USDC is locked in the contract. An edited amount or someone else's payment is refused. The right proof
> releases it. This bank is a demo bank, on testnet."

## 1:05 – 1:30  Pay a QR code from a bank

**Screen:** `/buy` again, **Pay a QR code**, country Brazil, sample code. **Price this QR**, reserve, prove, wait for *The QR is paid*.

> "The same transfer can pay a Brazilian PIX code. The escrow pays the anchor's account, and Gaian's sandbox pays the code."

## 1:30 – 1:55  A payment proof we did not sign

**Screen:** `/verify`, **Try the real PayPal proof**. Then the [release of order #79](https://stellar.expert/explorer/testnet/tx/e47c4f112b88496ac87f163f5710ed72b87a3d185a3fc2e1fd8d9a46cf7c0306).

> "This one is a PayPal sandbox payment, signed by Reclaim's public attestor, not by us. It released the USDC of order 79."

## 1:55 – 2:15  Other contracts can use it

**Screen:** a terminal in `web/`: `node scripts/pass.ts`. Then the [first membership](https://stellar.expert/explorer/testnet/tx/a5d264131e79f202d20d01dfae91dbcbc8493b2e63ab74ccedf4fb18bc80b97b).

> "The proof reader is also a contract of its own. Our example sells a 30-day membership for a PayPal payment, and refuses a
> real proof that was made for another order."

## 2:15 – 2:30  Close

**Screen:** `/disputes`, then `/stats`.

> "If a proof fails, three jurors decide, drawn by a public drand round. Everything here is testnet, not audited, and the code is
> open. Titian: a footbridge between your bank and Stellar."

## Before publishing

- Say "demo bank", "sandbox" and "testnet" aloud, as above. [real-vs-simulated.md](real-vs-simulated.md) has the full list.
- Do not show `.secrets.env`, the PayPal account or other browser tabs.
- After uploading, change the video link in `README.md` and on DoraHacks.
