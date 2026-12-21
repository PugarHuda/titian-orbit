// A list of Soroban authorization entries as one base64 string (SEP-45's `authorization_entries`).
// No server imports: the browser uses it too.
import { Contract, xdr } from "@stellar/stellar-sdk";

const DUMMY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
type Entry = xdr.SorobanAuthorizationEntry;

/** XDR `SorobanAuthorizationEntry<>`: a 4-byte count, then the entries. */
export function encodeEntries(entries: Entry[]): string {
  const n = Buffer.alloc(4);
  n.writeUInt32BE(entries.length);
  return Buffer.concat([n, ...entries.map((e) => Buffer.from(e.toXDR()))]).toString("base64");
}
/** Decodes it by reading it as the `auth` field of an InvokeHostFunctionOp (same layout). */
export function decodeEntries(b64: string): Entry[] {
  const op0 = new Contract(DUMMY).call("x");
  if (!("invokeHostFunctionOp" in op0.body)) throw new Error("unreachable");
  const head = Buffer.from(op0.body.invokeHostFunctionOp.hostFunction.toXDR());
  const op = xdr.InvokeHostFunctionOp.fromXDR(Buffer.concat([head, Buffer.from(b64, "base64")]));
  return op.auth;
}

