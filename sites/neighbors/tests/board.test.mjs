// The neighbourhood board (board.js) against a real relay in this process, with several phones:
// a whole pet-care exchange with hours, shift slots two neighbours want at once, a claim that
// lapses and reopens, the outbox when the relay is down, and a post's words: read by phones with
// the room key, sealed to the relay and to a phone without it.
// Run from the repo: node --test "sites/neighbors/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Relay, MemoryRelayStore } = await import("../../../relay/relay.js");
const { Custody: RelayCustody } = await import("../../kitchen/custody.js");
const { Custody } = await import("../custody.js");
const { RelayLink } = await import("../relay-link.js");
const { Board } = await import("../board.js");
const ORIGIN = "https://neighbors.example";
const START = Date.parse("2026-12-20T10:00:00Z");
let clock = START;

class Storage {
  constructor() {
    this.values = new Map();
  }
  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }
  setItem(key, value) {
    this.values.set(key, String(value));
  }
  removeItem(key) {
    this.values.delete(key);
  }
}

/**
 * A relay, and phones: each with its own storage and device key. be(phone) makes the page that
 * phone's. net.up false makes the relay not answer; net.stale, once, answers a read with an
 * older record (another phone moved it on meanwhile).
 */
async function fresh() {
  clock = START;
  Custody.now = () => clock;
  RelayCustody.now = () => clock;
  const store = new MemoryRelayStore();
  const relay = new Relay(store, { issuers: {}, now: () => clock });
  const net = { up: true, stale: null };
  RelayLink.fetch = async (url, init) => {
    if (!net.up) {
      throw new TypeError("fetch failed");
    }
    const path = new URL(url).pathname + new URL(url).search;
    if (net.stale && init.method === "GET" && path.includes("/exchanges/")) {
      const body = { ok: true, chain: net.stale };
      net.stale = null;
      return { json: async () => body, headers: { get: () => null } };
    }
    const answer = await relay.handle(init.method, path, init.body ?? "");
    return { json: async () => answer.body, headers: { get: (name) => name === "date" ? new Date(clock).toUTCString() : null } };
  };
  const phone = () => ({ storage: new Storage(), keys: Custody.memoryKeyStore(), members: Custody.memoryKeyStore(), search: "", hash: "" });
  const be = (p) => {
    globalThis.location = { origin: ORIGIN, search: p.search, hash: p.hash, href: `${ORIGIN}/${p.search}${p.hash}` };
    globalThis.localStorage = p.storage;
    Object.assign(RelayLink, { stored: null, held: {}, refused: [], outboxStored: {}, keyStore: null, status: "alone" });
    Object.assign(Board, { keyStore: p.keys, memberStore: p.members, held: {}, refused: [], seen: new Map(), unopened: new Set(), joined: new Set() });
  };
  const room = async (...phones) => {
    be(phones[0]);
    const opened = await RelayLink.open([], await Board.me());
    assert.equal(opened.ok, true, opened.reason);
    // The room link, key and all, as the page shares it.
    const hash = await Board.newRoomKey(opened.room);
    for (const p of phones) {
      p.search = `?room=${opened.room}`;
      p.hash = hash;
    }
    return opened.room;
  };
  return { store, net, phone, be, room };
}

const events = (view) => view.moves.map((m) => m.event);

