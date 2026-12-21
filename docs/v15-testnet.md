# Contract v1.5 on testnet

Played by `scripts/v15-testnet.sh` on 2026-12-21 06:31 UTC. Contract [`CDNLPQD326B74CQ65NBJ2QSFQFUIG6GKL65Y4HBKNJSHSZ2QG5JSG6P2`](https://stellar.expert/explorer/testnet/contract/CDNLPQD326B74CQ65NBJ2QSFQFUIG6GKL65Y4HBKNJSHSZ2QG5JSG6P2),
WASM sha256 `7e3d383c6b5984bd…` (85091 bytes). What changed: [v15.md](v15.md).

## Oracle guards on testnet's own feeds

- USDC peg guard: RedStone USDC and Reflector CEX USDC, quorum 2, within 100 bps of 1.00, at most a day old: [`b22ee418…`](https://stellar.expert/explorer/testnet/tx/b22ee4189aed42c5a9e42f9292b9ef66129ddf9873d650a2fd8d47cec488733e)
- EUR cross-check: Reflector FX EUR against Reflector CEX EURC, both needed, within 200 bps (one operator, two data pipelines): [`c7102d85…`](https://stellar.expert/explorer/testnet/tx/c7102d85cf347e50d697a7bd9f82d50e9a15d052d0f8c5746cf7674bc4712456)
- `price_sources(USDC)` = 2
- `price_sources(EUR)` = 2
- `price_sources(GBP)` = 1
- `price_sources(BRL)` = 1
- `fair_price(EUR)` = 9342301 (EUR per USDC × 10^7), with both guards passing
- Seller lists 25 USDC for EUR at the guarded oracle rate (offer 0): [`7bb29d1f…`](https://stellar.expert/explorer/testnet/tx/7bb29d1f44496709395e7c320970d589d7f871ac92e3bfd1a96e58aaabd3be6b)

## A divergent price is refused

- Admin tightens the EUR cross-check to 1 bps, below what the two pipelines differ by today: [`631cbbd5…`](https://stellar.expert/explorer/testnet/tx/631cbbd5b1589b328f89530152f03dd3607d95e5fa1cbae78c50471ebd865e11)
- Buyer tries to reserve 1 USDC: refused (`OracleDiverged`, error 48), nothing sent
- Admin restores the 200 bps bound: [`d8a79e7f…`](https://stellar.expert/explorer/testnet/tx/d8a79e7f392166af1fca5486fd1684a3d5543221f4d3fb307807adfea32c2fd7)

## USDC paid straight to a muxed address (CAP-67)

- Buyer reserves 10 USDC (order 0): [`7edaf072…`](https://stellar.expert/explorer/testnet/tx/7edaf07268925a6022ff2820e886fcde845e2cb23be2c7ff89d539d43b0c88d2)
- Buyer names `MD23CQ3NRCHF…` (the exchange account, tag 424242) as the destination (`set_payout`): [`b572d23e…`](https://stellar.expert/explorer/testnet/tx/b572d23ed4de0bab2fcb4ab5a51b3bccb2745ec8d9e6f47f29db65431c73dff2)
- Seller confirms the EUR arrived (`seller_release`); the SAC `transfer` event carries `to_muxed_id` 424242: [`fe35cd0f…`](https://stellar.expert/explorer/testnet/tx/fe35cd0f7cf76d935f59f62fd6faff58e192c5c83d60a7fa023f3c9b24aab2cf)
- Exchange account's USDC: 0.00 → 9.97 (the order less the 0.25% fee); the buyer's wallet got nothing
