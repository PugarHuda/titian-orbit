# Demo video script (about 3 minutes)

Record at 1440×900, browser zoom 100%, a testnet wallet (Freighter or any the wallet kit lists) with a juror key from `.secrets.env` imported.
Have a terminal open in `titian/web` for the last shot.

## 0:00 – 0:20  The problem

**Screen:** home page hero.

> "In most countries there is no Stellar anchor. Running one takes a licence, bank partners and capital. People
> already trade USDC peer to peer on Telegram, but someone always has to trust a screenshot. Titian replaces that
> screenshot with a proof the contract checks on-chain."

## 0:20 – 1:05  Buy USDC with a bank transfer

1. Press **Test wallet**. Point at the note: *0 XLM, Titian paid the reserve* (sponsored reserves).
2. Point at the seller row: price vs the Reflector oracle, sales, average release time, disputes lost.
3. **Reserve 10 USDC.** The pay card shows the IBAN, the amount and a SEPA QR code.
4. **Send … and prove it.** Open **See the settlement on Stellar Expert** and show the checklist: attestor signature,
   amount, payee hash, order id, payment never used before.

> "The contract rebuilds the Reclaim claim hash, recovers the attestor signature with secp256k1, and only then
> releases the USDC. A real Reclaim production proof is in the test suite."

## 1:05 – 1:45  Send money home: two peer-to-peer legs

1. **Buy more**, then **Send to someone's bank**, BRL, `pix:familia@banco.br`. Reserve, pay in EUR, prove.
2. The done screen says the USDC is now a BRL cash-out offer.
3. Switch to **Pay in BRL** and open **Compare all sellers**: the new offer is at the oracle rate. Pick it, reserve:
   the pay card shows the family's Pix key and a Pix QR code.

> "Europe to Brazil with no licensed company in the middle: one P2P leg in, one P2P leg out, the escrow in between."

## 1:45 – 2:30  When the proof fails: the panel

1. On that BRL order press **I paid but the proof fails**. Add a note: *Paid by Pix at 10:15, end-to-end id E1234*.
2. Open **/disputes**: the order, the note, *Votes: 0 / 0 (2 of 3 decide)*.
3. `/disputes` lists the three jurors drawn for the order. Vote **Pay the buyer** in the wallet, or in the terminal: `node scripts/vote.ts <order> buyer 2` (votes with the next two drawn jurors whose keys are in `.secrets.env`).
4. Refresh: the order is gone. Open **/receipts**: the two votes, the release, and *seller lost … of bond*.

> "Disputes go to a 2-of-3 panel that can only pick buyer or seller. A seller who loses pays 10% of the order
> from their bond to the buyer."

## 2:30 – 2:50  It is a real anchor

**Screen:** https://demo-wallet.stellar.org with asset `USDC` / `titian-orbit.vercel.app`, or the README screenshot of
the completed deposit. Optionally run `node scripts/sep24-wallet.ts https://titian-orbit.vercel.app`.

> "To any Stellar wallet Titian is a normal SEP-24 anchor: SEP-1, 10, 12, 24, 31 and 38, with no database. Every
> deposit's status lives in the contract."

## 2:50 – 3:00  Close

**Screen:** README "Safety nets" table.

> "33 contract tests, including a 600-step fuzz test showing the escrow always holds every seller's USDC, bond and juror stake. /stats checks the same thing live.
> Titian: a footbridge between your bank and Stellar."

## Before recording

- Run `node scripts/seed.mjs` if the offers are low (the BRL offer the remittance creates is only a few USDC).
- The `/receipts` page reads about a week of ledgers, so it takes a few seconds to load.
