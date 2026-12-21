// Neighbour exchanges through the relay: offers beside the post, the poster's pick holds, the
// first claim on a sale holds, a lapsed ride reopens, each phone lists its own exchanges, and a
// post's words are kept sealed: the relay checks who wrote them but can't read them.
// Run from the repo: node --test "relay/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Relay, MemoryRelayStore } = await import("../relay.js");
const { Exchange } = await import("../../protocol/exchange.js");
const { Custody } = await import("../../sites/kitchen/custody.js");
const START = Date.parse("2026-12-20T10:00:00Z");
let clock = START;

async function fresh() {
  clock = START;
  Custody.now = () => clock;
  const relay = new Relay(new MemoryRelayStore(), { issuers: {}, now: () => clock });
  const room = (await relay.handle("POST", "/v1/rooms")).body.id;
  const call = async (method, path, body) => relay.handle(method, `/v1/rooms/${room}${path}`, body === undefined ? "" : JSON.stringify(body));
  return { call, relay, room };
}
const until = () => new Date(clock + 2 * 86400000).toISOString();
const keys = () => Promise.all([0, 1, 2].map(() => Custody.newDeviceKey()));

test("lend: two neighbours offer, the lender picks one, and the item goes out and back", async () => {
  const { call } = await fresh();
  const [lender, ana, ben] = await keys();
  let chain = await Exchange.post("lend", { item: "tool", days: 2 }, until(), lender);
  const id = await Custody.hash(chain[0]);
  assert.equal((await call("PUT", `/exchanges/${id}`, { chain })).status, 201);
  for (const neighbour of [ana, ben]) {
    assert.equal((await call("PUT", `/offers?post=${id}`, await Exchange.offer(chain[0], neighbour))).status, 201);
  }
  assert.equal((await call("PUT", `/offers?post=${id}`, await Exchange.offer(chain[0], lender))).body.code, "bad_offer", "the lender can't offer on their own post");
  const offers = (await call("GET", `/offers?post=${id}`)).body.offers;
  assert.equal(offers.length, 2);
  chain = await Exchange.append(chain, "accepted", { taker_key: offers.find((o) => o.key === ben.public_x).key }, lender);
  assert.equal((await call("PUT", `/exchanges/${id}`, { chain })).status, 200);
  assert.equal((await call("PUT", `/offers?post=${id}`, await Exchange.offer(chain[0], await Custody.newDeviceKey()))).body.code, "closed");
  chain = await Exchange.append(chain, "handed_over", {}, ben);
  chain = await Exchange.append(chain, "returned", { condition: "as_lent" }, lender);
  const done = await call("PUT", `/exchanges/${id}`, { chain });
  assert.equal(done.body.state, "returned");
  assert.deepEqual((await call("GET", `/exchanges?key=${encodeURIComponent(ben.public_x)}`)).body.exchanges.map((e) => e.state), ["returned"]);
  assert.deepEqual((await call("GET", `/exchanges?key=${encodeURIComponent(ana.public_x)}`)).body.exchanges, [], "an offer that wasn't picked isn't in the exchange");
});

test("sale: two neighbours claim at once; the first holds it and the second gets the winner", async () => {
  const { call } = await fresh();
  const [seller, ana, ben] = await keys();
  const post = await Exchange.post("sale", { item: "furniture", free: true }, until(), seller);
  const id = await Custody.hash(post[0]);
  await call("PUT", `/exchanges/${id}`, { chain: post });
  const first = await Exchange.append(post, "taken", {}, ana);
  const second = await Exchange.append(post, "taken", {}, ben);
  assert.equal((await call("PUT", `/exchanges/${id}`, { chain: first })).status, 200);
  const lost = await call("PUT", `/exchanges/${id}`, { chain: second });
  assert.equal(lost.status, 409);
  assert.equal(lost.body.chain[1].key, ana.public_x);
});

