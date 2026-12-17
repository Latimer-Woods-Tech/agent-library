#!/usr/bin/env bash
# Runs the integration tests of the desk and both shelves (real runtime, scripted model, no
# LLM calls), after checking that the shelves share their lending code byte for byte: only
# catalog.js, index.html, styles.css and the network differ between shelves.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in library.js script.js site-actions.js site.js bridge/bridge-actions.js bridge/borrow-window.js tests/agentified.test.mjs; do
  cmp "sites/mimir/$f" "sites/reference/$f" || { echo "sites/mimir/$f and sites/reference/$f differ"; exit 1; }
done
echo "== shared shelf files identical"
for s in desk mimir reference; do
  echo "== $s"
  node --test "sites/$s/tests/*.test.mjs"
done
