import { SellForm } from "@/components/SellForm";
import { Vault } from "@/components/Vault";
import { CctpIn } from "@/components/CctpIn";

export const metadata = { title: "Sell or cash out USDC · Titian" };

export default function Sell() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Sellers and cash-outs</p>
        <h1 suppressHydrationWarning data-i18n="">Lock USDC, get paid in your bank</h1>
        <p className="lede" suppressHydrationWarning data-i18n="sellLede">
          Buyers pay your account directly. The contract only releases your USDC after it verifies a proof that your
          account received the money, or after you release it yourself.
        </p>
      </div>
      <SellForm />
      <CctpIn />
      <Vault />
    </div>
  );
}
