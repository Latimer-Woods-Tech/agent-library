#!/usr/bin/env bash
# Every check this repo has, in one run, with a one-line summary per check (to stdout and
# <summary>). Each check's full output goes next to the summary as <summary>.<check>.
#   tests/check-all.sh <summary> --skill <agentify-website skill dir> --chrome <chrome binary>
#        [--build <new folder>] [--mutate]
# The browser checks run twice where signing matters: once as the e2e's Chrome signs today (its
# Ed25519 fallback) and once with the browser's own Ed25519 (--native-ed25519), so both engines
# the sites ship are walked end to end. --mutate adds the mutation run (slow: every mutation
# reruns its tests). Exits 1 if any check failed.
set -uo pipefail
cd "$(dirname "$0")/.."
OUT=$1; shift
SKILL= CHROME= BUILD= MUTATE=
while [ $# -gt 0 ]; do
  case $1 in
    --skill) SKILL=$2; shift 2 ;;
    --chrome) CHROME=$2; shift 2 ;;
    --build) BUILD=$2; shift 2 ;;
    --mutate) MUTATE=1; shift ;;
    *) echo "unknown option $1"; exit 2 ;;
  esac
done
[ -n "$SKILL" ] && [ -n "$CHROME" ] || { echo "usage: tests/check-all.sh <summary> --skill <dir> --chrome <binary> [--build <dir>] [--mutate]"; exit 2; }
BUILD=${BUILD:-$(mktemp -d)/build}
: > "$OUT"
FAILED=0
# run <name> <command...>: runs it, logs to $OUT.<name>, and writes one summary line.
run() {
  local name=$1; shift
  "$@" > "$OUT.$name" 2>&1
  local code=$?
  local tally
  tally=$(grep -E '^# (pass|fail) ' "$OUT.$name" | tr '\n' ' ')
  [ $code -eq 0 ] || FAILED=1
  echo "$name exit $code $tally$(grep -E 'histories failed|mutations? (not )?caught' "$OUT.$name" | tail -1)" | tee -a "$OUT"
}
run copies node scripts/vendor.mjs --check
run units bash tests/run-all.sh
run vectors-js node --test protocol/tests/vectors.test.mjs
run vectors-py python3 -I protocol/py/test_vectors.py
run engines python3 -I protocol/py/diff_test.py
run relay node --test relay/tests/relay.test.mjs
rm -rf "$BUILD"
run build node scripts/build-deployment.mjs "$BUILD" --skill "$SKILL" --home 127.0.0.1:9100 --desk 127.0.0.1:9101 --mimir 127.0.0.1:9102 --reference 127.0.0.1:9103 --kitchen 127.0.0.1:9104 --bakery 127.0.0.1:9105 --shelter 127.0.0.1:9106 --pantry 127.0.0.1:9107 --driver 127.0.0.1:9108 --neighbors 127.0.0.1:9109 --city 127.0.0.1:9111 --relay 127.0.0.1:9110 --scheme http
for e in city rescue neighbors room; do
  run "e2e-$e" node "tests/e2e/$e.e2e.mjs" "$BUILD" --skill "$SKILL" --chrome "$CHROME"
done
for e in rescue room; do
  run "e2e-$e-native" node "tests/e2e/$e.e2e.mjs" "$BUILD" --skill "$SKILL" --chrome "$CHROME" --native-ed25519
done
run fuzz node sites/city/tests/fuzz.mjs --seed 9 --runs 6 --repeat
if [ -n "$MUTATE" ]; then run mutations node scripts/mutate.mjs; fi
echo "all $([ $FAILED -eq 0 ] && echo green || echo FAILED)" | tee -a "$OUT"
exit $FAILED
