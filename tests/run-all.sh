#!/usr/bin/env bash
# Runs the integration tests of every site (real runtime, scripted model, no LLM calls), after
# checking that the shelves share their lending code byte for byte: only catalog.js,
# index.html, styles.css and the network differ between shelves. The rescue kitchen runs the
# same library.js; its page and actions speak of lots and tickets, so only library.js is checked.
# The bakery shares the kitchen's files and the fridge the shelter's.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in library.js script.js site-actions.js site.js bridge/bridge-actions.js bridge/borrow-window.js tests/agentified.test.mjs; do
  cmp "sites/mimir/$f" "sites/reference/$f" || { echo "sites/mimir/$f and sites/reference/$f differ"; exit 1; }
done
cmp sites/mimir/library.js sites/kitchen/library.js || { echo "sites/mimir/library.js and sites/kitchen/library.js differ"; exit 1; }
# The bakery is a second donor: only its catalog, page, styles and network differ from the kitchen.
for f in library.js stock.js requests.js script.js site-actions.js site.js bridge/bridge-actions.js bridge/borrow-window.js tests/agentified.test.mjs tests/invariants.test.mjs tests/stock.test.mjs tests/matching.test.mjs; do
  cmp "sites/kitchen/$f" "sites/bakery/$f" || { echo "sites/kitchen/$f and sites/bakery/$f differ"; exit 1; }
done
# The fridge is a second receiver: only its intake-config.js, page, styles and network differ.
for f in intake.js script.js site-actions.js site.js slips.js tests/agentified.test.mjs tests/arrival.test.mjs; do
  cmp "sites/shelter/$f" "sites/pantry/$f" || { echo "sites/shelter/$f and sites/pantry/$f differ"; exit 1; }
done
# Every food-rescue site carries the same chain-of-custody code and its tests.
for s in bakery shelter pantry; do
  for f in custody.js tests/custody.test.mjs; do
    cmp "sites/kitchen/$f" "sites/$s/$f" || { echo "sites/kitchen/$f and sites/$s/$f differ"; exit 1; }
  done
done
cmp sites/kitchen/custody.js sites/driver/custody.js || { echo "sites/kitchen/custody.js and sites/driver/custody.js differ"; exit 1; }
# Every food-rescue site carries the same link to the relay and the same room bar.
for s in bakery shelter pantry driver; do
  for f in relay-link.js room-bar.js; do
    cmp "sites/kitchen/$f" "sites/$s/$f" || { echo "sites/kitchen/$f and sites/$s/$f differ"; exit 1; }
  done
done
for s in mimir reference; do
  cmp sites/kitchen/library.js "sites/$s/library.js" || { echo "sites/kitchen/library.js and sites/$s/library.js differ"; exit 1; }
done
# Every site that signs or checks Ed25519 carries the same fallback for browsers without it.
for s in kitchen bakery shelter pantry desk; do
  for f in ed25519.js noble-ed25519.js noble-ed25519.LICENSE; do
    cmp "sites/driver/$f" "sites/$s/$f" || { echo "sites/driver/$f and sites/$s/$f differ"; exit 1; }
  done
done
# The neighbours' board carries the food-rescue sites' custody, relay link and Ed25519 code, and
# the exchange protocol with only its import path changed.
for f in custody.js relay-link.js ed25519.js noble-ed25519.js noble-ed25519.LICENSE; do
  cmp "sites/kitchen/$f" "sites/neighbors/$f" || { echo "sites/kitchen/$f and sites/neighbors/$f differ"; exit 1; }
done
sed 's#"../sites/kitchen/custody.js"#"./custody.js"#' protocol/exchange.js | cmp - sites/neighbors/exchange.js || { echo "sites/neighbors/exchange.js isn't protocol/exchange.js"; exit 1; }
cmp sites/desk/slips.js sites/shelter/slips.js || { echo "sites/desk/slips.js and sites/shelter/slips.js differ"; exit 1; }
# The city runs the same protocol in one page: the same custody, slips and Ed25519 code, the
# exchange protocol as the board carries it, and the relay with only its import paths changed.
for f in custody.js ed25519.js noble-ed25519.js noble-ed25519.LICENSE; do
  cmp "sites/kitchen/$f" "sites/city/$f" || { echo "sites/kitchen/$f and sites/city/$f differ"; exit 1; }
done
cmp sites/shelter/slips.js sites/city/slips.js || { echo "sites/shelter/slips.js and sites/city/slips.js differ"; exit 1; }
cmp sites/neighbors/exchange.js sites/city/exchange.js || { echo "sites/neighbors/exchange.js and sites/city/exchange.js differ"; exit 1; }
sed -e 's#"../sites/kitchen/custody.js"#"./custody.js"#' -e 's#"../sites/shelter/slips.js"#"./slips.js"#' -e 's#"../protocol/exchange.js"#"./exchange.js"#' relay/relay.js | cmp - sites/city/relay.js || { echo "sites/city/relay.js isn't relay/relay.js"; exit 1; }
echo "== shared shelf files identical"
for s in desk mimir reference kitchen bakery shelter pantry driver neighbors city; do
  echo "== $s"
  node --test "sites/$s/tests/*.test.mjs"
done
echo "== relay"
node --test "relay/tests/*.test.mjs"
echo "== protocol"
node --test "protocol/tests/*.test.mjs"
