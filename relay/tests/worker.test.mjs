// The Worker's Durable Object on a fake storage: it answers through relay.js, one request at a
// time, limits writes, and its alarm deletes ended rooms with everything in them.
// Run from the repo: node --test "relay/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { RelayRooms } = await import("../worker.js");

/**
 * Durable Object storage in memory: get, put, delete (one key or many), list by prefix, alarm.
 */
class FakeStorage {
  constructor() {
    this.values = new Map();
    this.alarmAt = null;
  }

  async get(key) {
    return this.values.has(key) ? structuredClone(this.values.get(key)) : undefined;
  }

  async put(key, value) {
    this.values.set(key, structuredClone(value));
  }

  async delete(keys) {
    for (const key of [keys].flat()) this.values.delete(key);
  }

  async list({ prefix }) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => [key, structuredClone(value)]));
  }

  async getAlarm() {
    return this.alarmAt;
  }

  async setAlarm(at) {
    this.alarmAt = at;
  }
}

const fresh = () => {
  const storage = new FakeStorage();
  return { storage, rooms: new RelayRooms({ storage }, { RELAY_ISSUERS: "{}" }) };
};
const call = (rooms, method, path, body, ip = "192.0.2.1") => rooms.fetch(new Request(`https://relay.example${path}`, { method, body, headers: { "cf-connecting-ip": ip } }));

test("opens a room, answers through relay.js, and sets the sweep alarm", async () => {
  const { storage, rooms } = fresh();
  const opened = await call(rooms, "POST", "/v1/rooms");
  assert.equal(opened.status, 201);
  assert.equal(opened.headers.get("access-control-allow-origin"), "*");
  const { id } = await opened.json();
  assert.ok(storage.alarmAt > Date.now());
  const room = await (await call(rooms, "GET", `/v1/rooms/${id}`)).json();
  assert.equal(room.ok, true);
  assert.equal((await call(rooms, "GET", "/v1/rooms/nosuchroom")).status, 404);
  assert.equal((await call(rooms, "OPTIONS", "/v1/rooms")).status, 204);
});

test("refuses too many writes, reads or new rooms from one address, and too big a record", async () => {
  const { rooms } = fresh();
  for (let i = 0; i < 5; i += 1) assert.equal((await call(rooms, "POST", "/v1/rooms")).status, 201);
  assert.equal((await call(rooms, "POST", "/v1/rooms")).status, 429, "five new rooms an hour from one address");
  assert.equal((await call(rooms, "POST", "/v1/rooms", undefined, "192.0.2.2")).status, 201);
  const { id } = await (await call(rooms, "POST", "/v1/rooms", undefined, "192.0.2.3")).json();
  assert.equal((await call(rooms, "PUT", `/v1/rooms/${id}/cards`, "x".repeat(70000), "192.0.2.3")).status, 413);
  for (let i = 0; i < 98; i += 1) await call(rooms, "PUT", `/v1/rooms/${id}/cards`, "{}", "192.0.2.3");
  assert.equal((await call(rooms, "PUT", `/v1/rooms/${id}/cards`, "{}", "192.0.2.3")).status, 429, "100 writes a minute");
  for (let i = 0; i < 600; i += 1) await call(rooms, "GET", `/v1/rooms/${id}`, undefined, "192.0.2.4");
  assert.equal((await call(rooms, "GET", `/v1/rooms/${id}`, undefined, "192.0.2.4")).status, 429, "600 reads a minute");
  assert.equal((await call(rooms, "GET", `/v1/rooms/${id}`, undefined, "192.0.2.5")).status, 200);
});

test("one IPv6 line counts once: every address in a /64 shares its limits", async () => {
  const { rooms } = fresh();
  // One machine on a /64 can use any of its 2^64 addresses; counted one by one, it could open
  // every room the relay holds in minutes and keep judges out for a week.
  const line = ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:0DB8:0001:0002:ffff:0:0:3", "2001:db8:1:2:aaaa::4", "2001:db8:1:2:1:2:3:4"];
  for (const ip of line) assert.equal((await call(rooms, "POST", "/v1/rooms", undefined, ip)).status, 201);
  assert.equal((await call(rooms, "POST", "/v1/rooms", undefined, "2001:db8:1:2:9::9")).status, 429, "the sixth room from the same /64");
  assert.equal((await call(rooms, "POST", "/v1/rooms", undefined, "2001:db8:1:3::1")).status, 201, "the next /64 is someone else");
  assert.equal((await call(rooms, "POST", "/v1/rooms", undefined, "::1")).status, 201);
});

