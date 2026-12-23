// Browser wallets through Stellar Wallets Kit: Varial (formerly Freighter), xBull, Lobstr, Albedo, Hana, Rabet,
// WalletConnect and more, behind one picker. Loaded on first use, so pages that never ask for a
// wallet do not ship it.
import { PASSPHRASE } from "./config";

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
let kit: Promise<Kit> | null = null;

function load(): Promise<Kit> {
  kit ??= (async () => {
    const [{ StellarWalletsKit }, { defaultModules }, { Networks }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
      import("@creit.tech/stellar-wallets-kit/types"),
    ]);
    StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET });
    return StellarWalletsKit;
  })();
  return kit;
}

/** Opens the wallet picker and returns the chosen account. */
export async function connectWallet(): Promise<string> {
  const k = await load(), choice = k.authModal(), box = document.body.lastElementChild as HTMLElement;
  // opened a second time, the picker shows its list before it listens, and a quick click would be lost. Show it when it is ready
  box.style.visibility = "hidden";
  await k.refreshSupportedWallets();
  await new Promise((r) => setTimeout(r, 100));
  box.style.visibility = "";
  return (await choice).address;
}

/** Signs a transaction XDR with the connected wallet. */
export async function signWith(address: string, xdr: string) {
  const r = await (await load()).signTransaction(xdr, { networkPassphrase: PASSPHRASE, address });
  return { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress ?? address };
}

/** SEP-10 sign-in against this anchor; returns the session token. */
export async function signIn(account: string, sign: (xdr: string) => Promise<string>): Promise<string> {
  const ch = await fetch(`/auth?account=${account}`).then((r) => r.json());
  if (!ch.transaction) throw new Error(ch.error ?? "could not get a sign-in challenge");
  const r = await fetch("/auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transaction: await sign(ch.transaction) }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "sign-in failed");
  return j.token;
}

/** Signs a Soroban authorization preimage with the connected wallet; returns the raw signature. */
export async function signAuthWith(address: string, preimageXdr: string): Promise<Buffer> {
  const r = await (await load()).signAuthEntry(preimageXdr, { networkPassphrase: PASSPHRASE, address });
  if (!r.signedAuthEntry) throw new Error("this wallet did not sign the authorization");
  return Buffer.from(r.signedAuthEntry, "base64");
}
