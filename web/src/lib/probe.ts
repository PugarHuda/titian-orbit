// Puts a real payment proof in front of the live escrow, with no keys: a simulated call that opens an order on the proof's
// rail and offers it the proof (contracts/probe). Works in Node and in the browser, and talks to the network's RPC only.
import { Account, Address, Contract, TransactionBuilder, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import { ANCHOR_ACCOUNT, CONTRACT_ID, PASSPHRASE, PROBE_ID, RPC_URL } from "./config.ts";
import { toProofArg } from "./proof.ts";
import { readClient } from "./ramp.ts";

export type SavedProof = { claim: Parameters<typeof toProofArg>[0]; signature: string };

/** The escrow's checks run in this order, so the number says how far the proof got. */
export const VERDICTS: Record<number, string> = {
  0: "it would release the USDC",
  11: "refused at the signature: no attestor trusted on this rail signed these bytes",
  12: "signature accepted; refused because another recipe read the payment page",
  13: "signature and recipe accepted; refused because the proof belongs to another order",
  18: "refused: this payment was already used",
};

/** The escrow's error number for a proof offered to a new order on `offerId` (0: it would pay). */
export async function askEscrow(p: SavedProof, offerId: number, amount = 1): Promise<number> {
  const spec = (await readClient()).spec as { funcArgsToScVals(name: string, args: object): Parameters<Contract["call"]>[1][] };
  const [, proof] = spec.funcArgsToScVals("fulfill", { intent_id: 0n, p: toProofArg(p.claim, [p.signature]) });
  const op = new Contract(PROBE_ID).call("ask", new Address(CONTRACT_ID).toScVal(), new Address(ANCHOR_ACCOUNT).toScVal(),
    nativeToScVal(BigInt(offerId), { type: "u64" }), nativeToScVal(BigInt(Math.round(amount * 1e7)), { type: "i128" }), proof);
  // nobody signs or sends this, so the source account and its sequence number do not matter
  const tx = new TransactionBuilder(new Account(ANCHOR_ACCOUNT, "0"), { fee: "100", networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(60).build();
  const sim = await new rpc.Server(RPC_URL).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`the escrow gave no verdict: ${sim.error.split("\n")[0]}`);
  return Number(scValToNative(sim.result!.retval));
}

/** The same proof with one digit of the amount changed after signing. */
export const edited = (p: SavedProof): SavedProof => ({ ...p, claim: { ...p.claim, context: p.claim.context.replace('"amount":"', '"amount":"9') } });
