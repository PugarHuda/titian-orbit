// Contract calls a buyer authorizes and the anchor submits, for wallets with no XLM (the sponsored
// test wallet). The server builds each call itself, the buyer signs only its authorization entries,
// and the anchor pays the fee. The anchor's signature covers a transaction the server built, never one
// sent by the client, and every signed entry must be the buyer's, for exactly that contract and function.
import { Address, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { PASSPHRASE, RPC_URL } from "./config.ts";

export type Call = { contract: string; fn: string; op: xdr.Operation };

async function build(source: string, op: xdr.Operation, auth?: xdr.SorobanAuthorizationEntry[]) {
  const server = new rpc.Server(RPC_URL);
  // SDK 17: XDR values are plain tagged objects
  if (!("invokeHostFunctionOp" in op.body)) throw new Error("not a contract call");
  const func = op.body.invokeHostFunctionOp.hostFunction;
  const tx = new TransactionBuilder(await server.getAccount(source), { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth: auth ?? [] })).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return { server, tx, sim };
}

/** Step 1: per call, the authorization entries the buyer must sign, and the ledger to sign until. */
export async function prepareCalls(anchor: string, calls: Record<string, Call>) {
  const auth: Record<string, string[]> = {};
  let ledger = 0;
  for (const [k, c] of Object.entries(calls)) {
    const { sim } = await build(anchor, c.op);
    ledger = sim.latestLedger;
    auth[k] = (sim.result?.auth ?? []).map((e) => e.toXDR("base64"));
  }
  return { auth, validUntil: ledger + 60 };
}

/** Step 2: the same calls with the buyer's signed entries attached, submitted in order by the anchor. */
export async function sendCalls(anchor: Keypair, buyer: string, calls: Record<string, Call>, signed: Record<string, string[]>) {
  const hashes: Record<string, string> = {};
  for (const [k, c] of Object.entries(calls)) {
    const auth = (signed[k] ?? []).map((b) => xdr.SorobanAuthorizationEntry.fromXDR(b, "base64"));
    for (const e of auth) {
      const cr = e.credentials, fn = e.rootInvocation.function;
      const cred = "addressV2" in cr ? cr.addressV2 : "address" in cr ? cr.address : null;
      const f = "contractFn" in fn ? fn.contractFn : null;
      if (!cred || !f || Address.fromScAddress(cred.address).toString() !== buyer
        || Address.fromScAddress(f.contractAddress).toString() !== c.contract || String(f.functionName) !== c.fn) {
        throw new Error("signed authorization does not match this order");
      }
    }
    const { server, tx, sim } = await build(anchor.publicKey(), c.op, auth);
    const ready = rpc.assembleTransaction(tx, sim as rpc.Api.SimulateTransactionSuccessResponse).build();
    ready.sign(anchor);
    const sent = await server.sendTransaction(ready);
    if (sent.status === "ERROR") throw new Error(`${c.fn} was not accepted by the network`);
    let got = await server.getTransaction(sent.hash);
    for (let n = 0; got.status === "NOT_FOUND" && n < 40; n++) { await new Promise((s) => setTimeout(s, 1000)); got = await server.getTransaction(sent.hash); }
    if (got.status !== "SUCCESS") throw new Error(`${c.fn} failed on-chain (${sent.hash})`);
    hashes[k] = sent.hash;
  }
  return hashes;
}
