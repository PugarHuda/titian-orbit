import { Address, type FeeBumpTransaction, Horizon, Keypair, SorobanDataBuilder, Transaction, TransactionBuilder, contract, hash, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ANCHOR_ACCOUNT, BOUNTY, CONTRACT_ID, HORIZON_URL, PASSPHRASE, RPC_URL } from "./config.ts";
import { kv } from "./http.ts";
import { submitTx } from "./submit.ts";

// The contract spec is read from the chain, so these clients always match the deployed wasm.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Ramp = contract.Client & Record<string, (args?: any, opts?: any) => Promise<contract.AssembledTransaction<any>>>;

// Every client sends through AssembledTransaction.prototype.send (signAndSend is an instance
// field, so it cannot be patched; send can). Fixes that live here, in the one place they all pass:
// - the SDK resolves even when the transaction FAILED on-chain; callers that only read the hash
//   would report success, so a failed status throws.
// - the anchor key is shared by every request. A transaction built on a sequence number another
//   request has since used is refused (txBadSeq), or, worse, accepted into the queue and dropped
//   when the other one lands, after which the SDK waits out the whole time bound (300 s, longer than
//   a serverless function lives). So on the server a key-signed transaction is rebuilt on the fresh
//   sequence with a 45 s time bound right before it goes out, and rebuilt again if it is refused or
//   still not in a ledger when that bound has passed (it can no longer land, so no double send).
// - a transaction that landed but FAILED is simulated again and resent (see below).
const SEND_TIMEOUT = 45;
// Only the bid for a place in the ledger: the builder adds the resource fee of `sorobanData` by itself. Passing the signed
// transaction's own fee counted the resource fee again on every rebuild, towards the protocol's cap of 429 XLM.
const INCLUSION_FEE = "10000";
// A transaction's own fee field is a uint32, 429 XLM, and testnet's storage rent took single calls past it on 2026-12-22. A
// fee bump's fee is an int64, and the network takes a larger resource fee inside one. The SDK refuses to build such a
// transaction, so `simulateTransaction` below caps the number it sees and `resign` puts the simulated one back.
// ponytail: calls signed by server keys only; a browser wallet would ask its user twice, so there the SDK's error stands
export const FEE_CAP = 4_290_000_000n;
const bumped = new WeakMap<object, FeeBumpTransaction>();
const send = contract.AssembledTransaction.prototype.send;
type SignFn = (xdr: string, opts: { networkPassphrase: string }) => Promise<{ signedTxXdr: string }>;
/** The simulation leaves out what a failed hook wrote before the escrow rolled it back, and the ledger counts it: order #91
 *  wrote 5,076 bytes where the simulation said 4,860, and failed the same way five times. The escrow promises that a broken
 *  hook still pays the buyer, so a call that failed on-chain goes out again with room to spare. */
