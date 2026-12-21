import { anchorKeypair } from "@/lib/anchor";
import { CONTRACT_ID, PASSPHRASE, USDC_ISSUER } from "@/lib/config";
import { WEB_AUTH_CONTRACT } from "@/lib/sep45";
import { originOf } from "@/lib/http";

export async function GET(req: Request) {
  const o = originOf(req);
  const toml = `VERSION = "2.0.0"
NETWORK_PASSPHRASE = "${PASSPHRASE}"
SIGNING_KEY = "${anchorKeypair().publicKey()}"
WEB_AUTH_ENDPOINT = "${o}/auth"
WEB_AUTH_FOR_CONTRACTS_ENDPOINT = "${o}/auth/sep45"
WEB_AUTH_CONTRACT_ID = "${WEB_AUTH_CONTRACT}"
TRANSFER_SERVER = "${o}/sep6"
TRANSFER_SERVER_SEP0024 = "${o}/sep24"
ANCHOR_QUOTE_SERVER = "${o}/sep38"
KYC_SERVER = "${o}/kyc"
DIRECT_PAYMENT_SERVER = "${o}/sep31"

[DOCUMENTATION]
ORG_NAME = "Titian"
ORG_URL = "${o}"
ORG_DESCRIPTION = "Peer-to-peer USDC anchor. Deposits are filled by independent sellers and settled by a Soroban escrow (${CONTRACT_ID}) against zkTLS payment proofs."

[[CURRENCIES]]
code = "USDC"
issuer = "${USDC_ISSUER}"
status = "test"
is_asset_anchored = false
anchor_asset_type = "fiat"
desc = "Circle testnet USDC, bought peer-to-peer with local bank transfers"
`;
  return new Response(toml, { headers: { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" } });
}
