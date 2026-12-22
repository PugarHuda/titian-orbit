#!/usr/bin/env bash
# Deploys the ramp to Stellar testnet and gets it ready for the app: the code, two oracle guards, the rails, offers and juror
# pool (web/scripts/seed.mjs). WASM is the release workflow's build, so stellar.expert can verify it:
#   gh release download v1.7.0 && WASM=$PWD/titian-ramp_v1.7.0.wasm scripts/deploy-testnet.sh
# CID=<id> resumes. Needs the stellar CLI, the titian-admin identity and .secrets.env.
set -euo pipefail
cd "$(dirname "$0")/.."
N="--network testnet"
REFLECTOR_CEX=CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63
REDSTONE=CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3
HOOK=CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q
CID=$(cd web && node scripts/deploy.ts "$WASM" ${CID:-} | tee /dev/stderr | tail -1)
call() { stellar contract invoke --id "$1" $N --source titian-admin -- "${@:2}" >/dev/null; }
# a day-old source still counts (RedStone writes about every 12 h); one USDC feed is enough to trade
call "$CID" set_guard --key USDC --guard "{\"sources\":[{\"RedStone\":[\"$REDSTONE\",\"USDC\"]},{\"Reflector\":[\"$REFLECTOR_CEX\",\"USDC\"]}],\"quorum\":1,\"max_age\":86400,\"max_div_bps\":100}"
call "$CID" set_guard --key EUR --guard "{\"sources\":[{\"Reflector\":[\"$REFLECTOR_CEX\",\"EURC\"]}],\"quorum\":2,\"max_age\":86400,\"max_div_bps\":200}"
(cd web && node scripts/seed.mjs "$CID")
echo "when the app points at it: stellar contract invoke --id $HOOK $N --source titian-admin -- set_escrow --escrow $CID"
echo "NEXT_PUBLIC_CONTRACT_ID=$CID"
