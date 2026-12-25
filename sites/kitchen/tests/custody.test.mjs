// The chain of custody: a lot's record from the donor's door to a receiver's, checked link by
// link. A good run verifies; every edit, reordering, dropped link, wrong device, wrong
// receiver or future time is refused with its own code.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Custody } = await import("../custody.js");
const START = Date.parse("2026-12-20T17:00:00Z");
let clock = START;
Custody.now = () => clock;

const TICKET = { slip_id: "demo-ticket", item_id: "roast-veg", issued_at: "2026-12-20T19:00:00.000Z", due_at: "2026-12-20T21:00:00.000Z", signature: "x" };
const donor = await Custody.newDeviceKey();
const driver = await Custody.newDeviceKey();
const shelter = await Custody.newDeviceKey();
const fridge = await Custody.newDeviceKey();

/**
 * Append a link, moving the clock on a few minutes first.
 */
async function add(chain, event, data, key, minutes = 5) {
  clock += minutes * 60000;
  return Custody.append(chain, event, data, key);
}

/**
 * A full run: offered to the shelter, accepted, picked up, a reading, received.
 */
async function goodRun() {
  clock = START;
  let chain = [TICKET];
  chain = await add(chain, "offered", { to: "https://shelter.example" }, donor);
  chain = await add(chain, "accepted", {}, driver);
  chain = await add(chain, "picked_up", {}, driver, 125);
  chain = await add(chain, "checkpoint", { temp_c: 63, source: "manual" }, driver);
  chain = await add(chain, "received", { site: "https://shelter.example" }, shelter);
  return chain;
}

test("a full run verifies, with its readings and receiver", async () => {
  const result = await Custody.verify(await goodRun(), { donorKey: donor.public_x });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.state, "received");
  assert.equal(result.destination, "https://shelter.example");
  assert.equal(result.driver_key, driver.public_x);
  assert.equal(result.offered_to, "https://shelter.example");
  assert.deepEqual(result.readings, [{ at: result.readings[0].at, temp_c: 63, source: "manual" }]);
  assert.equal(Custody.temperatureOk(["hot"], result.readings).ok, true);
});

test("a ticket alone is a chain with nothing after it", async () => {
  const result = await Custody.verify([TICKET]);
  assert.equal(result.ok, true);
  assert.equal(result.state, "ticket");
  assert.equal(result.last_at, null);
});

test("links may come before the ticket's window opens", async () => {
  const chain = await goodRun();
  assert.ok(Date.parse(chain[1].at) < Date.parse(TICKET.issued_at));
  assert.equal((await Custody.verify(chain)).ok, true);
});

test("not a chain", async () => {
  for (const bad of [null, [], [{}], "text", [{ slip_id: 3 }]]) {
    assert.equal((await Custody.verify(bad)).code, "bad_chain");
  }
});

test("an edited link breaks its signature, or the next link's hash", async () => {
  const chain = await goodRun();
  const edited = structuredClone(chain);
  edited[4].data.temp_c = 70;
  assert.deepEqual([(await Custody.verify(edited)).code, (await Custody.verify(edited)).at_link], ["bad_signature", 4]);
  const ticket = structuredClone(chain);
  ticket[0].due_at = "2026-12-21T09:00:00.000Z";
  assert.deepEqual([(await Custody.verify(ticket)).code, (await Custody.verify(ticket)).at_link], ["broken_chain", 1]);
});

test("a dropped or reordered link breaks the chain", async () => {
  const chain = await goodRun();
  assert.equal((await Custody.verify([...chain.slice(0, 3), ...chain.slice(4)])).code, "broken_chain");
  assert.equal((await Custody.verify([chain[0], chain[2], chain[1], ...chain.slice(3)])).code, "broken_chain");
});

test("a re-signed edit by another device is caught as the wrong signer", async () => {
  const chain = await goodRun();
  // A thief rebuilds the chain from the pickup on with their own key.
  clock = Date.parse(chain[2].at);
  let forged = chain.slice(0, 3);
  const thief = await Custody.newDeviceKey();
  forged = await add(forged, "picked_up", {}, thief);
  const result = await Custody.verify(forged);
  assert.deepEqual([result.code, result.at_link], ["wrong_signer", 3]);
});

