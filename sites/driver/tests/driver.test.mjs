// The driver's phone: take a run from a receiver's record, sign the door's code, add
// readings, reroute. Each step is checked against the whole record before it's kept.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Custody } = await import("../custody.js");
const { DriverRun, RunAlert } = await import("../script.js");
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
  DriverRun.keyStores = new Map();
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
  assert.match((await DriverRun.reading("400")).reason, /Did you mean 40 or 4\?/, "a missed decimal point is guessed, never signed");
  assert.match((await DriverRun.reading("-180")).reason, /Did you mean -18 or -1.8\?/);
  await DriverRun.reading("4,5");
  assert.equal(DriverRun.current().at(-1).data.temp_c, 4.5, "a comma decimal is a decimal");
  await DriverRun.reading("\u221218");
  assert.equal(DriverRun.current().at(-1).data.temp_c, -18, "a typographic minus is a minus");
  assert.equal((await DriverRun.reroute("pantry", "receiver_full")).code, "no_destination");
  assert.equal((await DriverRun.reroute("https://pantry.example", "Sam at the shelter said no")).code, "bad_reason", "fixed words only, never a name");
  const moved = await DriverRun.reroute("https://pantry.example", "receiver_full");
  assert.equal(moved.ok, true, moved.reason);
  assert.equal(moved.to, "https://pantry.example");
  assert.equal((await DriverRun.reroute("https://pantry.example", "receiver_full")).code, "bad_link", "a reroute names a new receiver");
});

test("a copied record on another phone isn't that phone's run", async () => {
  fresh();
  await DriverRun.accept(JSON.stringify(await offered()));
  const record = DriverRun.current();
  DriverRun.keyStores = new Map();
  const seen = await DriverRun.describe(record);
  assert.equal(seen.ok, true);
  assert.equal(seen.mine, false);
});

test("a short delivery and a loss on the way go on the record, and a withdrawn run isn't taken", async () => {
  fresh();
  await DriverRun.accept(JSON.stringify(await offered()));
  assert.equal((await DriverRun.short("20", "spilled")).code, "bad_order", "nothing is short before pickup");
  await DriverRun.pickUp(Custody.challenge());
  assert.equal((await DriverRun.short("0", "spilled")).code, "bad_portions", "none left is a loss");
  assert.equal((await DriverRun.short("2.5", "spilled")).code, "bad_portions");
  assert.equal((await DriverRun.short("20", "my fault")).code, "bad_reason");
  const short = await DriverRun.short("30", "spilled");
  assert.deepEqual([short.ok, short.state, short.portions_left], [true, "short", 30]);
  assert.equal((await DriverRun.lose("fell asleep")).code, "bad_reason");
  const lost = await DriverRun.lose("too_warm");
  assert.deepEqual([lost.ok, lost.state, lost.ended], [true, "lost", { reason: "too_warm" }]);
  assert.equal((await DriverRun.reading("63")).code, "bad_order", "nothing follows a loss");
  fresh();
  const withdrawn = await Custody.append(await offered(), "withdrawn", { reason: "dropped" }, donor);
  assert.equal((await DriverRun.accept(JSON.stringify(withdrawn))).code, "withdrawn");
});

test("a new run is told once, a lapsed one again, and nothing while this phone carries a run", async () => {
  fresh();
  RunAlert.seen = new Set();
  RunAlert.started = false;
  const run = (id, lapsed = false) => ({ id: id, lot: "roast-veg", from: "https://kitchen.example", to: shelter, portions: 40, lapsed: lapsed });
  await RunAlert.set(true);
  assert.deepEqual(await RunAlert.tell([run("a")]), [], "what is open at the first look is not news");
  const told = await RunAlert.tell([run("a"), run("b")]);
  assert.deepEqual(told.map((r) => r.id), ["b"]);
  assert.equal(told[0].text, `New run: roast-veg, 40 portions, from https://kitchen.example to ${shelter}.`);
  assert.deepEqual(await RunAlert.tell([run("a"), run("b")]), []);
  assert.deepEqual((await RunAlert.tell([run("a", true), run("b")])).map((r) => r.id), ["a"]);

  await DriverRun.accept(JSON.stringify(await offered()));
  assert.deepEqual(await RunAlert.tell([run("c")]), [], "a driver on a run isn't called to another");
  DriverRun.clear();
  await RunAlert.set(false);
  assert.deepEqual(await RunAlert.tell([run("d")]), []);
  assert.match((await RunAlert.set(true)).line, /while this page is open\. Close it, and nothing tells you/);
});

// A lying relay's made-up runs (deep-test "phantom run"): RelayLink.checked shows a run only
// when its ticket checks against the key a partner donor publishes.
const { RelayLink } = await import("../relay-link.js");
const { readFile } = await import("node:fs/promises");
const KITCHEN_META = JSON.parse(await readFile(new URL("../../kitchen/agent-manifest.json", import.meta.url), "utf8")).slips;
const { Library: Kitchen } = await import("../../kitchen/library.js");

