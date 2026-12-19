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
  const phone = () => ({ storage: new Storage(), keys: Custody.memoryKeyStore(), search: "", hash: "" });
  const be = (p) => {
    globalThis.location = { origin: ORIGIN, search: p.search, hash: p.hash, href: `${ORIGIN}/${p.search}${p.hash}` };
    globalThis.localStorage = p.storage;
    Object.assign(RelayLink, { stored: null, held: {}, refused: [], outboxStored: {}, keyStore: null, status: "alone" });
    Object.assign(Board, { keyStore: p.keys, held: {}, refused: [], seen: new Map(), unopened: new Set() });
  };
  const room = async (...phones) => {
    be(phones[0]);
    const opened = await RelayLink.open([]);
    assert.equal(opened.ok, true, opened.reason);
    // The room link, key and all, as the page shares it.
    const hash = `#k=${Board.newRoomKey(opened.room)}`;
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
  const words = "Leaves in the yard at 12 Example Lane, call 555-0100";
  const posted = await Board.post("help", { task: "yard" }, words, 2);
  assert.equal(posted.ok, true);
  assert.equal(posted.exchange.text, words, "the poster's phone keeps the words");
  assert.ok(!JSON.stringify([...store.values.entries()]).includes("Example Lane"), "the relay holds only the hash and the sealed note");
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
