import { Receipts } from "@/components/Receipts";

export const metadata = { title: "Receipts · Titian" };

export default function ReceiptsPage() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Straight from contract events</p>
        <h1 suppressHydrationWarning data-i18n="">Receipts</h1>
        <p className="lede" suppressHydrationWarning data-i18n="receiptsLede">
          Every release, panel vote and slashed bond from the last week, read from the escrow contract&apos;s events. No database
          sits in between: each row links to its Stellar transaction.
        </p>
      </div>
      <Receipts />
    </div>
  );
}
