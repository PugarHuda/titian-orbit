// The buy flow without the site's chrome, for /embed.js to open in a host page's iframe.
// ?amount= presets the USDC amount, ?account= fixes the Stellar address that receives it.
import { StrKey } from "@stellar/stellar-sdk";
import { BuyFlow } from "@/components/BuyFlow";

export const metadata = { title: "Buy USDC · Titian" };

export default async function Embed({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const amount = typeof sp.amount === "string" && /^\d{1,6}(\.\d{1,7})?$/.test(sp.amount) ? sp.amount : undefined;
  const account = typeof sp.account === "string" && (StrKey.isValidEd25519PublicKey(sp.account) || StrKey.isValidContract(sp.account)) ? sp.account : undefined;
  return (
    <div className="page">
      <style>{"header.top, footer.foot { display: none } .page { padding-top: 12px }"}</style>
      <BuyFlow presetAmount={amount} account={account} />
      <p className="sub" style={{ textAlign: "center" }}>
        <a href="https://titian-orbit.vercel.app" target="_blank" rel="noreferrer">Titian</a>: USDC for a bank payment, released by an on-chain proof (Stellar testnet)
      </p>
    </div>
  );
}

// Request-time page (reads the URL).
export const instant = false;
