// Channel accounts: they lend a sequence number and pay the fee, so work that does not need the anchor's own signature
// does not wait behind its orders (about one transaction per ledger, `turn` in ramp.ts). Their keys are derived from
// the anchor's, and they hold a little XLM and nothing else.
//   sponsor: a visitor's new wallet, submitted from their browser
//   relay:   contract calls anyone may make (fulfill, finalize, escrow proofs)
//   order:   new orders, which the anchor authorizes inside the transaction (orders.ts)
import { createHash, randomInt } from "node:crypto";
import { BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { anchorKeypair } from "./anchor.ts";
import { HORIZON_URL, PASSPHRASE } from "./config.ts";
import { kv } from "./http.ts";
import { keyClient } from "./ramp.ts";
import { submitTx } from "./submit.ts";

const POOL = { sponsor: 8, relay: 6, order: 8 };
export const channelKeypair = (anchor: Keypair, use: keyof typeof POOL, n: number) =>
  Keypair.fromRawEd25519Seed(createHash("sha256").update(anchor.rawSecretKey()).update(`titian ${use} channel ${n}`).digest());

const xlm = (a: Horizon.AccountResponse) => Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0);

/** Keeps an account that pays fees above `min` XLM, from Friendbot. Testnet's storage rent moves with the size of the
 *  whole ledger: on 2026-12-22 one order went from 2 XLM to over 100 in three hours, and emptied accounts holding 20.
 *  Friendbot funds only new accounts, so an existing one is topped up by merging a fresh one into it. */
export async function keepFunded(address: string, min: number) {
  const h = new Horizon.Server(HORIZON_URL);
  const load = (a: string) => h.loadAccount(a);
  const missing = (e: { response?: { status?: number } }) => e.response?.status === 404;
  // Friendbot answers before every Horizon server has the ledger that opened the account
  const opened = async (a: string) => {
    for (let n = 0; ; n++) {
      try { return await load(a); } catch (e) { if (n >= 10 || !missing(e as object)) throw e; }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
  const there = await load(address).catch((e) => { if (missing(e)) return null; throw e; });
  if (there && xlm(there) >= min) return there;
  const giver = Keypair.random();
  const fund = await fetch(`https://friendbot.stellar.org?addr=${there ? giver.publicKey() : address}`, { signal: AbortSignal.timeout(30_000) });
  if (there) {
    if (!fund.ok) throw new Error("Friendbot did not answer: please try again");
    const tx = new TransactionBuilder(await opened(giver.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.accountMerge({ destination: address })).setTimeout(60).build();
    tx.sign(giver);
    await submitTx(h, tx);
  }
  return opened(address); // new: another request may have opened it a moment ago, and Friendbot refused this one
}

/** A channel account ready to use: opened on first use, topped up when it runs low. */
export async function channel(use: keyof typeof POOL) {
  // in turn, not at random: of six visitors at once, two nearly always drew the same account and so the same sequence
  // number, and Horizon held the loser for 30 s before saying so. Random only when Redis does not answer.
  const turn = Number((await kv([["INCR", `titian:channel:${use}`]]))?.[0]) || randomInt(POOL[use]);
  const kp = channelKeypair(anchorKeypair(), use, turn % POOL[use]);
  // sponsor channels pay classic fees only, a fraction of a cent of XLM
  return { kp, account: await keepFunded(kp.publicKey(), use === "sponsor" ? 5 : 1000) };
}

/** A contract client for calls that need nobody's signature in particular. */
export const relayClient = async () => keyClient((await channel("relay")).kp.secret());
