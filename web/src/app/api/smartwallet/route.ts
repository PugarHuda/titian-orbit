// Deploys a buyer's passkey smart wallet (OpenZeppelin smart account, made by Smart Account Kit)
// with the anchor paying the fee, so a buyer needs no wallet app and no XLM. The browser sends the
// kit's relayer payload `{ func, auth }`; the anchor submits it only if the host function creates a
// contract from the accepted smart-account WASM and every authorization entry covers exactly that
// deployment, so its fee-paying signature can never carry any other call. It also relays one
// call for such a wallet: add_context_rule (a recovery key), authorized by the wallet alone.
import "@/lib/ramp"; // its getTransaction waits for the ledger
import { createHash } from "node:crypto";
import { Address, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { anchorKeypair } from "@/lib/anchor";
import { bodyOf, fail, ipOf, json, limited } from "@/lib/http";
import { PASSPHRASE, RPC_URL, SMART_ACCOUNT_WASM } from "@/lib/config";

export async function POST(req: Request) {
  if (await limited(`smartwallet:${ipOf(req)}`, 4, 3600)) return fail("too many new wallets from this network: try again in an hour", 429);
  let func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[];
  try {
    const b = await bodyOf(req);
    func = xdr.HostFunction.fromXDR(String(b.func), "base64");
    auth = (b.auth as string[]).slice(0, 2).map((a) => xdr.SorobanAuthorizationEntry.fromXDR(String(a), "base64"));
  } catch {
    return fail("send the wallet's { func, auth } deployment payload");
  }
  const wasmOf = (f: xdr.HostFunction | xdr.SorobanAuthorizedFunction) => {
    const c = "createContractV2" in f ? f.createContractV2 : "createContractV2HostFn" in f ? f.createContractV2HostFn : null;
    // ContractExecutable::Wasm is a 4-byte tag then the 32-byte hash
    return c && c.executable.type === "contractExecutableWasm" ? Buffer.from(c.executable.toXDR()).subarray(4).toString("hex") : null;
  };
  const anchor = anchorKeypair();
  const server = new rpc.Server(RPC_URL);
  const credOf = (e: xdr.SorobanAuthorizationEntry) => {
    const c = e.credentials;
    const cred = "addressV2" in c ? c.addressV2 : "address" in c ? c.address : null;
    return cred ? Address.fromScAddress(cred.address).toString() : null;
  };
  const same = Buffer.from(func.toXDR()).subarray(4); // the host function's body, without its tag
  if ("invokeContract" in func) {
    // the other call sponsored here: a wallet of ours adding a recovery rule (add_context_rule),
    // authorized by the wallet itself and nothing else
    const call = func.invokeContract;
    const wallet = Address.fromScAddress(call.contractAddress).toString();
    if (call.functionName.toString() !== "add_context_rule") return fail("only a recovery rule can be sponsored for a wallet");
    if (!auth.length) return fail("the wallet must authorize the change");
    for (const e of auth) {
      const f = e.rootInvocation.function;
      if (e.rootInvocation.subInvocations.length || credOf(e) !== wallet || !Buffer.from(f.toXDR()).subarray(4).equals(same)) return fail("the authorization does not match the change");
    }
    try {
      const code = await server.getContractWasmByContractId(wallet);
      if (createHash("sha256").update(code).digest("hex") !== SMART_ACCOUNT_WASM) return fail("not a Titian passkey wallet");
    } catch {
      return fail("not a Titian passkey wallet");
    }
  } else {
    if (wasmOf(func) !== SMART_ACCOUNT_WASM) return fail("only a smart-account deployment can be sponsored here");
    for (const e of auth) {
      const f = e.rootInvocation.function;
      if (e.rootInvocation.subInvocations.length || wasmOf(f) !== SMART_ACCOUNT_WASM || !Buffer.from(f.toXDR()).subarray(4).equals(same)) {
        return fail("the authorization does not match the deployment");
      }
      if (!credOf(e) || credOf(e) === anchor.publicKey()) return fail("unexpected authorization");
    }
  }

  try {
    const tx = new TransactionBuilder(await server.getAccount(anchor.publicKey()), { fee: "1000000", networkPassphrase: PASSPHRASE })
      .addOperation(Operation.invokeHostFunction({ func, auth })).setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) return fail(`the deployment does not simulate: ${sim.error.slice(0, 200)}`);
    const ready = rpc.assembleTransaction(tx, sim).build();
    ready.sign(anchor);
    const sent = await server.sendTransaction(ready);
    if (sent.status === "ERROR") return fail("the network did not accept the deployment");
    let got = await server.getTransaction(sent.hash);
    for (let n = 0; got.status === "NOT_FOUND" && n < 4; n++) got = await server.getTransaction(sent.hash); // each look waits ten seconds (ramp.ts)
    if (got.status !== "SUCCESS") return fail(`the transaction failed on-chain (${sent.hash})`);
    return json({ hash: sent.hash, ledger: got.ledger });
  } catch (e) {
    return fail((e as Error).message);
  }
}
