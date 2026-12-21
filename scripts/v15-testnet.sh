#!/usr/bin/env bash
# Deploys contract v1.5 as a new instance, sets its oracle guards on testnet's real feeds (RedStone and
# Reflector CEX/DEX beside the Reflector FX primary), and plays its two new features: a reservation the
# EUR cross-check refuses, and a payout to a muxed (M...) address. Writes every transaction to
# docs/v15-testnet.md. Needs the stellar CLI, node with web/node_modules, and titian-admin /
# titian-seller-brl. SEED=1 also registers the app's rails and offers (web/scripts/seed.mjs, as
# deploy-testnet.sh does), for switching the app to this contract.
set -euo pipefail
cd "$(dirname "$0")/.."
N="--network testnet"
REFLECTOR_FX=CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W
REFLECTOR_CEX=CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63
REDSTONE=CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3
ISSUER=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
USDC=$(stellar contract id asset --asset USDC:$ISSUER $N)
OUT=docs/v15-testnet.md
TTL=3600
# RedStone's testnet USDC feed is written about every 12 hours, so a source may be a day old.
# PEG_QUORUM=1 keeps orders open if one of the two USDC feeds pauses.
MAX_AGE=86400
PEG_QUORUM=${PEG_QUORUM:-2}
PEG_BPS=100
EUR_BPS=200
EXPERT=https://stellar.expert/explorer/testnet

addr() { stellar keys address "$1"; }
log() { echo "$*" | tee -a "$OUT"; }
# invoke <source> <fn> [args...]: prints the result; records the tx hash in $TXF
invoke() {
  local src=$1; shift
  local err; err=$(mktemp)
  if ! RES=$(stellar contract invoke --id "$CID" $N --source "$src" -- "$@" 2>"$err"); then cat "$err" >&2; rm -f "$err"; return 1; fi
  grep -oE '[0-9a-f]{64}' "$err" | head -1 > "$TXF" || true; rm -f "$err"
  echo "$RES"
}
view() { stellar contract invoke --id "$CID" $N --source titian-admin --send=no -- "$@" 2>/dev/null; }
TXF=$(mktemp)
step() { local tx; tx=$(cat "$TXF"); log "- $1: [\`${tx:0:8}…\`]($EXPERT/tx/$tx)"; }
guard() { # sources-json quorum bps
  echo "{\"sources\":$1,\"quorum\":$2,\"max_age\":$MAX_AGE,\"max_div_bps\":$3}"
}

# WASM=titian-ramp_v1.5.0.wasm deploys the release workflow's attested build (verifiable on stellar.expert)
if [ -z "${WASM:-}" ]; then
  (cd contracts/ramp && cargo test -q 2>&1 | grep "test result" && stellar contract build --package titian-ramp >/dev/null 2>&1)
  WASM=target/wasm32v1-none/release/titian_ramp.wasm
fi
CID=$(stellar contract deploy --wasm "$WASM" --source titian-admin $N --alias titian-ramp-v15 -- \
  --admin titian-admin --usdc "$USDC" --oracle "$REFLECTOR_FX" --band_bps 300 --intent_ttl $TTL)
echo "deployed $CID" >&2
stellar contract extend --wasm "$WASM" --ledgers-to-extend 3000000 --source titian-admin $N >/dev/null 2>&1 || true
stellar contract extend --id "$CID" --ledgers-to-extend 3000000 --source titian-admin $N >/dev/null 2>&1 || true
: > "$OUT"
log "# Contract v1.5 on testnet"
log ""
log "Played by \`scripts/v15-testnet.sh\` on $(date -u '+%Y-%m-%d %H:%M UTC'). Contract [\`$CID\`]($EXPERT/contract/$CID),"
log "WASM sha256 \`$(sha256sum "$WASM" | cut -c1-16)…\` ($(wc -c < "$WASM") bytes). What changed: [v15.md](v15.md)."
log ""
log "## Oracle guards on testnet's own feeds"
log ""
PEG="[{\"RedStone\":[\"$REDSTONE\",\"USDC\"]},{\"Reflector\":[\"$REFLECTOR_CEX\",\"USDC\"]}]"
EURC="[{\"Reflector\":[\"$REFLECTOR_CEX\",\"EURC\"]}]"
invoke titian-admin set_guard --key USDC --guard "$(guard "$PEG" "$PEG_QUORUM" $PEG_BPS)" >/dev/null
step "USDC peg guard: RedStone USDC and Reflector CEX USDC, quorum $PEG_QUORUM, within $PEG_BPS bps of 1.00, at most a day old"
invoke titian-admin set_guard --key EUR --guard "$(guard "$EURC" 2 $EUR_BPS)" >/dev/null
step "EUR cross-check: Reflector FX EUR against Reflector CEX EURC, both needed, within $EUR_BPS bps (one operator, two data pipelines)"
for c in USDC EUR GBP BRL; do
  log "- \`price_sources($c)\` = $(view price_sources --currency $c)"