test("events out of order are refused", async () => {
  clock = START;
  const picked = await add([TICKET], "picked_up", {}, driver);
  assert.equal((await Custody.verify(picked)).code, "bad_order");
  const done = await goodRun();
  const after = await add(done, "checkpoint", { temp_c: 60 }, driver);
  assert.equal((await Custody.verify(after)).code, "bad_order");
  await assert.rejects(Custody.append([TICKET], "teleported", {}, driver));
});

test("times may not run backwards or into the future", async () => {
  clock = START;
  let chain = await add([TICKET], "accepted", { to: "https://shelter.example" }, driver, 30);
  chain = await add(chain, "picked_up", {}, driver, -10);
  assert.equal((await Custody.verify(chain)).code, "bad_time");
  clock = START;
  const ahead = await add([TICKET], "accepted", { to: "https://shelter.example" }, driver, 60);
  clock = START;
  assert.equal((await Custody.verify(ahead)).code, "bad_time");
  clock = START + 56 * 60000;
  assert.equal((await Custody.verify(ahead)).ok, true, "within the allowed clock skew");
});

test("an offer from another device is not this donor's offer", async () => {
  const chain = await goodRun();
  assert.equal((await Custody.verify(chain, { donorKey: shelter.public_x })).code, "not_our_offer");
  clock = START;
  assert.equal((await Custody.verify(await add([TICKET], "offered", {}, donor))).code, "bad_link");
});

test("the donor's device can't also be the driver", async () => {
  clock = START;
  let chain = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  chain = await add(chain, "accepted", {}, donor);
  assert.equal((await Custody.verify(chain)).code, "wrong_signer");
});

test("a driver takes an offered lot to the receiver it was offered to", async () => {
  clock = START;
  let chain = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  chain = await add(chain, "accepted", { to: "https://pantry.example" }, driver);
  assert.equal((await Custody.verify(chain)).code, "bad_link");
  clock = START;
  assert.equal((await Custody.verify(await add([TICKET], "accepted", {}, driver))).code, "bad_link", "a self-claimed run names its receiver");
});

test("a reroute moves the destination, and only the new receiver can sign", async () => {
  const chain = (await goodRun()).slice(0, 5);
  clock = Date.parse(chain[4].at);
  const rerouted = await add(chain, "rerouted", { to: "https://fridge.example", reason: "intake_full" }, driver);
  const atShelter = await add(rerouted, "received", { site: "https://shelter.example" }, shelter);
  assert.equal((await Custody.verify(atShelter)).code, "wrong_destination");
  const atFridge = await add(rerouted, "received", { site: "https://fridge.example" }, fridge);
  const result = await Custody.verify(atFridge);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.destination, "https://fridge.example");
  const same = await add(chain, "rerouted", { to: "https://shelter.example" }, driver);
  assert.equal((await Custody.verify(same)).code, "bad_link", "a reroute names a new receiver");
});

test("an offer naming the receiver's key lets only that device sign how the run ended", async () => {
  clock = START;
  let chain = [TICKET];
  chain = await add(chain, "offered", { to: "https://shelter.example", to_key: shelter.public_x }, donor);
  chain = await add(chain, "accepted", {}, driver);
  chain = await add(chain, "picked_up", {}, driver, 125);
  const sockPuppet = await Custody.newDeviceKey();
  for (const event of ["received", "refused"]) {
    const forged = await add(chain, event, { site: "https://shelter.example", reason: "other" }, sockPuppet);
    assert.equal((await Custody.verify(forged)).code, "wrong_signer", `a driver's second device can't sign ${event}`);
  }
  const done = await Custody.verify(await add(chain, "received", { site: "https://shelter.example" }, shelter));
  assert.deepEqual([done.ok, done.receiver_key, done.receiver_named_by], [true, shelter.public_x, "donor"]);
  const moved = await add(chain, "rerouted", { to: "https://fridge.example", to_key: fridge.public_x, reason: "receiver_full" }, driver);
  assert.equal((await Custody.verify(await add(moved, "received", { site: "https://fridge.example" }, shelter))).code, "wrong_signer", "the old receiver can't sign after a reroute");
  const there = await Custody.verify(await add(moved, "received", { site: "https://fridge.example" }, fridge));
  assert.deepEqual([there.ok, there.receiver_named_by], [true, "driver"]);
  assert.equal((await Custody.verify(await add(chain.slice(0, 1), "offered", { to: "https://shelter.example", to_key: "not-a-key" }, donor))).code, "bad_link");
});

