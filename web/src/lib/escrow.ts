// Settling a Trustless Work escrow from a bank-transfer proof: shared by /api/escrow (demo
// rail, buyer signed in) and the Reclaim callback (real rails).
import { Keypair } from "@stellar/stellar-sdk";
import { anchorKeypair } from "./anchor.ts";
import { relayClient } from "./channels.ts";
import { CONTRACT_ID, RAILS, USDC_ISSUER, fmtFiat } from "./config.ts";
import { signDemoClaim } from "./demoAttest.ts";
import type { ProofArg } from "./proof.ts";
import { readClient } from "./ramp.ts";
import { payeeHash } from "./seal.ts";
import { engagementOf, escrowState, parseTerms, releaseEscrow, releaseMilestone } from "./tw.ts";

type Terms = { payee_hash: Buffer; currency: string; fiat_due: bigint; spec: { provider_hash: Buffer } };
type Roles = { approver?: string; serviceProvider?: string; platformAddress?: string; releaseSigner?: string; disputeResolver?: string; receiver?: string };
type Flags = { released?: boolean; disputed?: boolean; resolved?: boolean };
type Milestone = { description?: string; amount?: number; receiver?: string; flags?: Flags };
type TwState = { type?: string; title?: string; signer?: string; engagementId?: string; description?: string; amount?: number; balance?: number; platformFee?: number; roles?: Roles; trustline?: { address?: string }; milestones?: Milestone[]; flags?: Flags };

/** The escrow's dispute resolver: the Titian contract itself, which settles by rule (resolve_escrow), not a key. */
export const arbiterOf = async (): Promise<string> => CONTRACT_ID;

/**
 * What the buyer reads on Trustless Work must be what the Titian contract will check: the same
 * payee, amount and currency, and the escrow funded. A seller who writes one amount into the
 * escrow and registers another would make an honest payment fail its proof.
 */
/** What a claim for this escrow names: the escrow, the seller whose terms it pays, and the tranche if it has several. */
export const escrowContext = (escrow: string, seller: string, index?: number) => `${escrow}:${seller}${index === undefined ? "" : `:${index}`}`;

export const demoSellerKey = () => process.env.SELLER_EUR_SECRET ? Keypair.fromSecret(process.env.SELLER_EUR_SECRET).publicKey() : "";

export const isMulti = (st: TwState) => st.type === "multi-release";
export const partsOf = (st: TwState) => (isMulti(st) ? st.milestones?.length ?? 0 : 1);
/** One tranche seen as an escrow of its own: its terms, receiver and flags, and as its amount all that the escrow must
 *  still hold for the open tranches. A single-release escrow is its own only part. */
export function partOf(st: TwState, index: number): TwState | null {
  if (!isMulti(st)) return index === 0 ? st : null;
  const m = st.milestones?.[index];
  if (!m) return null;
  const open = st.milestones!.filter((x) => !x.flags?.released && !x.flags?.resolved).reduce((n, x) => n + Number(x.amount), 0);
  return { ...st, description: m.description, amount: open, flags: m.flags, roles: { ...st.roles, receiver: m.receiver }, milestones: [m] };
}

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

/** The terms a seller registered on Titian for an escrow, or for one tranche of it. */
export async function termsOf(seller: string, escrow: string, index?: number) {
  const c = await readClient();
  return (index === undefined ? await c.escrow({ seller, escrow }) : await c.milestone({ seller, escrow, index })).result as (Terms & { paid?: Buffer; created: bigint }) | null;
}

/**
 * Checks the escrow is one the anchor judges, has the Titian contract verify the transfer, then marks, approves and
 * releases it on Trustless Work: all of it, or with `index` that tranche and no other. Without `proof`, only the demo
 * rail can be proven (the demo attestor signs).
 */
export async function settleEscrow(escrow: string, o: { index?: number; receiver?: string; proof?: ProofArg }) {
  const anchor = anchorKeypair(), { index } = o;
  const full = await escrowState(escrow);
  const st = full && isMulti(full) === (index !== undefined) ? partOf(full, index ?? 0) : null;
  if (!st || st.roles?.releaseSigner !== anchor.publicKey() || (o.receiver && st.roles?.receiver !== o.receiver)) {
    throw new Error("not an escrow Titian can release for you");
  }
  const what = index === undefined ? "escrow" : "tranche";
  if (st.flags?.released || st.flags?.resolved) throw new Error(`this ${what} is already released`);

  const seller = st.signer!;
  const terms = await termsOf(seller, escrow, index);
  if (!terms) throw new Error(`the seller has not registered this ${what}'s terms on Titian yet`);
  if (!allOk(consistency(st, terms, await arbiterOf()))) throw new Error(`the ${what}'s terms on Trustless Work and on Titian do not match, or it is not funded: do not pay it`);
  let proveTx: string | undefined;
  if (!terms.paid) {
    let p = o.proof;
    if (!p) {
      if (Buffer.from(terms.spec.provider_hash).toString() !== process.env.DEMO_PROVIDER_HASH) throw new Error("this escrow is on a real payment rail: prove the transfer with Reclaim");
      // the anchor signs demo claims, and pays for them, only for the testnet demo seller
      if (seller !== demoSellerKey()) throw new Error("the demo bank only proves escrows of the demo seller");
      // the contract checks keccak(payee) against the registered terms, so a wrong payee fails there
      const d = parseTerms(st.description ?? "");
      if (!d) throw new Error("could not read the payee from the escrow");
      p = await signDemoClaim({ intentId: 0, contextMessage: escrowContext(escrow, seller, index), amount: fmtFiat(terms.fiat_due), currency: terms.currency, recipient: d.payee });
    }
    const c = await relayClient();
    const tx = index === undefined ? await c.prove_escrow({ seller, escrow, p }) : await c.prove_milestone({ seller, escrow, index, p });
    proveTx = (await tx.signAndSend()).sendTransactionResponse?.hash;
  }
  // frozen (the seller asked for a refund): the proof is on record now, so the contract's rule
  // sends the escrow to the buyer
  if (st.flags?.disputed) return { escrow, proveTx, resolveTx: await resolveByContract(seller, escrow, index) };
  const evidence = `Titian verified the bank transfer on-chain${proveTx ? `: tx ${proveTx}` : ""}`;
  return { escrow, proveTx, ...(await (index === undefined ? releaseEscrow(escrow, anchor, evidence) : releaseMilestone(escrow, index, anchor, evidence))) };
}

/** Asks the Titian contract to settle a disputed escrow by its rule. Permissionless; the anchor pays the fee. */
export async function resolveByContract(seller: string, escrow: string, index?: number) {
  const c = await relayClient();
  const tx = index === undefined ? await c.resolve_escrow({ seller, escrow }) : await c.resolve_milestone({ seller, escrow, index });
  return (await tx.signAndSend()).sendTransactionResponse?.hash;
}
