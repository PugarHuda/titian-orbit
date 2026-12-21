// SEP-24 interactive withdrawal, opened by a wallet: a cash-out offer from the signed-in account.
import { verifyJwt } from "@/lib/anchor";
import { SellForm } from "@/components/SellForm";
import { WithdrawDemo } from "@/components/WithdrawDemo";

export const metadata = { title: "Withdraw USDC (SEP-24) · Titian" };

export default async function Withdraw({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token : "";
  const claims = verifyJwt<{ txid?: string; kind?: string }>(token);
  if (!claims?.txid || claims.kind !== "withdrawal") {
    return (
      <div className="page">
        <div className="page-head">
          <p className="kicker" suppressHydrationWarning data-i18n="">Withdraw USDC (SEP-24)</p>
          <h1 suppressHydrationWarning data-i18n="">{token ? "This withdrawal link has expired" : "Cash out to your bank, from any wallet"}</h1>
          <p className="lede" suppressHydrationWarning data-i18n={token ? "" : "withdrawLede"}>
            {token
              ? "Start the withdrawal again from your wallet to get a fresh link."
              : "A Stellar wallet that supports SEP-24 opens this page when you withdraw USDC through Titian. Your USDC becomes a cash-out offer in the escrow; a local buyer pays your bank, proves it, and takes it. Nobody holds your USDC in between."}
          </p>
        </div>
        <WithdrawDemo />
      </div>
    );
  }
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Withdraw USDC</p>
        <h1 suppressHydrationWarning data-i18n="">Cash out to your bank</h1>
        <p className="lede">
          Your USDC becomes a cash-out offer in the escrow. A local buyer pays your account, proves the transfer, and
          takes the USDC; until then you can take it back. Your wallet shows the progress.
        </p>
      </div>
      <SellForm withdraw={{ token, txid: claims.txid, account: claims.sub, amount: typeof sp.amount === "string" ? sp.amount : undefined, currency: typeof sp.currency === "string" ? sp.currency : undefined }} />
    </div>
  );
}

// rendered per request: the token is in the query
export const instant = false;
