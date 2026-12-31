import { Networks } from "@stellar/stellar-sdk";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const CONTRACT_ID = process.env.NEXT_PUBLIC_CONTRACT_ID || "CB34DL53APIQVU3TPM3AAXO2ESZN4RQOAODGPEL7X7QZTW4TRTA3UDB7";
// the anchor's relayer account: it submits buyer actions (reserve, dispute) for accounts that hold no XLM. Display only.
export const ANCHOR_ACCOUNT = "GC2TA6GEYIMV3XJGR5L2XGPMSGUW7PKLJ3LQBGHQZK4LUJBDQMZLK4AU";
export const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const CCTP_HOOK = process.env.NEXT_PUBLIC_CCTP_HOOK || "CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q";
export const REFLECTOR_FX = "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W";
/** A SEP-7 pay link for a cash-out quote: any Stellar wallet holding the signed-in account can pay it. */
export const sep7Pay = (q: { to: string; usdc: string; memo: string }) =>
  `web+stellar:pay?destination=${q.to}&amount=${q.usdc}&asset_code=USDC&asset_issuer=${USDC_ISSUER}&memo=${encodeURIComponent(q.memo)}&memo_type=MEMO_TEXT&network_passphrase=${encodeURIComponent(PASSPHRASE)}&msg=${encodeURIComponent(`Titian cash-out ${q.memo}`)}`;
/** Reflector's CEX/DEX crypto feed (USD, 14 decimals): the XLM price that bounds XLM-paid cash-outs. */
export const REFLECTOR_CEX = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
/** The standing challenge on /bounty: an offer on the PayPal rail whose payee is at a reserved TLD, so nobody can be paid
 *  there and no honest proof exists. Kept out of the order book (`listOffers`). Seeded by scripts/seed.mjs. */
export const BOUNTY = { offer: Number(process.env.NEXT_PUBLIC_BOUNTY_OFFER || 3), prize: 5, payee: "nobody@titian-bounty.invalid" };
/** Simulation only: opens an order and offers it a proof in one call, so anyone can ask the live escrow about a real proof (contracts/probe). */
export const PROBE_ID = "CACCCMRLELJ6OMRGDFEUV555I2VQVSWQZK3S6HLBHVDSJ5EFAYR3F6HI";
/** USDC staked behind sellers; a quarter is burned for each ruling against them (contracts/vouch). */
export const VOUCH_ID = "CDOLAB3VC2WI4WF6BAZCK27LBFJULLGHE2NVOHAPDOYEUW647LDK4BIX";
/** Reads a payment proof for any contract, trusting whom the caller names; the app itself does not use it (contracts/verifier). */
export const VERIFIER_ID = "CAAXU7G2HU3S5JEVHJOGMPUJUHVVQE7VXZXKKQVASMUIUMFYP44ZV4RA";
/** Example of a contract that uses the verifier: a membership paid with PayPal (contracts/pass). */
export const PASS_ID = "CA5VWFPIZD6R4RGO5XNV7BNMLBVGUUWHDETO4DPBB657WXOMITO2PFFS";
/** contracts/dutch: an offer's premium falls over time; anyone may call `tick`. */
export const DUTCH_ID = "CDTINLQPVWIZFDOCJKXYRAC4IIV4YKDKIMZCGRKPLZQP43EBOZ4SCK5H";
/** contracts/swap-hook: part of an order's USDC becomes XLM on Soroswap at settlement. */
export const SWAP_HOOK = "CD6N32TAOMDXK5YUVMHQAFX4NDTYBBUUTPSUVUNR7DCBBUNFWGALJHSJ";
export const EXPERT = "https://stellar.expert/explorer/testnet";

/** A seller who caps orders here and asks for no deposit is marked as good for a first order (Bisq Easy caps new trades too). */
export const STARTER_MAX = 20;

export const USDC_UNIT = 10_000_000n;
export const PRICE_SCALE = 10_000_000;

/** Payment rails the contract knows. `demo` is the public test rail signed by Titian's demo attestor. */
export const RAILS: Record<string, { label: string; decimals: number; hint: string }> = {
  demo: { label: "Titian Demo Bank", decimals: 2, hint: "Simulated bank transfer, signed by a test attestor (testnet only)" },
  paypal: { label: "PayPal (sandbox)", decimals: 2, hint: "A real PayPal sandbox payment, proven by Reclaim's public attestor" },
  wise: { label: "Wise", decimals: 2, hint: "Proven with Reclaim zkTLS from your Wise session" },
  revolut: { label: "Revolut", decimals: 2, hint: "Proven with Reclaim zkTLS from your Revolut session" },
};


// SEP amounts: exact to the stroop, no grouping separators, trailing zeros dropped
export const fmtUsdc = (v: bigint | number) => (Number(v) / 1e7).toFixed(7).replace(/\.?0+$/, "");
export const fmtFiat = (minor: bigint | number, decimals = 2) => (Number(minor) / 10 ** decimals).toFixed(decimals);

// Passkey smart wallets (Smart Account Kit, OpenZeppelin stellar-accounts v0.8.0, testnet)
export const SMART_ACCOUNT_WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
export const WEBAUTHN_VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
