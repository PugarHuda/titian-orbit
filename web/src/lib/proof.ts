export type ProofArg = {
  provider: Buffer;
  parameters: Buffer;
  context: Buffer;
  owner: Buffer;
  timestamp_s: number;
  epoch: number;
  signatures: Buffer[];
};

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
