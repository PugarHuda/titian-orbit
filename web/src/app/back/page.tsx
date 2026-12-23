import { Suspense } from "react";
import { Back } from "@/components/Back";

export const metadata = { title: "Back a seller · Titian" };

export default function BackPage() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Open to everyone</p>
        <h1 suppressHydrationWarning data-i18n="">Back a seller you know</h1>
        <p className="lede" suppressHydrationWarning data-i18n="backLede">
          A new seller has no record yet. Put USDC behind one you trust and buyers see it on their offers. Each time the dispute
          panel rules against that seller, a quarter of it is burned. Nobody is paid from that, so nobody gains by staging it.
        </p>
      </div>
      <Suspense><Back /></Suspense>
    </div>
  );
}
