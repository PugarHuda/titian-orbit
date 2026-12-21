// Browser side of the passkey smart wallet: an OpenZeppelin smart account (Smart Account Kit) whose
// signer is the device's passkey (secp256r1, checked on-chain by the WebAuthn verifier). The anchor
// pays the deployment (/api/smartwallet); sign-in is SEP-45 (/auth/sep45). A contract account
// holds USDC without a trustline, so the buyer needs no wallet app, no XLM and no setup.
// Testnet only: Smart Account Kit is unaudited.
import { xdr } from "@stellar/stellar-sdk";
import { SmartAccountKit, LocalStorageAdapter } from "smart-account-kit";
import { decodeEntries, encodeEntries } from "./authlist.ts";
import { PASSPHRASE, RPC_URL, SMART_ACCOUNT_WASM, WEBAUTHN_VERIFIER } from "./config.ts";

let kit: SmartAccountKit | null = null;
const storage = new LocalStorageAdapter();
const getKit = () =>
  (kit ??= new SmartAccountKit({
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    accountWasmHash: SMART_ACCOUNT_WASM,
    webauthnVerifierAddress: WEBAUTHN_VERIFIER,
    storage,
    rpName: "Titian",
    sessionExpiryMs: 30 * 86400_000,
  }));

export const isContract = (a: string) => /^C[A-Z2-7]{55}$/.test(a);

/** The passkey wallet's C… address: this device's saved wallet, or a new one the anchor deploys. */
export async function passkeyWallet(): Promise<string> {
  const k = getKit();
  const restored = await k.connectWallet().catch(() => null);
  if (restored) return restored.contractId;
  const w = await k.createWallet("Titian", "Titian buyer", { autoSubmit: false });
  if (!w.relayerPayload) throw new Error("the wallet kit returned no deployment payload");
  const r = await fetch("/api/smartwallet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(w.relayerPayload) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "the wallet could not be deployed");
  // the kit verifies a wallet's birth (creation tx, code) before connecting; we submitted it, so record it
  await storage.update(w.credentialId, { birthWasmHash: SMART_ACCOUNT_WASM, creationTransactionHash: j.hash, creationLedger: j.ledger });
  await k.connectWallet({ contractId: w.contractId, credentialId: w.credentialId });
  return w.contractId;
}

const signerOf = (e: xdr.SorobanAuthorizationEntry) => {
  const c = e.credentials;
  const a = "addressV2" in c ? c.addressV2 : "address" in c ? c.address : null;
  return a ? a.address : null;
};

/** Signs the entries that belong to the wallet with the passkey (default context rule); others pass through. */
export async function signWithPasskey(entries: xdr.SorobanAuthorizationEntry[], account: string) {
  const { Address } = await import("@stellar/stellar-sdk");
  const k = getKit();
  const out = [];
  for (const e of entries) {
    const s = signerOf(e);
    out.push(s && Address.fromScAddress(s).toString() === account ? await k.signAuthEntry(e, { contextRuleIds: [0] }) : e);
  }
  return out;
}

/** SEP-45 sign-in for the wallet; returns the anchor's session token. */
export async function passkeySignIn(account: string): Promise<string> {
  const ch = await fetch(`/auth/sep45?account=${account}`).then((r) => r.json());
  if (!ch.authorization_entries) throw new Error(ch.error ?? "could not get a sign-in challenge");
  const signed = await signWithPasskey(decodeEntries(ch.authorization_entries), account);
  const r = await fetch("/auth/sep45", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ authorization_entries: encodeEntries(signed) }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "sign-in failed");
  return j.token;
}

/** Recovery: a Stellar account (G…) the buyer holds elsewhere becomes a second Default context rule
 *  of its own, so it can act for the wallet if the passkey is lost (it can add a new passkey).
 *  Not rule 0: a rule with no policy needs all its signers, so that would lock the passkey out.
 *  The passkey signs the change through rule 0; the anchor relays it (/api/smartwallet). */
export async function addRecoveryKey(account: string, recovery: string): Promise<string> {
  const { createDefaultContext, createDelegatedSigner } = await import("smart-account-kit");
  const k = getKit();
  const w = await k.connectWallet().catch(() => null);
  if (w?.contractId !== account) throw new Error("open this wallet with its passkey first");
  const tx = await k.signAdmin(await k.rules.add(createDefaultContext(), "Recovery key", [createDelegatedSigner(recovery)], new Map()), { resolveContextRuleIds: () => [0] });
  const op = tx.built!.operations[0] as unknown as { func: xdr.HostFunction; auth?: xdr.SorobanAuthorizationEntry[] };
  const r = await fetch("/api/smartwallet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ func: op.func.toXDR("base64"), auth: (op.auth ?? []).map((a) => a.toXDR("base64")) }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "the recovery key could not be added");
  return j.hash;
}
