// A delivery at the receiver's own door: the driver shows the custody record, the site checks
// every link, the ticket, the safe-until time and the demo's temperature rule, then signs
// received or refused with its own device key. Shared byte for byte by the receiving sites.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { Intake } = await import("../intake.js");
const { Custody } = await import("../custody.js");
const { Library: Kitchen, MemoryStore } = await import("../../kitchen/library.js");
const START = Date.parse("2026-12-20T10:05:00Z");
let clock = START;
const HERE = "https://receiver.example";
const META = JSON.parse(await readFile(new URL("../../kitchen/agent-manifest.json", import.meta.url), "utf8")).slips;

/**
 * A fresh receiver and kitchen at the start time.
 */
function fresh() {
  clock = START;
  Intake.now = () => clock;
  Intake.storage = new MemoryStore();
  Intake.origin = HERE;
  Intake.keyStore = Custody.memoryKeyStore();
  Intake.loadSlipMeta = async (kitchen) => (kitchen.id === "kitchen" ? META : null);
  Kitchen.storage = new MemoryStore();
  Kitchen.now = () => clock;
  Kitchen.SHARDS = new Map();
  Kitchen.loadShard = async (day) => {
    try {
      return JSON.parse(await readFile(new URL(`../../kitchen/slips/${day}.json`, import.meta.url), "utf8"));
    } catch {
      return null;
    }
  };
}

/**
 * A run of a real kitchen ticket, offered here, taken and picked up, with readings.
 *
 * :param itemId: The lot.
 * :param readings: Temperatures the driver typed on the way.
 * :param kind: The kind the donor signs into its offer, or null for an old-style offer.
 * :return: A promise of {chain, donor, driver}.
 */
async function run(itemId, readings, kind = Kitchen.CATALOG.items[itemId].tags.filter((t) => ["hot", "cold", "shelf-stable"].includes(t)), toKey = null) {
  const claimed = await Kitchen.checkout({ item_id: itemId });
  assert.equal(claimed.ok, true, claimed.reason);
  const donor = await Custody.newDeviceKey();
  const driver = await Custody.newDeviceKey();
  let chain = await Custody.append([claimed.slip], "offered", { to: HERE, ...(toKey ? { to_key: toKey } : {}), ...(kind ? { kind: kind, portions: 40 } : {}) }, donor);
  chain = await Custody.append(chain, "accepted", {}, driver);
  chain = await Custody.append(chain, "picked_up", { challenge: Custody.challenge() }, driver);
  for (const temp of readings) {
    clock += 5 * 60000;
    chain = await Custody.append(chain, "checkpoint", { temp_c: temp, source: "manual" }, driver);
  }
  return { chain, donor, driver };
}

test("a good run is received, signed by this site's own device, and leaves the expected list", async () => {
  fresh();
  const { chain } = await run("roast-veg", [64, 61]);
  await Intake.expectDelivery(chain[0]);
  assert.equal(Intake.expected().length, 1);
  const seen = await Intake.checkArrival(chain);
  assert.equal(seen.ok, true, seen.reason);
  assert.deepEqual([seen.item_id, seen.kitchen, seen.can_receive, seen.kind, seen.portions], ["roast-veg", "Juniper Row Kitchen", true, ["hot"], 40]);
  assert.ok(seen.warnings.some((w) => /manual/.test(w)), "manual readings are labelled");
  const done = await Intake.signArrival(chain, "received");
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.portions, 40);
  const verified = await Custody.verify(done.chain);
  assert.deepEqual([verified.ok, verified.state, verified.ended.site], [true, "received", HERE]);
  assert.equal(Intake.expected().length, 0);
  assert.equal((await Intake.checkArrival(done.chain)).code, "run_ended", "a received run can't be received twice");
});

