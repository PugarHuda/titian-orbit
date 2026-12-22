// Demo attestor for the public `demo` rail. It signs claims exactly like a Reclaim attestor
// (same identifier hashing, same EIP-191 message, via the Reclaim js-sdk itself), so the
// contract runs the identical verification path. The contract only trusts this key for
// the `demo` rail; it can never sign for a real payment rail.
import { createSignDataForClaim } from "@reclaimprotocol/js-sdk";
import { Wallet, randomBytes, hexlify } from "ethers";

export type ProofArg = {
  provider: Buffer;
  parameters: Buffer;
  context: Buffer;
  owner: Buffer;
  timestamp_s: number;
  epoch: number;
  signatures: Buffer[];
};

/** Canonical JSON (RFC 8785 subset: sorted keys, no whitespace) for string-only objects. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

export async function signDemoClaim(p: {
  intentId: bigint | number;
  amount: string;
  currency: string;
  recipient: string;
  /** Tamper demo only: sign the claim for another order, or with an older payment time. */
  contextMessage?: string;
  paidAt?: number;
  /** A reversal of an earlier payment: names that payment, under the demo rail's reversal recipe. */
  paymentId?: string;
  reversal?: boolean;
}): Promise<ProofArg> {
  const key = process.env.DEMO_ATTESTOR_KEY;
  const providerHash = process.env.DEMO_PROVIDER_HASH;
  if (!key || !providerHash) throw new Error("demo attestor not configured");
  const paymentId = p.paymentId ?? hexlify(randomBytes(8)).slice(2);
  const now = p.paidAt ?? Math.floor(Date.now() / 1000);
  const claim = {
    provider: "http",
    parameters: canonical({ method: "GET", url: `https://bank.titian.demo/api/transfers/${paymentId}` }),
    context: canonical({
      contextAddress: "0x0",
      contextMessage: p.contextMessage ?? String(p.intentId),
      extractedParameters: { amount: p.amount, currency: p.currency, paymentId, recipient: p.recipient, timestamp: String(now) },
      providerHash: p.reversal ? `${providerHash}-reversal` : providerHash,
    }),
    owner: new Wallet(key).address.toLowerCase(),
    timestampS: now,
    epoch: 1,
  };
  const sig = await new Wallet(key).signMessage(createSignDataForClaim({ ...claim, identifier: "" } as never));
  return toProofArg(claim, [sig]);
}

/** Shapes a Reclaim proof (`claimData` + signatures) into the contract's `Proof` struct. */
export function toProofArg(
  c: { provider: string; parameters: string; context: string; owner: string; timestampS: number; epoch: number },
  signatures: string[],
): ProofArg {
  return {
    provider: Buffer.from(c.provider),
    parameters: Buffer.from(c.parameters),
    context: Buffer.from(c.context),
    owner: Buffer.from(c.owner),
    timestamp_s: c.timestampS,
    epoch: c.epoch,
    signatures: signatures.map((s) => Buffer.from(s.replace(/^0x/, ""), "hex")),
  };
}