test("the driver can't sign the receipt", async () => {
  const chain = (await goodRun()).slice(0, 5);
  clock = Date.parse(chain[4].at);
  const self = await add(chain, "received", { site: "https://shelter.example" }, driver);
  assert.equal((await Custody.verify(self)).code, "wrong_signer");
});

test("a chain past the length limit is refused before any checking", async () => {
  const long = [TICKET, ...Array.from({ length: Custody.RULES.max_links }, () => ({}))];
  assert.equal((await Custody.verify(long)).code, "too_long");
});

test("the demo's temperature rule only shortens a lot's life", () => {
  const at = "2026-12-20T19:30:00.000Z";
  assert.equal(Custody.temperatureOk(["cold"], [{ at, temp_c: 4 }]).ok, true);
  assert.equal(Custody.temperatureOk(["cold"], [{ at, temp_c: 6 }]).code, "temperature_breach");
  assert.equal(Custody.temperatureOk(["hot"], [{ at, temp_c: 50 }]).code, "temperature_breach");
  assert.equal(Custody.temperatureOk(["hot"], [{ at, temp_c: "warm" }]).code, "temperature_breach", "an unreadable reading fails");
  assert.equal(Custody.temperatureOk(["shelf-stable"], [{ at, temp_c: 30 }]).ok, true);
});

test("a device key is made once and kept", async () => {
  let saved = null;
  const store = { get: async () => saved, put: async (key) => { saved = key; } };
  const first = await Custody.deviceKey(store);
  const second = await Custody.deviceKey(store);
  assert.equal(first.public_x, second.public_x);
  await assert.rejects(globalThis.crypto.subtle.exportKey("pkcs8", first.privateKey), "the private half can't be exported");
});

/**
 * An offered, accepted run, at the door: the driver's phone signs the door's code.
 */
async function atDoor(code, key = driver) {
  clock = START;
  let chain = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  chain = await add(chain, "accepted", {}, driver);
  return add(chain, "picked_up", { challenge: code }, key, 125);
}

test("the door hands over an offered lot once, to the accepting phone", async () => {
  const collected = new Set();
  const code = Custody.challenge();
  const chain = await atDoor(code);
  const first = await Custody.doorCheck(chain, { donorKey: donor.public_x, challenge: code, collected });
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.driver_key, driver.public_x);
  assert.equal(first.lot_key, "roast-veg@2026-12-20");
  collected.add(first.lot_key);
  const again = await Custody.doorCheck(chain, { donorKey: donor.public_x, challenge: code, collected });
  assert.equal(again.code, "already_collected");
});