/**
 * A ticket the kitchen really signed, from its published table, for today's window.
 */
async function signedTicket() {
  Kitchen.loadShard = async (day) => JSON.parse(await readFile(new URL(`../../kitchen/slips/${day}.json`, import.meta.url), "utf8"));
  const at = Date.parse("2026-12-25T18:00:00Z");
  const window = Kitchen.windowStart(at);
  const unsigned = await Kitchen.unsignedSlip("roast-veg", window);
  const signed = await Kitchen.signature("roast-veg", window);
  return { ...unsigned, issuer_origin: signed.issuer_origin, key_id: signed.key_id, signature: signed.signature };
}

test("a run the relay makes up from a ticket no partner donor signed isn't shown", async () => {
  RelayLink.issuers = new Map([[KITCHEN_META.issuer_origin, Promise.resolve(KITCHEN_META)]]);
  const real = await signedTicket();
  assert.equal(real.issuer_origin, KITCHEN_META.issuer_origin);
  const stranger = await Custody.newDeviceKey();
  const runOf = async (ticket) => {
    clock = Date.parse(ticket.issued_at);
    const chain = await Custody.append([ticket], "offered", { to: shelter, portions: 200 }, stranger);
    return { id: await Custody.hash(ticket), chain };
  };
  const shown = await RelayLink.checked(await runOf(real));
  assert.equal(shown.ok, true, shown.reason);
  assert.equal(shown.verified.portions, 200);
  // Unsigned, re-signed with junk, a signed field changed, a short signature, another issuer.
  const phantoms = [
    { ...real, signature: "00" },
    { ...real, signature: "ab".repeat(64) },
    { ...real, item_id: "lobster" },
    { ...real, due_at: "2099-01-01T00:00:00.000Z" },
    { ...real, signature: real.signature.slice(0, 126) },
    { ...real, issuer_origin: "https://kitchen.ijustus.example" },
    { ...real, terms_hash: undefined },
  ];
  for (const ticket of phantoms) {
    assert.equal((await RelayLink.checked(await runOf(ticket))).code, "bad_ticket", JSON.stringify(ticket).slice(0, 120));
  }
  // A partner donor whose manifest can't be read: nothing of its is shown, and it's read again.
  RelayLink.issuers = new Map();
  const saved = RelayLink.fetch;
  let reads = 0;
  RelayLink.fetch = async () => {
    reads += 1;
    return { ok: false, json: async () => ({}) };
  };
  try {
    assert.equal((await RelayLink.checked(await runOf(real))).code, "bad_ticket");
    assert.equal((await RelayLink.checked(await runOf(real))).code, "bad_ticket");
    assert.equal(reads, 2);
    // A manifest that names another issuer, or no key, isn't this donor's.
    RelayLink.fetch = async () => ({ ok: true, json: async () => ({ slips: { ...KITCHEN_META, issuer_origin: "https://elsewhere.example" } }) });
    assert.equal((await RelayLink.checked(await runOf(real))).code, "bad_ticket");
    RelayLink.fetch = async (url) => ({ ok: true, json: async () => (url === `${KITCHEN_META.issuer_origin}/agent-manifest.json` ? { slips: KITCHEN_META } : {}) });
    assert.equal((await RelayLink.checked(await runOf(real))).ok, true);
  } finally {
    RelayLink.fetch = saved;
    clock = START;
  }
});

test("the driver's open runs list only runs whose ticket checks", async () => {
  RelayLink.issuers = new Map([[KITCHEN_META.issuer_origin, Promise.resolve(KITCHEN_META)]]);
  const real = await signedTicket();
  const stranger = await Custody.newDeviceKey();
  clock = Date.parse(real.issued_at);
  const make = async (ticket) => ({ id: await Custody.hash(ticket), chain: await Custody.append([ticket], "offered", { to: shelter, portions: 20 }, stranger) });
  const chains = [await make(real), await make({ ...real, slip_id: "phantom", signature: "00" })];
  const saved = { fetch: RelayLink.fetch, stored: RelayLink.stored };
  const hadStorage = "localStorage" in globalThis;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  RelayLink.stored = "testroom1";
  RelayLink.fetch = async () => ({ json: async () => ({ ok: true, chains }), headers: { get: () => null } });
  try {
    const open = await DriverRun.openRuns();
    assert.deepEqual(open.map((r) => r.id), [chains[0].id]);
  } finally {
    Object.assign(RelayLink, saved);
    if (!hadStorage) {
      delete globalThis.localStorage;
    }
    clock = START;
  }
});

