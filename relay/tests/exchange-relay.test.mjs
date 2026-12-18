// Neighbour exchanges through the relay: offers beside the post, the poster's pick holds, the
// first claim on a sale holds, a lapsed ride reopens, and each phone lists its own exchanges.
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
