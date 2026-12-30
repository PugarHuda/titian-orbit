# Pay by bank, receive USDC on Base (Circle CCTP hook)

The buyer pays by bank as usual. When the order settles, the escrow hands their USDC to the
CCTP hook, which burns it on Stellar through Circle CCTP v2. Circle's forwarding service
(`hook_data = "cctp-forward"`) then mints it to the buyer's address on Base Sepolia (or Arc). The
buyer needs no EVM gas, and the forwarding fee comes out of the minted USDC.

| | testnet |
|---|---|
| Hook contract (`contracts/cctp-hook`, v0.1.0) | [`CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q`](https://stellar.expert/explorer/testnet/contract/CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q) |
| Escrow it serves (admin-updatable: `set_escrow`) | v1.8 `CB34DL53APIQVU3TPM3AAXO2ESZN4RQOAODGPEL7X7QZTW4TRTA3UDB7` (v1.7 `CBHIDPNA…` until 2026-12-30, v1.6 on 2026-12-22, v1.5 `CAYBCZ5M…` until 2026-12-22, v1.4 before) |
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

## Through the live escrow, end to end (2026-12-21)

`cd web && npm run cctp` plays it with a new wallet and no Titian keys. One run, on escrow v1.4 `CAZOT6X7…`:

- Order #51 reserved on a demo-rail EUR offer: pay 4.72 EUR for 5 USDC.
- The buyer names the hook: `set_hook` [`69cf5298…`](https://stellar.expert/explorer/testnet/tx/69cf52984a96cdcd3aaac5f3022d0ca43b2fb5794b1a2648f9ad015e7e9bd87e),
  and the Base Sepolia address: `set_destination` [`9c269aab…`](https://stellar.expert/explorer/testnet/tx/9c269aab43069e6d820235a6a5e361255303f2a901a2af5fe476cd40efb15550).
- The proof settles the order. In the same transaction the escrow pays the hook and the hook burns through CCTP:
  [`e51cd5db…`](https://stellar.expert/explorer/testnet/tx/e51cd5db8c140f63d5df723ef950e28403f3e034375e9d8fa415b0953e10c1bb).
- Iris: `complete`, forward `CONFIRMED`. Base Sepolia mint by Circle's forwarder:
  [`0x38689e69…`](https://sepolia.basescan.org/tx/0x38689e690d6054b96e04dfc1fa2c80ad5a8ac9633827af75aea3dd847f21c269).
- `0x03Ef2038E5cd177f6d339bD947d34C3595bF8139` holds **4.933928 USDC** on Base Sepolia (4.9875 after the 0.25% fee, less Circle's forwarding fee).

v1.4's `set_hook` refuses remittance orders (those with `onward` set), so this path is for buyers.

## Inbound: USDC from Arc into a Stellar account (2026-12-21)

How a seller who holds USDC on another chain funds their offers. CCTP cannot tell a Stellar account from a
contract, so a burn towards Stellar (domain 27) mints into Circle's CctpForwarder
[`CA66Q2WF…`](https://stellar.expert/explorer/testnet/contract/CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ)
(its TokenMessengerMinter is the hook's `CDNG7HXA…`), which pays the address in the hook data.

1. On Arc or Base Sepolia: `approve` the TokenMessenger `0x8FE6B999…2DAA`, then `depositForBurnWithHook(amount, 27,
   forwarder, usdc, forwarder, 0, 2000, hookData)`. The forwarder is both `mintRecipient` and `destinationCaller`, as its
   32-byte contract id. `hookData` is 24 zero bytes, version 0 and the strkey's length (u32, big-endian), then the
   G…, C… or M… strkey. Standard finality (2000) carries no CCTP fee. Arc pays gas in USDC, so a wallet holding only USDC can burn.
2. `GET /api/cctp?from=26&burn=<0x hash>` reads the message from Iris. The server checks the destination domain,
   caller and mint recipient in the **message bytes** (`parseBurnMessage`), not in Iris's decoded copy.
3. `POST /api/cctp {step: "mint", from, burn}`: once attested, the anchor submits `mint_and_forward(message,
   attestation)`. It needs no one's signature, so a passkey wallet with no XLM receives it too. A second submit fails
   with MessageTransmitter's `NonceAlreadyUsed` (#6908): "this burn was already completed on Stellar".

`cd web && npm run cctp:in` plays a round trip with no keys and no faucet (about four minutes):

- Order #22 on escrow v1.5, routed to Arc: `set_hook` [`c78d0a6c…`](https://stellar.expert/explorer/testnet/tx/c78d0a6c27da01826cf8a4d2182507350ecbbaa5659e335d3930be9407b2c1cf),
  `set_destination` [`56eebd64…`](https://stellar.expert/explorer/testnet/tx/56eebd6426cfe5c61f6d9a4a74a20ae525f88da1567c981a5338281bf785521f),
  settlement and burn [`bf6324ff…`](https://stellar.expert/explorer/testnet/tx/bf6324ff66f03018ce1ea10baf5237166e9de1609864f04207ae7b7ce26d62d7).
- Arc mint by Circle's forwarder: [`0x445bfbdd…`](https://testnet.arcscan.app/tx/0x445bfbddc696856c7a6065ead887f0712b4b5d28077ee467f7121475922478e8).
  The new EVM wallet `0xAc1Dc087…095A` holds 4.959315 USDC.
- It burns 4.759315 back towards Stellar (keeping 0.2 for gas): [`0xd2ecb42d…`](https://testnet.arcscan.app/tx/0xd2ecb42d4f681d424ae386a198a16ec196e661621b997b59f5c36d9897eb7580).
- Iris `complete`, fee executed 0. `mint_and_forward` by the anchor: [`1c00ea63…`](https://stellar.expert/explorer/testnet/tx/1c00ea635539d78adc2c2a0aafa7dd498c6c9f2cf13b40196fb66232da27fe50).
  `GCYP3YIF…CLJY` holds **4.7593150 USDC** on Stellar.

The Arc RPC defaults to `https://rpc.testnet.arc.io`; set `ARC_RPC` to use another. On `/sell`, **Bring USDC
from Arc or Base** does steps 1–3 from an EVM wallet in the browser (MetaMask or similar), or completes a burn
made elsewhere from its hash. Clicked through on the live site with a browser wallet (an EIP-1193 provider whose key
signs in the test script), into the passkey smart wallet `CBDXDXJK…CTNJ`, which holds no XLM: Arc burn
[`0xcfcf5e84…`](https://testnet.arcscan.app/tx/0xcfcf5e84ee8f7f00104fddeb2babe5c5b3ac7041e625b4903776b7b37939a686),
received on Stellar [`8decc2a2…`](https://stellar.expert/explorer/testnet/tx/8decc2a25debcf958bba28cc521de0aaa4fc29d932981ff23c018dfcb0364987), 4 USDC.