test("ride: an acceptance with no meeting lapses after an hour and the driver can pick again", async () => {
  const { call } = await fresh();
  const [rider, noShow, next] = await keys();
  const post = await Exchange.post("ride", { purpose: "medical", seats: 1, cost_share: true }, until(), rider);
  const id = await Custody.hash(post[0]);
  await call("PUT", `/exchanges/${id}`, { chain: post });
  await call("PUT", `/exchanges/${id}`, { chain: await Exchange.append(post, "accepted", { taker_key: noShow.public_x }, rider) });
  clock += 50 * 60000;
  const early = await Exchange.append(post, "accepted", { taker_key: next.public_x }, rider);
  assert.equal((await call("PUT", `/exchanges/${id}`, { chain: early })).status, 409, "not lapsed yet");
  clock += 11 * 60000;
  assert.equal((await call("GET", `/exchanges/${id}`)).body.lapsed, true);
  const again = await Exchange.append(post, "accepted", { taker_key: next.public_x }, rider);
  const taken = await call("PUT", `/exchanges/${id}`, { chain: again });
  assert.equal(taken.status, 200, taken.body.reason);
  assert.deepEqual(taken.body.keys, [rider.public_x, next.public_x]);
});

test("the relay refuses a post with a field it doesn't list, and a record under the wrong id", async () => {
  const { call } = await fresh();
  const [rider] = await keys();
  const fare = await Exchange.post("ride", { purpose: "work", fare: 20 }, until(), rider);
  assert.equal((await call("PUT", `/exchanges/${await Custody.hash(fare[0])}`, { chain: fare })).body.code, "bad_field");
  const fine = await Exchange.post("ride", { purpose: "work" }, until(), rider);
  assert.equal((await call("PUT", `/exchanges/${"0".repeat(64)}`, { chain: fine })).body.code, "wrong_id");
});

test("shifts and rings: every slot taker and every ring member finds the chain, and a slot race rebases", async () => {
  const { call } = await fresh();
  const [poster, ana, ben] = await keys();
  let chain = await Exchange.post("shifts", { task: "meal", slots: 3 }, until(), poster);
  const id = await Custody.hash(chain[0]);
  await call("PUT", `/exchanges/${id}`, { chain });
  const anaTook = await Exchange.append(chain, "took", { slot: 1 }, ana);
  const benTook = await Exchange.append(chain, "took", { slot: 1 }, ben);
  assert.equal((await call("PUT", `/exchanges/${id}`, { chain: anaTook })).status, 200);
  const lost = await call("PUT", `/exchanges/${id}`, { chain: benTook });
  assert.equal(lost.status, 409, "slot 1 went to the first taker");
  assert.equal((await Exchange.verify(await Exchange.append(lost.body.chain, "took", { slot: 1 }, ben))).code, "out_of_order");
  chain = await Exchange.append(lost.body.chain, "took", { slot: 2 }, ben);
  assert.equal((await call("PUT", `/exchanges/${id}`, { chain })).status, 200, "ben takes the next slot on the winning chain");
  for (const person of [poster, ana, ben]) {
    assert.deepEqual((await call("GET", `/exchanges?key=${person.public_x}`)).body.exchanges.map((e) => e.id), [id]);
  }
  const legs = [
    { from: poster.public_x, to: ana.public_x, item: "tool" },
    { from: ana.public_x, to: ben.public_x, item: "books" },
    { from: ben.public_x, to: poster.public_x, item: "kitchen" },
  ];
  const ring = await Exchange.post("ring", { legs }, until(), poster);
  const ringId = await Custody.hash(ring[0]);
  assert.equal((await call("PUT", `/exchanges/${ringId}`, { chain: ring })).status, 201);
  assert.equal((await call("GET", `/exchanges?key=${ben.public_x}`)).body.exchanges.length, 2, "ben is in the ring before joining");
});

