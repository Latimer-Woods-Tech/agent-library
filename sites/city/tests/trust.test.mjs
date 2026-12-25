// The co-op's vouch (vouch.js) and the sealed drop-off (door-note.js), each answer they give:
// the city exercises them, and these pin every code, so a check that stops working fails here.
import assert from "node:assert/strict";
import test from "node:test";

const { Vouch } = await import("../vouch.js");
const { DoorNote } = await import("../door-note.js");
const { Custody } = await import("../custody.js");
const { Exchange } = await import("../exchange.js");

const START = Date.parse("2026-12-20T19:30:00.000Z");
const HOUR = 3600000;
const coopKey = await Custody.newDeviceKey();
const coop = { id: "coop-1", key: coopKey };
const coops = new Map([[coopKey.public_x, { id: "coop-1" }]]);

test("a vouch: in force for its phone, and every way it can fail", async () => {
  const phone = (await Custody.newDeviceKey()).public_x;
  const other = (await Custody.newDeviceKey()).public_x;
  const vouch = await Vouch.sign(coop, phone, { runs: 4, kept: 3, broken: 1 }, START, START + 8 * HOUR);
  const code = async (v, options = {}) => (await Vouch.verify(v, { coops, phone, atMs: START + HOUR, ...options })).code;
  assert.deepEqual(await Vouch.verify(vouch, { coops, phone, atMs: START + HOUR }), { ok: true, coop: "coop-1", record: { runs: 4, kept: 3, broken: 1 } });
  assert.equal(await code(undefined), "not_vouched");
  assert.equal(await code({ ...vouch, kind: "credit" }), "bad_vouch");
  assert.equal(await code({ ...vouch, until: 5 }), "bad_vouch");
  assert.equal(await code(await Vouch.sign({ id: "coop-1", key: await Custody.newDeviceKey() }, phone, vouch.record, START, START + HOUR)), "unknown_coop");
  // The co-op's real key, signing as another co-op's id: not the co-op this door trusts.
  assert.equal(await code(await Vouch.sign({ id: "coop-2", key: coopKey }, phone, vouch.record, START, START + 8 * HOUR)), "unknown_coop");
  assert.equal(await code({ ...vouch, record: { runs: 40, kept: 40, broken: 0 } }), "bad_signature");
  assert.equal(await code(vouch, { phone: other }), "wrong_phone");
  assert.equal(await code(vouch, { atMs: START - 1 }), "vouch_expired");
  assert.equal(await code(vouch, { atMs: START + 8 * HOUR + 1 }), "vouch_expired");
});

test("a drop-off note opens only for its run, from its sealer, on the phone it's sealed to", async () => {
  const party = async () => {
    const key = await Custody.newDeviceKey();
    const member = await Exchange.newMemberKey();
    return { key, member, card: await Exchange.member(member, key) };
  };
  const [donor, phone, stranger] = [await party(), await party(), await party()];
  const saved = Custody.now;
  Custody.now = () => START;
  try {
    const note = await DoorNote.give(donor, "run-1", phone.card, { door: "back door", pos: [3, 4] });
    const open = (n, options = {}) => DoorNote.open(n, { run: "run-1", fromKey: donor.key.public_x, member: phone.member, ...options });
    assert.deepEqual(await open(note), { ok: true, drop: { door: "back door", pos: [3, 4] } });
    assert.equal((await open({ ...note, run: "run-2" })).code, "bad_signature");
    assert.equal((await open(note, { run: "run-2" })).code, "wrong_run");
    assert.equal((await open(note, { fromKey: stranger.key.public_x })).code, "not_the_sender");
    assert.equal((await open(note, { member: stranger.member })).code, "not_for_this_phone");
    // Sealed to the phone's card but opened with another key that claims it: it doesn't open.
    assert.equal((await open(note, { member: { ...stranger.member, public_x: phone.member.public_x } })).code, "sealed");
    // A sender that seals something that isn't a drop: refused, not thrown.
    const pair = await Exchange.pairKey(donor.member, phone.card.member, "ijustus-door-note-v1:run-1", "door_note");
    const env = await Exchange.seal(pair, new TextEncoder().encode("not json {"), "door_note:run-1");
    const junk = await Exchange.signed({ v: 1, kind: "door_note", run: "run-1", to: phone.card.member, from: donor.card, at: new Date(START).toISOString(), env, key: donor.key.public_x }, donor.key);
    assert.equal((await open(junk)).code, "bad_drop");
    // The sender's own device key, but a member card it didn't sign: another key-agreement key
    // swapped in, so the note would open with whoever holds that key.
    const swapped = { key: donor.key, member: stranger.member, card: { ...donor.card, member: stranger.card.member } };
    assert.equal((await open(await DoorNote.give(swapped, "run-1", phone.card, { door: "side door", pos: [1, 1] }))).code, "not_the_sender");
  } finally {
    Custody.now = saved;
  }
});

// A courier's record (Vouch.record) from chains: what counts as a run, and as a kept door time.
const MIN = 60000;
const party = await Promise.all(["donor", "shelter", "a", "b", "fake"].map(() => Custody.newDeviceKey()));
const [donorKey, shelterKey, aKey, bKey, fakeKey] = party;
const KITCHEN = "https://kitchen.example";
const SHELTER = "https://shelter.example";
const donors = new Map([[KITCHEN, donorKey.public_x]]);
const ticketDue = "2026-12-20T23:00:00.000Z";
const ticket = () => ({ slip_id: "s_soup", item_id: "soup", issuer_origin: KITCHEN, terms_version: "1", terms_hash: "ab".repeat(32), issued_at: "2026-12-20T19:00:00.000Z", due_at: ticketDue, signature: "00" });

