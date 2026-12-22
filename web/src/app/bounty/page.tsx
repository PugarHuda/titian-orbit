// A standing prize for anyone who gets USDC out of the escrow with a payment that never happened.
import type { Metadata } from "next";
import { Bounty } from "@/components/Bounty";

export const metadata: Metadata = { title: "Break Titian · Titian" };

export default function BountyPage() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Open challenge</p>
        <h1 suppressHydrationWarning data-i18n="">Fake a payment, keep the USDC</h1>
        <p className="lede" suppressHydrationWarning data-i18n="bountyLede">
          This offer sells real testnet USDC for a PayPal payment to an address that cannot exist, so no honest payment can ever
          win it. You know everything the contract checks. Get a claim past it and the USDC is yours; no one approves or refuses.
        </p>
      </div>
      <Bounty />
    </div>
  );
}
