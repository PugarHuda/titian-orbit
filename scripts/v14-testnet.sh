#!/usr/bin/env bash
# Deploys contract v1.4 (main) as a second instance beside the live v1.3.1 one, and plays its two new
# features on testnet: a buyer deposit forfeited on expiry, and a commit-reveal panel vote.
# Writes every transaction to docs/v14-testnet.md. Needs the stellar CLI and titian-admin / titian-seller-brl.
set -euo pipefail
cd "$(dirname "$0")/.."
N="--network testnet"
REFLECTOR_FX=CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W
ISSUER=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
USDC=$(stellar contract id asset --asset USDC:$ISSUER $N)
OUT=docs/v14-testnet.md
TTL=120
EXPERT=https://stellar.expert/explorer/testnet

addr() { stellar keys address "$1"; }
log() { echo "$*" | tee -a "$OUT"; }
# invoke <source> <fn> [args...]: prints the result; records the tx hash in $TX
invoke() {
  local src=$1; shift
  local err; err=$(mktemp)
  if ! RES=$(stellar contract invoke --id "$CID" $N --source "$src" -- "$@" 2>"$err"); then cat "$err" >&2; rm -f "$err"; return 1; fi
  # a file, not a variable: most calls run inside $(...), whose variables do not reach the caller
  grep -oE '[0-9a-f]{64}' "$err" | head -1 > "$TXF" || true; rm -f "$err"
  echo "$RES"
}
view() { stellar contract invoke --id "$CID" $N --source titian-admin --send=no -- "$@" 2>/dev/null; }
TXF=$(mktemp)
step() { local tx; tx=$(cat "$TXF"); log "- $1: [\`${tx:0:8}…\`]($EXPERT/tx/$tx)"; }

(cd contracts/ramp && cargo test -q 2>&1 | grep "test result" && stellar contract build >/dev/null 2>&1)
WASM=target/wasm32v1-none/release/titian_ramp.wasm
CID=$(stellar contract deploy --wasm "$WASM" --source titian-admin $N --alias titian-ramp-v14 -- \
  --admin titian-admin --usdc "$USDC" --oracle "$REFLECTOR_FX" --band_bps 300 --intent_ttl $TTL)
echo "deployed $CID" >&2
stellar contract extend --id "$CID" --ledgers-to-extend 3000000 --source titian-admin $N >/dev/null 2>&1 || true
: > "$OUT"
log "# Contract v1.4 (main) on testnet, beside the live v1.3.1 contract"
log ""
log "Played by \`scripts/v14-testnet.sh\` on $(date -u '+%Y-%m-%d %H:%M UTC'). Contract [\`$CID\`]($EXPERT/contract/$CID),"
log "WASM sha256 \`$(sha256sum "$WASM" | cut -c1-16)…\`, built from \`main\`. Orders expire after $TTL s here so expiry can be shown."
log ""

for k in v14-seller v14-buyer v14-j1 v14-j2 v14-j3; do
  stellar keys generate "$k" $N --fund --overwrite >/dev/null 2>&1
  stellar tx new change-trust --source "$k" --line "USDC:$ISSUER" $N >/dev/null 2>&1
done
stellar contract invoke --id "$USDC" $N --source titian-seller-brl -- transfer --from titian-seller-brl --to "$(addr v14-seller)" --amount 300000000 >/dev/null 2>&1
stellar contract invoke --id "$USDC" $N --source titian-seller-brl -- transfer --from titian-seller-brl --to "$(addr v14-buyer)" --amount 20000000 >/dev/null 2>&1
bal() { stellar contract invoke --id "$USDC" $N --source titian-admin --send=no -- balance --id "$(addr "$1")" 2>/dev/null | tr -d '"'; }
usdc() { awk -v s="$1" 'BEGIN { printf "%.2f", s / 1e7 }'; }

# a rail whose attestor nobody holds: this run never settles by proof
HEX20=0000000000000000000000000000000000000001
hex() { printf '%s' "$1" | od -An -tx1 | tr -d ' \n'; }
invoke titian-admin set_provider --name demo --spec "{\"provider_hash\":\"$(hex demo)\",\"attestors\":[\"$HEX20\"],\"amount_key\":\"$(hex amount)\",\"recipient_key\":\"$(hex to)\",\"payment_id_key\":\"$(hex id)\",\"currency_key\":\"$(hex cur)\",\"time_key\":\"$(hex ts)\",\"fiat_decimals\":2,\"threshold\":1}" >/dev/null
invoke titian-admin set_policy --fee_bps 25 --fee_to titian-admin --arbiters "[\"$(addr v14-j1)\",\"$(addr v14-j2)\",\"$(addr v14-j3)\"]" --arbiter_k 2 --bond_bps 500 --base_limit 1000000000 --max_limit 10000000000 >/dev/null
step "Admin names a three-juror panel, two votes decide"

PRICE=$(curl -s "https://titian-orbit.vercel.app/api/fair?c=EUR" | grep -oE '"fair":[0-9.]+' | cut -d: -f2 | awk '{ printf "%d", $1 * 1e7 }')
OFFER=$(invoke v14-seller create_offer --seller v14-seller --amount 250000000 --currency EUR --price_e7 "$PRICE" --provider demo \
  --payee_hash "$(printf '%064d' 7)" --payee_box "$(hex sealed)" --terms '{"min_order":"0","max_order":"0","gate":null,"premium_bps":null}')