test("a hot lot that went cold, or food past safe-until, can only be refused", async () => {
  fresh();
  const cold = (await run("roast-veg", [64, 40])).chain;
  const seen = await Intake.checkArrival(cold);
  assert.deepEqual([seen.ok, seen.can_receive, seen.refuse_because], [true, false, "too_cold"]);
  assert.equal((await Intake.signArrival(cold, "received")).code, "too_cold");
  assert.equal((await Intake.signArrival(cold, "refused", "they were rude")).code, "bad_reason", "fixed words only");
  const refused = await Intake.signArrival(cold, "refused", "too_cold");
  assert.equal(refused.ok, true, refused.reason);
  assert.equal((await Custody.verify(refused.chain)).state, "refused");
  fresh();
  const late = (await run("roast-veg", [64])).chain;
  clock = Date.parse(late[0].due_at) + 60000;
  assert.equal((await Intake.checkArrival(late)).refuse_because, "past_safe_until");
  assert.equal((await Intake.signArrival(late, "received")).code, "past_safe_until");
});

test("a run for another site, a run not yet picked up, a lost run and a changed record are not received", async () => {
  fresh();
  const elsewhere = await Kitchen.checkout({ item_id: "roast-veg" });
  const donor = await Custody.newDeviceKey();
  const driver = await Custody.newDeviceKey();
  let chain = await Custody.append([elsewhere.slip], "offered", { to: "https://other.example", kind: ["hot"] }, donor);
  chain = await Custody.append(chain, "accepted", {}, driver);
  assert.equal((await Intake.checkArrival(chain)).code, "wrong_destination");
  fresh();
  const { chain: taken, driver: phone } = await run("roast-veg", []);
  assert.equal((await Intake.checkArrival(taken.slice(0, 3))).code, "not_picked_up");
  const lost = await Custody.append(taken, "lost", { reason: "spilled" }, phone);
  assert.equal((await Intake.checkArrival(lost)).code, "run_ended");
  const changed = structuredClone(taken);
  changed[1].data.portions = 400;
  assert.equal((await Intake.checkArrival(changed)).code, "bad_signature");
  const forged = structuredClone(taken);
  forged[0].due_at = "2026-12-21T12:00:00.000Z";
  assert.equal((await Intake.checkArrival(forged)).ok, false, "the ticket is checked against the kitchen's key");
});

test("a short run is received with the portions still good, and a record with no kind says to check by eye", async () => {
  fresh();
  const { chain, driver } = await run("roast-veg", [63], null);
  const short = await Custody.append(chain, "short", { portions_left: 25, reason: "spilled" }, driver);
  const seen = await Intake.checkArrival(short);
  assert.equal(seen.ok, true, seen.reason);
  assert.equal(seen.kind, null);
  assert.ok(seen.warnings.some((w) => /by eye/.test(w)));
  const done = await Intake.signArrival(short, "received");
  assert.equal(done.portions, 25);
  assert.equal(done.chain.at(-1).data.portions, 25);
});

test("the receiver's own device can't be the driver's or the donor's", async () => {
  fresh();
  const { chain, driver } = await run("roast-veg", [63]);
  Intake.keyStore = { get: async () => driver, put: async () => {} };
  const done = await Intake.signArrival(chain, "received");
  assert.equal((await Custody.verify(done.chain)).code, "wrong_signer");
});

test("an offer naming this site's receiver key is signed only on this device", async () => {
  fresh();
  const mine = await Intake.receiverKey();
  const { chain } = await run("roast-veg", [63], undefined, mine);
  const seen = await Intake.checkArrival(chain);
  assert.equal(seen.ok, true, seen.reason);
  assert.ok(!seen.warnings.some((w) => /receiver key/.test(w)));
  const elsewhere = Intake.keyStore;
  Intake.keyStore = Custody.memoryKeyStore();
  assert.equal((await Intake.checkArrival(chain)).code, "wrong_device", "another browser at the same site can't sign");
  Intake.keyStore = elsewhere;
  const done = await Intake.signArrival(chain, "received");
  assert.equal((await Custody.verify(done.chain)).ok, true);
  fresh();
  const loose = (await run("roast-veg", [63])).chain;
  assert.ok((await Intake.checkArrival(loose)).warnings.some((w) => /names no receiver key/.test(w)));
});
