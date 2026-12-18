#!/usr/bin/env bash
# Runs the integration tests of every site (real runtime, scripted model, no LLM calls), after
# checking that the shelves share their lending code byte for byte: only catalog.js,
# index.html, styles.css and the network differ between shelves. The rescue kitchen runs the
# same library.js; its page and actions speak of lots and tickets, so only library.js is checked.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in library.js script.js site-actions.js site.js bridge/bridge-actions.js bridge/borrow-window.js tests/agentified.test.mjs; do
  cmp "sites/mimir/$f" "sites/reference/$f" || { echo "sites/mimir/$f and sites/reference/$f differ"; exit 1; }
done
cmp sites/mimir/library.js sites/kitchen/library.js || { echo "sites/mimir/library.js and sites/kitchen/library.js differ"; exit 1; }
cmp sites/desk/slips.js sites/shelter/slips.js || { echo "sites/desk/slips.js and sites/shelter/slips.js differ"; exit 1; }
echo "== shared shelf files identical"
for s in desk mimir reference kitchen shelter; do
  echo "== $s"
  node --test "sites/$s/tests/*.test.mjs"
done
