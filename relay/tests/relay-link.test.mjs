// The pages' link to the relay (sites/*/relay-link.js) against a real relay in this process:
// seats in join links, the outbox when the relay doesn't answer, and a new phone taking a
// site over with its recovery code.
// Run from the repo: node --test "relay/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { Relay, MemoryRelayStore } = await import("../relay.js");
const { Custody } = await import("../../sites/kitchen/custody.js");
const { RelayLink } = await import("../../sites/kitchen/relay-link.js");
const { Library: Kitchen, MemoryStore } = await import("../../sites/kitchen/library.js");
const META = JSON.parse(await readFile(new URL("../../sites/kitchen/agent-manifest.json", import.meta.url), "utf8")).slips;
const KITCHEN = META.issuer_origin;
const SHELTER = "https://shelter.example";
const START = Date.parse("2026-12-20T10:05:00Z");
let clock = START;

/**
 * One browser's storage.
 */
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
 * A relay, and a way to be one site's page in one browser, with the relay up or down.
 */
async function fresh() {
  clock = START;
  Custody.now = () => clock;
  Kitchen.storage = new MemoryStore();
  Kitchen.now = () => clock;
  Kitchen.SHARDS = new Map();
  Kitchen.loadShard = async (day) => JSON.parse(await readFile(new URL(`../../sites/kitchen/slips/${day}.json`, import.meta.url), "utf8"));
  const relay = new Relay(new MemoryRelayStore(), { issuers: { [KITCHEN]: META }, now: () => clock });
  // The relay's clock runs net.skew ms ahead of this phone's.
  const net = { up: true, skew: 0 };
  RelayLink.fetch = async (url, init) => {
    if (!net.up) {
      throw new TypeError("fetch failed");
    }
    const answer = await relay.handle(init.method, new URL(url).pathname + new URL(url).search, init.body ?? "");
    return { json: async () => answer.body, headers: { get: (name) => name === "date" ? new Date(clock + net.skew).toUTCString() : null } };
  };
  // Be a page: this origin, this link, this browser's storage. Static state is the page's.
  const be = (origin, search = "", storage = new Storage()) => {
    globalThis.location = { origin: origin, search: search, href: `${origin}/${search}` };
    globalThis.localStorage = storage;
    Object.assign(RelayLink, { stored: null, held: {}, refused: [], outboxStored: {}, keyStore: null, status: "alone" });
    return storage;
  };
  return { relay, net, be };
}

async function claimed() {
  const got = await Kitchen.checkout({ item_id: "roast-veg" });
  assert.equal(got.ok, true, got.reason);
  return got.slip;
}

