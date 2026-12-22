#!/usr/bin/env bash
# Deploys contract v1.6 (WASM=the release workflow's build), sets v1.5's oracle guards on it, seeds the
# app's rails and offers, and plays the new entry points (web/scripts/v16-testnet.ts,
# which writes docs/v16-testnet.md). Needs the stellar CLI, titian-admin and .secrets.env. CID=<id> resumes.
set -euo pipefail
cd "$(dirname "$0")/.."
N="--network testnet"
REFLECTOR_FX=CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W
REFLECTOR_CEX=CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63
REDSTONE=CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3
HOOK=CBBLIPVPHJPOKOHRLJ56QHD57IO2J56KR5MUDGLYA6EXQXFND336AT4Q
USDC=$(stellar contract id asset --asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 $N)
if [ -z "${CID:-}" ]; then
  CID=$(stellar contract deploy --wasm "$WASM" --source titian-admin $N --alias titian-ramp-v16 -- \
    --admin titian-admin --usdc "$USDC" --oracle "$REFLECTOR_FX" --band_bps 300 --intent_ttl 3600)
  echo "deployed $CID"
  stellar contract extend --wasm "$WASM" --ledgers-to-extend 3000000 --source titian-admin $N >/dev/null 2>&1 || true
  stellar contract extend --id "$CID" --ledgers-to-extend 3000000 --source titian-admin $N >/dev/null 2>&1 || true
fi
call() { stellar contract invoke --id "$1" $N --source titian-admin -- "${@:2}" >/dev/null; }
# a day-old source still counts (RedStone writes about every 12 h); one USDC feed is enough to trade
call "$CID" set_guard --key USDC --guard "{\"sources\":[{\"RedStone\":[\"$REDSTONE\",\"USDC\"]},{\"Reflector\":[\"$REFLECTOR_CEX\",\"USDC\"]}],\"quorum\":1,\"max_age\":86400,\"max_div_bps\":100}"
call "$CID" set_guard --key EUR --guard "{\"sources\":[{\"Reflector\":[\"$REFLECTOR_CEX\",\"EURC\"]}],\"quorum\":2,\"max_age\":86400,\"max_div_bps\":200}"
(cd web && node scripts/seed.mjs "$CID" && node scripts/v16-testnet.ts "$CID")
echo "when the app points at it: stellar contract invoke --id $HOOK $N --source titian-admin -- set_escrow --escrow $CID"
echo "CID=$CID"
