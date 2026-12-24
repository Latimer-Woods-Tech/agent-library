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
  } finally {
    Custody.now = saved;
  }
});