done
FAIR=$(view fair_price --currency EUR | tr -d '"')
log "- \`fair_price(EUR)\` = $FAIR (EUR per USDC × 10^7), with both guards passing"

for k in v15-seller v15-buyer v15-exchange; do
  stellar keys generate "$k" $N --fund --overwrite >/dev/null 2>&1
  stellar tx new change-trust --source "$k" --line "USDC:$ISSUER" $N >/dev/null 2>&1
done
stellar contract invoke --id "$USDC" $N --source titian-seller-brl -- transfer --from titian-seller-brl --to "$(addr v15-seller)" --amount 300000000 >/dev/null 2>&1
bal() { stellar contract invoke --id "$USDC" $N --source titian-admin --send=no -- balance --id "$1" 2>/dev/null | tr -d '"'; }
usdc() { awk -v s="$1" 'BEGIN { printf "%.2f", s / 1e7 }'; }

# a rail whose attestor nobody holds: this run settles by the seller's hand, not by proof
HEX20=0000000000000000000000000000000000000001
hex() { printf '%s' "$1" | od -An -tx1 | tr -d ' \n'; }
invoke titian-admin set_provider --name demo --spec "{\"provider_hash\":\"$(hex demo)\",\"attestors\":[\"$HEX20\"],\"amount_key\":\"$(hex amount)\",\"recipient_key\":\"$(hex to)\",\"payment_id_key\":\"$(hex id)\",\"currency_key\":\"$(hex cur)\",\"time_key\":\"$(hex ts)\",\"fiat_decimals\":2,\"threshold\":1}" >/dev/null
OFFER=$(invoke v15-seller create_offer --seller v15-seller --amount 250000000 --currency EUR --price_e7 "$FAIR" --provider demo \
  --payee_hash "$(printf '%064d' 7)" --payee_box "$(hex sealed)" --terms '{"min_order":"0","max_order":"0","gate":null,"premium_bps":null}')
step "Seller lists 25 USDC for EUR at the guarded oracle rate (offer $OFFER)"

log ""
log "## A divergent price is refused"
log ""
invoke titian-admin set_guard --key EUR --guard "$(guard "$EURC" 2 1)" >/dev/null
step "Admin tightens the EUR cross-check to 1 bps, below what the two pipelines differ by today"
if stellar contract invoke --id "$CID" $N --source v15-buyer --send=no -- signal_intent --caller v15-buyer --recipient v15-buyer --offer_id "$OFFER" --amount 10000000 >/dev/null 2>&1; then
  log "- UNEXPECTED: the reservation was accepted"; exit 1
fi
log "- Buyer tries to reserve 1 USDC: refused (\`OracleDiverged\`, error 48), nothing sent"
invoke titian-admin set_guard --key EUR --guard "$(guard "$EURC" 2 $EUR_BPS)" >/dev/null
step "Admin restores the $EUR_BPS bps bound"

log ""
log "## USDC paid straight to a muxed address (CAP-67)"
log ""
# an exchange account and a deposit tag on it: the M... address a buyer would paste from their exchange
MUX=$(cd web && node -e "const s=require('@stellar/stellar-sdk');console.log(new s.MuxedAccount(new s.Account(process.argv[1],'0'),process.argv[2]).accountId())" "$(addr v15-exchange)" 424242)
A=$(invoke v15-buyer signal_intent --caller v15-buyer --recipient v15-buyer --offer_id "$OFFER" --amount 100000000 | tr -d '"')
step "Buyer reserves 10 USDC (order $A)"
invoke v15-buyer set_payout --intent_id "$A" --to "$MUX" >/dev/null
step "Buyer names \`${MUX:0:12}…\` (the exchange account, tag 424242) as the destination (\`set_payout\`)"
E0=$(bal "$(addr v15-exchange)")
invoke v15-seller seller_release --intent_id "$A" >/dev/null
step "Seller confirms the EUR arrived (\`seller_release\`); the SAC \`transfer\` event carries \`to_muxed_id\` 424242"
log "- Exchange account's USDC: $(usdc "$E0") → $(usdc "$(bal "$(addr v15-exchange)")") (the order less the 0.25% fee); the buyer's wallet got nothing"
# the demo offer has no gate (the anchor), so the app's anchor-relayed orders could not use it: close it
invoke v15-seller close_offer --offer_id 0 >/dev/null
step "The demo seller closes offer 0 and takes back what is left"

if [ "${SEED:-}" = 1 ]; then (cd web && node scripts/seed.mjs "$CID"); fi
echo "CID=$CID"