test("pet care: a neighbour offers, the poster picks them, it's done and confirmed, and the hours count", async () => {
  const { phone, be, room } = await fresh();
  const [ana, ben, cy] = [phone(), phone(), phone()];
  await room(ana, ben, cy);
  be(ana);
  const posted = await Board.post("pet_care", { care: "walk", pets: 1, days: 2 }, "Walks for an old dog, mornings.", 5);
  assert.equal(posted.ok, true, posted.reason);
  assert.equal(posted.exchange.summary, "Pet care: walk, 1 pet, 2 days");
  assert.deepEqual(events(posted.exchange), ["withdrawn"], "the poster can only withdraw before anyone offers");
  const id = posted.id;

  for (const p of [ben, cy]) {
    be(p);
    const seen = await Board.get(id);
    assert.ok(events(seen).includes("offer"));
    assert.equal(seen.text, "Walks for an old dog, mornings.", "a phone with the room link reads the words");
    assert.equal((await Board.act(id, "offer")).ok, true);
  }
  be(ben);
  const benKey = await Board.me();
  assert.equal((await Board.act(id, "done", { minutes: 30 })).code, "not_now", "nobody picked ben yet");

  be(ana);
  const picks = (await Board.get(id)).moves.filter((m) => m.event === "accepted");
  assert.equal(picks.length, 2, "one pick per offer");
  assert.equal((await Board.act(id, "accepted", {})).code, "pick_neighbour");
  assert.equal((await Board.act(id, "accepted", { taker_key: benKey })).ok, true);

  be(cy);
  assert.deepEqual(events(await Board.get(id)), [], "cy wasn't picked: nothing to do");
  be(ben);
  assert.deepEqual(events(await Board.get(id)).sort(), ["backed_out", "done"]);
  assert.equal((await Board.act(id, "done", { minutes: 45 })).ok, true);
  be(ana);
  const confirmed = await Board.act(id, "confirmed", {});
  assert.equal(confirmed.ok, true, confirmed.reason);
  assert.equal(confirmed.exchange.closed, true);
  assert.deepEqual(await Board.hours(), { given: 0, received: 45 });
  assert.equal((await Board.act(id, "rated", { stars: 5 })).ok, true);
  assert.equal((await Board.act(id, "rated", { stars: 4 })).code, "not_now", "each side rates once");
  be(ben);
  assert.deepEqual(await Board.hours(), { given: 45, received: 0 });
  assert.equal((await Board.list({ mine: true })).length, 1);
  be(cy);
  assert.equal((await Board.list({ mine: true })).length, 0, "an offer that wasn't picked isn't cy's exchange");
});

test("shifts: two neighbours want slot 1; the second is told which slots are left, even from an old read", async () => {
  const { net, phone, be, room } = await fresh();
  const [host, ben, cy] = [phone(), phone(), phone()];
  await room(host, ben, cy);
  be(host);
  const before = await Board.post("shifts", { task: "food_run", slots: 2 }, "", 3);
  const id = before.id;
  be(ben);
  assert.equal((await Board.act(id, "took", { slot: 1 })).ok, true);
  be(cy);
  // Cy's page read the post before ben took slot 1: the relay refuses, the board reads again.
  net.stale = (await Board.chainOf(id)).slice(0, 1);
  const late = await Board.act(id, "took", { slot: 1 });
  assert.equal(late.code, "pick_slot");
  assert.match(late.reason, /2 is open/);
  const took = await Board.act(id, "took", { slot: 2 });
  assert.equal(took.ok, true, took.reason);
  assert.equal(took.exchange.strands["slot:2"].taker, "you");
  assert.equal(took.exchange.strands["slot:1"].taker, "a neighbour");
});

test("sale: a claim nobody follows up lapses, and the next neighbour can claim it", async () => {
  const { phone, be, room } = await fresh();
  const [seller, ben, cy] = [phone(), phone(), phone()];
  await room(seller, ben, cy);
  be(seller);
  const id = (await Board.post("sale", { item: "furniture", free: true }, "A small bookcase.", 7)).id;
  be(ben);
  assert.equal((await Board.act(id, "taken")).ok, true);
  be(cy);
  assert.deepEqual(events(await Board.get(id)), [], "ben holds it");
  clock += 25 * 3600000;
  const view = await Board.get(id);
  assert.equal(view.lapsed, true);
  assert.ok(events(view).includes("taken"));
  assert.equal((await Board.act(id, "taken")).ok, true);
  be(ben);
  assert.equal((await Board.act(id, "backed_out", { reason: "cant_make_it" })).code, "not_now", "ben's lapsed claim is gone");
});

test("the relay is down: a post waits on the phone, shows on the board, and goes when the relay answers", async () => {
  const { net, phone, be, room } = await fresh();
  const [ana, ben] = [phone(), phone()];
  await room(ana, ben);
  be(ana);
  net.up = false;
  const posted = await Board.post("help", { task: "groceries" }, "Milk and bread, Thursday.", 2);
  assert.equal(posted.ok, true);
  assert.equal(posted.queued, true);
  assert.equal((await Board.list()).length, 1, "the waiting post is on this phone's board");
  net.up = true;
  assert.equal((await Board.list()).length, 1);
  assert.deepEqual(Board.outbox(), []);
  be(ben);
  const seen = await Board.list();
  assert.equal(seen.length, 1, "and in the room");
  assert.equal(seen[0].text, "Milk and bread, Thursday.", "its sealed words went with it");
});

