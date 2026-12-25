#!/usr/bin/env python3
"""Differential test: the JavaScript reference against ticketcheck.py on generated cases.

protocol/py/diff-gen.mjs builds chains with the REAL JavaScript code (seeded keys, a fixed
clock, random walks and mutations) and records the reference's verdict for each. This script
runs every case through the Python verifier and compares the printed JSON.

Run from the repo root:
  python3 -I protocol/py/diff_test.py            # runs `TZ=UTC node protocol/py/diff-gen.mjs`
  python3 -I protocol/py/diff_test.py cases.json # or reads cases written earlier
Options: -v lists every mismatch in full; DIFF_SEED=n (environment) changes the walks.

A reference that throws is recorded as {"throw": ...}. Where the Python verifier deliberately
answers instead of throwing (see the report), that case is counted as a known divergence,
not an agreement, and listed separately.
"""

from __future__ import annotations

import collections
import json
import math
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import ticketcheck as tc  # noqa: E402


def python_answer(case):
    kind = case["kind"]
    value = tc.loads_json(case["text"])
    now = case["now"]
    if kind == "canonical":
        return {"canonical": tc.canonical(value), "hash": tc.link_hash(value)}
    if kind == "date":
        t = tc.date_parse(value)
        return None if math.isnan(t) else t
    if kind == "ed25519":
        key, sig, msg = (bytes.fromhex(value[k]) for k in ("key", "sig", "msg"))
        ok = tc.ed25519_ok(key, sig, msg)
        return {"python": ok}
    if kind == "slip":
        return tc.slip_verify(tc.get(value, "slip"), tc.get(value, "meta"), now=now, expected_origin=tc.get(value, "expectedOrigin"))
    if kind == "custody":
        return tc.custody_verify(value, donor_key=case["options"].get("donorKey", tc.UNDEF), now=now)
    if kind == "credit":
        return tc.credit_split(value, tc.custody_verify(value, now=now))
    if kind == "exchange":
        return tc.exchange_verify(value, now=now)
    raise ValueError(kind)


def as_json(value):
    return json.loads(tc.stringify(value))


def compare(case, got):
    """(agree, note): note names a known divergence when they differ on purpose."""
    want = case["expected"]
    if case["kind"] == "ed25519":
        # Python (OpenSSL), WebCrypto (Node's OpenSSL) and the browser fallback (ed25519.js over
        # noble) must all agree: a link gets one verdict whichever engine checks it.
        return got["python"] == want["webcrypto"] == want["noble"], None
    got = as_json(got)
    if got == want:
        return True, None
    if isinstance(want, dict) and "throw" in want:
        return False, "the reference throws"
    code = code_of(got)
    name = case["name"]
    # Python is stricter on purpose in two places (see the report); each is checked narrowly.
    if ("event as array" in name or "profile as array" in name) and code in ("bad_link", "bad_step", "bad_post"):
        return False, "the reference takes a one-element array as the event or profile name"
    if "prototype property" in name and code in ("bad_link", "bad_step", "bad_post"):
        return False, "the reference looks a prototype name (constructor, toString) up as an event or profile"
    non_iso = case["kind"] == "date" and got is None and not ISO.fullmatch(tc.loads_json(case["text"]) if isinstance(tc.loads_json(case["text"]), str) else "")
    if non_iso or (("time in another format" in name or "legacy text" in name) and code in ("bad_time", "loan_ended")):
        return False, "the reference reads a non-ISO date (implementation-defined Date.parse)"
    return False, None


ISO = re.compile(r"([+-]\d{6}|\d{4})(-\d{2}(-\d{2})?)?([Tt ].*)?")


def family(name):
    """A case's mutation or walk kind, for grouping."""
    name = re.sub(r"\b(walk|final|step|at) \d+", r"\1 #", name)
    return re.sub(r"\(\d+\)|#", "", name).strip()


def code_of(value):
    if isinstance(value, dict):
        if "throw" in value:
            return "throw"
        if "ok" in value:
            return str(value.get("code") or value.get("state") or ("ok" if value["ok"] else "fail"))
        if "state" in value:
            return str(value["state"])
        if "python" in value:
            return str(value["python"])
    return json.dumps(value)[:40]


def main(argv):
    verbose = "-v" in argv
    files = [a for a in argv if not a.startswith("-")]
    if files:
        with open(files[0], encoding="utf-8") as handle:
            cases = json.load(handle)
    else:
        env = {**os.environ, "TZ": "UTC"}
        out = subprocess.run(["node", os.path.join(HERE, "diff-gen.mjs")], cwd=ROOT, env=env, capture_output=True, text=True, check=True)
        cases = json.loads(out.stdout)

    per_kind = collections.defaultdict(lambda: collections.Counter())
    mismatches, divergences, noble_notes = [], [], []
    for case in cases:
        try:
            got = python_answer(case)
        except Exception as error:
            got = {"python_raised": f"{type(error).__name__}: {error}"}
            agree, note = False, "python raised"
        else:
            agree, note = compare(case, got)
        if case["kind"] == "ed25519" and case["expected"]["noble"] != case["expected"]["webcrypto"]:
            noble_notes.append(case)
        if agree:
            per_kind[case["kind"]]["agree"] += 1
        elif note and note != "python raised":
            per_kind[case["kind"]]["known"] += 1
            divergences.append((case, got, note))
        else:
            per_kind[case["kind"]]["mismatch"] += 1
            mismatches.append((case, got))

    total = len(cases)
    agree = sum(c["agree"] for c in per_kind.values())
    for kind, c in sorted(per_kind.items()):
        n = sum(c.values())
        print(f"{kind:10} {c['agree']:5}/{n:<5} agree   {c['known']:4} known divergences   {c['mismatch']} mismatches")
    print(f"{'all':10} {agree:5}/{total:<5} agree ({100 * agree / total:.2f}%)")

    if divergences:
        print("\nKnown divergences (Python stricter on purpose; not counted as agreement):")
        groups = collections.Counter((note, family(c["name"]), c["expected"]["throw"] if isinstance(c["expected"], dict) and "throw" in c["expected"] else code_of(c["expected"]), code_of(g)) for c, g, note in divergences)
        for (note, fam, want, code), n in sorted(groups.items(), key=lambda kv: (kv[0][0], -kv[1])):
            print(f"  {n:4} x [{note}] {fam}: JS {want} | Python {code}")
    if noble_notes:
        print("\nEd25519 cases where the fallback (noble) and WebCrypto disagree (counted as mismatches):")
        for c in noble_notes:
            print(f"  {c['name']}: webcrypto={c['expected']['webcrypto']} noble={c['expected']['noble']}")
    if mismatches:
        print("\nMismatches:")
        groups = collections.defaultdict(list)
        for c, g in mismatches:
            groups[(c["kind"], family(c["name"]), code_of(c["expected"]), code_of(g))].append((c, g))
        for (kind, fam, want, got), items in sorted(groups.items(), key=lambda kv: -len(kv[1])):
            print(f"  {len(items):4} x [{kind}] {fam}: JS {want} | Python {got}")
            for c, g in items[: (len(items) if verbose else 1)]:
                print(f"         id {c['id']}: JS     {json.dumps(c['expected'], ensure_ascii=False)[:400]}")
                print(f"                Python {json.dumps(g if isinstance(g, dict) and 'python_raised' in g else as_json(g), ensure_ascii=False)[:400]}")
    return 0 if not mismatches else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
