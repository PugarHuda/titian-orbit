# The problem

Stellar wallets already know how to deposit fiat through anchors (SEP-24). In most countries, though, there is no
anchor. Running one takes a licence, banking partners and working capital. Meanwhile people in those countries
already hold bank and payment-app accounts, and some of them would happily sell USDC for local money.

Peer-to-peer trading fills that gap today on Telegram and in exchange P2P desks. Those desks have one weak point:
someone, either the counterparty or a moderator, has to decide whether the bank transfer really happened.

Titian moves that decision into a contract. The contract does not trust a screenshot. It accepts a signed record of
the transfer, taken straight from the payment provider's own TLS session.

## Who it is for

Three people the live build serves today, each on a rail that millions already use:

| Who | What they do on Titian | The rail |
|---|---|---|
| A worker in Europe sending money home | pays a seller in EUR and proves it; the USDC becomes a BRL offer the next local buyer pays straight to the family's Pix key | SEPA in, Pix out |
| A freelancer paid in USDC | pays a shop's QR code from a Stellar wallet (`/cashout`), no exchange account, no local buyer needed | PIX, VietQR, Indonesian QRIS, Philippine QR Ph, Thai PromptPay through Gaian |
| Anyone with spare USDC and a bank app | sells it to local buyers at the oracle rate plus a premium they choose, with no counterparty risk on their side | any bank a zkTLS provider covers |

Why these rails:

- Sending money abroad still costs about **6.4% of a $200 transfer** on average
  ([World Bank, Remittance Prices Worldwide](https://remittanceprices.worldbank.org)). Titian's contract fee is
  0.25%, and a seller's price must stay within 3% of the Reflector oracle rate.
- **Pix**: 142 million Brazilians, 93% of adults, made a Pix payment in April 2026
  ([Banco Central do Brasil via Mobile Time](https://www.mobiletime.com.br/noticias/14/05/2026/pix-142-mi-brasileiros/)).
  **QRIS**: 65.8 million users and 44.9 million merchants by June 2026, 97% of them small businesses
  ([Bank Indonesia via Antara](https://en.antaranews.com/news/428168/qris-reaches-6577-mln-users-accepted-by-4486-mln-merchants-bi)).
  A cash-out that ends in one of these QR codes reaches nearly every shop in both countries.
- People already trade stablecoins peer to peer: Brazil tops Chainalysis' 2026 adoption index, and coverage of the
  report puts stablecoins at about 96% of domestic P2P activity
  ([Crypto Briefing](https://cryptobriefing.com/brazil-first-chainalysis-crypto-adoption-index/)). Titian keeps that
  market and removes its weak point: the moderator who decides whether a transfer happened.