test("the kitchen opens a room; a record sent with the relay down waits, then goes by itself", async () => {
  const { relay, net, be } = await fresh();
  be(KITCHEN);
  const opened = await RelayLink.open([SHELTER]);
  assert.equal(opened.ok, true);
  const link = RelayLink.joinLink(SHELTER);
  assert.match(link, new RegExp(`^${SHELTER}/\\?room=${opened.room}&seat=[A-Za-z0-9_-]{24}$`));
  const store = Custody.memoryKeyStore();
  const donor = await Custody.deviceKey(store);
  const chain = await Custody.append([await claimed()], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, donor);
  net.up = false;
  const sent = await RelayLink.push(chain);
  assert.equal(sent.queued, true);
  assert.equal(RelayLink.outbox().length, 1);
  assert.match(RelayLink.line(), /1 record waits on this phone/);
  net.up = true;
  await RelayLink.runs(null);
  assert.equal(RelayLink.outbox().length, 0, "the outbox sent it when the relay answered");
  const held = await relay.handle("GET", `/v1/rooms/${opened.room}/chains`);
  assert.deepEqual(held.body.chains.map((c) => c.state), ["offered"]);
  assert.match(RelayLink.recoveryCode(), /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
});

test("a card left with the relay down is signed again when it goes; a run another phone moved on is said", async () => {
  const { net, be } = await fresh();
  be(KITCHEN);
  const opened = await RelayLink.open([SHELTER]);
  const shelterLink = new URL(RelayLink.joinLink(SHELTER));
  const kitchenStore = Custody.memoryKeyStore();
  const chain = await Custody.append([await claimed()], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, await Custody.deviceKey(kitchenStore));
  assert.equal((await RelayLink.push(chain)).ok, true);
  be(SHELTER, shelterLink.search);
  assert.equal(RelayLink.room(), opened.room);
  const store = Custody.memoryKeyStore();
  net.up = false;
  const until = new Date(clock + 3 * 3600000).toISOString();
  assert.equal((await RelayLink.putSigned("cards", { from: SHELTER, to: KITCHEN, until, card: { takes: ["hot"] } }, store)).queued, true);
  clock += 20 * 60000;
  net.up = true;
  assert.equal(await RelayLink.flush(), 0);
  assert.deepEqual(RelayLink.refused, [], "signed again at send time, so not too old");
  // Two driver phones: this one accepted with the relay down; the other's accept got there first.
  be("https://driver.example", `?room=${opened.room}`);
  const mine = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const theirs = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  net.up = false;
  await RelayLink.push(mine);
  net.up = true;
  await RelayLink.inRoom("PUT", `/chains/${await Custody.hash(chain[0])}`, { chain: theirs });
  await RelayLink.flush();
  assert.equal(RelayLink.outbox().length, 0);
  assert.match(RelayLink.line(), /didn't take the record of roast-veg: another phone moved that run on first/);
});

test("the kitchen's tablet is lost: a new one takes over with the code, and the old code stops working", async () => {
  const { be } = await fresh();
  be(KITCHEN);
  const opened = await RelayLink.open([SHELTER]);
  const old = Custody.memoryKeyStore();
  const chain = await Custody.append([await claimed()], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, await Custody.deviceKey(old));
  assert.equal((await RelayLink.push(chain)).ok, true);
  const code = RelayLink.recoveryCode();
  // A new tablet, empty storage, the room's plain link.
  be(KITCHEN, `?room=${opened.room}`);
  const tablet = Custody.memoryKeyStore();
  assert.equal(RelayLink.recoveryCode(), null, "no seat, no code");
  assert.equal((await RelayLink.takeOver("AAAA-BBBB-CCCC", tablet)).code, "wrong_code");
  const taken = await RelayLink.takeOver(code.toLowerCase().replaceAll("-", " "), tablet);
  assert.equal(taken.ok, true, taken.reason);
  assert.notEqual(taken.code, code);
  assert.equal(RelayLink.recoveryCode(), taken.code);
  const status = await RelayLink.who();
  assert.equal(status.keys[KITCHEN], (await Custody.deviceKey(tablet)).public_x);
  assert.deepEqual(status.handovers.map((h) => h.origin), [KITCHEN]);
  assert.deepEqual(status.waiting, [SHELTER]);
  // The new tablet makes a fresh link for the shelter; the opener's link stops working.
  const first = new URL(`${SHELTER}/?room=${opened.room}&seat=x`);
  const made = await RelayLink.reissue([SHELTER], tablet);
  assert.equal(made.ok, true, made.reason);
  assert.notEqual(new URL(RelayLink.joinLink(SHELTER)).searchParams.get("seat"), first.searchParams.get("seat"));
  be("https://other.example", `?room=${opened.room}`);
  assert.equal((await RelayLink.takeOver(code, Custody.memoryKeyStore())).code, "no_recovery");
});

test("a link to another room keeps this one's seats, code and waiting records, and offers the way back", async () => {
  const { net, be } = await fresh();
  const storage = be(KITCHEN);
  const first = await RelayLink.open([SHELTER]);
  const store = Custody.memoryKeyStore();
  const chain = await Custody.append([await claimed()], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, await Custody.deviceKey(store));
  net.up = false;
  await RelayLink.push(chain);
  const code = RelayLink.recoveryCode();
  net.up = true;
  const second = await RelayLink.open([SHELTER]);
  // The same tablet opens the first room's plain link again.
  be(KITCHEN, `?room=${first.room}`, storage);
  assert.equal(RelayLink.previous(), second.room);
  assert.equal(RelayLink.recoveryCode(), code);
  assert.ok(RelayLink.seat(), "the first room's seat is still here");
  assert.equal(RelayLink.outbox().length, 1, "its waiting record waited for its own room");
  await RelayLink.flush();
  assert.equal(RelayLink.outbox().length, 0);
  be(KITCHEN, `?room=${second.room}`, storage);
  assert.equal(RelayLink.outbox().length, 0, "nothing of the first room goes to the second");
  assert.equal(RelayLink.previous(), first.room);
});

test("a phone whose clock is off the relay's is told", async () => {
  const { net, be } = await fresh();
  be(KITCHEN);
  await RelayLink.open([SHELTER]);
  await RelayLink.runs(null);
  assert.doesNotMatch(RelayLink.line(), /clock/);
  net.skew = 5 * 60000;
  await RelayLink.runs(null);
  assert.match(RelayLink.line(), /This phone's clock is 5 min behind the relay's/);
});

test("a switch to another room while the outbox sends leaves the rest waiting for its own room", async () => {
  const { relay, net, be } = await fresh();
  const storage = be(KITCHEN);
  const second = await RelayLink.open([SHELTER]);
  const first = await RelayLink.open([SHELTER]);
  const store = Custody.memoryKeyStore();
  const donor = await Custody.deviceKey(store);
  net.up = false;
  for (const item_id of ["roast-veg", "chicken-rice", "bread"]) {
    const got = await Kitchen.checkout({ item_id });
    assert.equal(got.ok, true, got.reason);
    await RelayLink.push(await Custody.append([got.slip], "offered", { to: SHELTER, kind: ["hot"], portions: 10 }, donor));
  }
  assert.equal(RelayLink.outbox().length, 3);
  net.up = true;
  // The page moves to the other room's link while the first record is on its way.
  const fetch = RelayLink.fetch;
  RelayLink.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (init.method === "PUT" && RelayLink.room() === first.room) {
      be(KITCHEN, `?room=${second.room}`, storage);
    }
    return answer;
  };
  await RelayLink.flush();
  RelayLink.fetch = fetch;
  const held = async (room) => (await relay.handle("GET", `/v1/rooms/${room}/chains`)).body.chains.length;
  assert.equal(await held(first.room), 1, "the record on its way went to its own room");
  assert.equal(await held(second.room), 0, "nothing of the first room went to the second");
  assert.equal(RelayLink.outbox(first.room).length, 2, "the rest still wait for the first room");
  assert.equal(RelayLink.outbox(second.room).length, 0);
});

test("the outbox holds at most 50, says what it dropped, and says when the browser won't store it", async () => {
  const { be } = await fresh();
  const storage = be(KITCHEN);
  await RelayLink.open([SHELTER]);
  for (let n = 0; n < 52; n++) {
    RelayLink.queue({ kind: "marks", body: { site: KITCHEN, lot_key: `lot-${n}`, mark: "gone" } });
  }
  assert.equal(RelayLink.outbox().length, 50);
  assert.equal(RelayLink.outbox()[0].body.lot_key, "lot-2", "the oldest went first");
  assert.equal(RelayLink.refused.length, 2);
  assert.match(RelayLink.refused[0].reason, /oldest was dropped/);
  // The same mark again replaces the one waiting, as it would at the relay.
  RelayLink.queue({ kind: "marks", body: { site: KITCHEN, lot_key: "lot-9", mark: "gone" } });
  assert.equal(RelayLink.outbox().length, 50);
  assert.notEqual(RelayLink.outboxStored[RelayLink.room()], false);
  storage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  RelayLink.queue({ kind: "marks", body: { site: KITCHEN, lot_key: "lot-x", mark: "gone" } });
  assert.equal(RelayLink.outboxStored[RelayLink.room()], false);
  assert.match(RelayLink.line(), /This browser won't store them, so keep this page open until they go/);
});

test("a recovery code typed wrong in shape is told so, before anything goes to the relay", async () => {
  const { be } = await fresh();
  be(KITCHEN);
  const opened = await RelayLink.open([SHELTER]);
  be(KITCHEN, `?room=${opened.room}`);
  let asked = 0;
  const fetch = RelayLink.fetch;
  RelayLink.fetch = async (url, init) => (asked++, fetch(url, init));
  for (const typed of ["", "ABCD-EFGH", "ABCD-EFGH-IJK1", "ABCD-EFGH-JK23-X"]) {
    const answer = await RelayLink.takeOver(typed, Custody.memoryKeyStore());
    assert.equal(answer.code, "bad_code", typed);
    assert.match(answer.reason, /12 letters and digits/);
  }
  assert.equal(asked, 0);
});

test("a takeover whose answer was lost goes again with the same new code, so the phone knows the code the relay keeps", async () => {
  const { relay, be } = await fresh();
  be(KITCHEN);
  const opened = await RelayLink.open([SHELTER]);
  const chain = await Custody.append([await claimed()], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, await Custody.deviceKey(Custody.memoryKeyStore()));
  assert.equal((await RelayLink.push(chain)).ok, true);
  const code = RelayLink.recoveryCode();
  be(KITCHEN, `?room=${opened.room}`);
  const tablet = Custody.memoryKeyStore();
  // The relay does the takeover, but its answer never reaches the tablet.
  const fetch = RelayLink.fetch;
  RelayLink.fetch = async (url, init) => {
    await fetch(url, init);
    throw new TypeError("fetch failed");
  };
  assert.equal((await RelayLink.takeOver(code, tablet)).code, "offline");
  RelayLink.fetch = fetch;
  const again = await RelayLink.takeOver(code, tablet);
  assert.equal(again.ok, true, again.reason);
  // The code the tablet now shows is the one the relay keeps: a third phone takes over with it.
  be(KITCHEN, `?room=${opened.room}`);
  clock += 1000;
  const third = await RelayLink.takeOver(again.code, Custody.memoryKeyStore());
  assert.equal(third.ok, true, third.reason);
  assert.equal((await relay.handle("GET", `/v1/rooms/${opened.room}`)).body.handovers.length, 2);
});

test("a shorter record of a run doesn't replace a longer one waiting in the outbox", async () => {
  const { be } = await fresh();
  be(KITCHEN);
  await RelayLink.open([SHELTER]);
  const offered = await Custody.append([await claimed()], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, await Custody.deviceKey(Custody.memoryKeyStore()));
  const accepted = await Custody.append(offered, "accepted", {}, await Custody.newDeviceKey());
  const id = await Custody.hash(offered[0]);
  RelayLink.queue({ kind: "chain", id, chain: accepted });
  RelayLink.queue({ kind: "chain", id, chain: offered });
  assert.deepEqual(RelayLink.outbox().map((item) => item.chain.length), [3]);
});
