// SEP-45: web sign-in for contract accounts (C… smart wallets), which cannot sign a SEP-10
// transaction. The challenge is a call to SDF's reference web-auth contract, `web_auth_verify(args)`,
// which requires the client account's and the anchor's authorization. The anchor signs its own
// entry; the wallet signs its entry through its own __check_auth (a passkey for Smart Account Kit
// wallets). The answer is checked by simulating that call with the returned entries: simulation
// runs __check_auth, so it succeeds only if the wallet really authorized it.
import { randomBytes } from "node:crypto";
import { Address, Contract, Keypair, Operation, TransactionBuilder, authorizeInvocation, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { PASSPHRASE, RPC_URL } from "./config.ts";
import { kv } from "./http.ts";
import { encodeEntries, decodeEntries } from "./authlist.ts";
export { encodeEntries, decodeEntries };

/** SDF's sep45-reference web_auth v0.1.3 (wasm 3c8d0b8b…, the hash deployed on pubnet), on testnet. */
export const WEB_AUTH_CONTRACT = process.env.WEB_AUTH_CONTRACT_ID ?? "CCQYB3NTEDFRFKQ7X3AYKWA3BDMQTRAFELSZV6J3BXWUAUKABDQPGV44";
const FN = "web_auth_verify";
const TTL = 300;
const local = new Map<string, number>(); // nonce -> expiry, when Redis is not connected

type Entry = xdr.SorobanAuthorizationEntry;

function argsVal(args: Map<string, string>) {
  // the contract reads a Map<Symbol, String>; keys sorted, as Soroban maps must be
  return xdr.ScVal.scvMap([...args.keys()].sort().map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: nativeToScVal(args.get(k), { type: "string" }) })));
}
function hostFn(args: Map<string, string>) {
  const op = new Contract(WEB_AUTH_CONTRACT).call(FN, argsVal(args));
  if (!("invokeHostFunctionOp" in op.body)) throw new Error("unreachable");
  return op.body.invokeHostFunctionOp.hostFunction;
}

async function simulate(source: string, func: xdr.HostFunction, auth: Entry[]) {
  const server = new rpc.Server(RPC_URL);
  const tx = new TransactionBuilder(await server.getAccount(source), { fee: "100000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth })).setTimeout(60).build();
  return server.simulateTransaction(tx);
}

const credsOf = (e: Entry) => {
  const c = e.credentials;
  return "addressV2" in c ? c.addressV2 : "address" in c ? c.address : null;
};

export async function challenge(anchor: Keypair, account: string, homeDomain: string) {
  if (!account.startsWith("C") || !Address.fromString(account)) throw new Error("account must be a C… contract address");
  const nonce = randomBytes(24).toString("hex");
  const args = new Map([
    ["account", account], ["home_domain", homeDomain], ["nonce", nonce],
    ["web_auth_domain", homeDomain], ["web_auth_domain_account", anchor.publicKey()],
  ]);
  // recording simulation gives the wallet's entry (address credentials, its own nonce); the
  // anchor is the simulation source, so its entry is rebuilt below as a signed address entry
  const sim = await simulate(anchor.publicKey(), hostFn(args), []);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`the web-auth contract refused the challenge: ${sim.error}`);
  const client = (sim.result?.auth ?? []).find((e) => credsOf(e));
  const root = sim.result?.auth?.[0]?.rootInvocation;
  if (!client || !root) throw new Error("no authorization entry for the account");
  const server = await authorizeInvocation({ signer: anchor, validUntilLedgerSeq: sim.latestLedger + 60, invocation: root, networkPassphrase: PASSPHRASE, publicKey: anchor.publicKey() });
  const until = Math.floor(Date.now() / 1000) + TTL;
  if (!(await kv([["SET", `titian:sep45:${nonce}`, account, "EX", String(TTL)]]))) local.set(nonce, until);
  return { authorization_entries: encodeEntries([client, server]), network_passphrase: PASSPHRASE };
}

/** Checks a signed answer; returns the authenticated C… account. */
export async function verify(anchor: Keypair, b64: string, homeDomain: string): Promise<string> {
  const entries = decodeEntries(b64);
  if (entries.length < 2 || entries.length > 3) throw new Error("expected the wallet's and the anchor's entries");
  let args: Map<string, string> | null = null;
  for (const e of entries) {
    const f = e.rootInvocation.function;
    if (!("contractFn" in f) || Address.fromScAddress(f.contractFn.contractAddress).toString() !== WEB_AUTH_CONTRACT || String(f.contractFn.functionName) !== FN) {
      throw new Error("an entry is not for the web-auth contract");
    }
    if (e.rootInvocation.subInvocations.length) throw new Error("unexpected sub-invocations");
    const a = new Map(Object.entries(scValToNative(f.contractFn.args[0]) as Record<string, string>));
    const key = (m: Map<string, string>) => JSON.stringify([...m.entries()].sort());
    if (args && key(args) !== key(a)) throw new Error("the entries' arguments differ");
    args = a;
  }
  if (!args) throw new Error("no entries");
  const account = args.get("account") ?? "";
  if (args.get("home_domain") !== homeDomain || args.get("web_auth_domain") !== homeDomain) throw new Error("wrong home domain");
  if (args.get("web_auth_domain_account") !== anchor.publicKey()) throw new Error("wrong server account");
  if (args.has("client_domain")) throw new Error("client_domain is not supported here");
  const signers = entries.map((e) => credsOf(e)).map((c) => (c ? Address.fromScAddress(c.address).toString() : ""));
  if (!signers.includes(account) || !signers.includes(anchor.publicKey())) throw new Error("missing the wallet's or the anchor's entry");
  // the nonce is single-use: deleting it is the claim
  const nonce = args.get("nonce") ?? "";
  const got = await kv([["GETDEL", `titian:sep45:${nonce}`]]);
  if (got) {
    if (got[0] !== account) throw new Error("unknown or used challenge");
  } else {
    const exp = local.get(nonce);
    local.delete(nonce);
    if (!exp || exp < Date.now() / 1000) throw new Error("unknown or used challenge");
  }
  // enforcing simulation: runs the wallet's __check_auth and checks the anchor's signature
  const sim = await simulate(anchor.publicKey(), hostFn(args), entries);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`the wallet's authorization did not verify: ${sim.error.slice(0, 200)}`);
  return account;
}
