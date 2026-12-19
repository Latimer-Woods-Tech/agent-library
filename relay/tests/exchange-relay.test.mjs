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
  return { call };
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
});