function roomy(d: xdr.SorobanTransactionData) {
  const r = d.resources;
  return new SorobanDataBuilder(d.toXDR("base64"))
    .setResources(Math.ceil(r.instructions * 1.1), r.diskReadBytes + 1_000, r.writeBytes + 2_000)
    .setResourceFee((BigInt(d.resourceFee) * 3n) / 2n)
    .build();
}
async function resign(t: contract.AssembledTransaction<unknown>, sign: SignFn, failedOnce = false) {
  const acct = await new rpc.Server(t.options.rpcUrl).getAccount(t.signed!.source);
  const b = new TransactionBuilder(acct, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE, sorobanData: failedOnce ? roomy(t.simulationData.transactionData) : t.simulationData.transactionData });
  opsOf(t.signed!).forEach((op) => b.addOperation(op));
  t.built = b.setTimeout(SEND_TIMEOUT).build();
  const { signedTxXdr } = await sign(t.built.toXDR(), { networkPassphrase: PASSPHRASE });
  t.signed = TransactionBuilder.fromXDR(signedTxXdr, PASSPHRASE) as Transaction;
  bumped.delete(t);
  const real = BigInt((t.simulation as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee);
  if (real <= FEE_CAP) return;
  const env = t.built.toEnvelope() as xdr.TransactionEnvelope & { v1: xdr.TransactionV1Envelope };
  const ext = env.v1.tx.ext as xdr.TransactionExt & { sorobanData: xdr.SorobanTransactionData };
  (ext.sorobanData as { resourceFee: bigint }).resourceFee = real; // read-only in the types
  const inner = async (x: string) => TransactionBuilder.fromXDR((await sign(x, { networkPassphrase: PASSPHRASE })).signedTxXdr, PASSPHRASE);
  const bump = TransactionBuilder.buildFeeBumpTransaction(t.signed.source, INCLUSION_FEE, (await inner(env.toXDR("base64"))) as Transaction, PASSPHRASE);
  bumped.set(t, (await inner(bump.toXDR())) as FeeBumpTransaction);
}
// still not in a ledger after its time bound, or turned away because the queue already holds a
// transaction from this account (TRY_AGAIN_LATER) or this very one (DUPLICATE)
const retryable = (e: unknown) => /Waited \d+ seconds for transaction to complete|"status": "(TRY_AGAIN_LATER|DUPLICATE)"/.test(String((e as Error)?.message ?? ""));
/** One transaction at a time per server key, across server instances (a Redis lock). Two orders reserved at once used
 *  one sequence number, and the second one's simulation predated the first, so it trapped on-chain. Without Redis, or
 *  after 40 s in the queue, it goes out anyway and the retries below sort it out.
 *  One lock is about one transaction per ledger, so new orders no longer wait here: see orders.ts. */
export async function turn<T>(key: string, run: (waited: boolean) => Promise<T>): Promise<T> {
  const k = `titian:turn:${key}`, start = Date.now();
  let since = 0, waited = false;
  for (; Date.now() - start < 40_000; waited = true) {
    const r = await kv([["SET", k, "1", "NX", "EX", "60"]]);
    if (!r) break;
    if (r[0] === "OK") { since = Date.now(); break; }
    await new Promise((x) => setTimeout(x, 300 + Math.random() * 300));
  }
  try {
    return await run(waited);
  } finally {
    // past its 60 s the lock may be someone else's
    if (since && Date.now() - since < 55_000) await kv([["DEL", k]]);
  }
}

contract.AssembledTransaction.prototype.send = async function (this: contract.AssembledTransaction<unknown>, watcher?: Parameters<typeof send>[0]) {
  const sign = this.options.signTransaction;
  // a browser wallet would ask its user again for every rebuild: only server keys are re-signed
  const canResign = typeof window === "undefined" && typeof sign === "function" && !!this.signed;
  const again = async (failedOnce = false) => {
    await this.simulate();
    void this.simulationData; // throws if the contract now refuses the call
    this.signed = this.built;
    await resign(this, sign as SignFn, failedOnce);
  };
  const go = async (waited: boolean) => {
    if (canResign) {
      this.options = { ...this.options, timeoutInSeconds: SEND_TIMEOUT };
      await (waited ? again() : resign(this, sign as SignFn));
    }
    // a turned-away transaction never entered the queue, and the queue moves one per ledger (5 s): four tries, and more
    // while 40 s have not passed
    for (let refused = 0, failed = 0, start = Date.now(); ; ) {
      let sent: Awaited<ReturnType<typeof send>>;
      try {
        const own = this.signed;
        this.signed = (bumped.get(this) as unknown as Transaction) ?? own;
        try {
          sent = await send.call(this, watcher);
        } finally {
          this.signed = own;
        }
      } catch (e) {
        if ((refused >= 4 && Date.now() - start > 40_000) || !canResign || !(badSeq(e) || retryable(e))) throw e;
        refused++;
        await new Promise((r) => setTimeout(r, (500 + Math.random() * 1500) * Math.min(refused, 4)));
        await resign(this, sign as SignFn);
        continue;
      }
      if (sent.getTransactionResponse?.status !== "FAILED") return sent;
      // A failed transaction changed nothing, so sending it again is safe. The usual cause: what the
      // call reads moved between simulation and ledger (Reflector posts a price round every 5 minutes),
      // so its footprint is stale. Simulated afresh, it lands, or throws the contract's real reason.
      if (failed >= 4 || !canResign) throw new Error("the transaction failed on-chain: please try again");
      failed++;
      await again(true);
    }
  };
  return canResign ? turn(this.signed!.source, go) : go(false);
};

