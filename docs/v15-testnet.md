# Contract v1.5 on testnet

Played by `scripts/v15-testnet.sh` on 2026-12-21 07:00 UTC. Contract [`CAYBCZ5M6JYWWTDIACO5SXGHNKXDDO5DW727KOZJJRS6ZX5HVLSTOWNL`](https://stellar.expert/explorer/testnet/contract/CAYBCZ5M6JYWWTDIACO5SXGHNKXDDO5DW727KOZJJRS6ZX5HVLSTOWNL),
WASM sha256 `17b0e266090defb8…` (85131 bytes). What changed: [v15.md](v15.md).

## Oracle guards on testnet's own feeds

- USDC peg guard: RedStone USDC and Reflector CEX USDC, quorum 2, within 100 bps of 1.00, at most a day old: [`b05d75a3…`](https://stellar.expert/explorer/testnet/tx/b05d75a336358ac0bf9a1f286cb2b00f266d6117495de67afd049d1b4741ca08)
- EUR cross-check: Reflector FX EUR against Reflector CEX EURC, both needed, within 200 bps (one operator, two data pipelines): [`33be4583…`](https://stellar.expert/explorer/testnet/tx/33be458369e195ce5eacdc3edd758ca25f9a05592344a4fa1d8d21d8e7fea619)
- `price_sources(USDC)` = 2
- `price_sources(EUR)` = 2
- `price_sources(GBP)` = 1
- `price_sources(BRL)` = 1
- `fair_price(EUR)` = 9342301 (EUR per USDC × 10^7), with both guards passing
- Seller lists 25 USDC for EUR at the guarded oracle rate (offer 0): [`e3033ad6…`](https://stellar.expert/explorer/testnet/tx/e3033ad6d8feed00d87c58d5ff76c49f1f9b16191624807e2e91d50ff2ae8050)

- Later (2026-12-21) the admin lowered the USDC guard's quorum to 1, so one stalled feed (RedStone's testnet feed updates every few hours) no longer pauses every order; each fresh source must still sit within 1% of 1.00: [`96186dd8…`](https://stellar.expert/explorer/testnet/tx/96186dd80acc00ca447043a378e431e986be1b43f49038ed4e89b5a407ef6880)

## A divergent price is refused

- Admin tightens the EUR cross-check to 1 bps, below what the two pipelines differ by today: [`0c201c75…`](https://stellar.expert/explorer/testnet/tx/0c201c750cc803cf45fbdb50aebf77e34b06b690e81b878f5503bd40db146029)
- Buyer tries to reserve 1 USDC: refused (`OracleDiverged`, error 48), nothing sent
- Admin restores the 200 bps bound: [`0055c323…`](https://stellar.expert/explorer/testnet/tx/0055c32372fa8e18f2ce240278e3db05271a69bbe92bbf5d74b6cdec7a61fe1f)

## USDC paid straight to a muxed address (CAP-67)

- Buyer reserves 10 USDC (order 0): [`2a538d2e…`](https://stellar.expert/explorer/testnet/tx/2a538d2e9c1a0eeaaa8daf8cef3088eed0f9b5cc8ee07549845db2ddbde36792)
- Buyer names `MAJPUUJAPJMV…` (the exchange account, tag 424242) as the destination (`set_payout`): [`7155c92e…`](https://stellar.expert/explorer/testnet/tx/7155c92e4b500cda1e2c43e70ed74d56ab9973673bec8f13d192baae1ead9f96)
- Seller confirms the EUR arrived (`seller_release`); the SAC `transfer` event carries `to_muxed_id` 424242: [`8a96305d…`](https://stellar.expert/explorer/testnet/tx/8a96305d989a9f2333352b01c08153590fa123ad0be505aa499301daa7d30987)
- Exchange account's USDC: 0.00 → 9.97 (the order less the 0.25% fee); the buyer's wallet got nothing

### And to a muxed contract address (CAP-84), through the live site's relay (2026-12-22)

- A new test wallet reserves 5 USDC (order 33): [`bf07d7b1…`](https://stellar.expert/explorer/testnet/tx/bf07d7b127412ed271db68cdea1e81dc0f34de440ae058fdbd2d0b33c4093de4)
- It names `WB4TS2YM…H5LRX6` (passkey smart wallet `CB4TS2YM…UCX2` with id 2026) through `/api/payout`: [`14081644…`](https://stellar.expert/explorer/testnet/tx/14081644513220efe21552f779b83fc7098d32251dbe8ee8ac55dfab6bcc1748)
- Demo proof settles it: the SAC `transfer` to `CB4TS2YM…` carries `amount` 4.9875 and `to_muxed_id` 2026; the buyer's wallet got nothing: [`3a59856f…`](https://stellar.expert/explorer/testnet/tx/3a59856fd0c76b43106b448800199012079dc473cef4f232f87de654697cf0b2)
