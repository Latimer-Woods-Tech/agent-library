#!/usr/bin/env python3
"""Replay protocol/vectors/*.json through the Python verifier (ticketcheck.py) and compare.

Each vector is {name, description, fn, input, options, now, expected}, written by the
JavaScript reference (protocol/vectors/gen-vectors.mjs). A vector passes when the Python
answer, printed as JSON, equals `expected` exactly: same code, same link index, same fields,
same reason text.

Run from anywhere:  python3 -I protocol/py/test_vectors.py [-v]
Exit code 0 when every vector that has a Python counterpart passes.

The notes suite (Exchange.offerOk, wordsOk, openWords, memberOk, talkOk, ...) is the sealed
notes layer that travels beside a chain, not the chain format. ticketcheck.py doesn't
implement it, so those vectors are listed as skipped, not counted as passes.
"""

from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ticketcheck as tc  # noqa: E402

VECTORS = os.path.join(HERE, "..", "vectors")
SUITES = ["slips", "custody", "door", "exchange", "notes"]


def run(vector):
    """The Python answer for one vector, or the sentinel NotImplemented."""
    now = tc.date_parse(vector["now"])
    inp = tc.loads_json(json.dumps(vector["input"]))
    opt = tc.loads_json(json.dumps(vector.get("options") or {}))
    fn = vector["fn"]
    if fn == "Slips.verify":
        return tc.slip_verify(inp["slip"], inp["meta"], now=now, expected_origin=opt.get("expectedOrigin", tc.UNDEF))
    if fn == "Custody.verify":
        return tc.custody_verify(inp["chain"], donor_key=opt.get("donorKey", tc.UNDEF), now=now)
    if fn == "Custody.doorCheck":
        return tc.door_check(
            inp["chain"],
            opt.get("donorKey", tc.UNDEF),
            opt.get("challenge", tc.UNDEF),
            collected=list(opt.get("collected") or []),
            withdrawn=list(opt.get("withdrawn") or []),
            vouched=opt.get("vouched", tc.UNDEF),
            now=now,
        )
    if fn == "Custody.doubleOffer":
        return tc.double_offer(inp["a"], inp["b"], now=now)
    if fn == "Custody.lotKey":
        return tc.lot_key(inp["ticket"])
    if fn == "Credit.split":
        return tc.credit_split(inp["chain"], tc.custody_verify(inp["chain"], now=now))
    if fn == "Custody.temperatureOk":
        return tc.temperature_ok(inp["tags"], inp["readings"])
    if fn == "Exchange.verify":
        return tc.exchange_verify(inp["chain"], now=now)
    if fn == "Exchange.lapsedAt":
        return tc.lapsed_at(inp["chain"], now=now)
    if fn == "Exchange.timebank":
        return tc.timebank([tc.exchange_verify(chain, now=now) for chain in inp["chains"]])
    if fn == "Exchange.careLog":
        return tc.care_log(inp["record"], inp["chains"], now=now)
    return NotImplemented


def as_json(value):
    """The answer as JavaScript would print it (undefined fields dropped), parsed back."""
    return json.loads(tc.stringify(value if value is not tc.UNDEF else None))


def main(argv) -> int:
    verbose = "-v" in argv
    totals = {"pass": 0, "fail": 0, "skip": 0}
    for suite in SUITES:
        path = os.path.join(VECTORS, f"{suite}.json")
        if not os.path.exists(path):
            print(f"{suite}: no file")
            continue
        with open(path, encoding="utf-8") as handle:
            vectors = json.load(handle)["vectors"]
        counts = {"pass": 0, "fail": 0, "skip": 0}
        for vector in vectors:
            label = f"{suite}/{vector['name']} ({vector['fn']})"
            try:
                got = run(vector)
            except Exception as error:  # a crash is a failure, shown with the vector
                got = {"python_raised": f"{type(error).__name__}: {error}"}
            if got is NotImplemented:
                counts["skip"] += 1
                if verbose:
                    print(f"SKIP {label}: not implemented in ticketcheck.py")
                continue
            got = as_json(got) if "python_raised" not in (got if isinstance(got, dict) else {}) else got
            if got == vector["expected"]:
                counts["pass"] += 1
                if verbose:
                    print(f"PASS {label}")
            else:
                counts["fail"] += 1
                print(f"FAIL {label}")
                print(f"     expected {json.dumps(vector['expected'], ensure_ascii=False)}")
                print(f"     python   {json.dumps(got, ensure_ascii=False)}")
        print(f"{suite}: {counts['pass']} pass, {counts['fail']} fail, {counts['skip']} skipped (of {len(vectors)})")
        for k in totals:
            totals[k] += counts[k]
    print(f"total: {totals['pass']} pass, {totals['fail']} fail, {totals['skip']} skipped")
    return 0 if totals["fail"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
