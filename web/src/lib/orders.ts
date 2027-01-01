// Several orders in one ledger. An order takes its number from one counter in the contract and is stored under it, and a
// transaction must name the storage it touches before it is sent. So two orders prepared at once named the same number, and
// the second one failed: orders went one per ledger, behind one lock. Here each transaction also names the next few numbers,
// so it lands whichever it gets. A channel account lends its sequence number and pays; the anchor signs only the call.
import { Address, Contract, type Keypair, SorobanDataBuilder, TransactionBuilder, Operation, authorizeEntry, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { channel } from "./channels.ts";
import { CONTRACT_ID, PASSPHRASE, RPC_URL } from "./config.ts";
import { FEE_CAP, turn } from "./ramp.ts";

/** How many orders may get in between this one's simulation and its ledger. */
const AHEAD = 12;
const TIME_BOUND = 30;

const isOrder = (k: xdr.LedgerKey) => {
  if (!("contractData" in k) || Address.fromScAddress(k.contractData.contract).toString() !== CONTRACT_ID) return null;
  const v = scValToNative(k.contractData.key);
  return Array.isArray(v) && v[0] === "Intent" ? (v[1] as bigint) : null;
};

/** The simulated footprint, with the numbers after the simulated one added at the end (the restore list counts positions). */
export function makeRoomAhead(data: xdr.SorobanTransactionData, ahead = AHEAD): xdr.SorobanTransactionData {
  const { readOnly, readWrite } = data.resources.footprint;
  const own = readWrite.find((k) => isOrder(k) !== null);
  if (!own || !("contractData" in own)) throw new Error("the simulation opened no order");
  const id = isOrder(own)!, { contract, durability } = own.contractData;
  const more = Array.from({ length: ahead }, (_, n) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract, durability, key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Intent"), nativeToScVal(id + BigInt(n + 1), { type: "u64" })]),
  })));
  const r = data.resources;
  return new SorobanDataBuilder(data.toXDR("base64"))
    .setFootprint(readOnly, [...readWrite, ...more])
    .setResources(Math.ceil(r.instructions * 1.1), r.diskReadBytes + 1_000, r.writeBytes + 1_000)
    .setResourceFee((BigInt(data.resourceFee) * 3n) / 2n)
    .build();
}

/** Opens an order as the anchor. Returns null when this way cannot carry it, and the caller takes the slower one. */
export async function openOrder(anchor: Keypair, args: xdr.ScVal[]): Promise<{ id: number; hash: string } | null> {
  const server = new rpc.Server(RPC_URL);
  const op = new Contract(CONTRACT_ID).call("signal_intent", ...args);
  if (!("invokeHostFunctionOp" in op.body)) throw new Error("not a contract call");
  const func = op.body.invokeHostFunctionOp.hostFunction;
  for (let tries = 0; tries < 3; tries++) {
    const { kp } = await channel("order");
    const got = await turn(kp.publicKey(), async () => {
      const build = async (auth: xdr.SorobanAuthorizationEntry[]) => {
        const tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { fee: "1000000", networkPassphrase: PASSPHRASE })
          .addOperation(Operation.invokeHostFunction({ func, auth })).setTimeout(TIME_BOUND).build();
        const sim = await server.simulateTransaction(tx);
        if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
        return { tx, sim };
      };
      const first = await build([]);
      const auth = await Promise.all((first.sim.result?.auth ?? []).map((e) => authorizeEntry(e, anchor, first.sim.latestLedger + 20, PASSPHRASE)));
      const { tx, sim } = await build(auth);
      // a storage-rent spike needs the fee bump in ramp.ts
      if ((BigInt(sim.minResourceFee) * 3n) / 2n > FEE_CAP) return null;
      const data = makeRoomAhead(sim.transactionData.build());
      const ready = TransactionBuilder.cloneFrom(rpc.assembleTransaction(tx, sim).build(), { fee: "1000000", sorobanData: data }).build();
      ready.sign(kp);
      const sent = await server.sendTransaction(ready);
      if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") return "again" as const;
      const until = Date.now() + (TIME_BOUND + 8) * 1000;
      let t = await server.getTransaction(sent.hash);
      // a node can drop a queued transaction: the same one goes in again, and can land only once
      for (let gone = false; t.status === "NOT_FOUND" && !gone && Date.now() < until; t = await server.getTransaction(sent.hash)) {
        const e = (await server.sendTransaction(ready)).errorResult;
        // its sequence number is used: it has landed, which the next look (ten seconds) shows, or it never will
        gone = !!e && /bad_?seq/i.test(JSON.stringify(e));
      }
      // failed or never landed: nothing changed, and past its time bound it cannot land any more
      return t.status === "SUCCESS" && t.returnValue ? { id: Number(scValToNative(t.returnValue)), hash: sent.hash } : ("again" as const);
    });
    if (got !== "again") return got;
  }
  return null;
}
