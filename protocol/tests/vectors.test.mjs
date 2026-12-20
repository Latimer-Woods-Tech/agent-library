// The ticket protocol's test vectors (protocol/vectors/*.json): each one replayed against the
// code, and the generator run again to check it still writes exactly what is on disk.
// Run from the repo: node --test "protocol/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { build, replay, testKeys } = await import("../vectors/gen-vectors.mjs");
const SUITES = ["slips", "custody", "door", "exchange", "notes"];
const read = async (name) => readFile(new URL(`../vectors/${name}`, import.meta.url), "utf8");

const keys = await testKeys();
for (const suite of SUITES) {
  const { vectors } = JSON.parse(await read(`${suite}.json`));
  test(`${suite} vectors replay`, async (t) => {
    for (const vector of vectors) {
      await t.test(vector.name, async () => {
        assert.deepEqual(await replay(vector, keys), vector.expected, vector.description);
      });
    }
  });
}

test("the generator writes the vectors on disk, byte for byte", async () => {
  const files = await build();
  assert.deepEqual(Object.keys(files).sort(), ["keys.json", ...SUITES.map((s) => `${s}.json`)].sort());
  for (const [name, text] of Object.entries(files)) {
    assert.equal(text, await read(name), `${name} differs: run node protocol/vectors/gen-vectors.mjs and review the diff`);
  }
});
