// "Pay by bank, receive USDC on Base": the CCTP hook (contracts/cctp-hook). The buyer names it as
// their order's hook (`set_hook` on the escrow) and signs `set_destination` here; at settlement it
// burns the USDC through Circle CCTP and Circle's forwarding service mints it on the destination
// chain. Iris (Circle's attestation API) reports the burn by the Stellar tx hash of the settlement.
import { Address, Contract, contract, nativeToScVal } from "@stellar/stellar-sdk";
import type { Call } from "./authrelay.ts";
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

// --- Relayed routing, for wallets with no XLM (the sponsored test wallet): see authrelay.ts --------

export type Route = { intentId: bigint; buyer: string; domain: number; evm: string; maxFee: bigint };

/** `set_hook` on the escrow, then `set_destination` on the hook, both signed by the buyer. */
export function routeCalls(r: Route): Record<string, Call> {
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
