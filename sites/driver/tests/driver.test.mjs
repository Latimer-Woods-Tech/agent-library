// The driver's phone: take a run from a receiver's record, sign the door's code, add
// readings, reroute. Each step is checked against the whole record before it's kept.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Custody } = await import("../custody.js");
const { DriverRun } = await import("../script.js");
const START = Date.parse("2026-12-20T17:00:00Z");
let clock = START;
Custody.now = () => clock;

const TICKET = { slip_id: "demo-ticket", item_id: "roast-veg", issuer_origin: "https://kitchen.example", issued_at: "2026-12-20T19:00:00.000Z", due_at: "2026-12-20T21:00:00.000Z", signature: "x" };
const donor = await Custody.newDeviceKey();
const shelter = "https://shelter.example";

async function offered() {
  clock = START;
  return Custody.append([TICKET], "offered", { to: shelter }, donor);
}

function fresh() {
  DriverRun.storage = null;
  DriverRun.clear();
  DriverRun.keyStore = Custody.memoryKeyStore();
}

test("a driver takes an offered run, signs the door's code, adds a reading and the receiver signs", async () => {
  fresh();
  const taken = await DriverRun.accept(JSON.stringify(await offered()));
  assert.equal(taken.ok, true, taken.reason);
  assert.deepEqual([taken.lot, taken.from, taken.to, taken.state, taken.mine], ["roast-veg", "https://kitchen.example", shelter, "accepted", true]);
  const code = Custody.challenge();
  clock += 60 * 60000;
  const picked = await DriverRun.pickUp(code);
  assert.equal(picked.state, "picked_up");
  const door = await Custody.doorCheck(DriverRun.current(), { donorKey: donor.public_x, challenge: code, collected: new Set() });
  assert.equal(door.ok, true, door.reason);
  clock += 10 * 60000;
  assert.equal((await DriverRun.reading("63")).state, "checkpoint");
  clock += 10 * 60000;
  const receiver = await Custody.newDeviceKey();
  const done = await Custody.append(DriverRun.current(), "received", { site: shelter }, receiver);
  const result = await Custody.verify(done);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.readings.map((r) => [r.temp_c, r.source]), [[63, "manual"]]);
});

test("a mistyped door code can be signed again without a second pickup", async () => {
  fresh();
  await DriverRun.accept(JSON.stringify(await offered()));
  await DriverRun.pickUp("aaaaaaaaaaaaaaaaaaaaaa");
  const code = Custody.challenge();
  await DriverRun.pickUp(code);
  const chain = DriverRun.current();
  assert.equal(chain.filter((link) => link.event === "picked_up").length, 1);
  assert.equal(chain.at(-1).data.challenge, code);
  assert.equal((await DriverRun.pickUp("short")).code, "bad_code");
});

test("a run another phone accepted can't be taken, and a changed record can't be signed", async () => {
  fresh();
  const other = await Custody.newDeviceKey();
  const theirs = await Custody.append(await offered(), "accepted", {}, other);
  assert.equal((await DriverRun.accept(JSON.stringify(theirs))).code, "taken");
  const changed = await offered();
  changed[1].data.to = "https://elsewhere.example";
  assert.equal((await DriverRun.accept(JSON.stringify(changed))).code, "bad_signature");
  assert.equal((await DriverRun.accept("{not json")).code, "bad_chain");
  assert.equal(DriverRun.current(), null, "nothing was kept");
});

test("a bare ticket needs the receiver's site, and food past safe-until is refused", async () => {
  fresh();
  clock = START;
  assert.equal((await DriverRun.accept(JSON.stringify(TICKET), "")).code, "no_destination");
  const taken = await DriverRun.accept(JSON.stringify(TICKET), shelter);
  assert.equal(taken.ok, true, taken.reason);
  assert.equal(taken.to, shelter);
  fresh();
  clock = Date.parse(TICKET.due_at);
  assert.equal((await DriverRun.accept(JSON.stringify(await Custody.append([TICKET], "offered", { to: shelter }, donor)))).code, "past_safe_until");
});

test("readings and reroutes are checked, and steps need a run", async () => {
  fresh();
  assert.equal((await DriverRun.pickUp(Custody.challenge())).code, "no_run");
  assert.equal((await DriverRun.reading("4")).code, "no_run");
  await DriverRun.accept(JSON.stringify(await offered()));
  await DriverRun.pickUp(Custody.challenge());
  for (const bad of ["", "warm", "500"]) {
    assert.equal((await DriverRun.reading(bad)).code, "bad_reading");
  }
  assert.equal((await DriverRun.reroute("pantry", "full")).code, "no_destination");
  const moved = await DriverRun.reroute("https://pantry.example", "shelter full");
  assert.equal(moved.ok, true, moved.reason);
  assert.equal(moved.to, "https://pantry.example");
  assert.equal((await DriverRun.reroute("https://pantry.example", "again")).code, "bad_link", "a reroute names a new receiver");
});

test("a copied record on another phone isn't that phone's run", async () => {
  fresh();
  await DriverRun.accept(JSON.stringify(await offered()));
  const record = DriverRun.current();
  DriverRun.keyStore = Custody.memoryKeyStore();
  const seen = await DriverRun.describe(record);
  assert.equal(seen.ok, true);
  assert.equal(seen.mine, false);
});