test("the door refuses a copied chain, an old code, a self-claim and another donor's offer", async () => {
  const collected = new Set();
  const code = Custody.challenge();
  assert.notEqual(code, Custody.challenge());
  const chain = await atDoor(code);
  const options = { donorKey: donor.public_x, challenge: code, collected };
  // A copied chain shown to a fresh code: the copier can't sign it with the driver's key.
  assert.equal((await Custody.doorCheck(chain, { ...options, challenge: Custody.challenge() })).code, "wrong_challenge");
  const thief = await Custody.newDeviceKey();
  assert.equal((await Custody.doorCheck(await atDoor(code, thief), options)).code, "wrong_signer");
  // Before pickup is signed: the accepted chain alone.
  assert.equal((await Custody.doorCheck(chain.slice(0, 3), options)).code, "wrong_challenge");
  // A downloaded ticket with no offer.
  clock = START;
  let self = await add([TICKET], "accepted", { to: "https://shelter.example" }, driver);
  self = await add(self, "picked_up", { challenge: code }, driver);
  assert.equal((await Custody.doorCheck(self, options)).code, "not_offered");
  const vouched = await Custody.doorCheck(self, { ...options, vouched: true });
  assert.equal(vouched.ok, true, "the person at the door may vouch for a receiver they know");
  assert.equal(vouched.destination, "https://shelter.example");
  assert.equal((await Custody.doorCheck(chain, { ...options, donorKey: thief.public_x })).code, "not_our_offer");
});

test("a lot that no longer exists is withdrawn by the donor's device, and the door won't hand it over", async () => {
  clock = START;
  let chain = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  chain = await add(chain, "accepted", {}, driver);
  const gone = await add(chain, "withdrawn", { reason: "dropped" }, donor);
  const result = await Custody.verify(gone);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.state, "withdrawn");
  assert.deepEqual(result.ended, { reason: "dropped" });
  assert.equal((await Custody.verify(await add(gone, "picked_up", {}, driver))).code, "bad_order", "nothing follows a withdrawal");
  assert.equal((await Custody.verify(await add(chain, "withdrawn", { reason: "dropped" }, driver))).code, "wrong_signer", "the driver can't withdraw the donor's lot");
  assert.equal((await Custody.verify(await add(chain, "withdrawn", { reason: "dropped" }, fridge))).code, "wrong_signer", "a stranger can't either");
  assert.equal((await Custody.verify(await add(chain, "withdrawn", {}, donor))).code, "bad_link", "a withdrawal says why");
  // The driver's copy doesn't carry the withdrawal: the door's own list stops it.
  const code = Custody.challenge();
  const picked = await add(chain, "picked_up", { challenge: code }, driver);
  const door = await Custody.doorCheck(picked, { donorKey: donor.public_x, challenge: code, collected: new Set(), withdrawn: new Set([Custody.lotKey(TICKET)]) });
  assert.equal(door.code, "withdrawn");
});

test("a lot lost on the way, or part of it, is recorded by the driver's phone", async () => {
  clock = START;
  let chain = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  chain = await add(chain, "accepted", {}, driver);
  chain = await add(chain, "picked_up", {}, driver, 125);
  const short = await add(chain, "short", { portions_left: 25, reason: "one pan spilled" }, driver);
  const shorter = await add(short, "short", { portions_left: 18, reason: "lid off a second pan" }, driver);
  const received = await add(shorter, "received", { site: "https://shelter.example" }, shelter);
  const done = await Custody.verify(received);
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.portions_left, 18);
  assert.equal((await Custody.verify(await add(short, "short", { portions_left: 30, reason: "found more" }, driver))).code, "bad_link", "portions only go down");
  assert.equal((await Custody.verify(await add(chain, "short", { portions_left: 0, reason: "all gone" }, driver))).code, "bad_link", "all gone is a loss, not a short");
  assert.equal((await Custody.verify(await add(chain, "short", { portions_left: 10, reason: "spill" }, fridge))).code, "wrong_signer");
  const lost = await add(short, "lost", { reason: "too_warm" }, driver);
  const result = await Custody.verify(lost);
  assert.equal(result.state, "lost");
  assert.deepEqual(result.ended, { reason: "too_warm" });
  assert.equal((await Custody.verify(await add(lost, "received", { site: "https://shelter.example" }, shelter))).code, "bad_order", "a lost lot can't be received");
  assert.equal((await Custody.verify(await add(chain, "lost", {}, driver))).code, "bad_link");
});

