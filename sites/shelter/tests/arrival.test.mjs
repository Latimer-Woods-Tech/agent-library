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
  Custody.now = () => clock;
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
async function run(itemId, readings, kind = Kitchen.CATALOG.items[itemId].tags.filter((t) => ["hot", "cold", "shelf-stable"].includes(t)), toKey = null, offer = {}) {
  const claimed = await Kitchen.checkout({ item_id: itemId });
  assert.equal(claimed.ok, true, claimed.reason);
  const donor = await Custody.newDeviceKey();
  const driver = await Custody.newDeviceKey();
  let chain = await Custody.append([claimed.slip], "offered", { to: HERE, ...(toKey ? { to_key: toKey } : {}), ...(kind ? { kind: kind, portions: 40 } : {}), ...offer }, donor);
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

test("with a bag code, received needs the code off the bag; a wrong bag is refused as wrong contents", async () => {
  fresh();
  const { chain } = await run("roast-veg", [64], undefined, null, { bag: "K7Q2" });
  const seen = await Intake.checkArrival(chain);
  assert.equal(seen.needs_bag, true);
  assert.equal(JSON.stringify(seen).includes("K7Q2"), false, "the door reads the code off the bag, not off the page");
  assert.equal((await Intake.signArrival(chain, "received")).code, "wrong_bag");
  assert.equal((await Intake.signArrival(chain, "received", "", { bag: "K7Q3" })).code, "wrong_bag");
  const done = await Intake.signArrival(chain, "received", "", { bag: "k7q 2" });
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.chain.at(-1).data.bag, "K7Q2");
  // A record whose received names another code fails anywhere it's checked.
  const forged = await Custody.append(chain, "received", { site: HERE, bag: "AAAA" }, await Custody.deviceKey(Intake.keyStore));
  assert.equal((await Custody.verify(forged)).code, "wrong_bag");
  fresh();
  const other = await run("roast-veg", [64], undefined, null, { bag: "K7Q2" });
  const refused = await Intake.signArrival(other.chain, "refused", "wrong_contents");
  assert.equal(refused.ok, true, refused.reason);
  assert.equal((await Custody.verify(refused.chain)).ended.reason, "wrong_contents");
  const badCode = await Custody.append([other.chain[0]], "offered", { to: HERE, bag: "K7O2" }, other.donor);
  assert.equal((await Custody.verify(badCode)).code, "bad_link", "a bag code has no O, I, 0 or 1");
});

test("received carries the portions the door counted, never more than were sent", async () => {
  fresh();
  const { chain } = await run("roast-veg", [64]);
  assert.equal((await Intake.signArrival(chain, "received", "", { counted: "41" })).code, "bad_count");
  assert.equal((await Intake.signArrival(chain, "received", "", { counted: "0" })).code, "bad_count");
  assert.equal((await Intake.signArrival(chain, "received", "", { counted: "3.5" })).code, "bad_count");
  const done = await Intake.signArrival(chain, "received", "", { counted: "36" });
  assert.equal(done.ok, true, done.reason);
  assert.deepEqual([done.portions, done.short_by], [36, 4]);
  const verified = await Custody.verify(done.chain);
  assert.deepEqual([verified.portions, verified.received_portions], [40, 36]);
  const over = await Custody.append(chain, "received", { site: HERE, portions: 41 }, await Custody.deviceKey(Intake.keyStore));
  assert.equal((await Custody.verify(over)).code, "bad_link");
});

