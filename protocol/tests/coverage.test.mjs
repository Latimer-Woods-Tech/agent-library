// Guards that fail when new rules arrive without tests. Each refusal code a checker can give
// must be pinned by a vector or a test, every custody event must appear in a chain that
// verifies, every city invariant must have its label on the page, and every file that guards
// custody, value or trust must have a mutation in tests/mutations.json (scripts/mutate.mjs
// then checks the tests catch it). See docs/TESTING.md.
// Run from the repo: node --test "protocol/tests/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const codes = (path) => new Set([...read(path).matchAll(/fail\("([a-z_]+)"/g)].map((m) => m[1]));
const vectors = (suite) => JSON.parse(read(`protocol/vectors/${suite}.json`)).vectors;
const missing = (wanted, have) => [...wanted].filter((x) => !have.has(x));

test("every custody refusal code has a vector that expects it", () => {
  const expected = new Set(vectors("custody").map((v) => v.expected?.code).filter(Boolean));
  assert.deepEqual(missing(codes("sites/kitchen/custody.js"), expected), []);
});

test("every exchange refusal code has a vector that expects it", () => {
  const expected = new Set(vectors("exchange").map((v) => v.expected?.code).filter(Boolean));
  assert.deepEqual(missing(codes("protocol/exchange.js"), expected), []);
});

test("every custody event appears in a chain that verifies", async () => {
  const { Custody } = await import(new URL("sites/kitchen/custody.js", root));
  const seen = new Set();
  for (const v of vectors("custody")) {
    if (v.fn !== "Custody.verify" || !v.expected?.ok) continue;
    for (const link of v.input.chain.slice(1)) seen.add(link.event);
  }
  assert.deepEqual(missing(Object.keys(Custody.RULES.events), seen), []);
});

test("every refusal code of the city's credit, vouch and drop-off checks is pinned by a test", () => {
  const dir = new URL("sites/city/tests/", root);
  const tests = readdirSync(dir).filter((f) => f.endsWith(".test.mjs")).map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n");
  for (const file of ["credit", "vouch", "door-note"]) {
    const unpinned = [...codes(`sites/city/${file}.js`)].filter((code) => !tests.includes(`"${code}"`));
    assert.deepEqual(unpinned, [], `${file}.js`);
  }
});

test("every city invariant has its label on the page", () => {
  const body = read("sites/city/city.js").split("  invariants() {")[1].split("\n  }\n")[0];
  const keys = [...body.matchAll(/^ {6}([a-z_]+): \{ ok:/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 8, `found ${keys.length} invariants`);
  const names = read("sites/city/script.js").match(/const names = \{([^}]*)\}/)[1];
  assert.deepEqual(keys.filter((k) => !new RegExp(`\\b${k}:`).test(names)), []);
});

test("every file that guards custody, value or trust has a mutation, and the plan is well formed", () => {
  const plan = JSON.parse(read("tests/mutations.json"));
  const guarded = ["sites/kitchen/custody.js", "protocol/exchange.js", "sites/city/credit.js", "sites/city/vouch.js", "sites/city/door-note.js", "relay/relay.js", "protocol/py/ticketcheck.py"];
  const mutated = new Set(plan.mutations.map((m) => m.file));
  assert.deepEqual(guarded.filter((f) => !mutated.has(f)), []);
  for (const m of plan.mutations) {
    assert.ok(existsSync(new URL(m.file, root)), `${m.name}: no ${m.file}`);
    assert.equal(read(m.file).split(m.find).length - 1, 1, `${m.name}: its text must appear once in ${m.file}`);
    assert.ok(m.tests.length && m.tests.every((t) => plan.tests[t]), `${m.name}: unknown test`);
  }
  for (const command of Object.values(plan.tests)) {
    const file = command.match(/ ((?:protocol|sites|relay|tests)\/\S+)$/)?.[1];
    assert.ok(file && existsSync(new URL(file, root)), command);
  }
});