test("a key has one spelling, and no key of small order signs anything", async () => {
  clock = START;
  const offered = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  // The donor's own key, spelled two other ways that decode to the same bytes: as a second
  // signer it would accept its own run.
  const last = donor.public_x.at(-1);
  const respelled = donor.public_x.slice(0, -1) + "AEIMQUYcgkosw048".split("").find((c) => c !== last && (Custody.fromBase64Url(donor.public_x.slice(0, -1) + c)[31] === Custody.fromBase64Url(donor.public_x)[31]));
  for (const spelling of [`${donor.public_x}=`, respelled]) {
    assert.equal(Custody.isKey(spelling), false, spelling);
    const accepted = await add(offered, "accepted", { to: "https://shelter.example" }, { ...donor, public_x: spelling });
    assert.equal((await Custody.verify(accepted)).code, "bad_signature", spelling);
  }
  // The identity point with R at the identity and S = 0: Node's Ed25519 verifies it over any
  // message, so anyone could sign as this "driver".
  const identity = new Uint8Array(32);
  identity[0] = 1;
  const forged = new Uint8Array(64);
  forged[0] = 1;
  const body = { v: 1, prev: await Custody.hash(offered.at(-1)), event: "accepted", at: new Date(clock).toISOString(), data: { to: "https://shelter.example" }, key: Custody.toBase64Url(identity) };
  const native = await globalThis.crypto.subtle.importKey("raw", identity, { name: "Ed25519" }, false, ["verify"]).catch(() => null);
  if (native) {
    // Shows the hole is real where this check runs; some engines refuse the key outright.
    await globalThis.crypto.subtle.verify({ name: "Ed25519" }, native, forged, new TextEncoder().encode(Custody.canonical(body)));
  }
  assert.equal(Custody.isKey(body.key), false);
  assert.equal((await Custody.verify([...offered, { ...body, sig: Custody.toBase64Url(forged) }])).code, "bad_signature");
  for (const hex of Custody.WEAK_KEYS) {
    assert.equal(Custody.isKey(Custody.toBase64Url(Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16)))), false, hex);
  }
  assert.equal(Custody.isKey(driver.public_x), true);
  assert.equal(Custody.isSignature(offered.at(-1).sig), true);
  assert.equal(Custody.isSignature(`${offered.at(-1).sig}==`), false);
});

test("a peer is passed only the ticket and the offer, and never a withdrawn one", async () => {
  const run = await goodRun();
  const offer = await Custody.offerOf(run);
  assert.deepEqual(offer, run.slice(0, 2), "no driver key, no readings, no receipt");
  assert.equal((await Custody.verify(offer)).state, "offered");
  clock = START;
  const toOne = await add([TICKET], "offered", { to: "https://shelter.example" }, donor);
  const toTwo = await add([TICKET], "offered", { to: "https://shelter-two.example" }, donor);
  // What a peer does with it: the second offer of the lot, from another receiver, is a proof.
  assert.ok(await Custody.doubleOffer(toOne, await Custody.offerOf(toTwo)));
  const gone = await add(toOne, "withdrawn", { reason: "gone" }, donor);
  assert.equal(await Custody.offerOf(gone), null, "a withdrawn run isn't an offer any more");
  assert.equal(await Custody.offerOf([TICKET]), null, "a ticket alone isn't an offer");
  const edited = structuredClone(toTwo);
  edited[1].data.to = "https://elsewhere.example";
  assert.equal(await Custody.offerOf(edited), null, "an edited offer isn't passed on");
});