test("posts are checked before they are signed, and their words never reach the relay", async () => {
  const { store, phone, be, room } = await fresh();
  const [ana, dee] = [phone(), phone()];
  await room(ana);
  dee.search = ana.search;
  be(ana);
  assert.equal((await Board.post("help", {}, "", 2)).code, "missing_field");
  assert.equal((await Board.post("help", { task: "babysitting" }, "", 2)).code, "bad_field");
  assert.equal((await Board.post("ride", { purpose: "work", seats: 2, cost_share: true, fare: 10 }, "", 2)).code, "bad_field", "a ride has no fare");
  assert.equal((await Board.post("childcare", {}, "", 2)).code, "bad_kind");
  assert.equal((await Board.post("help", { task: "yard" }, "", 31)).code, "bad_days");
  // The whole room reads a post's words: contact details wait for the private message.
  assert.equal((await Board.post("help", { task: "yard" }, "Leaves in the yard at 12 Example Lane", 2)).code, "contact_in_words");
  assert.equal((await Board.post("help", { task: "yard" }, "Leaves in the yard, call 555 010 0100", 2)).code, "contact_in_words");
  assert.equal((await Board.post("help", { task: "yard" }, "Leaves in the yard, mail ana@example.org", 2)).code, "contact_in_words");
  const words = "Leaves in the yard by the old shed, 2 hours either way";
  const posted = await Board.post("help", { task: "yard" }, words, 2);
  assert.equal(posted.ok, true, posted.reason);
  assert.equal(posted.exchange.text, words, "the poster's phone keeps the words");
  assert.ok(!JSON.stringify([...store.values.entries()]).includes("old shed"), "the relay holds only the hash and the sealed note");
  be(dee);
  const seen = await Board.get(posted.id);
  assert.equal(seen.text, null, "a phone given the room without its key can't read the words");
  assert.equal(seen.sealed, true);
  assert.ok(events(seen).includes("offer"), "but it can still offer on the post's fixed fields");
});

test("with no room the board works on this browser alone, and says offers need a room", async () => {
  const { phone, be } = await fresh();
  const ana = phone();
  be(ana);
  const posted = await Board.post("lend", { item: "tool", days: 3 }, "Ladder", 7);
  assert.equal(posted.ok, true);
  assert.equal((await Board.list()).length, 1);
  assert.equal((await Board.offer(posted.id)).code, "no_room");
});