const opsOf = (tx: Transaction): xdr.Operation[] => tx.tx.operations;

const badSeq = (e: unknown) => {
  const r = (e as { response?: { data?: { extras?: { result_codes?: { transaction?: string } } } } })?.response;
  return r?.data?.extras?.result_codes?.transaction === "tx_bad_seq" || /txBadSeq|tx_bad_seq/.test(String((e as Error)?.message ?? ""));
};

/** Submits a classic transaction signed by `kp`; if its sequence number was used meanwhile by
 *  another request on the same key, rebuilds it (same operations, memo and time bounds) on the
 *  fresh sequence and resubmits, up to twice. Throws `Unsure` when it may have landed (see submit.ts). */
export const submitFresh = (kp: Keypair, tx: Transaction, before?: (tx: Transaction) => Promise<void>) => turn(kp.publicKey(), async () => {
  const h = new Horizon.Server(HORIZON_URL);
  for (let n = 0; ; n++) {
    try {
      await before?.(tx); // a caller that must know afterwards what became of it notes its hash here
      return await submitTx(h, tx);
    } catch (e) {
      if (n >= 2 || !badSeq(e)) throw e;
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
      const b = new TransactionBuilder(await h.loadAccount(kp.publicKey()), { fee: tx.fee, networkPassphrase: PASSPHRASE, memo: tx.memo, timebounds: tx.timeBounds });
      opsOf(tx).forEach((op) => b.addOperation(op));
      if (!tx.timeBounds) b.setTimeout(60);
      tx = b.build();
      tx.sign(kp);
    }
  }
});

// The public testnet RPC sheds load with -32004 "preflight queue full; retry later". Every
// client simulates through this one method, so the retry lives here: three tries, 0.4 s then 1.2 s.
const simulate = rpc.Server.prototype.simulateTransaction;
rpc.Server.prototype.simulateTransaction = async function (this: rpc.Server, ...a: Parameters<typeof simulate>) {
  for (let n = 0; ; n++) {
    try {
      const r = await simulate.apply(this, a);
      if (typeof window === "undefined" && "transactionData" in r && BigInt(r.minResourceFee) > FEE_CAP) r.transactionData.setResourceFee(FEE_CAP);
      return r;
    } catch (e) {
      if (n >= 2 || !/queue full|-32004/.test(String((e as { message?: string })?.message ?? JSON.stringify(e)))) throw e;
      await new Promise((r) => setTimeout(r, 400 * 3 ** n));
    }
  }
};

// The SDK waits for a transaction with pauses that grow by half each time (looks at 0, 1, 2.5, 4.8 and 8.1 s), so one that
// landed in the next ledger was often noticed a ledger late, with the anchor's lock held: ten seconds an order instead of
// five. Looking every second lives in the one method it asks through. A look that hangs counts as "not there yet".
const look = rpc.Server.prototype.getTransaction;
rpc.Server.prototype.getTransaction = async function (this: rpc.Server, ...a: Parameters<typeof look>) {
  for (let n = 0; ; n++) {
    const r = await Promise.race([look.apply(this, a), new Promise<null>((ok) => setTimeout(ok, 5000, null))]);
    if (r && (r.status !== rpc.Api.GetTransactionStatus.NOT_FOUND || n >= 9)) return r;
    if (!r && n >= 9) throw new Error("the Stellar RPC did not answer: please try again");
    await new Promise((ok) => setTimeout(ok, 1000));
  }
};

/** Read-only client (simulation only). */
export const readClient = (contractId = CONTRACT_ID) =>
  contract.Client.from({ contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE }) as Promise<Ramp>;