test("a link checked once isn't checked again, and a changed or failed one always is", async () => {
  const subtle = globalThis.crypto.subtle;
  const realVerify = subtle.verify;
  let checks = 0;
  subtle.verify = (...args) => {
    checks += 1;
    return realVerify(...args);
  };
  try {
    const run = await goodRun();
    Custody.checked.clear();
    assert.equal((await Custody.verify(run)).ok, true);
    assert.equal(checks, 5, "each link's signature checked once");
    checks = 0;
    assert.equal((await Custody.verify(run)).ok, true);
    assert.equal(checks, 0, "a chain read again checks nothing it checked before");
    // An edit, or another link's signature under the same key: never taken from the cache.
    const edited = structuredClone(run);
    edited[4].data.temp_c = 4;
    const swapped = structuredClone(run);
    swapped[4].sig = run[3].sig;
    for (const bad of [edited, swapped]) {
      const size = Custody.checked.size;
      assert.equal((await Custody.verify(bad)).code, "bad_signature");
      assert.equal((await Custody.verify(bad)).code, "bad_signature", "a failure stays a failure");
      assert.equal(Custody.checked.size, size, "a failure isn't kept");
    }
    // Bounded: past CHECKED_MAX the oldest used goes.
    const max = Custody.CHECKED_MAX;
    Custody.CHECKED_MAX = 3;
    try {
      Custody.checked.clear();
      assert.equal((await Custody.verify(run)).ok, true);
      assert.equal(Custody.checked.size, 3);
    } finally {
      Custody.CHECKED_MAX = max;
    }
  } finally {
    subtle.verify = realVerify;
  }
});

test("the fallback and the browser's own Ed25519 refuse the same signatures", async () => {
  const ed = await import("../noble-ed25519.js");
  const { Ed25519 } = await import("../ed25519.js");
  const native = globalThis.crypto.subtle;
  const fallback = { generateKey: native.generateKey.bind(native), importKey: native.importKey.bind(native), exportKey: native.exportKey.bind(native), sign: native.sign.bind(native), verify: native.verify.bind(native) };
  const used = Ed25519.used;
  Ed25519.install(fallback, { force: true });
  Ed25519.used = used;
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  const le = (b) => [...b].reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
  const toLe = (n) => Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
  const sha512 = async (...parts) => new Uint8Array(await native.digest("SHA-512", new Uint8Array(parts.flatMap((p) => [...p]))));
  const secret = new Uint8Array(32).fill(9);
  const { scalar, prefix, pointBytes: A } = await ed.utils.getExtendedPublicKeyAsync(secret);
  const message = new TextEncoder().encode('{"event":"received"}');
  const r = le(await sha512(prefix, message)) % L;
  const sign = async (R) => new Uint8Array([...R, ...toLe((r + (le(await sha512(R, A, message)) % L) * scalar) % L)]);
  const order8 = ed.Point.fromBytes(Uint8Array.from("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a".match(/../g), (h) => parseInt(h, 16)));
  const honest = await sign(ed.Point.BASE.multiply(r).toBytes());
  const torsion = await sign(ed.Point.BASE.multiply(r).add(order8).toBytes());
  const check = async (subtle, sig) => subtle.verify({ name: "Ed25519" }, await subtle.importKey("raw", A, { name: "Ed25519" }, false, ["verify"]), sig, message);
  assert.equal(await check(native, honest), true);
  assert.equal(await check(fallback, honest), true);
  // R with a point of order 8 added: [8][S]B = [8]R + [8][k]A holds, [S]B = R + [k]A doesn't.
  assert.equal(await check(native, torsion), false, "native refuses a torsion R");
  assert.equal(await check(fallback, torsion), false, "and so does the fallback");
});

test("a temperature reading that isn't a finite number fails the rule, however Number() would read it", () => {
  const at = "2026-12-20T10:35:00.000Z";
  for (const temp_c of [null, "", [], false, "4", NaN, Infinity, undefined, { valueOf: () => 4 }]) {
    assert.equal(Custody.temperatureOk(["cold"], [{ at, temp_c }]).code, "temperature_breach", `cold, ${String(temp_c)}`);
    assert.equal(Custody.temperatureOk(["hot"], [{ at, temp_c }]).code, "temperature_breach", `hot, ${String(temp_c)}`);
  }
  assert.equal(Custody.temperatureOk(["cold"], [{ at, temp_c: 4 }]).ok, true);
  assert.equal(Custody.temperatureOk(["hot"], [{ at, temp_c: 63.5 }]).ok, true);
  assert.equal(Custody.temperatureOk(["dry"], [{ at, temp_c: null }]).ok, true, "a lot neither hot nor cold has no rule");
});
