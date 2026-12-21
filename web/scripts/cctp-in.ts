// USDC from another chain into a Stellar account through Circle CCTP: how a seller holding USDC on
// Arc or Base funds their offers. A round trip with no Titian keys and no faucet:
// 1. `cctp-buy.ts` with DOMAIN=26 buys 5 USDC by (demo) bank transfer, and the escrow's CCTP hook
//    sends it to a new EVM wallet on Arc Testnet, where gas is paid in USDC.
// 2. That wallet burns it towards Stellar with Circle's CctpForwarder as mint recipient and caller,
//    and a new Stellar wallet as the forward recipient in the hook data.
// 3. Once Iris attests the burn, Titian's anchor submits the forwarder's `mint_and_forward`
//    (POST /api/cctp {step: "mint"}); it needs no one's signature.
// usage: node scripts/cctp-in.ts [https://titian-orbit.vercel.app] [--fast]   (ARC_RPC=… to use another Arc RPC)
// --fast burns as a CCTP fast transfer (soft finality, the fee /api/cctp?fast= quotes from Iris).
import { execFileSync } from "node:child_process";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { Contract, JsonRpcProvider, Wallet } from "ethers";
import { SOURCES, TOKEN_MESSENGER, forwardHookData, forwarderBytes32 } from "../src/lib/cctp.ts";

const args = process.argv.slice(2);
const FAST = args.includes("--fast");
const base = (args.find((a) => !a.startsWith("--")) ?? "https://titian-orbit.vercel.app").replace(/\/$/, "");
const EXPERT = "https://stellar.expert/explorer/testnet";
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const arc = SOURCES[26];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");

// the EVM wallet on Arc, funded by step 1
const evm = Wallet.createRandom().connect(new JsonRpcProvider(process.env.ARC_RPC ?? arc.rpc, arc.chainId, { staticNetwork: true }));
execFileSync(process.execPath, ["scripts/cctp-buy.ts", base], { stdio: "inherit", env: { ...process.env, DOMAIN: "26", EVM: evm.address } });
const usdc = new Contract(arc.usdc, ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"], evm);
let bal = 0n;
for (let t = 0; t < 60 && bal === 0n; t++) { bal = await usdc.balanceOf(evm.address); if (!bal) await sleep(5000); }
if (!bal) throw new Error("no USDC arrived on Arc");
console.log(`\nArc wallet ${evm.address} holds ${Number(bal) / 1e6} USDC`);

// the Stellar recipient: a new account with a USDC trustline
const kp = Keypair.random();
await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
const tl = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: USDC })).setTimeout(60).build();
tl.sign(kp);
await horizon.submitTransaction(tl);
console.log(`Stellar recipient ${kp.publicKey()}`);

// burn on Arc towards Stellar, keeping 0.2 USDC for gas; standard finality (2000) has no CCTP fee
const amount = bal - 200_000n;
const { finality, maxFee } = FAST ? await (await fetch(`${base}/api/cctp?fast=26&amount=${amount}`)).json() : { finality: 2000, maxFee: "0" };
await (await usdc.approve(TOKEN_MESSENGER, amount)).wait();
const tm = new Contract(TOKEN_MESSENGER, ["function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"], evm);
const burn = await (await tm.depositForBurnWithHook(amount, 27, forwarderBytes32(), arc.usdc, forwarderBytes32(), BigInt(maxFee), finality, forwardHookData(kp.publicKey()))).wait();
const t0 = Date.now();
console.log(`burned ${Number(amount) / 1e6} USDC on Arc towards Stellar (finality ${finality}, max fee ${maxFee}): ${arc.tx}${burn!.hash}`);

// Iris attests it; the anchor completes it on Stellar
for (let t = 0; ; t++) {
  const s = await (await fetch(`${base}/api/cctp?from=26&burn=${burn!.hash}`)).json();
  if (s.attested) { console.log(`Iris: ${s.status} after ${Math.round((Date.now() - t0) / 1000)} s, pays ${s.recipient}`); break; }
  if (t > 90) throw new Error(`not attested: ${JSON.stringify(s)}`);
  if (t % 6 === 0) console.log(`Iris: ${s.status ?? s.error}`);
  await sleep(10_000);
}
const m = await (await fetch(`${base}/api/cctp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "mint", from: 26, burn: burn!.hash }) })).json();
if (!m.hash) throw new Error(m.error);
console.log(`mint_and_forward on Stellar: ${EXPERT}/tx/${m.hash}`);
const line = (await horizon.loadAccount(kp.publicKey())).balances.find((b) => "asset_code" in b && b.asset_code === "USDC");
console.log(`USDC on Stellar at ${kp.publicKey()}: ${line?.balance}`);
if (!Number(line?.balance)) process.exit(1);
