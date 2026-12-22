// Judge mode buys 5 USDC and freezes 2 more in a dispute on each run, so the demo EUR seller's
// float runs out after a few dozen runs. When the open EUR float the anchor gates falls below
// LOW, the demo seller opens a fresh 150 USDC offer (swapping testnet XLM for USDC on the DEX
// if it has to). Testnet only: the demo seller is a key this server holds.
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { anchorKeypair } from "./anchor";
import { keepFunded } from "./channels.ts";
import { PASSPHRASE, USDC_ISSUER } from "./config";
import { kv } from "./http";
import { keyClient, listOffers, submitFresh } from "./ramp";
import { sealPayee } from "./seal";

const LOW = Number(process.env.EUR_LOW ?? 80), SIZE = 150;
const USDC = new Asset("USDC", USDC_ISSUER);
const PAYEE = "DE89-3704-0044-0532-0130-00";

export async function eurFloat() {
  const gate = anchorKeypair().publicKey();
  const eur = (await listOffers()).filter((o) => o.currency === "EUR" && o.gate === gate);
  return eur.reduce((n, o) => n + Number(o.available) / 1e7, 0);
}

/** Tops the demo EUR float up if it is low. Returns what it did. */
export async function topUpEur(): Promise<{ float: number; opened?: number }> {
  const float = await eurFloat();
  const secret = process.env.SELLER_EUR_SECRET;
  if (float >= LOW || !secret) return { float };
  const lock = await kv([["SET", "titian:liquidity:eur", "1", "NX", "EX", "600"]]);
  if (lock?.[0] !== "OK") return { float }; // no Redis, or another run is already topping up
  const kp = Keypair.fromSecret(secret);
  const acct = await keepFunded(kp.publicKey(), 5000); // the swap below and the offer's storage rent
  const held = Number(acct.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER)?.balance ?? 0);
  const need = Math.ceil(SIZE * 1.05 + 5); // the offer plus its seller bond
  if (held < need) {
    const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "4000", destination: kp.publicKey(), destAsset: USDC, destAmount: String(need - Math.floor(held)) }))
      .setTimeout(60).build();
    tx.sign(kp);
    await submitFresh(kp, tx);
  }
  const c = await keyClient(secret);
  const { hash, box } = sealPayee(PAYEE);
  const sent = await (await c.create_offer({
    seller: kp.publicKey(), amount: BigInt(SIZE) * 10_000_000n, currency: "EUR", price_e7: 0n, provider: "demo",
    payee_hash: hash, payee_box: box,
    terms: { min_order: 10_000_000n, max_order: 200n * 10_000_000n, gate: anchorKeypair().publicKey(), premium_bps: 100 },
  })).signAndSend();
  return { float, opened: Number(sent.result) };
}