/** A sealed juror vote, computed here as the contract does (sha256 of the arbiter's ScVal XDR,
 *  the order id big-endian, the vote byte and the salt), so the salt never leaves the browser. */
export const voteCommitment = (arbiter: string, intentId: bigint, toBuyer: boolean, salt: Buffer) => {
  const id = Buffer.alloc(8);
  id.writeBigUInt64BE(intentId);
  return Buffer.from(hash(Buffer.concat([Address.fromString(arbiter).toScVal().toXDR(), id, Buffer.from([toBuyer ? 1 : 0]), salt])));
};

/** Client that signs with a server-held key. */
export const keyClient = (secret: string, contractId = CONTRACT_ID) => {
  const kp = Keypair.fromSecret(secret);
  return contract.Client.from({
    contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    publicKey: kp.publicKey(),
    ...contract.basicNodeSigner(kp, PASSPHRASE),
  }) as Promise<Ramp>;
};

/** Client that signs with a browser wallet (Freighter). */
export const walletClient = (
  publicKey: string,
  signTransaction: (xdr: string, o?: { networkPassphrase?: string; address?: string }) => Promise<{ signedTxXdr: string; signerAddress?: string }>,
  contractId = CONTRACT_ID,
) =>
  contract.Client.from({ contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, publicKey, signTransaction }) as Promise<Ramp>;

export type Offer = {
  id: number;
  seller: string;
  currency: string;
  /** Price per USDC right now: the fixed price, or oracle + premium for a floating offer. */
  price_e7: bigint;
  provider: string;
  payee_hash: Buffer;
  payee_box: Buffer;
  available: bigint;
  locked: bigint;
  bond: bigint;
  min_order: bigint;
  max_order: bigint;
  gate?: string | null;
  premium_bps?: number | null;
  paused: boolean;
  expires: bigint;
  sold: bigint;
  closed: boolean;
};

/** Offers buyers can order from here: this anchor opens the order, so it has to be the offer's gate. Without one the contract
 *  wants the buyer's own signature, and the cheapest "seller" on /buy was one nobody could order from.
 *  With `all`, every offer that still holds anything, paused and ungated included. */
export async function listOffers(all = false): Promise<Offer[]> {
  const c = await readClient();
  const n = Number((await c.offer_count()).result);
  const out: Offer[] = await Promise.all(
    Array.from({ length: n }, async (_, id) => ({ id, ...(await c.offer({ offer_id: BigInt(id) })).result }) as Offer),
  );
  // floating offers: same formula as the contract, one oracle read per currency
  const fair = new Map<string, bigint>();
  for (const o of out) {
    if (o.premium_bps == null || o.closed) continue;
    if (!fair.has(o.currency)) fair.set(o.currency, (await c.fair_price({ currency: o.currency })).result);
    o.price_e7 = (fair.get(o.currency)! * BigInt(10_000 + o.premium_bps)) / 10_000n;
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  const open = (o: Offer) => !o.paused && !o.closed && (o.expires === 0n || now <= o.expires);
  return out.filter((o) => (all ? o.available > 0n || o.locked > 0n || o.bond > 0n : o.available > 0n && open(o) && o.gate === ANCHOR_ACCOUNT && o.id !== BOUNTY.offer));
}

/** The refundable deposit each offer asks its buyers for, in bps (contract storage: it has no view). */
export async function buyerDeposits(offerIds: number[]): Promise<Record<number, number>> {
  if (!offerIds.length) return {};
  const keyOf = (id: number) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(CONTRACT_ID).toScAddress(),
    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("BuyerDeposit"), nativeToScVal(BigInt(id), { type: "u64" })]),
    durability: xdr.ContractDataDurability.persistent,
  }));
  const { entries } = await new rpc.Server(RPC_URL).getLedgerEntries(...offerIds.map(keyOf));
  return Object.fromEntries(entries.map((e) => {
    if (!("contractData" in e.val)) throw new Error("not contract data");
    const d = e.val.contractData;
    return [Number((scValToNative(d.key) as [string, bigint])[1]), Number(scValToNative(d.val))];
  }));
}