test("words: the poster's sealed note is kept beside the post, and the relay holds no plain words", async () => {
  const store = new MemoryRelayStore();
  clock = START;
  Custody.now = () => clock;
  const relay = new Relay(store, { issuers: {}, now: () => clock });
  const room = (await relay.handle("POST", "/v1/rooms")).body.id;
  const call = async (method, path, body) => relay.handle(method, `/v1/rooms/${room}${path}`, body === undefined ? "" : JSON.stringify(body));
  const [poster, ana] = await keys();
  const text = "Ladder by the shed, blue door.";
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const chain = await Exchange.post("lend", { item: "tool", days: 2, text_hash: hash }, until(), poster);
  const id = await Custody.hash(chain[0]);
  const roomKey = crypto.getRandomValues(new Uint8Array(32));
  const note = await Exchange.words(chain[0], text, roomKey, poster);
  assert.equal((await call("PUT", `/words?post=${id}`, note)).body.code, "no_exchange", "words wait for their post");
  await call("PUT", `/exchanges/${id}`, { chain });
  assert.equal((await call("GET", `/words?post=${id}`)).status, 404);
  assert.equal((await call("PUT", `/words?post=${id}`, await Exchange.words(chain[0], text, roomKey, ana))).body.code, "bad_words", "only the poster");
  assert.equal((await call("PUT", `/words?post=${id}`, note)).status, 201);
  const read = await call("GET", `/words?post=${id}`);
  assert.equal(await Exchange.openWords(read.body.note, chain[0], roomKey), text);
  const plain = await Exchange.post("sale", { item: "furniture", free: true }, until(), poster);
  const plainId = await Custody.hash(plain[0]);
  assert.equal((await call("PUT", `/exchanges/${plainId}`, { chain: plain })).status, 201);
  assert.equal((await call("PUT", `/words?post=${plainId}`, { ...note, words: plainId })).body.code, "bad_words", "a post without words takes none");
  const held = JSON.stringify([...store.values]);
  assert.ok(held.includes(note.env.ct), "the sealed note is what's kept");
  assert.ok(!held.includes("Ladder") && !held.includes("blue door"), "the relay never holds the words");
  clock += 60000;
  const newKey = crypto.getRandomValues(new Uint8Array(32));
  assert.equal((await call("PUT", `/words?post=${id}`, await Exchange.words(chain[0], text, newKey, poster, 1))).status, 201);
  assert.equal((await call("PUT", `/words?post=${id}`, note)).body.code, "stale", "older words sent again don't replace newer ones");
  assert.equal(await Exchange.openWords((await call("GET", `/words?post=${id}`)).body.note, chain[0], newKey), text);
});

