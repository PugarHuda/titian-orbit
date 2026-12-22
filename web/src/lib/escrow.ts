// Settling a Trustless Work escrow from a bank-transfer proof: shared by /api/escrow (demo
// rail, buyer signed in) and the Reclaim callback (real rails).
import { Keypair } from "@stellar/stellar-sdk";
import { anchorKeypair } from "./anchor.ts";
import { CONTRACT_ID, RAILS, USDC_ISSUER, fmtFiat } from "./config.ts";
import { signDemoClaim, type ProofArg } from "./demoAttest.ts";
import { keyClient, readClient } from "./ramp.ts";
import { payeeHash } from "./seal.ts";
import { engagementOf, escrowState, parseTerms, releaseEscrow, releaseMilestone } from "./tw.ts";

type Terms = { payee_hash: Buffer; currency: string; fiat_due: bigint; spec: { provider_hash: Buffer } };
type Roles = { approver?: string; serviceProvider?: string; platformAddress?: string; releaseSigner?: string; disputeResolver?: string; receiver?: string };
type TwState = { signer?: string; engagementId?: string; description?: string; amount?: number; balance?: number; platformFee?: number; roles?: Roles; trustline?: { address?: string }; milestones?: unknown[]; flags?: { released?: boolean } };

/** The escrow's dispute resolver: the Titian contract itself, which settles by rule (resolve_escrow), not a key. */
export const arbiterOf = async (): Promise<string> => CONTRACT_ID;

/**
 * What the buyer reads on Trustless Work must be what the Titian contract will check: the same
 * payee, amount and currency, and the escrow funded. A seller who writes one amount into the
 * escrow and registers another would make an honest payment fail its proof.
 */
/** What a claim for this escrow names: the escrow and the seller whose terms it pays. */
export const escrowContext = (escrow: string, seller: string) => `${escrow}:${seller}`;

export const demoSellerKey = () => process.env.SELLER_EUR_SECRET ? Keypair.fromSecret(process.env.SELLER_EUR_SECRET).publicKey() : "";

export function consistency(st: TwState, t: Terms | null, arbiter: string) {
  const d = parseTerms(st.description ?? "");
  const a = anchorKeypair().publicKey(), r = st.roles ?? {};
  return {
    // a seller deploying through Trustless Work directly could set their own fee taker, a fake
    // asset, a friendly dispute resolver or extra milestones: only Titian's standard escrow passes
    asset: st.trustline?.address === USDC_ISSUER,
    roles: r.approver === a && r.serviceProvider === a && r.platformAddress === a && r.releaseSigner === a && r.disputeResolver === arbiter
      && st.engagementId === engagementOf(st.signer ?? "") && Number(st.platformFee) <= 0.25 && st.milestones?.length === 1,
    registered: !!t,
    payee: !!(t && d && payeeHash(d.payee).equals(Buffer.from(t.payee_hash))),
    amount: !!(t && d && d.fiat === fmtFiat(t.fiat_due) && d.currency === t.currency),
    // a released escrow is empty because it paid out, not because it was never funded
    funded: !!st.flags?.released || Number(st.balance ?? 0) >= Number(st.amount ?? Infinity),
  };
}
export const allOk = (c: ReturnType<typeof consistency>) => Object.values(c).every(Boolean);

/** The rail whose registered spec the escrow's terms pinned. */
export async function railOf(t: Terms): Promise<string | null> {
  const c = await readClient();
  for (const r of Object.keys(RAILS)) {
    const spec = await c.provider({ name: r }).then((x) => x.result, () => null);
    if (spec && Buffer.from(spec.provider_hash).equals(Buffer.from(t.spec.provider_hash))) return r;
  }
  return null;
}

/**
 * Checks the escrow is one the anchor judges, has the Titian contract verify the transfer
 * (`prove_escrow`), then marks, approves and releases it on Trustless Work. Without `proof`,
 * only the demo rail can be proven (the demo attestor signs).
 */
