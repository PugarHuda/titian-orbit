import { JudgeTour } from "@/components/JudgeTour";

export const metadata = { title: "Judge mode · Titian" };

export default function Judge() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Judge mode</p>
        <h1 suppressHydrationWarning data-i18n="">The whole product in two minutes</h1>
        <p className="lede" suppressHydrationWarning data-i18n="judgeLede">
          One button plays a new user on Stellar testnet: a wallet buys USDC by proving a bank transfer, tries five ways to
          cheat the contract, opens a dispute on a second order, and cashes out through SEP-6. Every step calls the same
          public endpoints a wallet uses, and links what it did on-chain.
        </p>
      </div>
      <JudgeTour />
      <p className="note mt">
        <span suppressHydrationWarning data-i18n="">Then:</span> <a href="/verify" suppressHydrationWarning data-i18n="">re-check a proof in your browser</a>, <a href="/rails" suppressHydrationWarning data-i18n="">who you trust on each rail</a>, <a href="/stats" suppressHydrationWarning data-i18n="">proof of reserves</a>,{" "}
        <a href="/disputes" suppressHydrationWarning data-i18n="">the dispute you just opened</a>, <span suppressHydrationWarning data-i18n="judgeAndThe">and the</span>{" "}
        <a href="https://github.com/PugarHuda/titian-orbit/actions/workflows/live.yml" suppressHydrationWarning data-i18n="">anchor test suite run every 6 hours</a>.
      </p>
    </div>
  );
}
