// "Pay by bank, receive USDC on Base": the CCTP hook (contracts/cctp-hook). The buyer names it as
// their order's hook (`set_hook` on the escrow) and signs `set_destination` here; at settlement it
// burns the USDC through Circle CCTP and Circle's forwarding service mints it on the destination
// chain. Iris (Circle's attestation API) reports the burn by the Stellar tx hash of the settlement.
import { Address, Contract, StrKey, contract, nativeToScVal } from "@stellar/stellar-sdk";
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

/** Inbound (EVM -> Stellar) fast-transfer quote: the burn's minFinalityThreshold and maxFee for
 *  `amount` (6-decimal units). Iris charges fast transfers a fee in bps; a source with no fast
 *  row (or a 0-bps standard one only) gets null, and the burn stays standard (2000, no fee). */
export async function fastBurn(source: number, amount: bigint): Promise<{ finality: number; maxFee: bigint } | null> {
  if (!SOURCES[source]) throw new Error("unsupported source chain");
  const r = await fetch(`${IRIS}/v2/burn/USDC/fees/${source}/${STELLAR_DOMAIN}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`Iris fee quote: ${r.status}`);
  const rows = (await r.json()) as { finalityThreshold: number; minimumFee: number }[];
  const fast = rows.find((x) => x.finalityThreshold <= 1000);
  if (!fast) return null;
  // bps may be fractional; round up and add one unit so a quote tick cannot reject the burn
  return { finality: fast.finalityThreshold, maxFee: (amount * BigInt(Math.ceil(fast.minimumFee * 100))) / 1_000_000n + 1n };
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

// --- Inbound: USDC from Base Sepolia or Arc into a Stellar account (a seller funding offers) --------
// CCTP cannot tell a Stellar account from a contract, so a burn towards Stellar mints into Circle's
// CctpForwarder, which pays the Stellar address written in the burn's hook data. Its
// `mint_and_forward(message, attestation)` needs no one's signature, so Titian's anchor can submit
// it for a wallet with no XLM.

/** Circle's CctpForwarder on Stellar testnet (its TokenMessengerMinter is the one the hook uses). */
export const FORWARDER = "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ";
/** CCTP v2 TokenMessenger, the same address on Base Sepolia and Arc Testnet. */
export const TOKEN_MESSENGER = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
/** Where a burn towards Stellar can start. Arc pays gas in USDC, so a wallet holding only USDC can burn. */
export const SOURCES: Record<number, { name: string; chainId: number; rpc: string; usdc: string; tx: string }> = {
  6: { name: "Base Sepolia", chainId: 84532, rpc: "https://sepolia.base.org", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", tx: "https://sepolia.basescan.org/tx/" },
  26: { name: "Arc Testnet", chainId: 5042002, rpc: "https://rpc.testnet.arc.network", usdc: "0x3600000000000000000000000000000000000000", tx: "https://testnet.arcscan.app/tx/" },
};

/** The forwarder as a CCTP address: its 32-byte contract id, as 0x hex (mintRecipient and destinationCaller). */
export const forwarderBytes32 = () => "0x" + Buffer.from(StrKey.decodeContract(FORWARDER)).toString("hex");

/** The forwarder's hook data: 24 zero bytes, version 0 and the strkey's length (u32, big-endian), then the strkey. */
export function forwardHookData(recipient: string): Buffer {
  if (!StrKey.isValidEd25519PublicKey(recipient) && !StrKey.isValidContract(recipient) && !StrKey.isValidMed25519PublicKey(recipient)) {
    throw new Error("the Stellar recipient must be a G, C or M address");
  }
  const head = Buffer.alloc(32);
  head.writeUInt32BE(recipient.length, 28);
  return Buffer.concat([head, Buffer.from(recipient, "utf8")]);
}

/** The Stellar address a forwarder hook data pays, or null if it is not one. */
export function hookRecipient(hex: string | undefined): string | null {
  const b = Buffer.from((hex ?? "").replace(/^0x/, ""), "hex");
  if (b.length < 32 || b.subarray(0, 28).some((x) => x !== 0)) return null;
  const s = b.subarray(32, 32 + b.readUInt32BE(28)).toString("utf8");
  return StrKey.isValidEd25519PublicKey(s) || StrKey.isValidContract(s) || StrKey.isValidMed25519PublicKey(s) ? s : null;
}

/** The fields of a CCTP v2 burn message that decide where it lands, read from its bytes (the same
 *  bytes the forwarder is given, so no decoded copy has to be trusted): the header is version,
 *  source and destination domain (u32s), nonce, sender, recipient, destination caller (32 bytes
 *  each), two u32 finality fields; the burn body is version (u32), burn token, mint recipient,
 *  amount, sender, max fee, fee executed, expiration (32 bytes each), then the hook data. */
export function parseBurnMessage(hex: string) {
  const m = Buffer.from(hex.replace(/^0x/, ""), "hex");
  if (m.length < 148 + 228) throw new Error("not a CCTP burn message");
  const b = m.subarray(148);
  const h32 = (buf: Buffer, at: number) => "0x" + buf.subarray(at, at + 32).toString("hex");
  return {
    destinationDomain: m.readUInt32BE(8),
    destinationCaller: h32(m, 108),
    mintRecipient: h32(b, 36),
    amount: BigInt(h32(b, 68)).toString(),
    feeExecuted: BigInt(h32(b, 164)).toString(),
    hookData: "0x" + b.subarray(228).toString("hex"),
  };
}

export type Inbound = { status: string; message?: string; attestation?: string; recipient?: string | null; amount?: string; feeExecuted?: string };

/** A burn towards Stellar, by its source chain and transaction hash: Iris's message and attestation.
 *  Throws if the burn does not mint through the forwarder on Stellar. */
export async function inboundMessage(source: number, txHash: string): Promise<Inbound> {
  if (!SOURCES[source]) throw new Error("unsupported source chain");
  const r = await fetch(`${IRIS}/v2/messages/${source}?transactionHash=${txHash.toLowerCase()}`, { cache: "no-store" });
  if (r.status === 404) return { status: "pending" };
  if (!r.ok) throw new Error(`Iris: ${r.status}`);
  const m = ((await r.json()) as { messages?: { status: string; message?: string; attestation?: string }[] }).messages?.[0];
  if (!m?.message || m.message === "0x") return { status: m?.status ?? "pending" };
  const p = parseBurnMessage(m.message);
  if (p.destinationDomain !== STELLAR_DOMAIN) throw new Error("this burn does not go to Stellar");
  const fwd = forwarderBytes32();
  if (p.mintRecipient !== fwd || p.destinationCaller !== fwd) {
    throw new Error("this burn does not mint through Circle's forwarder, so it cannot be completed on Stellar");
  }
  return {
    status: m.status,
    message: m.message,
    attestation: m.status === "complete" ? m.attestation : undefined,
    recipient: hookRecipient(p.hookData),
    amount: p.amount,
    feeExecuted: p.feeExecuted,
  };
}

/** `mint_and_forward` on the forwarder, for anyone to submit. */
export function mintCall(message: string, attestation: string): Call {
  const bytes = (h: string) => nativeToScVal(Buffer.from(h.replace(/^0x/, ""), "hex"));
  return { contract: FORWARDER, fn: "mint_and_forward", op: new Contract(FORWARDER).call("mint_and_forward", bytes(message), bytes(attestation)) };
}