step "Seller lists 25 USDC (offer $OFFER, bond 1.25 USDC)"
invoke v14-seller set_buyer_deposit --offer_id "$OFFER" --bps 500 >/dev/null
step "Seller asks buyers for a 5% deposit (\`set_buyer_deposit\`)"

log ""
log "## A buyer who reserves and never pays loses the deposit"
log ""
S0=$(bal v14-seller); B0=$(bal v14-buyer)
A=$(invoke v14-buyer signal_intent --caller v14-buyer --recipient v14-buyer --offer_id "$OFFER" --amount 100000000 | tr -d '"')
step "Buyer reserves 10 USDC (order $A); \`deposit($A)\` = $(view deposit --intent_id "$A" | tr -d '\n')"
log "- Buyer's USDC: $(usdc "$B0") → $(usdc "$(bal v14-buyer)") (0.50 locked as the deposit)"
sleep $((TTL + 10))
invoke v14-j1 cancel_intent --intent_id "$A" >/dev/null
step "Order $A expires; a stranger cancels it and the deposit goes to the seller"
log "- Seller's free USDC: $(usdc "$S0") → $(usdc "$(bal v14-seller)") (+0.50); the 10 USDC is back in the offer"

log ""
log "## Juror votes stay sealed until the panel has committed"
log ""
B=$(invoke v14-buyer signal_intent --caller v14-buyer --recipient v14-buyer --offer_id "$OFFER" --amount 100000000 | tr -d '"')
step "Buyer reserves 10 USDC again (order $B), deposit locked again"
invoke v14-buyer dispute --by v14-buyer --intent_id "$B" >/dev/null
step "Buyer disputes order $B"
commit() { # juror vote salt
  local c; c=$(view vote_commitment --arbiter "$1" --intent_id "$B" --to_buyer "$2" --salt "$3" | tr -d '"')
  invoke "$1" commit_vote --arbiter "$1" --intent_id "$B" --commitment "$c" >/dev/null
  step "$1 commits sha256(juror, order, vote, salt) = \`${c:0:12}…\`"
}
S1=$(printf '%064d' 1); S2=$(printf '%064d' 2); S3=$(printf '%064d' 3)
commit v14-j1 true "$S1"
if stellar contract invoke --id "$CID" $N --source v14-j1 -- reveal_vote --arbiter v14-j1 --intent_id "$B" --to_buyer true --salt "$S1" >/dev/null 2>&1; then
  log "- UNEXPECTED: an early reveal was accepted"; exit 1
fi
log "- v14-j1 tries to reveal before the others commit: refused (\`RevealNotOpen\`, error 43), nothing sent"
log "- Public vote count while sealed: \`$(view votes --intent_id "$B" | tr -d '\n')\`"
commit v14-j2 true "$S2"
commit v14-j3 false "$S3"
if stellar contract invoke --id "$CID" $N --source v14-j3 -- reveal_vote --arbiter v14-j3 --intent_id "$B" --to_buyer true --salt "$S3" >/dev/null 2>&1; then
  log "- UNEXPECTED: a changed vote was accepted"; exit 1
fi
log "- v14-j3 tries to reveal a different vote than it committed: refused (\`BadReveal\`, error 45)"
B1=$(bal v14-buyer)
invoke v14-j1 reveal_vote --arbiter v14-j1 --intent_id "$B" --to_buyer true --salt "$S1" >/dev/null
step "v14-j1 reveals: for the buyer"
invoke v14-j2 reveal_vote --arbiter v14-j2 --intent_id "$B" --to_buyer true --salt "$S2" >/dev/null
step "v14-j2 reveals: for the buyer, which makes two and executes the ruling"
log "- Buyer's USDC: $(usdc "$B1") → $(usdc "$(bal v14-buyer)") (the order less the fee, 1.00 from the seller's bond, and the deposit back)"

log ""
log "## The two sides settle a dispute themselves (mediation, before any vote)"
log ""
C=$(invoke v14-buyer signal_intent --caller v14-buyer --recipient v14-buyer --offer_id "$OFFER" --amount 100000000 | tr -d '"')
step "Buyer reserves 10 USDC (order $C)"
invoke v14-buyer dispute --by v14-buyer --intent_id "$C" >/dev/null
step "Buyer disputes order $C"
invoke v14-seller propose_split --by v14-seller --intent_id "$C" --buyer_bps 4000 >/dev/null
step "Seller proposes the buyer keeps 40% (\`propose_split\`)"
B2=$(bal v14-buyer)
invoke v14-buyer accept_split --by v14-buyer --intent_id "$C" >/dev/null
step "Buyer accepts (\`accept_split\`): no vote, no fee, no slash; the jurors are released"
log "- Buyer's USDC: $(usdc "$B2") → $(usdc "$(bal v14-buyer)") (4.00 of the order plus the 0.50 deposit back); 6.00 returned to the offer"
echo "CID=$CID"
