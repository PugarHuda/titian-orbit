// "Pay by bank, receive USDC on Base": the CCTP hook (contracts/cctp-hook). The buyer names it as
// their order's hook (`set_hook` on the escrow) and signs `set_destination` here; at settlement it
// burns the USDC through Circle CCTP and Circle's forwarding service mints it on the destination
// chain. Iris (Circle's attestation API) reports the burn by the Stellar tx hash of the settlement.
import { Address, Contract, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { CCTP_HOOK, CONTRACT_ID, PASSPHRASE, RPC_URL } from "./config.ts";

export const IRIS = "https://iris-api-sandbox.circle.com";
export const STELLAR_DOMAIN = 27;
/** CCTP destinations the forwarding service mints on from Stellar testnet. */
export const DOMAINS: Record<number, { name: string; tx: string }> = {
  6: { name: "Base Sepolia", tx: "https://sepolia.basescan.org/tx/" },
  26: { name: "Arc Testnet", tx: "https://testnet.arcscan.app/tx/" },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Hook = contract.Client & Record<string, (args?: any, opts?: any) => Promise<contract.AssembledTransaction<any>>>;
const client = (publicKey?: string) =>
  contract.Client.from({ contractId: CCTP_HOOK, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, publicKey }) as Promise<Hook>;

/** The hook's admin, the escrow it serves, and Circle's TokenMessengerMinter and USDC. */
export async function hookConfig(): Promise<{ admin: string; escrow: string; tmm: string; usdc: string }> {
  return (await (await client()).config()).result;
}

/** "0xabc…" (20 bytes) -> the 32-byte CCTP mint recipient, left-padded. */
export function evmToBytes32(addr: string): Buffer {
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error("not an EVM address");
  return Buffer.concat([Buffer.alloc(12), Buffer.from(addr.slice(2), "hex")]);
}

/** The most the forwarding service may keep, in Stellar's 7-decimal units: Iris's high quote
 *  (6 decimals, so ×10) plus 0.001 USDC for a quote tick. It keeps all of it, so it stays tight. */
export async function forwardFee(domain: number): Promise<bigint> {
  const r = await fetch(`${IRIS}/v2/burn/USDC/fees/${STELLAR_DOMAIN}/${domain}?forward=true`, { cache: "no-store" });
  if (!r.ok) throw new Error(`Iris fee quote: ${r.status}`);
  const rows = (await r.json()) as { finalityThreshold: number; forwardFee?: { high: number } }[];
  const high = (rows.find((x) => x.finalityThreshold === 2000) ?? rows[0])?.forwardFee?.high;
  if (high == null) throw new Error("Iris quoted no forwarding fee for this chain");
  return BigInt(Math.ceil(high)) * 10n + 10_000n;
}

/** The unsigned `set_destination` transaction (simulated, as XDR) for the buyer's wallet to sign
 *  and send. The buyer also names CCTP_HOOK as the order's hook with the escrow's `set_hook`. */
export async function setDestinationTx(buyer: string, intentId: bigint, domain: number, evm: string): Promise<string> {
  if (!DOMAINS[domain]) throw new Error("unsupported destination chain");
  const tx = await (await client(buyer)).set_destination({
    intent_id: intentId,
    buyer,
    domain,
    mint_recipient: evmToBytes32(evm),
    max_fee: await forwardFee(domain),
  });
  return tx.toXDR();
}

export type CctpStatus = {
  /** "pending" until Iris indexes the burn, then Iris's status ("complete" once attested). */
  status: string;
  /** Circle's forwarding: absent until enrolled, then e.g. "CONFIRMED" / "COMPLETE". */
  forwardState?: string;
  /** The destination-chain mint, and a link to it. */
  forwardTxHash?: string;
  link?: string;
  destinationDomain?: number;
  amount?: string;
  feeExecuted?: string;
};

/** Where a burn stands, by the Stellar hash of the transaction that burned (the settlement). */
export async function burnStatus(txHash: string): Promise<CctpStatus> {
  const r = await fetch(`${IRIS}/v2/messages/${STELLAR_DOMAIN}?transactionHash=${txHash.toLowerCase()}`, { cache: "no-store" });
  if (r.status === 404) return { status: "pending" };
  if (!r.ok) throw new Error(`Iris: ${r.status}`);
  const m = ((await r.json()) as { messages?: IrisMessage[] }).messages?.[0];
  if (!m) return { status: "pending" };
  const domain = m.destinationDomain == null ? undefined : Number(m.destinationDomain);
  const body = m.decodedMessage?.decodedMessageBody;
  return {
    status: m.status,
    forwardState: m.forwardState,
    forwardTxHash: m.forwardTxHash,
    link: m.forwardTxHash && domain != null && DOMAINS[domain] ? DOMAINS[domain].tx + m.forwardTxHash : undefined,
    destinationDomain: domain,
    amount: body?.amount,
    feeExecuted: body?.feeExecuted,
  };
}

type IrisMessage = {
  status: string;
  destinationDomain?: string;
  forwardState?: string;
  forwardTxHash?: string;
  decodedMessage?: { decodedMessageBody?: { amount?: string; feeExecuted?: string } };
};

// --- Relayed routing, for wallets with no XLM (the sponsored test wallet) ---------------------
// The server builds the two calls itself (`set_hook` on the escrow, `set_destination` on the hook),
// the buyer signs only their authorization entries, and the anchor submits and pays the fee. The
// anchor's signature covers a transaction the server built, never one sent by the client.

export type Route = { intentId: bigint; buyer: string; domain: number; evm: string; maxFee: bigint };

function calls(r: Route) {
  const id = nativeToScVal(r.intentId, { type: "u64" });
  return {
    hook: { contract: CONTRACT_ID, fn: "set_hook", op: new Contract(CONTRACT_ID).call("set_hook", id, new Address(CCTP_HOOK).toScVal()) },
    dest: {
      contract: CCTP_HOOK, fn: "set_destination",
      op: new Contract(CCTP_HOOK).call("set_destination", id, new Address(r.buyer).toScVal(), nativeToScVal(r.domain, { type: "u32" }),
        nativeToScVal(evmToBytes32(r.evm)), nativeToScVal(r.maxFee, { type: "i128" })),
    },
  };
}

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

/** Step 1: the authorization entries the buyer must sign for both calls, and the ledger to sign until. */
export async function prepareRoute(anchor: string, r: Route) {
  const out: Record<string, string[]> = {};
  let ledger = 0;
  for (const [k, c] of Object.entries(calls(r))) {
    const { sim } = await build(anchor, c.op);
    ledger = sim.latestLedger;
    out[k] = (sim.result?.auth ?? []).map((e) => e.toXDR("base64"));
  }
  return { hook: out.hook, dest: out.dest, validUntil: ledger + 60 };
}

/** Step 2: the same calls with the buyer's signed entries attached, submitted by the anchor. */
export async function sendRoute(anchor: Keypair, r: Route, signed: { hook: string[]; dest: string[] }) {
  const hashes: Record<string, string> = {};
  for (const [k, c] of Object.entries(calls(r))) {
    const auth = (signed[k as "hook" | "dest"] ?? []).map((b) => xdr.SorobanAuthorizationEntry.fromXDR(b, "base64"));
    // each entry must be the buyer's, for exactly this contract and function
    for (const e of auth) {
      const cr = e.credentials, fn = e.rootInvocation.function;
      const cred = "addressV2" in cr ? cr.addressV2 : "address" in cr ? cr.address : null;
      const f = "contractFn" in fn ? fn.contractFn : null;
      if (!cred || !f || Address.fromScAddress(cred.address).toString() !== r.buyer
        || Address.fromScAddress(f.contractAddress).toString() !== c.contract || String(f.functionName) !== c.fn) {
        throw new Error("signed authorization does not match this order's route");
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