test("a ticket signed by a key its issuer publishes, but from no partner donor or missing a field, isn't shown", async () => {
  // A donor key of the test's own, published the way a kitchen publishes its key.
  const pair = await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await globalThis.crypto.subtle.exportKey("jwk", pair.publicKey);
  const sign = async (ticket) => {
    const fields = RelayLink.RULES.ticket_fields;
    const payload = new TextEncoder().encode(`${RelayLink.RULES.ticket_protocol}\n${JSON.stringify(Object.fromEntries(fields.map((k) => [k, ticket[k]])))}`);
    const sig = new Uint8Array(await globalThis.crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, payload));
    return { ...ticket, signature: [...sig].map((b) => b.toString(16).padStart(2, "0")).join("") };
  };
  const base = { slip_id: "s1", item_id: "soup", terms_version: "1", terms_hash: "ab".repeat(32), issued_at: "2026-12-20T16:00:00.000Z", due_at: "2026-12-20T21:00:00.000Z" };
  const stranger = await Custody.newDeviceKey();
  const runOf = async (ticket) => ({ id: await Custody.hash(ticket), chain: await Custody.append([ticket], "offered", { to: shelter }, stranger) });
  const partner = "https://partner.example";
  const outsider = "https://outsider.example";
  RelayLink.issuers = new Map([partner, outsider].map((origin) => [origin, Promise.resolve({ issuer_origin: origin, public_key_jwk: jwk })]));
  RelayLink.RULES.donors.push(partner);
  try {
    clock = START;
    assert.equal((await RelayLink.checked(await runOf(await sign({ ...base, issuer_origin: partner })))).ok, true);
    // Its own manifest, its own key, its own signature: still no partner of this page.
    assert.equal((await RelayLink.checked(await runOf(await sign({ ...base, issuer_origin: outsider })))).code, "bad_ticket");
    // Signed as it is, but missing what every ticket signs.
    for (const missing of [{ slip_id: "" }, { terms_hash: null }]) {
      assert.equal((await RelayLink.checked(await runOf(await sign({ ...base, issuer_origin: partner, ...missing })))).code, "bad_ticket", JSON.stringify(missing));
    }
  } finally {
    RelayLink.RULES.donors.pop();
  }
});

test("each evening the phone signs with a new key, and a run keeps the key that took it (deep-security 8)", async () => {
  fresh();
  // Local times, so the evening's 06:00 edge is this phone's own.
  const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const ticketAt = (ms, id) => ({ ...TICKET, slip_id: id, issued_at: new Date(ms).toISOString(), due_at: new Date(ms + 4 * 3600000).toISOString() });
  const takeAt = async (ms, id) => {
    clock = ms;
    const chain = await Custody.append([ticketAt(ms, id)], "offered", { to: shelter }, donor);
    clock += 60000;
    const taken = await DriverRun.accept(JSON.stringify(chain));
    assert.equal(taken.ok, true, taken.reason);
    return DriverRun.current().at(-1).key;
  };
  const first = await takeAt(at(20, 18), "evening-one");
  DriverRun.clear();
  assert.equal(await takeAt(at(20, 23), "evening-one-late"), first, "one evening, one key");
  DriverRun.clear();
  const second = await takeAt(at(21, 19), "evening-two");
  assert.notEqual(second, first, "the next evening, a new key");
  DriverRun.clear();
  // Taken at 05:50 on tonight's key, picked up at 06:20 after the evening turned.
  const late = await takeAt(at(22, 5, 49), "past-the-edge");
  assert.equal(late, second, "05:50 is still the evening before");
  clock = at(22, 6, 20);
  const code = Custody.challenge();
  const picked = await DriverRun.pickUp(code);
  assert.equal(picked.ok, true, picked.reason);
  assert.equal(picked.mine, true);
  assert.equal(DriverRun.current().at(-1).key, second, "the pickup is signed by the key that took the run");
  const door = await Custody.doorCheck(DriverRun.current(), { donorKey: donor.public_x, challenge: code, collected: new Set() });
  assert.equal(door.ok, true, door.reason);
  assert.equal((await DriverRun.reading("4")).ok, true);
  // A new run this morning is on the new evening's key.
  DriverRun.clear();
  const third = await takeAt(at(22, 7), "new-evening");
  assert.ok(![first, second].includes(third));
});

test("a run an older page took on its one kept key can still be collected", async () => {
  fresh();
  const old = await Custody.newDeviceKey();
  await DriverRun.keyStore("driver").put(old);
  clock = START;
  let chain = await Custody.append(await offered(), "accepted", {}, old);
  DriverRun.save(chain);
  clock += 30 * 60000;
  const code = Custody.challenge();
  const picked = await DriverRun.pickUp(code);
  assert.equal(picked.ok, true, picked.reason);
  assert.equal(DriverRun.current().at(-1).key, old.public_x);
  assert.equal((await Custody.doorCheck(DriverRun.current(), { donorKey: donor.public_x, challenge: code, collected: new Set() })).ok, true);
});
