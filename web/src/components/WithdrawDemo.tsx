"use client";
// Does what a Stellar wallet does for a SEP-24 withdrawal, so it can be tried with no wallet:
// a funded testnet account, test USDC from the DEX, SEP-10 sign-in, POST .../withdraw/interactive,
// then the interactive page. The key stays in this tab's sessionStorage.
import { useState } from "react";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { HORIZON_URL, PASSPHRASE, USDC_ISSUER } from "@/lib/config";
import { signIn } from "@/lib/wallet";
import { useT } from "./Lang";
import { submitTx } from "@/lib/submit";

export function WithdrawDemo() {
  const t = useT();
  const [step, setStep] = useState("");
  const [err, setErr] = useState("");
  async function go() {
    setErr("");
    try {
      const kp = Keypair.random();
      const signLocal = async (xdr: string) => { const t = TransactionBuilder.fromXDR(xdr, PASSPHRASE); t.sign(kp); return t.toXDR(); };
      setStep("Funding a testnet account with Friendbot…");
      const fb = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
      if (!fb.ok) throw new Error("Friendbot did not fund the account, try again");
      setStep("Buying 20 test USDC on the Stellar DEX…");
      const h = new Horizon.Server(HORIZON_URL);
      const usdc = new Asset("USDC", USDC_ISSUER);
      const tx = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(Operation.changeTrust({ asset: usdc }))
        .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: kp.publicKey(), destAsset: usdc, destAmount: "20" }))
        .setTimeout(120).build();
      tx.sign(kp);
      await submitTx(h, tx);
      setStep("Signing in with SEP-10…");
      const jwt = await signIn(kp.publicKey(), signLocal);
      setStep("Starting a SEP-24 withdrawal…");
      const fd = new FormData();
      fd.set("asset_code", "USDC");
      fd.set("amount", "10");
      const r = await fetch("/sep24/transactions/withdraw/interactive", { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: fd }).then((x) => x.json());
      if (!r.url) throw new Error(r.error ?? "the anchor did not return an interactive url");
      sessionStorage.setItem(`titian:test:${kp.publicKey()}`, JSON.stringify({ secret: kp.secret(), jwt }));
      location.href = r.url;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setStep("");
    }
  }
  return (
    <div className="panel" style={{ maxWidth: 520 }}>
      <h2>{t("Try a withdrawal without a wallet")}</h2>
      <p className="note">{t("This page plays the wallet: it makes a funded testnet account, buys 20 test USDC on the DEX, signs in with SEP-10 and starts a SEP-24 withdrawal of 10 USDC, then opens the same page a wallet would open.")}</p>
      <button type="button" className="btn light wide mt" disabled={!!step} onClick={go}>{step || t("Try it with a test wallet")}</button>
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}