test("members, talk and room keys: the relay checks who may write, and holds nothing it can read", async () => {
  const store = new MemoryRelayStore();
  clock = START;
  Custody.now = () => clock;
  const relay = new Relay(store, { issuers: {}, now: () => clock });
  const room = (await relay.handle("POST", "/v1/rooms")).body.id;
  const call = async (method, path, body) => relay.handle(method, `/v1/rooms/${room}${path}`, body === undefined ? "" : JSON.stringify(body));
  const [poster, ben, dee] = await keys();
  const [posterM, benM, deeM] = await Promise.all([0, 1, 2].map(() => Exchange.newMemberKey()));
  const cards = [await Exchange.member(posterM, poster), await Exchange.member(benM, ben), await Exchange.member(deeM, dee)];
  for (const card of cards) {
    assert.equal((await call("PUT", "/members", card)).status, 201);
  }
  assert.equal((await call("PUT", "/members", { ...cards[1], key: dee.public_x })).body.code, "bad_member");
  assert.equal((await call("GET", "/members")).body.members.length, 3);

  let chain = await Exchange.post("help", { task: "yard" }, until(), poster);
  const id = await Custody.hash(chain[0]);
  await call("PUT", `/exchanges/${id}`, { chain });
  assert.equal((await call("PUT", `/talk?post=${id}`, await Exchange.talk(chain[0], cards[1], "hello", posterM, poster))).body.code, "bad_talk", "nobody is picked yet");
  chain = await Exchange.append(chain, "accepted", { taker_key: ben.public_x }, poster);
  await call("PUT", `/exchanges/${id}`, { chain });
  assert.equal((await call("PUT", `/talk?post=${id}`, await Exchange.talk(chain[0], cards[1], "Gate code is on the note.", posterM, poster))).status, 201);
  clock += 1000;
  assert.equal((await call("PUT", `/talk?post=${id}`, await Exchange.talk(chain[0], cards[0], "Thanks!", benM, ben))).status, 201);
  assert.equal((await call("PUT", `/talk?post=${id}`, await Exchange.talk(chain[0], cards[0], "me too", deeM, dee))).body.code, "bad_talk", "dee isn't in it");
  const talk = (await call("GET", `/talk?post=${id}`)).body.talk;
  assert.deepEqual(await Promise.all(talk.map((n) => Exchange.openTalk(n, chain[0], benM, cards[0]))), ["Gate code is on the note.", "Thanks!"]);

  const roomKey = crypto.getRandomValues(new Uint8Array(32));
  // A room opened without a steward takes no room key from anyone: whoever sent first would be it.
  assert.equal((await call("PUT", "/room-keys", await Exchange.roomKey(room, 1, roomKey, cards, deeM, dee))).body.code, "not_steward", "no steward named, none taken");
  assert.equal((await call("PUT", "/hidden", await Exchange.hide(id, dee))).body.code, "not_steward");
  assert.equal((await call("GET", "/room-keys")).body.keys.length, 0);

  // A room opened with its steward named: a stranger's key, even sent first, isn't the steward's.
  const named = (await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [], steward: poster.public_x }))).body.id;
  const inNamed = async (body) => relay.handle("PUT", `/v1/rooms/${named}/room-keys`, JSON.stringify(body));
  assert.equal((await inNamed(await Exchange.roomKey(named, 1, roomKey, cards, deeM, dee))).body.code, "not_steward", "dee came first but isn't the steward");
  assert.equal((await inNamed(await Exchange.roomKey(named, 2, roomKey, cards, posterM, poster))).body.code, "wrong_epoch");
  assert.equal((await inNamed(await Exchange.roomKey(named, 1, roomKey, cards.slice(0, 2), posterM, poster))).status, 201);
  assert.equal((await relay.handle("GET", `/v1/rooms/${named}/room-keys`)).body.keys.length, 1);
  assert.equal((await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [], steward: "not a key" }))).body.code, "bad_steward");

  const held = JSON.stringify([...store.values]);
  assert.ok(!held.includes("Gate code") && !held.includes("Thanks!"), "the relay never holds a message it can read");
});

test("reports and hidden posts: the relay keeps reports it can't read, and takes a hide only from the steward", async () => {
  clock = START;
  Custody.now = () => clock;
  const store = new MemoryRelayStore();
  const relay = new Relay(store, { issuers: {}, now: () => clock });
  const [steward, poster, other] = await keys();
  const stewardM = await Exchange.newMemberKey();
  const room = (await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [], steward: steward.public_x }))).body.id;
  const call = async (method, path, body) => relay.handle(method, `/v1/rooms/${room}${path}`, body === undefined ? "" : JSON.stringify(body));
  const chain = await Exchange.post("help", { task: "yard" }, until(), poster);
  const id = await Custody.hash(chain[0]);
  await call("PUT", `/exchanges/${id}`, { chain });

  const report = await Exchange.report(chain[0], "spam", "Same post every day.", await Exchange.member(stewardM, steward), other);
  assert.equal((await call("PUT", "/reports", report)).status, 201);
  assert.equal((await call("PUT", "/reports", { ...report, by: other.public_x })).body.code, "bad_report", "a report carries nothing more");
  assert.equal((await call("PUT", "/reports", { ...report, at: new Date(clock - 3600000).toISOString() })).body.code, "bad_time");
  const kept = (await call("GET", "/reports")).body.reports;
  assert.equal(kept.length, 1);
  assert.equal((await Exchange.openReport(kept[0], stewardM, steward.public_x)).note, "Same post every day.");
  assert.ok(!JSON.stringify([...store.values]).includes("Same post"), "the relay can't read it");

  assert.equal((await call("PUT", "/hidden", await Exchange.hide(id, other))).body.code, "not_steward");
  assert.equal((await call("PUT", "/hidden", await Exchange.hide(id, steward))).status, 201);
  assert.deepEqual((await call("GET", "/hidden")).body.hidden.map((n) => n.hide), [id]);
});

