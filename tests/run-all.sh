#!/usr/bin/env bash
# Runs the integration tests of every site (real runtime, scripted model, no LLM calls), after
# checking that every site's copy of shared code is a true copy of its original (see
# scripts/vendor.mjs, which names each original and copies it out).
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/vendor.mjs --check
echo "== shared shelf files identical"
for s in desk mimir reference kitchen bakery shelter pantry driver neighbors city; do
  echo "== $s"
  node --test "sites/$s/tests/*.test.mjs"
done
echo "== every site's action schemas"
node --test tests/schema.test.mjs
echo "== every page's own words"
node --test tests/copy.test.mjs
echo "== every agent's own words, network builds and prompt budgets"
node --test tests/agent-words.test.mjs
echo "== what a visitor sees when the model service fails"
for s in kitchen bakery shelter pantry; do SITE=$s node --test tests/model-failure.test.mjs; done
echo "== relay"
node --test "relay/tests/*.test.mjs"
echo "== protocol"
node --test "protocol/tests/*.test.mjs"
