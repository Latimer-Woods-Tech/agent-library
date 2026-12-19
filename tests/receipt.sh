#!/usr/bin/env bash
# A test receipt for one exact commit: runs every site's tests, builds the local sites and runs
# the neighbours' board in Chromium, then writes receipt-<commit>.json to the given folder. A
# reader checks the receipt's commit against the one they read; a new commit needs a new
# receipt. It refuses a tree with changes nobody committed, since then no commit was tested.
#   bash tests/receipt.sh <out dir> --skill <skill dir> --chrome <chromium path> [--runs N]
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?usage: tests/receipt.sh <out dir> --skill <skill dir> --chrome <chromium path> [--runs N]}"
shift
skill="" chrome="" runs=2
while [ $# -gt 0 ]; do
  case "$1" in
    --skill) skill="$2"; shift 2 ;;
    --chrome) chrome="$2"; shift 2 ;;
    --runs) runs="$2"; shift 2 ;;
    *) echo "unknown option $1"; exit 2 ;;
  esac
done
[ -n "$skill" ] && [ -n "$chrome" ] || { echo "--skill and --chrome are both needed"; exit 2; }
if [ -n "$(git status --porcelain)" ]; then
  echo "refused: the tree has changes nobody committed, so no commit would be tested"
  exit 1
fi
head="$(git rev-parse HEAD)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
count() { grep -E "^# $1 " "$2" | awk '{s += $3} END {print s + 0}'; }

bash tests/run-all.sh > "$work/run-all.txt" 2>&1 && all_exit=0 || all_exit=$?
build="$work/build"
node scripts/build-deployment.mjs "$build" --skill "$skill" --home 127.0.0.1:9100 --desk 127.0.0.1:9101 --mimir 127.0.0.1:9102 \
  --reference 127.0.0.1:9103 --kitchen 127.0.0.1:9104 --bakery 127.0.0.1:9105 --shelter 127.0.0.1:9106 --pantry 127.0.0.1:9107 \
  --driver 127.0.0.1:9108 --neighbors 127.0.0.1:9109 --relay 127.0.0.1:9110 --scheme http > "$work/build.txt" 2>&1 && build_exit=0 || build_exit=$?
e2e="[]"
for i in $(seq 1 "$runs"); do
  if [ "$build_exit" -eq 0 ]; then
    timeout 400 node tests/e2e/neighbors.e2e.mjs "$build" --skill "$skill" --chrome "$chrome" > "$work/e2e$i.txt" 2>&1 && e=0 || e=$?
  else
    e=1; : > "$work/e2e$i.txt"
  fi
  e2e="$(node -e 'const [list, exit, ok, notOk] = process.argv.slice(1); console.log(JSON.stringify([...JSON.parse(list), { exit: +exit, ok: +ok, not_ok: +notOk }]))' \
    "$e2e" "$e" "$(grep -cE '^ok ' "$work/e2e$i.txt" || true)" "$(grep -cE '^not ok ' "$work/e2e$i.txt" || true)")"
done
mkdir -p "$out"
node -e '
const [head, allExit, pass, fail, buildExit, e2e] = process.argv.slice(1);
const runs = JSON.parse(e2e);
const passed = +allExit === 0 && +fail === 0 && +buildExit === 0 && runs.length > 0 && runs.every((r) => r.exit === 0 && r.not_ok === 0);
console.log(JSON.stringify({ commit: head, at: new Date().toISOString(), node: process.version, passed: passed,
  run_all: { exit: +allExit, pass: +pass, fail: +fail }, build: { exit: +buildExit }, neighbors_e2e: runs }, null, 2));
' "$head" "$all_exit" "$(count pass "$work/run-all.txt")" "$(count fail "$work/run-all.txt")" "$build_exit" "$e2e" > "$out/receipt-$head.json"
cat "$out/receipt-$head.json"
grep -q '"passed": true' "$out/receipt-$head.json"
