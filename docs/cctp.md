# Pay by bank, receive USDC on Base (Circle CCTP hook)

The buyer pays by bank as usual. When the order settles, the escrow hands their USDC to the
CCTP hook, which burns it on Stellar through Circle CCTP v2. Circle's forwarding service
(`hook_data = "cctp-forward"`) then mints it to the buyer's address on Base Sepolia (or Arc). The
buyer needs no EVM gas, and the forwarding fee comes out of the minted USDC.

| | testnet |
|---|---|
| Hook contract (`contracts/cctp-hook`, v0.1.0) | [`CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q`](https://stellar.expert/explorer/testnet/contract/CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q) |
| Escrow it serves (admin-updatable: `set_escrow`) | v1.4 `CAZOT6X7PXNCGSGPYICAKTTIPWVBGZ6HJYROKKFMZXY2JQFUJRGM6JF4` |
| Admin | CLI identity `cctp-spike` (`GCZWKQ5D…X56CT`) |
| TokenMessengerMinter / USDC SAC | `CDNG7HXA…LRTHP` / `CBIELTK6…DAMA` (Titian's USDC) |
| Deploy tx | [`41014b60…`](https://stellar.expert/explorer/testnet/tx/41014b6013de4dba71c653b8bd54e9ff654205af1a34065c63a9850f5122c7b2) |

## How it works

1. The buyer signs `set_hook(intent_id, CBBLIP…)` on the escrow, and `set_destination(intent_id, buyer, domain, mint_recipient, max_fee)`
   on the hook. `mint_recipient` is the EVM address left-padded to 32 bytes. `max_fee` is in 7-decimal units: Iris's
   `forwardFee.high` ×10 plus 0.001 USDC (`web/src/lib/cctp.ts` `forwardFee`). The destination is keyed by
   (order, buyer), so nobody else can overwrite it.
2. At settlement the escrow approves the hook and calls `on_settle(intent_id, recipient, amount)`. The hook accepts only
   the configured escrow (`escrow.require_auth()`, which passes only when the escrow is the caller). It looks up
   (intent_id, recipient), pulls `amount` rounded down to a multiple of 10 (CCTP has 6 decimals), approves the TMM, and calls
   `deposit_for_burn_with_hook` with a zero `destination_caller`, finality 2000 and `cctp-forward`. It then emits `burned`.
3. It does not pull anything when there is no destination or the fee would eat the amount. The escrow pays whatever the hook
   leaves (the last-digit dust too) to the buyer on Stellar. If the burn reverts, the escrow rolls the hook back and pays
   the buyer everything.
4. Iris (`GET /v2/messages/27?transactionHash=<settlement tx>`) reports `status: complete`, then `forwardState` and
   `forwardTxHash` (the Base mint). `GET /api/cctp?tx=<hash>` wraps it.

## Spike: Stellar to Base Sepolia, directly on the TMM (2026-12-21)

Throwaway account `cctp-spike` [`GCZWKQ5D…X56CT`](https://stellar.expert/explorer/testnet/account/GCZWKQ5DN4XFUGDPLS27MY5J5AGCMEEXLJKUOJF63DLIWTJNPPQX56CT),
funded with 2 USDC from `titian-seller-brl`. Random EVM recipient `0x2f76B79bF3B57737259836B9A1b11359e636697D`.

- USDC trustline: [`fa0dd295…`](https://stellar.expert/explorer/testnet/tx/fa0dd2953438899b6f8662a02ac0703a2418c86f2a7f0e3072a1924290a7749a). Funding 2 USDC: [`14e9a49d…`](https://stellar.expert/explorer/testnet/tx/14e9a49df5c5de17c72af5cd7cd8f6f47a04b59b9529ba89b8359648b43764cd)
- `approve` TMM: [`7189d709…`](https://stellar.expert/explorer/testnet/tx/7189d70931dfd0c10e016064decb8b170ba8fa3c51d1303c9ecc23dc1325f95a)
- `deposit_for_burn_with_hook` 1 USDC to domain 6, `max_fee` 0.06: [`07b1271f…`](https://stellar.expert/explorer/testnet/tx/07b1271f13aceab797c367596e161d835be59865bbd5b393760363f739dad3a7)
- Iris: [`/v2/messages/27?transactionHash=07b1271f…`](https://iris-api-sandbox.circle.com/v2/messages/27?transactionHash=07b1271f13aceab797c367596e161d835be59865bbd5b393760363f739dad3a7) returned `status: complete`, `forwardState: COMPLETE`,
  nonce `0x53522d59…`, `feeExecuted` 60000 (= `max_fee`)
- Base Sepolia mint by Circle's forwarder: [`0xc6b8318e…`](https://sepolia.basescan.org/tx/0xc6b8318e0bc82e704f4ca6e928a35d8ba074723a035eec95e241be48a989a595), status 1. The recipient received **0.94 USDC**.

## The deployed hook, end to end (stand-in escrow)

The same path, through the deployed hook's `on_settle`. For this test `cctp-spike` stood in for the escrow: the admin
pointed `set_escrow` at it, it approved the hook as the escrow does, and it called `on_settle`.
Then `set_escrow` went back to v1.4. Amount 1.0000003 USDC: the hook burned 1.0000000.

- `set_escrow(cctp-spike)`: [`ac804da7…`](https://stellar.expert/explorer/testnet/tx/ac804da707243f5124bfe4a85dfebfe8839b91cff570804aaef75ad31d3fa188). `set_destination(1, …, 6, 0x2f76…, 0.06)`: [`93d367a0…`](https://stellar.expert/explorer/testnet/tx/93d367a00185cc1767fac0ba3fb6131429d02a7ff4a650f39d3566565cdd1cb2). `approve` hook: [`b16b363e…`](https://stellar.expert/explorer/testnet/tx/b16b363e2448dacfe0c925bcde0235d7c4aa525a00b49d6784d19c5e4d240154)
- `on_settle(1, cctp-spike, 10000003)` emitted `burned` (amount 10000000): [`d54f59ae…`](https://stellar.expert/explorer/testnet/tx/d54f59aedc86f7c9c8a8a43fc4176236ce770ad8a34cd8934d44e8488ab79932). It cost about 4.0M instructions.
- Iris: [`/v2/messages/27?transactionHash=d54f59ae…`](https://iris-api-sandbox.circle.com/v2/messages/27?transactionHash=d54f59aedc86f7c9c8a8a43fc4176236ce770ad8a34cd8934d44e8488ab79932) returned `status: complete`, `forwardState: CONFIRMED`, nonce `0x04a0a3b0…`
- Base Sepolia mint: [`0xd76ff72f…`](https://sepolia.basescan.org/tx/0xd76ff72fcc6e1709de8810a9e131a1ee99a29d3e7960c4482136b588fe1b2195), status 1. The recipient's balance went from 0.94 to **1.88 USDC**.
- `set_escrow(v1.4)` restored: [`a64ecb7c…`](https://stellar.expert/explorer/testnet/tx/a64ecb7ca4d2bb078e5508a1f4e618735db8301c76155976d7251802b2bc8431)

## Through the live escrow

Not played here: it needs an order to settle. A buyer with an open v1.4 order (not a remittance: `set_hook` refuses those):

```sh
stellar contract invoke --id CAZOT6X7… --source <buyer> -- set_hook --intent_id <id> --hook CBBLIPVP…
stellar contract invoke --id CBBLIPVP… --source <buyer> -- set_destination --intent_id <id> --buyer <buyer> \
  --domain 6 --mint_recipient 000000000000000000000000<evm address, no 0x> --max_fee 540000
```

Then settle as usual. The escrow's `hook_called` event shows `pulled`, and the hook's `burned` event shows the burn.
`GET /api/cctp?tx=<settlement tx hash>` follows it to the Base mint. For v1.5, the admin runs `set_escrow --escrow <v1.5 id>`.

## Web

- `web/src/lib/cctp.ts`: `hookConfig()`, `forwardFee(domain)`, `evmToBytes32()`, `setDestinationTx(buyer, intentId, domain, evm)` (unsigned XDR for the wallet), and `burnStatus(txHash)`.
- `web/src/app/api/cctp/route.ts`:
  - `GET` returns the config plus the chains and their fee caps.
  - `GET ?tx=` returns the Iris status and mint link.
  - `POST {buyer,intentId,domain,evm}` returns `{xdr}`.
- `NEXT_PUBLIC_CCTP_HOOK` overrides the hook id.

On this machine the ISP hijacks DNS for `*.circle.com`. `curl --resolve iris-api-sandbox.circle.com:443:104.18.26.249` gets through.
Vercel is not affected.
