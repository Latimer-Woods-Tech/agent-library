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

// The same vectors with every Ed25519 check sent to the fallback (ed25519.js over noble), as a
// browser without native Ed25519 runs them: the two engines must give every vector one verdict.
// Last, because it swaps this process's crypto.subtle; the signature caches are emptied first so
// nothing the native run checked is taken on trust.
test("every vector replays the same through the Ed25519 fallback", async (t) => {
  const { Ed25519 } = await import("../../sites/kitchen/ed25519.js");
  const { Custody } = await import("../../sites/kitchen/custody.js");
  const { Exchange } = await import("../exchange.js");
  const native = globalThis.crypto.subtle;
  const subtle = Object.create(native);
  for (const name of ["generateKey", "importKey", "exportKey", "sign", "verify", "digest", "deriveBits", "deriveKey", "encrypt", "decrypt", "wrapKey", "unwrapKey"]) {
    subtle[name] = native[name].bind(native);
  }
  subtle.ed25519_fallback = false;
  Ed25519.install(subtle, { force: true });
  const used = Ed25519.used;
  Object.defineProperty(globalThis.crypto, "subtle", { value: subtle, configurable: true });
  Custody.checked.clear();
  Exchange.checked.clear();
  try {
    for (const suite of SUITES) {
      const { vectors } = JSON.parse(await read(`${suite}.json`));
      for (const vector of vectors) {
        await t.test(`${suite}/${vector.name}`, async () => {
          assert.deepEqual(await replay(vector, keys), vector.expected, vector.description);
        });
      }
    }
    assert.equal(Ed25519.used, true, "the fallback was used");
  } finally {
    delete globalThis.crypto.subtle;
    Ed25519.used = used;
    Custody.checked.clear();
    Exchange.checked.clear();
  }
});
