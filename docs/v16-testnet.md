# Contract v1.6 on testnet

Played by `web/scripts/v16-testnet.ts` on 2026-12-22 03:34 UTC. Contract [`CCNG43ODYFTWANQTSDJJEANOV22DHSSDMEIIC6IFWCURLUNMHJNO3GYB`](https://stellar.expert/explorer/testnet/contract/CCNG43ODYFTWANQTSDJJEANOV22DHSSDMEIIC6IFWCURLUNMHJNO3GYB).
What changed: [v16.md](v16.md). The bank is the simulated demo rail; everything else is live testnet.

- Seller lists 12 USDC for EUR on the demo rail, no gate: [`590b32bd…`](https://stellar.expert/explorer/testnet/tx/590b32bd5a329df608eafcf4f7b2736406b599d3c22c57229e7921962d33dc7b)

## An underpaid order

- Buyer reserves 4 USDC: [`1970e653…`](https://stellar.expert/explorer/testnet/tx/1970e653b2dc7d5572bdb81e083204337d43f32c793bb209a9b857595e5cfda1)
- `fulfill` with a proof for 75% of what is due: refused, "contract rejected: payment amount too low"
- `fulfill_partial` releases that share and returns the rest to the offer: [`639c9e75…`](https://stellar.expert/explorer/testnet/tx/639c9e75112a9b794ff5f7952630c603838ab5b7d63e89b6cefc5c08d0c5025a)

## A chargeback, proven on-chain

- Buyer reserves 2 USDC: [`dbe2b4b6…`](https://stellar.expert/explorer/testnet/tx/dbe2b4b6f7f78e61fe87c7cfa94b16902e214154e6dfc278dde249f7555f019e)
- Order #1 settles on a full payment (`v16-mxy5hg84`): [`3a66a9f5…`](https://stellar.expert/explorer/testnet/tx/3a66a9f51b2574e31331a24e293ed83db644193b819152cbfabae327570081be)
- `rail_limit(buyer, demo)` = 200 USDC, `rail_limit(buyer, paypal)` = 50 USDC: history on one rail does not count on another
- A reversal of some other payment: refused, "contract rejected: proof was made for another intent"
- The seller proves that payment was reversed; the insurance pool pays what the seller's own sales put in: [`f6c77a17…`](https://stellar.expert/explorer/testnet/tx/f6c77a1757b551759d85ab8185595e7964be21fd7d6edbcc9d74c4e83015ab6b)
- The same buyer tries to reserve again: refused, "contract rejected: a payment this account was paid out for was reversed: repay that seller to trade again"
- The buyer repays the seller 2 USDC on-chain: [`1800a35b…`](https://stellar.expert/explorer/testnet/tx/1800a35bb43ca38af6b01f3c16cd30c4457b602ada62d964ac5b923a6b262349)
- Buyer reserves 1 USDC: [`9062805a…`](https://stellar.expert/explorer/testnet/tx/9062805a49a914e5793ea23f5d34bc085f547d0991855a9dcab8e3e7df17c9a5)
- …and can order again (cancelled): [`6bf4e30e…`](https://stellar.expert/explorer/testnet/tx/6bf4e30e14bcab991939257a19f55edfb461d5d7bcc2e82117da458370be8f0a)

## Two attestors, two sessions, one claim

- Admin registers a test rail that needs 2 of 2 attestors (both test keys): [`8cf912db…`](https://stellar.expert/explorer/testnet/tx/8cf912db3ec7bfc65354697eebb5d17c750c5613954e5332fa293678782df5a8)
- Seller lists 2 USDC on it: [`2e97cc51…`](https://stellar.expert/explorer/testnet/tx/2e97cc515fd6755c451980196cddd40bb43bde7be481e2266bfb5a8a31e8c20a)
- Buyer reserves 2 USDC: [`e942de45…`](https://stellar.expert/explorer/testnet/tx/e942de45fc17d88db3c1c7330586d4702a9b926443563ae9221545efeded57b5)
- One attestor's claim alone: refused, "contract rejected: proof not signed by a trusted attestor"
- `fulfill_multi` with both: [`9396b49f…`](https://stellar.expert/explorer/testnet/tx/9396b49ff26bf2781f8a96ab92e79a94940af6254b11f25add9397e9c598222a)
- Seller closes offer 3: [`e32b5c54…`](https://stellar.expert/explorer/testnet/tx/e32b5c5416f5afbaaafd0ceedf9c1c7c6f9ff583df13a6680a05bea8f1ea4b11)
- Seller closes offer 4: [`137ea7c7…`](https://stellar.expert/explorer/testnet/tx/137ea7c7b1c12100646ebec96af69a0ab1becc56aad8afe76e1408cfe243c7c7)

## A Trustless Work escrow in two tranches

- Multi-release escrow [`CBI6VH4C…`](https://stellar.expert/explorer/testnet/contract/CBI6VH4CIM75KWWNO7CMB7U2XLDYWT2LX76KLRIEY4IFKURTGOXBUKJA) deployed [`41f890c4…`](https://stellar.expert/explorer/testnet/tx/41f890c484d44933e9bddf06ed02642fc126dddc2ca4473b397b8ebd23824ab7) and funded with 2 USDC [`ec2a5279…`](https://stellar.expert/explorer/testnet/tx/ec2a527999cd42acc487a555938fa6e7879b08851f6075ad45a37168c7b7196e)
- Seller registers the terms of tranche 0: 0.95 EUR: [`6eb13526…`](https://stellar.expert/explorer/testnet/tx/6eb13526d04d107844c6114daa02cdc9b5cb75f9dda2d1c34359a5c46fe7234c)
- Seller registers the terms of tranche 1: 0.95 EUR: [`86797a72…`](https://stellar.expert/explorer/testnet/tx/86797a725272fc3088619d07de2d7512151b67285ae1c7a9325ce288b06f4a7a)
- Tranche 0's proof offered for tranche 1: refused, "contract rejected: proof was made for another intent"
- The buyer proves tranche 0's transfer: [`fbb283d0…`](https://stellar.expert/explorer/testnet/tx/fbb283d047e43689a1eaad5578543631347ccaf69d6a275412b248c006e01b1e)
- The anchor marks it done [`b8d03c55…`](https://stellar.expert/explorer/testnet/tx/b8d03c559ae9abaf8cbacc46bb49314f557ce832e7250974e28dbf3f6f739897), approves [`371284f7…`](https://stellar.expert/explorer/testnet/tx/371284f7482226fcdaf14a9c0ab0af36fa2f5d2fe10462b0d8a7db8c7479a6ca) and releases 1 USDC to the buyer [`805661a5…`](https://stellar.expert/explorer/testnet/tx/805661a59df414a44e1c1a5a51482fa90623e454b297f6eedb34911c79662aaa)
- Tranche 1 is frozen [`26a14bdc…`](https://stellar.expert/explorer/testnet/tx/26a14bdc0270396fb5004334447d367d91e69711261504a945817e191c481010)
- The buyer proves tranche 1's transfer: [`a22acdb6…`](https://stellar.expert/explorer/testnet/tx/a22acdb6b9761bc45f63cffb351d0c1428afdec3f444a817fc8b8e5223c74624)
- Anyone calls `resolve_milestone`: the Titian contract, the escrow's dispute resolver, sends it to the buyer: [`cf923523…`](https://stellar.expert/explorer/testnet/tx/cf92352325990111d62459567182160b5a40c69cfcbf7069356a605490f7ea66)
- The buyer's wallet holds 3.9840000 USDC
