# Gaian and Fystack in Titian

Moved here from the README; links are relative to the repository root.

## Gaian: pay any PIX QR code with the USDC (sponsored track)

A buyer who got USDC on Titian can spend it at a shop without selling it back first: Titian quotes a PIX QR code
through [Gaian](https://gaian.network)'s v2 API and the buyer's wallet signs the USDC payment Gaian builds.

1. `POST /api/v2/users`, `/users/{id}/wallets` (the buyer's Stellar address), `/users/{id}/kyc`, then poll
   `/users/{id}/markets` until `BR` is `APPROVED`. One Gaian user per Stellar account, cached for 30 days.
2. `POST /api/v2/quote` with the QR string, `chainId: 148` (Stellar) and `settlementCurrency: "USDC"`, then
   `POST /api/v2/orders`, which returns an unsigned Stellar transaction with Gaian's memo.
3. The wallet signs and submits it; `POST /api/v2/orders/{id}/verify` with the hash, then `GET /api/v2/orders/{id}`
   until it is `completed`.

Every request is HMAC-SHA256 signed ([`web/src/lib/gaian.ts`](../web/src/lib/gaian.ts), test in
[`web/test/rules.test.ts`](../web/test/rules.test.ts)); the route is [`/api/gaian`](../web/src/app/api/gaian/route.ts),
behind a SEP-10 session and a rate limit. Judge mode runs it as its last step. On 2026-12-20 it paid Gaian's 25 BRL
sandbox PIX code with 4.79 USDC in
[`153fed9f…`](https://stellar.expert/explorer/testnet/tx/153fed9f4e8013dbfebbb4e6339a3d4726e5ceffb10a606233e6ae756336b5e4),
and Gaian reported the order `completed`. **Simulated:** Gaian's sandbox fakes the PIX payout and the KYC (the app
sends Gaian's test identity, and refuses to outside the sandbox, where the user goes through Gaian's hosted KYC).

## Fystack + Gaian: cash out to any QR code through the anchor's treasury (sponsored track)

https://titian-orbit.vercel.app/cashout (75 s recording of one full run, no narration: https://youtu.be/2umRwpUBtz8). Paste a PIX, VietQR, Indonesian QRIS, Philippine QR Ph or Thai PromptPay code (or leave it empty for a sample code) and
pay it with USDC. No local buyer is needed, and the anchor never holds the user's USDC in a hot key:

```
wallet ──USDC + memo──▶ Fystack MPC treasury ──(policy)──▶ anchor hot account ──Gaian order XDR──▶ Gaian ──▶ PIX / VietQR
        1. quote          2. deposit, credited            4. refill             3. payout
```

1. **Quote** (`POST /api/cashout {action:"quote"}`, SEP-10 session): Gaian `parseQr` decodes who the QR pays
   (the sandbox PIX code reads `FULANO DE TAL`, São Paulo) and `quote` prices it in USDC on Stellar (`chainId` 148).
   The answer is the treasury's Stellar address (from Fystack `GET /wallets/{id}/deposit-address`), a one-time
   `tq-…` memo and the USDC to send (Gaian's quote plus 1% for the minutes until payout).
2. **Deposit**: the wallet pays the treasury with that memo. On settle the server checks the payment on Horizon
   (sender, receiver, asset, amount, memo) and looks for Fystack's own record of it
   (`GET /workspaces/{ws}/transactions?direction=in&search={hash}`, or the `deposit.confirmed` webhook).
3. **Payout**: the anchor's hot account opens a Gaian order for the QR, signs the XDR Gaian returns (memo
   included), submits it, and calls `verify` until Gaian reports `completed`.
4. **Refill**: the server asks Fystack to move the same USDC from the treasury to the hot account
   (`POST /wallets/{id}/request-withdrawal`, idempotency key derived from the memo, so a retried settle cannot
   refill twice). Fystack's policy **Titian anchor refills** decides it:
   - ALLOW: the anchor's API key, USDC, to the hot account, at most 25 USDC;
   - DENY: the anchor's API key sending treasury money to any other address;
   - DENY: more than 200 USDC out of the treasury in 24 hours.
   Anything the policy does not allow waits for the approval group (threshold 1), and stays on hold in the
   treasury until then. A leaked anchor API key can therefore only top up the anchor's own account, in small steps.

When something goes wrong the user is never left waiting on a person:

- **Refunds:** if Gaian refuses the order, or reports the payout `failed` or `refunded`, the hot account sends the
  USDC straight back to the user (memo `refund tq-…`), and the treasury refills the hot account under the same policy.
  A sender who has no USDC trustline (paid with XLM, or removed it since) gets the refund as a claimable balance only
  they can claim, instead of a payment that would bounce.
- **Float check:** a quote is refused when the hot account cannot cover it, so USDC is never taken in that cannot be
  paid out.
- **Screening:** a sender whose deposit Fystack's KYT rejects (webhook) is flagged and cannot cash out again until the
  screening is approved.
- **Any asset in:** a path payment counts. A wallet holding only XLM pays the QR, the DEX converts, and the treasury
  still receives exactly the USDC. The app asks Horizon for the best XLM→USDC path, then checks it against Reflector's
  CEX/DEX XLM price ([`/api/fair?c=XLM`](https://titian-orbit.vercel.app/api/fair?c=XLM)): the user pays at most 2% over
  the best path and 3% over the oracle, and nothing at all if the book is more than 3% worse than the oracle. The DEX
  cannot vouch for its own price; the oracle can.
- **Pay from a phone:** a SEP-7 `web+stellar:pay` link and QR for the quote. Any wallet holding the signed-in account
  pays it, and the anchor finds the memo on the ledger (live CI pays the QRIS run from the parsed link).
- **Settles without the browser:** Fystack's `deposit.confirmed` webhook settles the cash-out itself, so closing the
  tab after paying is fine; the wallet's own settle call and the webhook can arrive together and get the same result.
- **Rate limits per person:** six cash-outs an hour per SEP-10 account, thirty per address.
- **Concurrent use:** the anchor key signs SEP-10, SEP-31, refunds and payouts. Two of those at once used to race on
  its sequence number. Every key-signed Soroban send is now rebuilt on the fresh sequence with a 45 s time bound just
  before it goes out, and rebuilt again on `tx_bad_seq`, `TRY_AGAIN_LATER` (the queue holds one transaction per
  account), `DUPLICATE`, or a transaction dropped from the queue (once its bound has passed it can never land, so a
  resend cannot pay twice); classic payments resequence on `tx_bad_seq` ([`web/src/lib/ramp.ts`](../web/src/lib/ramp.ts)).
  Live CI forces the race and sends five transactions from one key at once
  ([`web/scripts/seq-race.ts`](../web/scripts/seq-race.ts)).

The same cash-out is a **SEP-6 withdrawal** for any Stellar wallet: `GET /sep6/withdraw?funding_method=QR_BR&dest=<PIX
code>&dest_extra=<BRL>` (or `QR_VN`, `QR_ID` for Indonesian QRIS, `QR_PH`, `QR_TH`) answers with the treasury as `account_id` and the `tq-` memo, and polling
`/sep6/transaction` settles it once the payment is on the ledger (`pending_user_transfer_start` → `pending_anchor` →
`completed`, or `refunded`). Live CI plays it, paid in XLM.

**Proof of reserves and policy as code.** [`/api/treasury`](https://titian-orbit.vercel.app/api/treasury) returns a payload
signed with the anchor's key (`titian.reserves.v2`): the assets (the treasury's USDC on the ledger and per Fystack, any
indexer lag shown, not hidden, and the hot float) and the liabilities (USDC held for sellers in their own Fystack
vaults, which is theirs, not the anchor's). `/cashout` checks it in the browser: the signer must be the stellar.toml
`SIGNING_KEY`, the ed25519 signature must hold, and every balance is re-read from Horizon and must match exactly. The refill policy lives in the repo ([`web/src/lib/fystack-policy.json`](../web/src/lib/fystack-policy.json));
[`/api/treasury?check=policy`](https://titian-orbit.vercel.app/api/treasury?check=policy) runs each rule through Fystack's
`POST /policies/rules/validate`, checks that the live policy is the active one, and says whether it names today's hot
account; live CI fails if not. (The policy names two hot accounts: this deployment's, and `GDJJB3OD…`, which the first submission's site still uses with
the same treasury. This deployment's key changed on 2026-12-22, and the workspace owner approved the matching policy
change the same day.)

**Pay my QR.** [`/request`](https://titian-orbit.vercel.app/request) turns a local code (pasted, scanned, or read from a
picture) into a link. Someone abroad opens it, pays a seller from their own bank, and the escrow's USDC pays the code. The
request is in the link's `#fragment`, so it reaches no server until the payer asks for a price, and a code whose checksum
does not match is dropped ([`payQr.ts`](../web/src/lib/payQr.ts), test [`ask-qr.test.ts`](../web/test/ask-qr.test.ts)).

**Seller vaults.** On `/sell`, a seller can open a Fystack MPC wallet of their own (created through the API, its USDC
trustline MPC-signed) to keep USDC between sales outside a hot key. A withdrawal can only go back to the seller's own
account, which the server fixes, and waits for the approval group ([`web/src/lib/vault.ts`](../web/src/lib/vault.ts),
journey [`web/scripts/vault-wallet.ts`](../web/scripts/vault-wallet.ts)). The page follows the withdrawal's Fystack status
until the USDC lands, then hands the seller straight to listing it. To be plain about custody: the vault is an MPC
wallet in the anchor's Fystack workspace, so the anchor's approval group, not the seller, signs its withdrawals. It is
custody by the anchor with a policy around it, which is why the reserves list it as a liability, not as the anchor's.

The anchor's hot account is saved in the workspace's Fystack address book ("Titian anchor hot account"), so the one
address the policy lets the anchor key refill without approval is also the named, trusted recipient in the dashboard.

**No wallet needed:** `/cashout` scans a QR with the camera (the browser's own `BarcodeDetector`), and a passkey can
stand in for a wallet: WebAuthn's PRF extension derives the account's ed25519 seed from the passkey, so the same
fingerprint always opens the same testnet account and no key is stored ([`web/src/lib/passkey.ts`](../web/src/lib/passkey.ts)).

What else is Fystack's here: the treasury is an MPC wallet created through the API (`POST /wallets`,
`wallet_type: mpc`, Stellar testnet); its USDC trustline was opened by an MPC-signed `PUT /wallets/{id}/asset/{asset}`
([`127e5dcd…`](https://stellar.expert/explorer/testnet/tx/127e5dcd648d669994fc5190b5fbfc8f371befe424134e72ffcfbc77248ee73d));
every API call is signed with an Ed25519 client key (`ACCESS-SIGN` over `method/path/timestamp/body`);
[`/api/fystack`](../web/src/app/api/fystack/route.ts) receives the workspace's webhooks and verifies each against the
workspace's Ed25519 verification key before recording it (deduplicated by `idempotency_key`);
[`/api/treasury`](https://titian-orbit.vercel.app/api/treasury) shows the treasury's balances, on-hold amounts, policy,
last movements and Gaian's reference rates for its nine markets (IDR, VND, PHP, BRL, THB, ARS, PEN, BOB, COP).
Tests for both signing schemes and the webhook check: [`web/test/partners.test.ts`](../web/test/partners.test.ts).
The journey runs in [live CI](../.github/workflows/live.yml) as [`web/scripts/cashout-wallet.ts`](../web/scripts/cashout-wallet.ts).

One run, 2026-12-20: 4.8388440 USDC into the treasury
([`9e01e141…`](https://stellar.expert/explorer/testnet/tx/9e01e14157b21e542319b27ac692f7d721e060109f21035a64c5d95f131f50cc)),
the anchor paid the 25 BRL PIX code with 4.7909346 USDC
([`b5dd2c91…`](https://stellar.expert/explorer/testnet/tx/b5dd2c91cdd136ba4d04d17930b1fd7ee4cb3290ff78b5b7f3c8101bccfc75af)),
Gaian `completed`; that refill waited for the approval group, because the policy itself was not yet approved.
After its approval, the next run was the full loop with no human step: deposit
[`0cdf36cd…`](https://stellar.expert/explorer/testnet/tx/0cdf36cd0236c9bec9c1d7bde7283c46c50b0e0254d73ee74885ca0c142d3dd4),
Gaian payout [`a4cb45c4…`](https://stellar.expert/explorer/testnet/tx/a4cb45c42f4d4fc2c3b73927bc71a017560a1359137342dc3cc9e00d19f8c500),
and Fystack auto-approved the 4.79 USDC refill by policy and its MPC signers sent it, 15 s later
([`1bacf2c4…`](https://stellar.expert/explorer/testnet/tx/1bacf2c48d3cefe664d25360003e95dff259853d29e7238e7c2a38448284b95b)). **Simulated:** Gaian's sandbox fakes the PIX payout and KYC; Fystack's sandbox is a test
environment. Gaian's direct bank transfer payouts are production-only, so QR codes are the payout here.