/**
 * A run: [minutes after START, event, data, key] for each link after the ticket.
 */
async function chainOf(links) {
  const saved = Custody.now;
  try {
    let chain = [ticket()];
    for (const [minutes, event, data, key] of links) {
      Custody.now = () => START + minutes * MIN;
      chain = await Custody.append(chain, event, data, key);
    }
    return chain;
  } finally {
    Custody.now = saved;
  }
}

/**
 * The honest run: offered by the donor naming the shelter, accepted by a with a door time
 * (by, minutes after START), picked up at pickedAt, received at receivedAt.
 */
const honest = ({ by = 30, pickedAt = 20, receivedAt = 40, offerKey = donorKey, toKey = shelterKey, receiver = shelterKey } = {}) => chainOf([
  [1, "offered", { to: SHELTER, to_key: toKey.public_x, portions: 5 }, offerKey],
  [2, "accepted", { to: SHELTER, by: new Date(START + by * MIN).toISOString() }, aKey],
  [pickedAt, "picked_up", { challenge: "c" }, aKey],
  [receivedAt, "received", { site: SHELTER }, receiver],
]);

async function verify(chain) {
  const saved = Custody.now;
  Custody.now = () => START + 6 * HOUR;
  try {
    return await Custody.verify(chain);
  } finally {
    Custody.now = saved;
  }
}
const mine = new Set([aKey.public_x]);
const recordOf = (chains, options = { donors }, check = verify) => Vouch.record(chains, mine, check, options);

test("a courier's record: a door time kept, and one broken", async () => {
  assert.deepEqual(await recordOf([await honest()]), { runs: 1, kept: 1, broken: 0 });
  assert.deepEqual(await recordOf([await honest({ by: 10, pickedAt: 20 })]), { runs: 1, kept: 0, broken: 1 });
  // Another courier's keys don't count this courier's runs.
  assert.deepEqual(await Vouch.record([await honest()], new Set([bKey.public_x]), verify, { donors }), { runs: 0, kept: 0, broken: 0 });
});

test("a run counts only when a donor the co-op knows offered it and the receiver it named ended it", async () => {
  const none = { runs: 0, kept: 0, broken: 0 };
  // One person's keys end to end (deep-security a1): no run, nothing kept.
  assert.deepEqual(await recordOf([await honest({ offerKey: fakeKey, toKey: bKey, receiver: bKey })]), none);
  // The real donor named the shelter; some other key signed received (the offer named no key).
  const unnamed = await chainOf([
    [1, "offered", { to: SHELTER, portions: 5 }, donorKey],
    [2, "accepted", { to: SHELTER, by: new Date(START + 30 * MIN).toISOString() }, aKey],
    [20, "picked_up", { challenge: "c" }, aKey],
    [40, "received", { site: SHELTER }, fakeKey],
  ]);
  assert.deepEqual(await recordOf([unnamed]), none);
  // Rerouted by the driver to its own second key.
  const rerouted = await chainOf([
    [1, "offered", { to: SHELTER, to_key: shelterKey.public_x, portions: 5 }, donorKey],
    [2, "accepted", { to: SHELTER, by: new Date(START + 30 * MIN).toISOString() }, aKey],
    [20, "picked_up", { challenge: "c" }, aKey],
    [25, "rerouted", { to: "https://sybil.example", to_key: fakeKey.public_x }, aKey],
    [40, "received", { site: "https://sybil.example" }, fakeKey],
  ]);
  assert.equal((await verify(rerouted)).ok, true);
  assert.deepEqual(await recordOf([rerouted]), none);
  // A co-op that names no donors counts no runs.
  assert.deepEqual(await recordOf([await honest()], {}), none);
  // A run picked up but never ended by the receiver isn't a run yet.
  const open = (await honest()).slice(0, -1);
  assert.deepEqual(await recordOf([open]), none);
});

test("a chain that doesn't verify isn't a run, whatever it says", async () => {
  const edited = await honest();
  edited.at(-1).data.site = "https://elsewhere.example";
  assert.equal((await verify(edited)).ok, false);
  assert.deepEqual(await recordOf([edited]), { runs: 0, kept: 0, broken: 0 });
});

test("a run picked up by another phone than the one that accepted isn't this courier's run", async () => {
  // Built past Custody's own check; the record refuses it even from a checker that trusts it.
  const chain = await honest();
  const saved = Custody.now;
  Custody.now = () => START + 20 * MIN;
  const other = await Custody.append(chain.slice(0, 3), "picked_up", { challenge: "c" }, bKey);
  Custody.now = () => START + 40 * MIN;
  const forged = await Custody.append(other, "received", { site: SHELTER }, shelterKey);
  Custody.now = saved;
  const trusting = async () => ({ ok: true, state: "received" });
  assert.deepEqual(await recordOf([forged], { donors }, trusting), { runs: 0, kept: 0, broken: 0 });
  assert.deepEqual(await recordOf([chain], { donors }, trusting), { runs: 1, kept: 1, broken: 0 });
});

test("a door time promised past the ticket's end, or a delivery after it, isn't kept", async () => {
  const end = (Date.parse(ticketDue) - START) / MIN;
  // A promise for 2099 is no promise.
  assert.deepEqual(await recordOf([await honest({ by: end + 10 })]), { runs: 1, kept: 0, broken: 1 });
  assert.deepEqual(await recordOf([await honest({ by: end, pickedAt: end - 5, receivedAt: end })]), { runs: 1, kept: 1, broken: 0 });
  assert.deepEqual(await recordOf([await honest({ by: end, pickedAt: end - 5, receivedAt: end + 1 })]), { runs: 1, kept: 0, broken: 1 });
});
