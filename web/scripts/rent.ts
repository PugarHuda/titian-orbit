// What storage rent costs on testnet now, where it is heading, and how long a contract's storage is paid for.
// Everything is read from the network's own settings. usage: node scripts/rent.ts [CONTRACT_ID]
import { createHash } from "node:crypto";
import { Contract, rpc, xdr } from "@stellar/stellar-sdk";
import { CONTRACT_ID, RPC_URL } from "../src/lib/config.ts";

const server = new rpc.Server(RPC_URL);
const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v)));
/** One network setting, as a plain object. */
async function setting(name: string) {
  const configSettingId = (xdr.ConfigSettingId as unknown as Record<string, () => xdr.ConfigSettingId>)[name];
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: typeof configSettingId === "function" ? configSettingId() : configSettingId }));
  return Object.values(plain((await server.getLedgerEntries(key)).entries[0].val)).find((v) => v && typeof v === "object") as Record<string, unknown>;
}
const deep = (o: unknown, k: string): unknown => (o && typeof o === "object" ? (k in o ? (o as Record<string, unknown>)[k] : Object.values(o).map((v) => deep(v, k)).find((v) => v !== undefined)) : undefined);

const cost = await setting("configSettingContractLedgerCostV0"), win = await setting("configSettingLiveSorobanStateSizeWindow");
const num = (k: string) => { const v = deep(cost, k); if (v === undefined) throw new Error(`the network has no setting ${k}`); return Number(v); };
const target = num("soroban_state_target_size_bytes"), low = num("rent_fee1_kb_soroban_state_size_low"), high = num("rent_fee1_kb_soroban_state_size_high"), growth = num("soroban_state_rent_fee_growth_factor");
const sizes = (Object.values(win).find(Array.isArray) as string[]).map(Number);
// below the target the price climbs slowly from low to high; above it, `growth` times as steeply
const price = (size: number) => (size <= target ? Math.max(1000, low + ((high - low) * size) / target) : high + ((high - low) * growth * (size - target)) / target);
const gb = (n: number) => (n / 1e9).toFixed(3), average = sizes.reduce((a, b) => a + b, 0) / sizes.length, latest = sizes.at(-1)!;
console.log(`contract state ${gb(average)} GB on average, ${gb(latest)} GB now; the target is ${gb(target)} GB`);
console.log(`rent rate ${Math.round(price(average))}, ${(price(average) / price(target)).toFixed(0)} times the rate at the target; if the state stops growing it still becomes ${(price(latest) / price(average)).toFixed(2)} times today's`);

const id = process.argv[2] ?? CONTRACT_ID;
const [instance] = (await server.getLedgerEntries(new Contract(id).getFootprint())).entries;
if (!instance) throw new Error(`${id} is not on this network, or its instance is archived`);
const { sequence } = await server.getLatestLedger();
const days = (until?: number) => `${(((until ?? sequence) - sequence) * 5 / 86400).toFixed(1)} days`;
console.log(`${id}: instance paid for ${days(instance.liveUntilLedgerSeq)}`);
const hash = createHash("sha256").update(await server.getContractWasmByContractId(id)).digest();
const [code] = (await server.getLedgerEntries(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })))).entries;
console.log(`  code ${hash.toString("hex")}: ${code ? `paid for ${days(code.liveUntilLedgerSeq)}` : "archived"}`);
