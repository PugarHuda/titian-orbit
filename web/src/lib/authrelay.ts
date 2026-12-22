// Contract calls a buyer authorizes and the anchor submits, for wallets with no XLM (the sponsored
// test wallet). The server builds each call itself, the buyer signs only its authorization entries,
// and the anchor pays the fee. The anchor's signature covers a transaction the server built, never one
// sent by the client, and every signed entry must be the buyer's, for exactly that contract and function.
import { Address, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { PASSPHRASE, RPC_URL } from "./config.ts";
import { turn } from "./ramp.ts";

/** `anchorToo`: the call needs the anchor's own authorization besides the buyer's. The anchor is the transaction's
 *  source, so its entry carries no signature of its own; it is taken from the server's simulation, never the client. */
export type Call = { contract: string; fn: string; op: xdr.Operation; anchorToo?: boolean };
const bySource = (e: xdr.SorobanAuthorizationEntry) => !("address" in e.credentials) && !("addressV2" in e.credentials);

async function build(source: string, op: xdr.Operation, auth?: xdr.SorobanAuthorizationEntry[]) {
  const server = new rpc.Server(RPC_URL);
  // SDK 17: XDR values are plain tagged objects
  if (!("invokeHostFunctionOp" in op.body)) throw new Error("not a contract call");
  const func = op.body.invokeHostFunctionOp.hostFunction;
  const tx = new TransactionBuilder(await server.getAccount(source), { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth: auth ?? [] })).setTimeout(30).build();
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
    auth[k] = (sim.result?.auth ?? []).filter((e) => !bySource(e)).map((e) => e.toXDR("base64"));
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
    if (c.anchorToo) auth.push(...((await build(anchor.publicKey(), c.op)).sim.result?.auth ?? []).filter(bySource));
    hashes[k] = await turn(anchor.publicKey(), () => submit(anchor, c, auth));
  }
  return hashes;
}

/** The anchor's account is shared by every request, so another one can still use up this sequence number: the
 *  transaction is then refused, or dropped. It is built again and resent, but only once its 30 s time bound has
 *  passed or the network has refused it, so it can never land twice. */
async function submit(anchor: Keypair, c: Call, auth: xdr.SorobanAuthorizationEntry[]) {
  let last = `${c.fn} was not accepted by the network, try again in a minute`;
  for (let tries = 0; tries < 4; tries++) {
    const { server, tx, sim } = await build(anchor.publicKey(), c.op, auth);
    const ready = rpc.assembleTransaction(tx, sim as rpc.Api.SimulateTransactionSuccessResponse).build();
    ready.sign(anchor);
    const sent = await server.sendTransaction(ready);
    if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") { await new Promise((s) => setTimeout(s, 2000)); continue; }
    let got = await server.getTransaction(sent.hash);
    for (let n = 0; got.status === "NOT_FOUND" && n < 40; n++) { await new Promise((s) => setTimeout(s, 1000)); got = await server.getTransaction(sent.hash); }
    if (got.status === "NOT_FOUND") continue;
    // a failed transaction changed nothing; built again it lands, or the simulation gives the contract's reason
    if (got.status !== "SUCCESS") { last = `${c.fn} failed on-chain (${sent.hash})`; continue; }
    return sent.hash;
  }
  throw new Error(last);
}
