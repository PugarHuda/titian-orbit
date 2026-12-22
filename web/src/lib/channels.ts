// Channel accounts: they lend a sequence number and pay the fee, so work that does not need the anchor's own signature
// does not wait behind its orders (about one transaction per ledger, `turn` in ramp.ts). Their keys are derived from
// the anchor's, and they hold a little XLM and nothing else.
//   sponsor: a visitor's new wallet, submitted from their browser
//   relay:   contract calls anyone may make (fulfill, finalize, escrow proofs)
import { createHash, randomInt } from "node:crypto";
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { anchorKeypair } from "./anchor.ts";
import { HORIZON_URL, PASSPHRASE } from "./config.ts";
import { keyClient, submitFresh } from "./ramp.ts";

const POOL = { sponsor: 8, relay: 6 };
export const channelKeypair = (anchor: Keypair, use: keyof typeof POOL, n: number) =>
  Keypair.fromRawEd25519Seed(createHash("sha256").update(anchor.rawSecretKey()).update(`titian ${use} channel ${n}`).digest());

/** A channel account ready to use: opened on first use, topped up when it runs low. */
export async function channel(use: keyof typeof POOL) {
  const horizon = new Horizon.Server(HORIZON_URL), anchor = anchorKeypair();
  const kp = channelKeypair(anchor, use, randomInt(POOL[use])), destination = kp.publicKey();
  const load = () => horizon.loadAccount(destination);
  const there = await load().catch((e: { response?: { status?: number } }) => { if (e.response?.status === 404) return null; throw e; });
  if (there && Number(there.balances.find((b) => b.asset_type === "native")?.balance ?? 0) >= 5) return { kp, account: there };
  const tx = new TransactionBuilder(await horizon.loadAccount(anchor.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(there ? Operation.payment({ destination, asset: Asset.native(), amount: "20" }) : Operation.createAccount({ destination, startingBalance: "20" })).setTimeout(60).build();
  tx.sign(anchor);
  // another request may have opened the same channel a moment ago: then this one is refused, and it is there
  await submitFresh(anchor, tx).catch(() => {});
  return { kp, account: await load() };
}

/** A contract client for calls that need nobody's signature in particular. */
export const relayClient = async () => keyClient((await channel("relay")).kp.secret());
