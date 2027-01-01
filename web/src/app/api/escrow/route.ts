// Large orders through a Trustless Work escrow, released by a Titian proof.
//
// A seller's wallet: build-deploy -> sign -> submit, build-fund -> sign -> submit, then the
// wallet calls register_escrow on the Titian contract itself.
// The testnet demo: open does all of that server-side with the demo EUR seller's key.
// The buyer: GET reads the escrow; prove has the Titian contract check the transfer claim
// against the registered terms, and only then the anchor, the escrow's approver and release
// signer, releases the USDC.
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { anchorKeypair, verifyJwt } from "@/lib/anchor";
import { fmtFiat } from "@/lib/config";
import { arbiterOf, consistency, isMulti, partOf, partsOf, railOf, resolveByContract, settleEscrow, termsOf } from "@/lib/escrow";
import { bodyOf, fail, ipOf, isAccount, json, limited } from "@/lib/http";
import { keyClient, listOffers, type Offer } from "@/lib/ramp";
import { contractError, hasUsdcTrustline } from "@/lib/relay";
import { openPayee, payeeHash } from "@/lib/seal";
import { build, deployPartsPayload, deployPayload, disputeEscrow, disputeMilestone, escrowState, fundPayload, openEscrow, openMilestones, payeeFromTerms, splitUsdc, submit, termsText } from "@/lib/tw";

/** Unpaid this long, an escrow goes back to its seller (the contract enforces the same 24 hours). */
export const maxDuration = 120;
export const REFUND_AFTER = 24 * 3600;
const DEMO_MAX = 10; // the demo seller's own wallet funds each demo escrow
const demoSeller = () => Keypair.fromSecret(process.env.SELLER_EUR_SECRET!);
// which tranche of a multi-release escrow a request names, if any
const indexOf = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 10 ? Number(v) : NaN);
const isContract = (a: unknown): a is string => typeof a === "string" && StrKey.isValidContract(a);

// same price the offer quotes now (oracle + premium), rounded up to the cent
const fiatFor = (usdc: number, o: Offer) => BigInt(Math.ceil((usdc * Number(o.price_e7) * 100) / 1e7));

async function parties() {
  return { anchor: anchorKeypair().publicKey(), arbiter: await arbiterOf() };
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const escrow = q.get("escrow"), seller = q.get("seller");
  if (!isContract(escrow) || !isAccount(seller)) return fail("pass escrow=C… and seller=G…");
  const full = await escrowState(escrow), at = indexOf(q.get("index")) ?? 0;
  const st = full && partOf(full, at);
  if (!st || st.signer !== seller) return fail("no Trustless Work escrow by this seller", 404);
  const terms = await termsOf(seller, escrow, isMulti(full) ? at : undefined);
  return json({
    escrow,
    seller,
    title: st.title,
    terms: st.description,
    payee: payeeFromTerms(st.description ?? ""),
    usdc: isMulti(full) ? st.milestones![0].amount : st.amount,
    parts: partsOf(full),
    balance: st.balance,
    receiver: st.roles?.receiver,
    released: !!st.flags?.released,
    resolved: !!st.flags?.resolved,
    disputed: !!st.flags?.disputed,
    rail: terms ? await railOf(terms) : null,
    refundableAt: terms ? Number(terms.created) + REFUND_AFTER : null,
    titian: terms ? { fiatDue: fmtFiat(terms.fiat_due), currency: terms.currency, paid: terms.paid ? Buffer.from(terms.paid).toString() : null } : null,
    check: consistency(st, terms, await arbiterOf()),
  });
}

