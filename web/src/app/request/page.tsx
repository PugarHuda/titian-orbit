// Ask someone abroad to pay your local QR code from their own bank.
import type { Metadata } from "next";
import { AskQr } from "@/components/AskQr";

export const metadata: Metadata = { title: "Ask someone to pay your QR · Titian" };

export default function RequestPage() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Pay my QR</p>
        <h1 suppressHydrationWarning data-i18n="">Your bill, paid from someone else&apos;s bank</h1>
        <p className="lede" suppressHydrationWarning data-i18n="askLede">
          Turn a PIX, QRIS, VietQR, QR Ph or PromptPay code into a link. A relative abroad opens it, pays a seller from the bank
          app they already use, and your code is paid. Neither of you needs a crypto wallet app.
        </p>
      </div>
      <AskQr />
    </div>
  );
}
