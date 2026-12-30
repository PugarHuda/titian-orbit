// Trustless Work (escrow-as-a-service) over its REST API: every call returns an unsigned XDR,
// which the role's key signs (a server key, or the seller's wallet) and the API submits.
import { Keypair, Transaction, TransactionBuilder, rpc, scValToNative } from "@stellar/stellar-sdk";
import { PASSPHRASE, RPC_URL, USDC_ISSUER } from "./config.ts";
import { readClient, turn } from "./ramp.ts";

export const TW_API = "https://dev.api.trustlesswork.com";
export const TW_VIEWER = "https://viewer.trustlesswork.com";

async function call(path: string, body: unknown) {
  const r = await fetch(TW_API + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.TW_API_KEY! },
    body: JSON.stringify(body),
    // a hung call must fail, not hold the buyer's spinner until the function is killed
    signal: AbortSignal.timeout(40_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Trustless Work ${path}: ${j.message ?? r.status}`);
  return j;
}

/** Unsigned XDR for one Trustless Work action. */
export const build = async (path: string, body: unknown): Promise<string> => (await call(path, body)).unsignedTransaction;

/** A timeout says nothing about the transaction, only that nobody waited long enough: look for it on the ledger
 *  before reporting a failure. Any other error is passed on. A deploy's return value is the new escrow's id. */
export async function landed(hash: string, e: Error, server: Pick<rpc.Server, "getTransaction"> = new rpc.Server(RPC_URL), wait = 3000): Promise<{ contractId?: string }> {
  if (!/time(d )?.?out|50[234]/i.test(`${e.name} ${e.message}`)) throw e;
  for (let n = 0; n < 4; n++) { // each look waits ten seconds (ramp.ts)
    const t = await server.getTransaction(hash).catch(() => null);
    if (t?.status === "FAILED") throw e;
    if (t?.status === "SUCCESS") {
      const v: unknown = t.returnValue && scValToNative(t.returnValue);
      return typeof v === "string" && /^C[A-Z2-7]{55}$/.test(v) ? { contractId: v } : {};
    }
    await new Promise((r) => setTimeout(r, wait));
  }
  throw e;
}

/** Submits a signed XDR; for a deploy the reply carries the new escrow's contract id. */
export async function submit(signedXdr: string) {
  const hash = Buffer.from(TransactionBuilder.fromXDR(signedXdr, PASSPHRASE).hash()).toString("hex");
  const sent = await call("/helper/send-transaction", { signedXdr }).catch((e) => landed(hash, e));
  if (sent.status && sent.status !== "SUCCESS") throw new Error(`Trustless Work: ${sent.message ?? sent.status}`);
  return { ...sent, hash, contractId: (sent.contractId ?? sent.escrow?.contractId) as string | undefined };
}

/** What the signer is about to sign was built by Trustless Work's API: it must be one contract call
 *  from the signer's own account, to the escrow named in the request (deploys name none yet). */
export function checkTwTx(tx: Transaction, signer: string, contractId?: string) {
  if (tx.source !== signer || tx.operations.length !== 1 || tx.operations[0].type !== "invokeHostFunction") throw new Error("Trustless Work returned an unexpected transaction");
  if (!contractId) return;
  // the SDK's parsed host function serialises as { invoke_contract: { contract_address, function_name, args } }
  const hf = JSON.parse(JSON.stringify((tx.operations[0] as unknown as { func: unknown }).func, (_, v) => (typeof v === "bigint" ? String(v) : v))) as { invoke_contract?: { contract_address?: string } };
  if (hf.invoke_contract?.contract_address !== contractId) throw new Error("Trustless Work returned a call to another contract");
}

// built inside the key's queue: the API puts the account's next sequence number in, which an order may use meanwhile
const run = (path: string, body: unknown, kp: Keypair) => turn(kp.publicKey(), async () => {
  const tx = TransactionBuilder.fromXDR(await build(path, body), PASSPHRASE) as Transaction;
  checkTwTx(tx, kp.publicKey(), (body as { contractId?: string }).contractId);
  tx.sign(kp);
  return submit(tx.toXDR());
});

/** The bank-transfer terms, written into the escrow so the buyer reads them from Trustless Work. */
export const termsText = (fiat: string, currency: string, payee: string) => `Pay ${fiat} ${currency} to ${payee} by bank transfer, then prove it on Titian`;
export function parseTerms(t: string) {
  const m = /^Pay ([\d.]+) ([A-Z]{3}) to (.+) by bank transfer/.exec(t ?? "");
  return m ? { fiat: m[1], currency: m[2], payee: m[3] } : null;
}
export const payeeFromTerms = (t: string) => parseTerms(t)?.payee ?? null;

/**
 * A single-release USDC escrow for one large order. The seller deploys and funds it; the
 * anchor holds approver, service-provider and release-signer roles and acts only after the
 * Titian contract has verified the buyer's bank-transfer proof; the arbiter resolves disputes.
 */
export const engagementOf = (seller: string) => `titian:${seller}`;

export const deployPayload = (o: { seller: string; anchor: string; arbiter: string; buyer: string; usdc: number; title: string; terms: string }) => ({
  signer: o.seller,
  // names the seller: the Titian contract refunds an unpaid escrow only to the seller named here
  engagementId: engagementOf(o.seller),
  title: o.title,
  description: o.terms,
  roles: { approver: o.anchor, serviceProvider: o.anchor, platformAddress: o.anchor, releaseSigner: o.anchor, disputeResolver: o.arbiter, receiver: o.buyer },
  amount: o.usdc,
  platformFee: 0.25,
  milestones: [{ description: o.terms }],
  trustline: { symbol: "USDC", address: USDC_ISSUER },
});

/** A large order in two bank transfers: whole cents of USDC, the odd one in the first. */
export function splitUsdc(usdc: number) {
  const cents = Math.round(usdc * 100), second = Math.floor(cents / 2);
  return [(cents - second) / 100, second / 100];
}

type Tranche = { usdc: number; terms: string };
/** A multi-release escrow whose tranches all pay the same buyer, each with its own bank transfer and proof. */
export const deployPartsPayload = (o: { seller: string; anchor: string; arbiter: string; buyer: string; title: string; tranches: Tranche[] }) => ({
  signer: o.seller,
  engagementId: engagementOf(o.seller),
  title: o.title,
  description: `${o.tranches.length} tranches, each released once its bank transfer is proven on Titian`,
  roles: { approver: o.anchor, serviceProvider: o.anchor, platformAddress: o.anchor, releaseSigner: o.anchor, disputeResolver: o.arbiter },
  platformFee: 0.25,
  milestones: o.tranches.map((t) => ({ description: t.terms, amount: t.usdc, receiver: o.buyer })),
  trustline: { symbol: "USDC", address: USDC_ISSUER },
});

export const fundPayload = (contractId: string, seller: string, usdc: number) => ({ contractId, signer: seller, amount: usdc });

/** Server-signed deploy and fund (the testnet demo seller). */
export async function openEscrow(o: Parameters<typeof deployPayload>[0] & { sellerKey: Keypair }) {
  const deployed = await run("/deployer/single-release", deployPayload(o), o.sellerKey);
  if (!deployed.contractId) throw new Error("Trustless Work did not return the escrow contract id");
  const funded = await run("/escrow/single-release/fund-escrow", fundPayload(deployed.contractId, o.seller, o.usdc), o.sellerKey);
  return { contractId: deployed.contractId, deployTx: deployed.hash, fundTx: funded.hash };
}

/** Marks the milestone done with the proof's tx as evidence, approves it and releases the USDC. */
export async function releaseEscrow(contractId: string, anchor: Keypair, evidence: string) {
  const a = anchor.publicKey();
  const done = await run("/escrow/single-release/change-milestone-status", { contractId, milestoneIndex: "0", newEvidence: evidence, newStatus: "Completed", serviceProvider: a }, anchor);
  const ok = await run("/escrow/single-release/approve-milestone", { contractId, milestoneIndex: "0", approver: a }, anchor);
  const rel = await run("/escrow/single-release/release-funds", { contractId, releaseSigner: a }, anchor);
  return { statusTx: done.hash, approveTx: ok.hash, releaseTx: rel.hash };
}

export async function escrowState(contractId: string) {
  const r = await fetch(`${TW_API}/helper/get-escrow-by-contract-ids?contractIds[]=${contractId}&validateOnChain=true`, {
    headers: { "x-api-key": process.env.TW_API_KEY! },
  });
  const st = (await r.json().catch(() => null))?.[0] ?? null;
  if (!st?.inconsistencies?.inconsistencyFound) return st;
  const e = (await (await readClient(contractId)).get_escrow()).result;
  return chainFlags(st, e.unwrap?.() ?? e.value ?? e);
}

type Flagged = { flags?: object; milestones?: { flags?: object }[] };
/** The ledger's word over the API's on what was released, frozen or resolved: Titian's contract resolves a frozen escrow
 *  itself, and the API never hears of it. */
export const chainFlags = <T extends Flagged>(st: T, e: Flagged): T => ({
  ...st, ...(e.flags && { flags: e.flags }), milestones: st.milestones?.map((m, i) => ({ ...m, flags: e.milestones?.[i]?.flags ?? m.flags })),
});

/** Freezes the escrow for the dispute resolver (the anchor holds the approver role). */
export const disputeEscrow = (contractId: string, anchor: Keypair) =>
  run("/escrow/single-release/dispute-escrow", { contractId, signer: anchor.publicKey() }, anchor);

/** The dispute resolver sends what the escrow holds to one side. */
export const resolveEscrow = (contractId: string, resolver: Keypair, to: string, amount: number) =>
  run("/escrow/single-release/resolve-dispute", { contractId, disputeResolver: resolver.publicKey(), distributions: [{ address: to, amount }] }, resolver);

// ---- multi-release: one large order in tranches, each with its own bank transfer and proof ----

/** Server-signed deploy and fund of `deployPartsPayload`. */
export async function openMilestones(o: Parameters<typeof deployPartsPayload>[0] & { sellerKey: Keypair }) {
  const deployed = await run("/deployer/multi-release", deployPartsPayload(o), o.sellerKey);
  if (!deployed.contractId) throw new Error("Trustless Work did not return the escrow contract id");
  const funded = await run("/escrow/multi-release/fund-escrow", fundPayload(deployed.contractId, o.seller, o.tranches.reduce((n, t) => n + t.usdc, 0)), o.sellerKey);
  return { contractId: deployed.contractId, deployTx: deployed.hash, fundTx: funded.hash };
}

export async function releaseMilestone(contractId: string, index: number, anchor: Keypair, evidence: string) {
  const a = anchor.publicKey(), milestoneIndex = String(index);
  const done = await run("/escrow/multi-release/change-milestone-status", { contractId, milestoneIndex, newEvidence: evidence, newStatus: "Completed", serviceProvider: a }, anchor);
  const ok = await run("/escrow/multi-release/approve-milestone", { contractId, milestoneIndex, approver: a }, anchor);
  const rel = await run("/escrow/multi-release/release-milestone-funds", { contractId, milestoneIndex, releaseSigner: a }, anchor);
  return { statusTx: done.hash, approveTx: ok.hash, releaseTx: rel.hash };
}

export const disputeMilestone = (contractId: string, index: number, anchor: Keypair) =>
  run("/escrow/multi-release/dispute-milestone", { contractId, milestoneIndex: String(index), signer: anchor.publicKey() }, anchor);