export async function POST(req: Request) {
  const b = await bodyOf(req);
  try {
    if (b.action === "build-deploy") {
      const { seller, buyer, payee } = b;
      const usdc = Number(b.usdc);
      if (!isAccount(seller) || !isAccount(buyer)) return fail("seller and buyer must be Stellar accounts");
      if (!(usdc >= 1 && usdc <= 100_000)) return fail("choose 1 to 100,000 USDC");
      if (await limited(`twb:${ipOf(req)}`, 10, 3600)) return fail("too many escrows from here: try again later", 429);
      const o = (await listOffers(true)).find((x) => x.id === Number(b.offerId) && x.seller === seller);
      if (!o) return fail("pick one of your own offers: its rail, payee and price set the terms");
      // the payee written into the escrow must be the one the offer pins, or no proof could match
      if (!payee || !payeeHash(String(payee)).equals(Buffer.from(o.payee_hash))) return fail("that is not the payee your offer was listed with");
      const parts = b.tranches ? splitUsdc(usdc) : [usdc];
      if (parts.length > 1 && usdc < 2) return fail("two tranches need at least 2 USDC");
      const fiatDue = parts.map((u) => fiatFor(u, o));
      const tranches = parts.map((u, k) => ({ usdc: u, terms: termsText(fmtFiat(fiatDue[k]), o.currency, String(payee)) }));
      const xdr = parts.length > 1
        ? await build("/deployer/multi-release", deployPartsPayload({ seller, buyer, title: `Titian large order: ${usdc} USDC in two tranches`, tranches, ...(await parties()) }))
        : await build("/deployer/single-release", deployPayload({ seller, buyer, usdc, title: `Titian large order: ${usdc} USDC`, terms: tranches[0].terms, ...(await parties()) }));
      return json({ xdr, fiatDue: fiatDue.map(String), currency: o.currency, provider: o.provider, payeeHash: Buffer.from(o.payee_hash).toString("hex") });
    }
    if (b.action === "build-fund") {
      if (!isContract(b.contractId) || !isAccount(b.seller)) return fail("pass contractId and seller");
      return json({ xdr: await build(`/escrow/${b.tranches ? "multi" : "single"}-release/fund-escrow`, fundPayload(b.contractId, b.seller, Number(b.usdc))) });
    }
    if (b.action === "submit") {
      if (await limited(`tws:${ipOf(req)}`, 30, 3600)) return fail("too many transactions from here: try again later", 429);
      const r = await submit(String(b.signedXdr ?? ""));
      return json({ ok: true, hash: r.hash, contractId: r.contractId });
    }

    if (b.action === "refund") {
      // only the seller, and only after 24 hours unpaid. The Titian contract (the escrow's
      // dispute resolver) then returns it by rule; a proof recorded first sends it to the buyer.
      const s = verifyJwt(b.token);
      if (!s || s.sub !== b.seller) return fail("sign in as the seller of this escrow", 403);
      if (!isContract(b.escrow) || !isAccount(b.seller)) return fail("pass escrow and seller");
      if (await limited(`twr:${ipOf(req)}`, 5, 3600)) return fail("too many requests from here: try again later", 429);
      const full = await escrowState(b.escrow), index = indexOf(b.index);
      const st = full && isMulti(full) === (index !== undefined) ? partOf(full, index ?? 0) : null;
      const terms = st && await termsOf(b.seller, b.escrow, index);
      if (!st || st.signer !== b.seller || !terms) return fail("not a Titian escrow of this seller", 404);
      if (st.flags?.released || st.flags?.resolved) return fail("already released or refunded");
      if (terms.paid) return fail("the buyer's transfer is proven: this escrow goes to the buyer");
      if (Date.now() / 1000 < Number(terms.created) + REFUND_AFTER) return fail("the buyer still has time to pay: try again after 24 hours");
      // frozen already (an earlier try stopped half way): go straight to the resolution
      const disputeTx = st.flags?.disputed ? undefined : (await (index === undefined ? disputeEscrow(b.escrow, anchorKeypair()) : disputeMilestone(b.escrow, index, anchorKeypair()))).hash;
      const resolveTx = await resolveByContract(b.seller, b.escrow, index);
      return json({ ok: true, disputeTx, resolveTx });
    }

    const t = verifyJwt(b.token);
    if (!t) return fail("sign in with your wallet first (your session may have expired)", 403);

    if (b.action === "open") {
      const usdc = Number(b.usdc);
      if (!(usdc >= 1 && usdc <= DEMO_MAX)) return fail(`choose 1 to ${DEMO_MAX} USDC on testnet`);
      if ((await hasUsdcTrustline(t.sub)) !== true) return fail("your account needs a USDC trustline first");
      if (await limited(`tw:${ipOf(req)}`, 3, 3600)) return fail("three escrows an hour from here: try again later", 429);
      const s = demoSeller();
      const o = (await listOffers()).find((x) => x.seller === s.publicKey() && x.provider === "demo" && x.currency === "EUR");
      const payee = o && openPayee(o.payee_box, o.payee_hash);
      if (!o || !payee) return fail("the demo EUR seller has no open offer");
      if (b.tranches) {
        // two halves, each with its own bank transfer, proof and release
        if (usdc < 2) return fail("two tranches need at least 2 USDC");
        const half = usdc / 2, due = fiatFor(half, o), terms = termsText(fmtFiat(due), "EUR", payee);
        const m = await openMilestones({ seller: s.publicKey(), sellerKey: s, buyer: t.sub, title: `Titian large order: ${usdc} USDC in two tranches`, tranches: [0, 1].map(() => ({ usdc: half, terms })), ...(await parties()) });
        const c = await keyClient(process.env.SELLER_EUR_SECRET!);
        const regs: (string | undefined)[] = [];
        for (const index of [0, 1]) regs.push((await (await c.register_milestone({ seller: s.publicKey(), escrow: m.contractId, index, provider: "demo", payee_hash: o.payee_hash, currency: "EUR", fiat_due: due })).signAndSend()).sendTransactionResponse?.hash);
        return json({ ok: true, escrow: m.contractId, seller: s.publicKey(), tranches: 2, fiatDue: fmtFiat(due), currency: "EUR", payee, txs: { ...m, registerTx: regs[0], registerTx2: regs[1] } });
      }
      const fiatDue = fiatFor(usdc, o);
      const e = await openEscrow({
        seller: s.publicKey(), sellerKey: s, buyer: t.sub, usdc,
        title: `Titian large order: ${usdc} USDC`, terms: termsText(fmtFiat(fiatDue), "EUR", payee), ...(await parties()),
      });
      const reg = await (await keyClient(process.env.SELLER_EUR_SECRET!)).register_escrow({
        seller: s.publicKey(), escrow: e.contractId, provider: "demo", payee_hash: o.payee_hash, currency: "EUR", fiat_due: fiatDue,
      });
      const sent = await reg.signAndSend();
      return json({ ok: true, escrow: e.contractId, seller: s.publicKey(), fiatDue: fmtFiat(fiatDue), currency: "EUR", payee, txs: { ...e, registerTx: sent.sendTransactionResponse?.hash } });
    }

    if (b.action === "prove") {
      // each prove costs the anchor up to four transactions
      if ((await limited(`twp:${t.sub}`, 10, 3600)) || (await limited(`twpi:${ipOf(req)}`, 10, 3600))) return fail("too many proofs from this account: try again later", 429);
      if (!isContract(b.escrow)) return fail("pass escrow=C…");
      return json({ ok: true, ...(await settleEscrow(b.escrow, { index: indexOf(b.index), receiver: t.sub })) });
    }
    return fail("unknown action");
  } catch (e) {
    return fail(contractError(e));
  }
}