test("a stranger's reports fill the report list, never the room: a real post still goes in", async () => {
  const { relay, call, room: id } = await fresh();
  const room = await relay.store.get(`room/${id}`);
  const at = new Date(clock).toISOString();
  const sent = [];
  for (let i = 0; i < 60; i += 1) {
    sent.push((await call("PUT", "/reports", { member: String(i).padStart(7, "0") + "A".repeat(80), at: at, env: { ct: "x".repeat(11000) } })).status);
  }
  assert.equal(sent.filter((s) => s === 201).length, 40, "40 reports, then full");
  assert.equal(sent.at(-1), 429);
  assert.equal((await relay.store.get(`room/${room.id}`)).bytes, room.bytes, "no report counts toward the room's bytes");
  assert.equal((await relay.store.get(`room/${room.id}`)).expires_at, room.expires_at, "nor keeps it open");
  const [lender] = await keys();
  const chain = await Exchange.post("lend", { item: "tool", days: 2 }, until(), lender);
  assert.equal((await call("PUT", `/exchanges/${await Custody.hash(chain[0])}`, { chain })).status, 201);
});

test("a full member list makes way for a neighbour, never by dropping one: and an old card can't come back", async () => {
  const { call } = await fresh();
  const [poster, ben, ana] = await keys();
  const posterCard = await Exchange.member(await Exchange.newMemberKey(), poster);
  assert.equal((await call("PUT", "/members", posterCard)).status, 201);
  // ana joins next and has only offered: an offer counts as signing here too.
  assert.equal((await call("PUT", "/members", await Exchange.member(await Exchange.newMemberKey(), ana))).status, 201);
  const chain = await Exchange.post("help", { task: "yard" }, until(), poster);
  const id = await Custody.hash(chain[0]);
  await call("PUT", `/exchanges/${id}`, { chain });
  assert.equal((await call("PUT", `/offers?post=${id}`, await Exchange.offer(chain[0], ana))).status, 201);
  // 298 cards from keys made only to fill the list.
  for (let i = 2; i < 300; i += 1) {
    clock += 100;
    assert.equal((await call("PUT", "/members", await Exchange.member(await Exchange.newMemberKey(), await Custody.newDeviceKey()))).status, 201);
  }
  clock += 100;
  const benCard = await Exchange.member(await Exchange.newMemberKey(), ben);
  assert.equal((await call("PUT", "/members", benCard)).status, 201, "ben still gets in");
  const members = (await call("GET", "/members")).body.members;
  assert.equal(members.length, 300);
  assert.ok(members.some((c) => c.key === poster.public_x), "the poster, who has signed here, is kept");
  assert.ok(members.some((c) => c.key === ana.public_x), "ana, who has offered here, is kept");
  assert.ok(members.some((c) => c.key === ben.public_x));

  clock += 1000;
  const newer = await Exchange.member(await Exchange.newMemberKey(), ben);
  assert.equal((await call("PUT", "/members", newer)).status, 201);
  assert.equal((await call("PUT", "/members", benCard)).body.code, "stale", "ben's older card sent again doesn't replace the newer");
  assert.equal((await call("GET", "/members")).body.members.find((c) => c.key === ben.public_x).member, newer.member);
});
