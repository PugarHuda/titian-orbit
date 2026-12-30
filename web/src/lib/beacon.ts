// drand's quicknet beacon, which draws the jurors of a dispute (contract v1.8, `draw_jurors`): one BLS signature
// every 3 seconds, that nobody can know before it is published and anyone can check. The contract checks it.
import { bls12_381 } from "@noble/curves/bls12-381.js";

const CHAIN = "https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971";
const uncompressed = (group: { fromHex(h: string): { toBytes(compressed: boolean): Uint8Array } }, hex: string) => Buffer.from(group.fromHex(hex).toBytes(false));

/** What the contract is deployed with (constructor argument `beacon_key`). */
export const QUICKNET_KEY = uncompressed(bls12_381.G2.Point, "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a");

/** When a round is published, in Unix seconds. */
export const roundTime = (round: bigint) => 1_692_803_367 + (Number(round) - 1) * 3;

export async function beaconSig(round: bigint): Promise<Buffer> {
  const r = await fetch(`${CHAIN}/public/${round}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`drand has not published round ${round} yet`);
  return uncompressed(bls12_381.G1.Point, ((await r.json()) as { signature: string }).signature);
}
