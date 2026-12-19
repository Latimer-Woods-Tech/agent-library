// A phone whose browser refuses Ed25519 (Chrome before 137): ed25519.js signs instead, and
// its records check against keys and signatures from a browser that has it.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

// The real Ed25519, kept to cross-check; then the page's crypto.subtle acts like Chrome 131.
const subtle = globalThis.crypto.subtle;
const real = {};
for (const name of ["generateKey", "importKey", "exportKey", "sign", "verify"]) {
  real[name] = subtle[name].bind(subtle);
  subtle[name] = (...args) => {
    const algorithm = name === "exportKey" ? args[1]?.algorithm : name === "importKey" ? args[2] : args[0];
    if (String(algorithm?.name ?? algorithm).toLowerCase() === "ed25519") {
      return Promise.reject(new DOMException(`Unrecognized name.`, "NotSupportedError"));
    }
    return real[name](...args);
  };
}

const { Ed25519 } = await import("../ed25519.js");
const { Custody } = await import("../custody.js");
const START = Date.parse("2026-12-20T17:00:00Z");
let clock = START;
Custody.now = () => clock;
const TICKET = { slip_id: "demo-ticket", item_id: "roast-veg", issuer_origin: "https://kitchen.example", issued_at: "2026-12-20T19:00:00.000Z", due_at: "2026-12-20T21:00:00.000Z", signature: "x" };
const shelter = "https://shelter.example";

test("without Ed25519 in the browser, a device key is made and signs a chain that verifies", async () => {
  const donor = await Custody.newDeviceKey();
  assert.equal(donor.privateKey.ed25519_fallback, true);
  assert.equal(Ed25519.used, true);
  assert.match(donor.public_x, /^[A-Za-z0-9_-]{43}$/);
  const driver = await Custody.newDeviceKey();
  clock = START;
  let chain = await Custody.append([TICKET], "offered", { to: shelter }, donor);
  clock += 60_000;
  chain = await Custody.append(chain, "accepted", { to: shelter }, driver);
  const result = await Custody.verify(chain);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.state, "accepted");
});

test("a fallback signature checks with the browser's own Ed25519, and the other way round", async () => {
  const fallback = await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  const message = new TextEncoder().encode("received at the shelter door");
  const signature = await subtle.sign({ name: "Ed25519" }, fallback.privateKey, message);
  const raw = await subtle.exportKey("raw", fallback.publicKey);
  const nativePublic = await real.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
  assert.equal(await real.verify({ name: "Ed25519" }, nativePublic, signature, message), true);

  const native = await real.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  const nativeSignature = await real.sign({ name: "Ed25519" }, native.privateKey, message);
  const nativeRaw = await real.exportKey("raw", native.publicKey);
  const imported = await subtle.importKey("raw", nativeRaw, { name: "Ed25519" }, false, ["verify"]);
  assert.equal(imported.ed25519_fallback, true);
  assert.equal(await subtle.verify({ name: "Ed25519" }, imported, nativeSignature, message), true);
  const jwk = await real.exportKey("jwk", native.publicKey);
  const fromJwk = await subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
  assert.equal(await subtle.verify({ name: "Ed25519" }, fromJwk, nativeSignature, message), true);
});

test("an edited link fails, a private key is never exported, and a stored key still signs", async () => {
  const donor = await Custody.newDeviceKey();
  clock = START;
  const chain = await Custody.append([TICKET], "offered", { to: shelter }, donor);
  const edited = structuredClone(chain);
  edited[1].data.to = "https://elsewhere.example";
  assert.equal((await Custody.verify(edited)).code, "bad_signature");
  await assert.rejects(subtle.exportKey("raw", donor.privateKey), { name: "InvalidAccessError" });
  await assert.rejects(subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: donor.public_x, d: "secret" }, { name: "Ed25519" }, false, ["verify"]), { name: "DataError" });
  // IndexedDB keeps a structured clone of the key.
  const stored = structuredClone(donor);
  clock += 60_000;
  const longer = await Custody.append(chain, "withdrawn", { reason: "gone" }, stored);
  assert.equal((await Custody.verify(longer)).ok, true);
});