test("a full relay makes way: the address holding the most rooms loses its oldest", async () => {
  const { Relay } = await import("../relay.js");
  const { rooms } = fresh();
  const max = Relay.RULES.max_open_rooms;
  Relay.RULES.max_open_rooms = 6;
  // Every room opens in the same millisecond, and each new room id sorts before the last, so
  // neither opened_at nor storage order can stand in for the order the rooms were opened.
  rooms.relay.now = () => Date.parse("2027-01-12T12:00:00Z");
  const random = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  let next = 31;
  globalThis.crypto.getRandomValues = (bytes) => (bytes.length === 10 ? bytes.fill(next--) : random(bytes));
  try {
    // One address opens five rooms over time; a neighbour opens one; the relay is full.
    const hog = [];
    for (let i = 0; i < 5; i += 1) hog.push((await (await call(rooms, "POST", "/v1/rooms", undefined, "198.51.100.7")).json()).id);
    const neighbour = (await (await call(rooms, "POST", "/v1/rooms", undefined, "198.51.100.8")).json()).id;
    // A judge arriving now still gets a room, and it costs the biggest holder its oldest room.
    const judge = await call(rooms, "POST", "/v1/rooms", undefined, "203.0.113.20");
    assert.equal(judge.status, 201, "a newcomer gets a room on a full relay");
    assert.equal((await call(rooms, "GET", `/v1/rooms/${hog[0]}`, undefined, "203.0.113.21")).status, 404, "the hog's oldest room ended");
    for (const id of [...hog.slice(1), neighbour]) assert.equal((await call(rooms, "GET", `/v1/rooms/${id}`, undefined, "203.0.113.21")).status, 200);
    // Once no address holds more than one room, a full relay says busy rather than take one.
    // The hog has four rooms left: three more newcomers take three of them, down to one.
    for (let i = 0; i < 3; i += 1) assert.equal((await call(rooms, "POST", "/v1/rooms", undefined, `203.0.113.${30 + i}`)).status, 201);
    const busy = await call(rooms, "POST", "/v1/rooms", undefined, "203.0.113.40");
    assert.equal(busy.status, 429);
    assert.equal((await busy.json()).code, "relay_busy");
    assert.equal((await call(rooms, "GET", `/v1/rooms/${neighbour}`, undefined, "203.0.113.21")).status, 200, "a one-room neighbour is never the one to go");
  } finally {
    Relay.RULES.max_open_rooms = max;
    globalThis.crypto.getRandomValues = random;
  }
});

test("past the addresses it can track, the relay says busy instead of forgetting counts", async () => {
  const { rooms } = fresh();
  for (let i = 0; i < 20000; i += 1) rooms.counts.set(`read|198.51.100.${i}`, { window: Math.floor(Date.now() / 60000), windowMs: 60000, count: 1 });
  assert.equal((await call(rooms, "GET", "/v1/rooms/nosuchroom", undefined, "203.0.113.9")).status, 429);
  assert.equal(rooms.counts.size, 20000, "no count was dropped");
});

test("an error inside the relay answers 500 with a fixed message, not the error's text", async () => {
  const { rooms } = fresh();
  rooms.relay.handle = async () => {
    throw new Error("internal detail /srv/secret");
  };
  const quiet = console.error;
  console.error = () => {};
  const answer = await call(rooms, "GET", "/v1/rooms/nosuchroom");
  console.error = quiet;
  assert.equal(answer.status, 500);
  assert.doesNotMatch(await answer.text(), /internal detail|secret/);
});

test("the alarm deletes ended rooms with what is in them and keeps open ones", async () => {
  const { storage, rooms } = fresh();
  const { id: old } = await (await call(rooms, "POST", "/v1/rooms")).json();
  const { id: open } = await (await call(rooms, "POST", "/v1/rooms")).json();
  const ended = await storage.get(`room/${old}`);
  await storage.put(`room/${old}`, { ...ended, expires_at: new Date(Date.now() - 1).toISOString() });
  await storage.put(`${old}/card/a`, { x: 1 });
  await storage.put(`${open}/card/a`, { x: 1 });
  storage.alarmAt = null;
  await rooms.alarm();
  assert.equal(await storage.get(`room/${old}`), undefined);
  assert.equal(await storage.get(`${old}/card/a`), undefined);
  assert.ok(await storage.get(`room/${open}`));
  assert.ok(await storage.get(`${open}/card/a`));
  assert.ok(storage.alarmAt, "comes back while a room is open");
});

test("two accepts sent at the same moment: one holds the run, the other gets 409", async () => {
  const { readFile } = await import("node:fs/promises");
  const { Custody } = await import("../../sites/kitchen/custody.js");
  const { Library: Kitchen, MemoryStore } = await import("../../sites/kitchen/library.js");
  const meta = JSON.parse(await readFile(new URL("../../sites/kitchen/agent-manifest.json", import.meta.url), "utf8")).slips;
  const at = Date.parse("2026-12-20T10:05:00Z");
  Custody.now = () => at;
  Kitchen.storage = new MemoryStore();
  Kitchen.now = () => at;
  Kitchen.SHARDS = new Map();
  Kitchen.loadShard = async (day) => JSON.parse(await readFile(new URL(`../../sites/kitchen/slips/${day}.json`, import.meta.url), "utf8"));
  const storage = new FakeStorage();
  const rooms = new RelayRooms({ storage }, { RELAY_ISSUERS: JSON.stringify({ [meta.issuer_origin]: meta }) });
  rooms.relay.now = () => at;
  const { id: room, seats } = await (await call(rooms, "POST", "/v1/rooms", JSON.stringify({ sites: [meta.issuer_origin] }))).json();
  const claimed = await Kitchen.checkout({ item_id: "roast-veg" });
  const chain = await Custody.append([claimed.slip], "offered", { to: "https://shelter.example", kind: ["hot"], portions: 40 }, await Custody.newDeviceKey());
  const path = `/v1/rooms/${room}/chains/${await Custody.hash(claimed.slip)}`;
  assert.equal((await call(rooms, "PUT", path, JSON.stringify({ chain, seat: seats[meta.issuer_origin] }))).status, 201);
  const one = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const two = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const statuses = (await Promise.all([one, two].map((c) => call(rooms, "PUT", path, JSON.stringify({ chain: c }))))).map((r) => r.status);
  assert.deepEqual(statuses.sort(), [200, 409]);
});