test("a problem found after received: one note, from the device that received, within a day", async () => {
  fresh();
  const { chain, driver } = await run("roast-veg", [64]);
  assert.equal((await Intake.reportProblem(chain, "spoiled")).code, "not_received");
  const done = await Intake.signArrival(chain, "received");
  assert.equal((await Intake.reportProblem(done.chain, "smelled_bad")).code, "bad_reason");
  clock += 3 * 3600000;
  const reported = await Intake.reportProblem(done.chain, "spoiled");
  assert.equal(reported.ok, true, reported.reason);
  const verified = await Custody.verify(reported.chain);
  assert.equal(verified.ok, true, verified.reason);
  assert.equal(verified.state, "received", "the run still ended received");
  assert.equal(verified.ended.site, HERE);
  assert.deepEqual(verified.problem, { reason: "spoiled", at: reported.chain.at(-1).at });
  assert.equal((await Intake.reportProblem(reported.chain, "other")).code, "already_reported");
  const twice = await Custody.append(reported.chain, "problem", { site: HERE, reason: "other" }, await Custody.deviceKey(Intake.keyStore));
  assert.equal((await Custody.verify(twice)).code, "bad_order");
  // Not the driver, not another device, and not after a refusal or a day later.
  const byDriver = await Custody.append(done.chain, "problem", { site: HERE, reason: "spoiled" }, driver);
  assert.equal((await Custody.verify(byDriver)).code, "wrong_signer");
  const late = await Custody.append(done.chain, "problem", { site: HERE, reason: "spoiled" }, await Custody.deviceKey(Intake.keyStore));
  clock += 22 * 3600000;
  const lateNote = await Custody.append(done.chain, "problem", { site: HERE, reason: "spoiled" }, await Custody.deviceKey(Intake.keyStore));
  assert.equal((await Custody.verify(late)).ok, true);
  assert.equal((await Custody.verify(lateNote)).code, "too_late");
  assert.equal((await Intake.reportProblem(done.chain, "spoiled")).code, "too_late");
  fresh();
  const other = await run("roast-veg", [64]);
  const refused = await Intake.signArrival(other.chain, "refused", "damaged");
  const afterRefusal = await Custody.append(refused.chain, "problem", { site: HERE, reason: "spoiled" }, await Custody.deviceKey(Intake.keyStore));
  assert.equal((await Custody.verify(afterRefusal)).code, "bad_order");
});

test("a record with no donor's offer is taken only for a ticket this site took itself (deep-security a3)", async () => {
  fresh();
  // The public ticket and the driver's own two links: anyone can make this record.
  const claimed = await Kitchen.checkout({ item_id: "roast-veg" });
  const driver = await Custody.newDeviceKey();
  let chain = await Custody.append([claimed.slip], "accepted", { to: HERE }, driver);
  chain = await Custody.append(chain, "picked_up", { challenge: Custody.challenge() }, driver);
  assert.equal((await Intake.checkArrival(chain)).code, "not_offered");
  assert.equal((await Intake.signArrival(chain, "received")).code, "not_offered", "nothing is signed");
  // The same ticket taken here first: a kitchen door that knows this site handed it over.
  assert.equal((await Intake.expectDelivery(chain[0])).ok, true);
  const seen = await Intake.checkArrival(chain);
  assert.deepEqual([seen.ok, seen.can_receive], [true, true], seen.reason);
  // Another lot's ticket, not the one taken here, still isn't.
  const other = await Kitchen.checkout({ item_id: "chicken-rice" });
  assert.equal(other.ok, true, other.reason);
  let stranger = await Custody.append([other.slip], "accepted", { to: HERE }, driver);
  stranger = await Custody.append(stranger, "picked_up", { challenge: Custody.challenge() }, driver);
  assert.equal((await Intake.checkArrival(stranger)).code, "not_offered");
});

test("a reading with no number in it can only be refused, whatever the kind", async () => {
  for (const [kind, because] of [[["cold"], "too_warm"], [["hot"], "too_cold"], [["shelf-stable"], "other"], [null, "other"]]) {
    for (const temp of [null, "", [], false, "4", {}]) {
      fresh();
      const { chain } = await run("roast-veg", [temp], kind);
      const seen = await Intake.checkArrival(chain);
      assert.deepEqual([seen.ok, seen.can_receive, seen.refuse_because], [true, false, because], `${JSON.stringify(kind)} ${JSON.stringify(temp)}`);
      assert.ok(seen.warnings.some((w) => /no temperature in °C/.test(w)));
      assert.equal((await Intake.signArrival(chain, "received")).code, because);
    }
  }
  // A real number still passes the rule.
  fresh();
  const { chain } = await run("roast-veg", [3], ["cold"]);
  assert.equal((await Intake.checkArrival(chain)).can_receive, true);
});