test("private messages after a pick, and a new room key that leaves one phone out", async () => {
  const { store, phone, be, room } = await fresh();
  const [ana, ben, cy, dee] = [phone(), phone(), phone(), phone()];
  await room(ana, ben, cy, dee);
  be(ana);
  assert.equal(await Board.steward(), true, "the phone that opened the room is its steward");
  const id = (await Board.post("help", { task: "yard" }, "Rake and bags in the shed.", 3)).id;
  for (const p of [ben, cy, dee]) {
    be(p);
    assert.equal(await Board.steward(), false);
    await Board.list();
  }
  be(ben);
  await Board.act(id, "offer");
  const benKey = await Board.me();
  be(ana);
  assert.equal((await Board.act(id, "accepted", { taker_key: benKey })).ok, true);
  assert.deepEqual((await Board.get(id)).talk_with.map((t) => t.key), [benKey]);
  assert.equal((await Board.say(id, benKey, "The shed is round the left side.")).ok, true);

  be(ben);
  const anaKey = (await Board.get(id)).talk_with[0].key;
  const replied = await Board.say(id, anaKey, "Saturday morning works.");
  assert.equal(replied.ok, true, replied.reason);
  const thread = (await Board.talk(id))[0];
  assert.deepEqual(thread.messages.map((m) => [m.you, m.text]), [[false, "The shed is round the left side."], [true, "Saturday morning works."]]);
  be(cy);
  assert.deepEqual((await Board.get(id)).talk_with, [], "cy wasn't picked: no thread");
  assert.equal((await Board.say(id, anaKey, "hi")).code, "not_in_it");
  assert.deepEqual(await Board.talk(id), []);
  assert.ok(!JSON.stringify([...store.values]).includes("Saturday"), "the relay holds no message it can read");

  // Ana leaves dee out of a new room key; ben and cy get it.
  be(dee);
  const deeKey = await Board.me();
  be(ben);
  assert.equal((await Board.rotate([])).code, "not_steward");
  be(ana);
  const members = await Board.memberList();
  assert.equal(members.length, 4);
  const rotated = await Board.rotate([deeKey]);
  assert.equal(rotated.ok, true, rotated.reason);
  assert.deepEqual([rotated.epoch, rotated.members], [1, 3]);
  assert.match(Board.linkKey(), /^#k=[A-Za-z0-9_-]{43}&e=1&s=/, "the share link carries the new key");
  const later = (await Board.post("lend", { item: "tool", days: 2 }, "Long ladder, 4 m.", 3)).id;
  for (const p of [ben, cy]) {
    be(p);
    assert.equal((await Board.get(later)).text, "Long ladder, 4 m.", "a member kept reads the new post's words");
    assert.equal((await Board.get(id)).text, "Rake and bags in the shed.", "and the older ones");
  }
  be(dee);
  const seen = await Board.get(later);
  assert.equal(seen.text, null, "the phone left out can't read words sealed from then on");
  assert.equal(seen.sealed, true);
  assert.equal((await Board.get(id)).text, "Rake and bags in the shed.", "words it read before stay read");
});

test("reports go sealed to the steward, who reads a reported message as sent and can hide the post", async () => {
  const { store, phone, be, room } = await fresh();
  const [ana, ben, cy, dee] = [phone(), phone(), phone(), phone()];
  await room(ana, ben, cy, dee);
  for (const p of [ana, ben, cy, dee]) {
    be(p);
    await Board.list();
  }
  be(cy);
  const id = (await Board.post("help", { task: "yard" }, "Big hedge out front.", 3)).id;
  const cyKey = await Board.me();
  be(ben);
  await Board.act(id, "offer");
  const benKey = await Board.me();
  be(cy);
  assert.equal((await Board.act(id, "accepted", { taker_key: benKey })).ok, true);
  assert.equal((await Board.say(id, benKey, "Bring cash or don't bother coming.")).ok, true);

  be(ben);
  assert.equal((await Board.report(id, "rude")).code, "bad_reason");
  assert.equal((await Board.report(id, "scam", "", cyKey + "x")).code, "not_in_it");
  const sent = await Board.report(id, "scam", "Asked me for cash.", cyKey);
  assert.equal(sent.ok, true, sent.reason);
  be(dee);
  const deeKey = await Board.me();
  assert.equal((await Board.report(id, "spam")).ok, true, "anyone in the room can report a post");
  assert.equal((await Board.reports()).code, "not_steward");
  const held = JSON.stringify([...store.values]);
  assert.ok(!held.includes("Asked me for cash") && !held.includes("Bring cash"), "the relay holds no report it can read");
  assert.ok(!held.includes(`"key":"${benKey}","note"`), "nor who reported");

  be(ana);
  assert.equal((await Board.report(id, "spam")).code, "steward_self");
  const reports = await Board.reports();
  assert.deepEqual(reports.map((r) => [r.reason, r.note, r.by, r.message?.text ?? null]), [
    ["scam", "Asked me for cash.", Board.neighbour(benKey), "Bring cash or don't bother coming."],
    ["spam", "", Board.neighbour(deeKey), null],
  ]);
  assert.equal(reports[0].message.from, Board.neighbour(cyKey), "the message is cy's, as cy signed it");
  assert.equal((await Board.hide(id)).ok, true);
  assert.equal((await Board.reports())[0].hidden, true);

  be(dee);
  assert.equal((await Board.hide(id)).code, "not_steward");
  assert.ok(!(await Board.list()).some((v) => v.id === id), "a hidden post leaves the board");
  be(cy);
  assert.equal((await Board.list()).find((v) => v.id === id)?.hidden, true, "its poster still sees it, marked hidden");
});
