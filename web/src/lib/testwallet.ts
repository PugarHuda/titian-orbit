// A test wallet made in this browser, with its account and USDC trustline paid for by the anchor (CAP-33).
import { HORIZON_URL, PASSPHRASE } from "./config";
import { submitTx } from "./submit";
import { signIn } from "./wallet";

/** Asks the anchor to pay the reserves for `account` (and create it if needed), then adds
 *  the account's own signature and submits. The buyer needs no XLM at all. */
export async function sponsored(account: string, sign: (xdr: string) => Promise<string>) {
  const { Horizon, TransactionBuilder } = await import("@stellar/stellar-sdk");
  // two visitors can be given the same channel account's sequence number: one of them is refused and asks again
  for (let tries = 0; ; tries++) {
    const r = await fetch("/api/sponsor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? `request failed (${r.status})`);
    try {
      return void await submitTx(new Horizon.Server(HORIZON_URL), TransactionBuilder.fromXDR(await sign(j.xdr), PASSPHRASE));
    } catch (e) {
      if (tries >= 3) throw e;
      await new Promise((x) => setTimeout(x, 1000 + Math.random() * 3000));
    }
  }
}

/** A new account with a USDC trustline and 0 XLM, signed in to the anchor. Testnet only. */
export async function testWallet(): Promise<{ account: string; secret: string; session: string }> {
  const { Keypair, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const kp = Keypair.random();
  const sign = async (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
    tx.sign(kp);
    return tx.toXDR();
  };
  await sponsored(kp.publicKey(), sign);
  return { account: kp.publicKey(), secret: kp.secret(), session: await signIn(kp.publicKey(), sign) };
}