export async function settleEscrow(escrow: string, o: { receiver?: string; proof?: ProofArg }) {
  const anchor = anchorKeypair();
  const st = await escrowState(escrow);
  if (!st || st.roles?.releaseSigner !== anchor.publicKey() || (o.receiver && st.roles?.receiver !== o.receiver)) {
    throw new Error("not an escrow Titian can release for you");
  }
  if (st.flags?.released) throw new Error("this escrow is already released");

  const seller: string = st.signer;
  const terms = (await (await readClient()).escrow({ seller, escrow })).result as (Terms & { paid?: Buffer }) | null;
  if (!terms) throw new Error("the seller has not registered this escrow's terms on Titian yet");
  if (!allOk(consistency(st, terms, await arbiterOf()))) throw new Error("the escrow's terms on Trustless Work and on Titian do not match, or it is not funded: do not pay it");
  let proveTx: string | undefined;
  if (!terms.paid) {
    let p = o.proof;
    if (!p) {
      if (Buffer.from(terms.spec.provider_hash).toString() !== process.env.DEMO_PROVIDER_HASH) throw new Error("this escrow is on a real payment rail: prove the transfer with Reclaim");
      // the anchor signs demo claims, and pays for them, only for the testnet demo seller
      if (seller !== demoSellerKey()) throw new Error("the demo bank only proves escrows of the demo seller");
      // the contract checks keccak(payee) against the registered terms, so a wrong payee fails there
      const d = parseTerms(st.description);
      if (!d) throw new Error("could not read the payee from the escrow");
      p = await signDemoClaim({ intentId: 0, contextMessage: escrowContext(escrow, seller), amount: fmtFiat(terms.fiat_due), currency: terms.currency, recipient: d.payee });
    }
    const tx = await (await keyClient(process.env.ANCHOR_SECRET!)).prove_escrow({ seller, escrow, p });
    proveTx = (await tx.signAndSend()).sendTransactionResponse?.hash;
  }
  // frozen (the seller asked for a refund): the proof is on record now, so the contract's rule
  // sends the escrow to the buyer
  if (st.flags?.disputed) return { escrow, proveTx, resolveTx: await resolveByContract(seller, escrow) };
  const rel = await releaseEscrow(escrow, anchor, `Titian verified the bank transfer on-chain${proveTx ? `: tx ${proveTx}` : ""}`);
  return { escrow, proveTx, ...rel };
}

/** One tranche of a demo seller's multi-release escrow: the contract checks its own transfer
 *  (`prove_milestone`), then the anchor releases that tranche and no other. */
export async function settleMilestone(escrow: string, index: number, receiver: string) {
  const anchor = anchorKeypair(), seller = demoSellerKey();
  const st = await escrowState(escrow) as (TwState & { milestones?: { receiver?: string; description?: string; flags?: { released?: boolean } }[] }) | null;
  const m = st?.milestones?.[index];
  if (!st || !m || st.signer !== seller || st.roles?.releaseSigner !== anchor.publicKey() || m.receiver !== receiver) throw new Error("not a tranche Titian can release for you");
  if (m.flags?.released) throw new Error("this tranche is already released");
  const terms = (await (await readClient()).milestone({ seller, escrow, index })).result as (Terms & { paid?: Buffer }) | null;
  const d = parseTerms(m.description ?? "");
  if (!terms || !d || d.fiat !== fmtFiat(terms.fiat_due) || d.currency !== terms.currency) throw new Error("this tranche's terms on Trustless Work and on Titian do not match: do not pay it");
  let proveTx: string | undefined;
  if (!terms.paid) {
    const p = await signDemoClaim({ intentId: 0, contextMessage: `${escrowContext(escrow, seller)}:${index}`, amount: d.fiat, currency: d.currency, recipient: d.payee });
    proveTx = (await (await (await keyClient(process.env.ANCHOR_SECRET!)).prove_milestone({ seller, escrow, index, p })).signAndSend()).sendTransactionResponse?.hash;
  }
  return { escrow, proveTx, ...(await releaseMilestone(escrow, index, anchor, `Titian verified this tranche's bank transfer on-chain${proveTx ? `: tx ${proveTx}` : ""}`)) };
}

/** Asks the Titian contract to settle a disputed escrow by its rule. Permissionless; the anchor pays the fee. */
export async function resolveByContract(seller: string, escrow: string) {
  const tx = await (await keyClient(process.env.ANCHOR_SECRET!)).resolve_escrow({ seller, escrow });
  return (await tx.signAndSend()).sendTransactionResponse?.hash;
}
