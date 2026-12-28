// The relay with real kitchen tickets and real device keys: append only, first accept wins,
// a lapsed accept can be replaced, one device per site per room, cards die at until.
// Run from the repo: node --test "relay/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { Relay, MemoryRelayStore } = await import("../relay.js");
const { Custody } = await import("../../sites/kitchen/custody.js");
const { Library: Kitchen, MemoryStore } = await import("../../sites/kitchen/library.js");
const META = JSON.parse(await readFile(new URL("../../sites/kitchen/agent-manifest.json", import.meta.url), "utf8")).slips;
const KITCHEN = META.issuer_origin;
const SHELTER = "https://shelter.example";
const BAKERY = "https://bakery.example";
const START = Date.parse("2026-12-20T10:05:00Z");
let clock = START;

/**
 * A fresh relay with an open room, and a kitchen at the start time.
 */
async function fresh(options = {}) {
  clock = START;
  Custody.now = () => clock;
  Kitchen.storage = new MemoryStore();
  Kitchen.now = () => clock;
  Kitchen.SHARDS = new Map();
  Kitchen.loadShard = async (day) => {
    try {
      return JSON.parse(await readFile(new URL(`../../sites/kitchen/slips/${day}.json`, import.meta.url), "utf8"));
    } catch {
      return null;
    }
  };
  const relay = new Relay(new MemoryRelayStore(), { issuers: { [KITCHEN]: META }, now: () => clock, ...options });
  const opened = await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN, SHELTER, BAKERY] }));
  assert.equal(opened.status, 201);
  const { seats } = opened.body;
  // Like each site's page: a write carries the seat of the site it signs for. bare sends none.
  const bare = async (method, path, body) => relay.handle(method, `/v1/rooms/${opened.body.id}${path}`, body === undefined ? "" : JSON.stringify(body));
  const call = async (method, path, body) => bare(method, path, method === "PUT" && body && typeof body === "object" ? { ...body, seat: seats[signsFor(body)] } : body);
  return { relay, room: opened.body.id, call, bare, seats };
}

/**
 * The site a write signs for: a card's or mark's site, or the last link's donor or destination.
 */
function signsFor(body) {
  if (body.body) {
    return body.body.from ?? body.body.site;
  }
  const last = body.chain?.at(-1);
  const by = Custody.RULES.events[last?.event]?.by;
  return by === "donor" ? body.chain[0].issuer_origin : by === "destination" ? last.data?.site : null;
}

/**
 * A real ticket offered to the shelter by the donor's device.
 */
async function offered(itemId = "roast-veg") {
  const claimed = await Kitchen.checkout({ item_id: itemId });
  assert.equal(claimed.ok, true, claimed.reason);
  const donor = await Custody.newDeviceKey();
  const chain = await Custody.append([claimed.slip], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, donor);
  return { chain, donor, id: await Custody.hash(claimed.slip) };
}

test("a run travels: offered, accepted, picked up, received, each write extending the last", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  assert.equal((await call("PUT", `/chains/${id}`, { chain })).status, 201);
  const driver = await Custody.newDeviceKey();
  const receiver = await Custody.newDeviceKey();
  let longer = await Custody.append(chain, "accepted", {}, driver);
  longer = await Custody.append(longer, "picked_up", { challenge: Custody.challenge() }, driver);
  assert.equal((await call("PUT", `/chains/${id}`, { chain: longer })).status, 200);
  longer = await Custody.append(longer, "received", { site: SHELTER }, receiver);
  const done = await call("PUT", `/chains/${id}`, { chain: longer });
  assert.equal(done.body.state, "received");
  const listed = await call("GET", `/chains?site=${encodeURIComponent(SHELTER)}`);
  assert.deepEqual(listed.body.chains.map((c) => [c.id, c.state]), [[id, "received"]]);
  assert.deepEqual((await call("GET", `/chains?site=${encodeURIComponent("https://other.example")}`)).body.chains, []);
  const room = await call("GET", "");
  assert.deepEqual(room.body.keys, { [KITCHEN]: chain[1].key, [SHELTER]: receiver.public_x });
});

test("two phones accept the same run: the first holds it, the second gets the winner's record", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const first = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const second = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  assert.equal((await call("PUT", `/chains/${id}`, { chain: first })).status, 200);
  const lost = await call("PUT", `/chains/${id}`, { chain: second });
  assert.equal(lost.status, 409);
  assert.equal(lost.body.chain[2].key, first[2].key);
  assert.equal((await call("PUT", `/chains/${id}`, { chain: chain })).status, 409, "a shorter record can't roll it back");
});

test("a donor who offers one lot in two rooms is shown to both, with both signed offers", async () => {
  const { relay, call } = await fresh();
  const { chain, id, donor } = await offered();
  assert.equal((await call("PUT", `/chains/${id}`, { chain })).body.double_offer, null);
  const other = await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN, BAKERY] }));
  const again = await Custody.append([chain[0]], "offered", { to: BAKERY, kind: ["hot"], portions: 40 }, donor);
  const put = await relay.handle("PUT", `/v1/rooms/${other.body.id}/chains/${id}`, JSON.stringify({ chain: again, seat: other.body.seats[KITCHEN] }));
  assert.equal(put.status, 201);
  assert.equal(put.body.double_offer.key, donor.public_x);
  const { other: shown, ...proof } = put.body.double_offer;
  assert.deepEqual(await Custody.doubleOffer(again, shown), proof, "the receiver checks the proof itself");
  // The first room's receiver sees it too, on its next read.
  const listed = (await call("GET", `/chains?site=${encodeURIComponent(SHELTER)}`)).body.chains;
  assert.equal(listed[0].double_offer.lot_key, Custody.lotKey(chain[0]));
  assert.equal((await Custody.hash(listed[0].double_offer.other[1])), await Custody.hash(again[1]));
  // A split into parts, or the same offer read twice, proves nothing.
  const split = await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN] }));
  const salad = (await Kitchen.checkout({ item_id: "green-salad" })).slip;
  const partId = await Custody.hash(salad);
  const part = await Custody.append([salad], "offered", { to: SHELTER, part: 1 }, donor);
  const p2 = await Custody.append([salad], "offered", { to: BAKERY, part: 2 }, donor);
  assert.equal((await call("PUT", `/chains/${partId}`, { chain: part })).status, 201);
  assert.equal((await relay.handle("PUT", `/v1/rooms/${split.body.id}/chains/${partId}`, JSON.stringify({ chain: p2, seat: split.body.seats[KITCHEN] }))).body.double_offer, null);
  const reread = await call("PUT", `/chains/${partId}`, { chain: part });
  assert.equal(reread.body.double_offer, null, JSON.stringify(reread.body));
});

test("an accept with no pickup lapses after 30 minutes, and another phone may take the run", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const noShow = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  await call("PUT", `/chains/${id}`, { chain: noShow });
  clock += 29 * 60000;
  const early = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  assert.equal((await call("PUT", `/chains/${id}`, { chain: early })).status, 409, "not yet lapsed");
  clock += 2 * 60000;
  assert.equal((await call("GET", `/chains/${id}`)).body.lapsed, true);
  const late = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const taken = await call("PUT", `/chains/${id}`, { chain: late });
  assert.equal(taken.status, 200, taken.body.reason);
  assert.equal(taken.body.lapsed, false);
});

test("a run given back and accepted again lapses from the new acceptance, not the first", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const first = await Custody.newDeviceKey();
  const accepted = await Custody.append(chain, "accepted", {}, first);
  await call("PUT", `/chains/${id}`, { chain: accepted });
  clock += 5 * 60000;
  const released = await Custody.append(accepted, "released", { reason: "car won't start" }, first);
  assert.equal((await call("PUT", `/chains/${id}`, { chain: released })).status, 200);
  clock += 20 * 60000;
  const again = await Custody.append(released, "accepted", {}, await Custody.newDeviceKey());
  assert.equal((await call("PUT", `/chains/${id}`, { chain: again })).status, 200);
  // 40 minutes after the first acceptance, 15 after the second: the run is still held.
  clock += 15 * 60000;
  assert.equal((await call("GET", `/chains/${id}`)).body.lapsed, false);
  const jump = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  assert.equal((await call("PUT", `/chains/${id}`, { chain: jump })).status, 409, "the second acceptance holds");
  clock += 16 * 60000;
  assert.equal((await call("GET", `/chains/${id}`)).body.lapsed, true);
  const late = await Custody.append(released, "accepted", {}, await Custody.newDeviceKey());
  const taken = await call("PUT", `/chains/${id}`, { chain: late });
  assert.equal(taken.status, 200, taken.body.reason);
});

test("a lot handed on: the named phone's takeover and the old phone handing it elsewhere race, and one wins", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const [a, b, c] = [await Custody.newDeviceKey(), await Custody.newDeviceKey(), await Custody.newDeviceKey()];
  let held = await Custody.append(chain, "accepted", {}, a);
  held = await Custody.append(held, "picked_up", { challenge: Custody.challenge() }, a);
  held = await Custody.append(held, "handed_on", { to_key: b.public_x, reason: "car stopped", share: 400 }, a);
  assert.equal((await call("PUT", `/chains/${id}`, { chain: held })).status, 200);
  const took = await Custody.append(held, "took_over", {}, b);
  const elsewhere = await Custody.append(held, "handed_on", { to_key: c.public_x, reason: "car stopped", share: 900 }, a);
  // Sent at once, as two phones would.
  const answers = await Promise.all([call("PUT", `/chains/${id}`, { chain: took }), call("PUT", `/chains/${id}`, { chain: elsewhere })]);
  assert.deepEqual(answers.map((r) => r.status), [200, 409]);
  assert.equal(answers[1].body.chain.at(-1).event, "took_over");
  // The old phone can't sign on after the takeover, or change the share it agreed to.
  const after = await Custody.append(took, "checkpoint", {}, a);
  assert.equal((await call("PUT", `/chains/${id}`, { chain: after })).body.code, "wrong_signer");
  const reshared = structuredClone(took);
  reshared[4].data.share = 900;
  assert.equal((await call("PUT", `/chains/${id}`, { chain: reshared })).status, 400, "an edited share breaks its signature");
  // The same takeover sent again, as an outbox does after a lost answer, is no conflict.
  assert.equal((await call("PUT", `/chains/${id}`, { chain: took })).status, 200);
});

test("two phones writing the same run at once: the relay answers one at a time, so one wins", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const first = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const second = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  const answers = await Promise.all([call("PUT", `/chains/${id}`, { chain: first }), call("PUT", `/chains/${id}`, { chain: second })]);
  assert.deepEqual(answers.map((r) => r.status), [200, 409]);
  assert.equal((await call("GET", `/chains/${id}`)).body.chain[2].key, first[2].key);
});

test("a forged ticket, an unknown kitchen, a changed link and a wrong id are refused", async () => {
  const { call } = await fresh();
  const { chain, id } = await offered();
  const forged = structuredClone(chain);
  forged[0].due_at = "2026-12-21T12:00:00.000Z";
  assert.equal((await call("PUT", `/chains/${await Custody.hash(forged[0])}`, { chain: forged })).body.code, "bad_ticket");
  const stranger = structuredClone(chain);
  stranger[0].issuer_origin = "https://kitchen.evil.example";
  assert.equal((await call("PUT", `/chains/${await Custody.hash(stranger[0])}`, { chain: stranger })).body.code, "unknown_issuer");
  const changed = structuredClone(chain);
  changed[1].data.portions = 400;
  assert.equal((await call("PUT", `/chains/${id}`, { chain: changed })).body.code, "bad_signature");
  assert.equal((await call("PUT", `/chains/${"0".repeat(64)}`, { chain })).body.code, "wrong_id");
});

test("one device signs for a site in a room: a second kitchen tablet or receiver phone is refused", async () => {
  const { call } = await fresh();
  const one = await offered("roast-veg");
  await call("PUT", `/chains/${one.id}`, { chain: one.chain });
  const two = await offered("chicken-rice");
  assert.equal((await call("PUT", `/chains/${two.id}`, { chain: two.chain })).body.code, "wrong_device");
  const until = new Date(clock + 3600000).toISOString();
  const phone = await Custody.newDeviceKey();
  const card = (room, at = clock) => ({ room: room, from: SHELTER, to: KITCHEN, at: new Date(at).toISOString(), until: until, card: { takes: ["hot"], portions: 25 } });
  const { room } = await call("GET", "").then((r) => ({ room: r.body.room }));
  assert.equal((await call("PUT", "/cards", await Relay.sign(card(room), phone))).status, 201);
  assert.equal((await call("PUT", "/cards", await Relay.sign(card(room), await Custody.newDeviceKey()))).body.code, "wrong_device");
  assert.equal((await call("PUT", "/cards", await Relay.sign(card("otherroom1"), phone))).body.code, "wrong_room");
  const tampered = await Relay.sign(card(room), phone);
  tampered.body.card.portions = 500;
  assert.equal((await call("PUT", "/cards", tampered)).body.code, "bad_signature");
});

test("cards are listed for their donor only and deleted at until; marks need the donor's device", async () => {
  const { call } = await fresh();
  const room = (await call("GET", "")).body.room;
  const phone = await Custody.newDeviceKey();
  const until = new Date(clock + 3600000).toISOString();
  await call("PUT", "/cards", await Relay.sign({ room, from: SHELTER, to: KITCHEN, at: new Date(clock).toISOString(), until, card: { takes: ["cold"], avoid: ["celery"] } }, phone));
  assert.equal((await call("GET", `/cards?site=${encodeURIComponent(KITCHEN)}`)).body.cards.length, 1);
  assert.equal((await call("GET", `/cards?site=${encodeURIComponent("https://bakery.example")}`)).body.cards.length, 0);
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const mark = { room, site: KITCHEN, at: new Date(clock).toISOString(), lot_key: Custody.lotKey(chain[0]), mark: "gone", reason: "sold" };
  assert.equal((await call("PUT", "/marks", await Relay.sign(mark, phone))).body.code, "wrong_device", "the shelter can't mark the kitchen's lot gone");
  assert.equal((await call("PUT", "/marks", await Relay.sign(mark, donor))).status, 201);
  assert.deepEqual((await call("GET", `/marks?site=${encodeURIComponent(KITCHEN)}`)).body.marks.map((m) => m.body.mark), ["gone"]);
  clock += 3600000 + 1;
  assert.equal((await call("GET", `/cards?site=${encodeURIComponent(KITCHEN)}`)).body.cards.length, 0);
});

test("a room ends after a week, and the relay keeps no record that isn't signed", async () => {
  const { call } = await fresh();
  assert.equal((await call("PUT", "/cards", { body: { room: "x" } })).body.code, "bad_record");
  assert.equal((await call("PUT", "/cards", "not json")).status, 400);
  clock += 7 * 86400000 + 1;
  assert.equal((await call("GET", "")).body.code, "no_room");
});

test("a room in use stays open past a week, a week from its last write, and never past 90 days", async () => {
  const { room, call } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const mark = (n) => Relay.sign({ room, site: KITCHEN, at: new Date(clock).toISOString(), lot_key: `lot-${n}|2026-12-20`, mark: "gone", reason: "spoiled" }, donor);
  for (let n = 0; n < 14; n += 1) {
    clock += 6 * 86400000;
    assert.equal((await call("PUT", "/marks", await mark(n))).status, 201, `write on day ${(clock - START) / 86400000}`);
  }
  // Day 84: one more write gives it until day 90, not day 91.
  assert.equal(Date.parse((await call("GET", "")).body.expires_at), START + 90 * 86400000);
  clock = START + 90 * 86400000 + 1;
  assert.equal((await call("GET", "")).body.code, "no_room");
});

test("a relay on a slow link takes records signed days ago, still refuses one replayed or from the future", async () => {
  const slow = await fresh({ max_transit_ms: 3 * 86400000 });
  const { chain, id, donor } = await offered();
  await slow.call("PUT", `/chains/${id}`, { chain });
  const signedAt = clock;
  const mark = await Relay.sign({ room: slow.room, site: KITCHEN, at: new Date(signedAt).toISOString(), lot_key: "roast-veg|2026-12-20", mark: "gone", reason: "spoiled" }, donor);
  const asked = await request(slow.room, KITCHEN, donor, { sites: [SHELTER] });
  clock += 2 * 86400000;
  assert.equal((await slow.call("PUT", "/marks", mark)).status, 201, "a mark two days in transit");
  assert.equal((await slow.bare("POST", "/seats", asked)).status, 200, "a request two days in transit");
  clock += 86400000 - 60000;
  assert.equal((await slow.bare("POST", "/seats", asked)).body.code, "replayed", "its nonce is kept as long as it may be in transit");
  clock = signedAt + 3 * 86400000 + 5 * 60000 + 1;
  assert.equal((await slow.bare("POST", "/seats", await request(slow.room, KITCHEN, donor, { sites: [SHELTER] }))).status, 200);
  const older = await Relay.sign({ room: slow.room, site: KITCHEN, at: new Date(signedAt).toISOString(), lot_key: "roast-veg|2026-12-21", mark: "gone", reason: "spoiled" }, donor);
  assert.equal((await slow.call("PUT", "/marks", older)).body.code, "bad_time", "older than transit and skew");
  const ahead = await Relay.sign({ room: slow.room, site: KITCHEN, at: new Date(clock + 6 * 60000).toISOString(), lot_key: "roast-veg|2026-12-22", mark: "gone", reason: "spoiled" }, donor);
  assert.equal((await slow.call("PUT", "/marks", ahead)).body.code, "bad_time", "the future is still the future");
  // A relay on one planet's internet: ten minutes late is too late.
  const quick = await fresh();
  const run = await offered();
  await quick.call("PUT", `/chains/${run.id}`, { chain: run.chain });
  const late = await Relay.sign({ room: quick.room, site: KITCHEN, at: new Date(clock).toISOString(), lot_key: "roast-veg|2026-12-20", mark: "gone", reason: "spoiled" }, run.donor);
  clock += 10 * 60000;
  assert.equal((await quick.call("PUT", "/marks", late)).body.code, "bad_time");
});

test("the relay holds at most so many rooms, and a room at most so many bytes", async () => {
  const { relay, room, call } = await fresh();
  const max = Relay.RULES.max_open_rooms;
  Relay.RULES.max_open_rooms = 3;
  try {
    assert.equal((await relay.handle("POST", "/v1/rooms")).status, 201);
    assert.equal((await relay.handle("POST", "/v1/rooms")).status, 201);
    assert.equal((await relay.handle("POST", "/v1/rooms")).body.code, "relay_busy");
    clock += 8 * 86400000;
    assert.equal((await relay.handle("POST", "/v1/rooms")).status, 201, "ended rooms don't count");
  } finally {
    Relay.RULES.max_open_rooms = max;
  }
  clock = START;
  const bytes = Relay.RULES.max_room_bytes;
  const { chain, id } = await offered();
  Relay.RULES.max_room_bytes = 300;
  try {
    assert.equal((await call("PUT", `/chains/${id}`, { chain })).body.code, "room_full");
    assert.ok(await relay.store.get(`${room}/seat/${KITCHEN}`), "a write the room had no space for keeps its seat");
  } finally {
    Relay.RULES.max_room_bytes = bytes;
  }
  assert.equal((await call("PUT", `/chains/${id}`, { chain })).status, 201);
});

test("a request card holds only the form's fields: no free text, and no inherited issuer", async () => {
  const { call } = await fresh();
  const room = (await call("GET", "")).body.room;
  const phone = await Custody.newDeviceKey();
  const until = new Date(clock + 3600000).toISOString();
  const send = async (card) => (await call("PUT", "/cards", await Relay.sign({ room, from: SHELTER, to: KITCHEN, at: new Date(clock).toISOString(), until, card }, phone))).body.code;
  for (const card of [{ takes: ["hot"], note: "call Ana" }, { takes: ["Call Ana on 555-0100"] }, { takes: "hot" }, { portions: 2.5 }, { portions: -1 }, ["hot"]]) {
    assert.equal(await send(card), "bad_card", JSON.stringify(card));
  }
  assert.equal(await send({ takes: ["hot", "shelf-stable"], diet: ["vegan"], avoid: ["tree_nuts"], portions: 30, min_minutes_left: 60 }), undefined);
  const { chain } = await offered();
  const odd = structuredClone(chain);
  odd[0].issuer_origin = "constructor";
  assert.equal((await call("PUT", `/chains/${await Custody.hash(odd[0])}`, { chain: odd })).body.code, "unknown_issuer");
});

test("a stranger who knows the room can't sign for the kitchen first: no seat, no binding", async () => {
  const { relay, bare, call, seats } = await fresh();
  const claimed = await Kitchen.checkout({ item_id: "roast-veg" });
  const id = await Custody.hash(claimed.slip);
  const stranger = await Custody.newDeviceKey();
  // The published ticket, withdrawn or sent elsewhere by a throwaway key, before the kitchen writes.
  const withdrawn = await Custody.append([claimed.slip], "withdrawn", { reason: "gone" }, stranger);
  assert.equal((await bare("PUT", `/chains/${id}`, { chain: withdrawn })).body.code, "no_seat");
  const elsewhere = await Custody.append([claimed.slip], "offered", { to: "https://taker.example", kind: ["hot"], portions: 40 }, stranger);
  assert.equal((await bare("PUT", `/chains/${id}`, { chain: elsewhere, seat: "x".repeat(24) })).body.code, "no_seat", "a guessed seat");
  assert.equal((await bare("PUT", `/chains/${id}`, { chain: elsewhere, seat: seats[SHELTER] })).body.code, "no_seat", "the shelter's seat doesn't sign for the kitchen");
  assert.deepEqual((await call("GET", "")).body.keys, {}, "nothing was bound");
  // The kitchen's own device, with its seat, still offers the lot; the seat is then used up.
  const donor = await Custody.newDeviceKey();
  const chain = await Custody.append([claimed.slip], "offered", { to: SHELTER, kind: ["hot"], portions: 40 }, donor);
  assert.equal((await call("PUT", `/chains/${id}`, { chain })).status, 201);
  const room = (await call("GET", "")).body.room;
  const mark = await Relay.sign({ room, site: KITCHEN, at: new Date(clock).toISOString(), lot_key: "roast-veg", mark: "gone" }, stranger);
  assert.equal((await bare("PUT", "/marks", { ...mark, seat: seats[KITCHEN] })).body.code, "wrong_device", "a used seat binds nothing");
  // A card needs the shelter's seat the same way.
  const until = new Date(clock + 3600000).toISOString();
  const card = await Relay.sign({ room, from: SHELTER, to: KITCHEN, at: new Date(clock).toISOString(), until, card: { takes: ["hot"] } }, stranger);
  assert.equal((await bare("PUT", "/cards", card)).body.code, "no_seat");
  assert.equal((await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: ["not an origin"] }))).body.code, "bad_sites");
  assert.equal((await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: Array(13).fill(KITCHEN) }))).body.code, "bad_sites");
});

test("a room opened with no sites can be read but signed in by nobody", async () => {
  const { relay } = await fresh();
  const opened = await relay.handle("POST", "/v1/rooms");
  assert.deepEqual(opened.body.seats, {});
  const { chain, id } = await offered();
  assert.equal((await relay.handle("PUT", `/v1/rooms/${opened.body.id}/chains/${id}`, JSON.stringify({ chain }))).body.code, "no_seat");
  assert.equal((await relay.handle("GET", `/v1/rooms/${opened.body.id}/chains`)).status, 200);
});

test("a room counts its seats' bytes, and gives a seat's back when it binds", async () => {
  const { relay, room, call } = await fresh();
  const opened = (await relay.store.get(`room/${room}`)).bytes;
  assert.ok(opened > 0);
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  assert.ok(!(await relay.store.get(`${room}/seat/${KITCHEN}`)), "the seat is used up");
  const seat = JSON.stringify({ origin: KITCHEN, hash: "x".repeat(43) }).length;
  const bound = JSON.stringify(await relay.store.get(`${room}/key/${KITCHEN}`)).length;
  assert.equal((await relay.store.get(`room/${room}`)).bytes, opened - seat + bound + JSON.stringify(chain).length);
});

/**
 * A signed request to the room for a site, as a page sends it.
 */
async function request(room, site, key, extra = {}, outside = {}) {
  const op = extra.recovery_hash ? "recover" : "seats";
  const nonce = Custody.toBase64Url(crypto.getRandomValues(new Uint8Array(18)));
  return { ...(await Relay.sign({ op, nonce, room, site, at: new Date(clock).toISOString(), ...extra }, key)), ...outside };
}

test("a lost kitchen tablet: a new one takes the site over with the recovery code, and the room says so", async () => {
  const { room, call, bare } = await fresh();
  const code = "K7MQ-2XPA-9RTW";
  const { chain, id, donor } = await offered();
  assert.equal((await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("K7MQ2XPA9RTW") })).status, 201);
  const tablet = await Custody.newDeviceKey();
  const next = await Relay.seatHash("NEWCODE22222");
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, tablet, { recovery_hash: next }, { code: "WRONGCODE234" }))).body.code, "wrong_code");
  assert.equal((await bare("POST", "/recover", await request(room, SHELTER, tablet, { recovery_hash: next }, { code }))).body.code, "no_recovery", "the shelter never left a code");
  const taken = await bare("POST", "/recover", await request(room, KITCHEN, tablet, { recovery_hash: next }, { code: code.toLowerCase() }));
  assert.equal(taken.status, 200, JSON.stringify(taken.body));
  const status = (await call("GET", "")).body;
  assert.equal(status.keys[KITCHEN], tablet.public_x);
  assert.deepEqual(status.handovers.map((h) => h.origin), [KITCHEN]);
  // The new tablet signs a card-free mark for the kitchen; the old one can't any more, and the old code is spent.
  const mark = (key) => Relay.sign({ room, site: KITCHEN, at: new Date(clock).toISOString(), lot_key: "roast-veg", mark: "gone" }, key);
  assert.equal((await bare("PUT", "/marks", await mark(tablet))).status, 201);
  assert.equal((await bare("PUT", "/marks", await mark(donor))).body.code, "wrong_device");
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, donor, { recovery_hash: next }, { code }))).body.code, "wrong_code");
});

test("ten wrong codes lock out wrong codes for a while, not the right one; a request signed for another room or time is refused", async () => {
  const { room, call, bare } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("RIGHTCODE234") });
  const guesser = await Custody.newDeviceKey();
  const hash = await Relay.seatHash("ANYTHING2345");
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, guesser, { recovery_hash: hash }, { code: `GUESS${i}` }))).body.code, "wrong_code");
  }
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, guesser, { recovery_hash: hash }, { code: "GUESS10" }))).body.code, "recovery_locked");
  assert.equal((await bare("POST", "/recover", await request("otherroom1", KITCHEN, guesser, { recovery_hash: hash }, { code: "x" }))).body.code, "wrong_room");
  clock += 10 * 60000;
  const stale = await request(room, KITCHEN, guesser, { recovery_hash: hash }, { code: "x" });
  clock -= 10 * 60000;
  assert.equal((await bare("POST", "/recover", stale)).body.code, "bad_time");
  // The lock wears off, and the count starts again.
  clock += 16 * 60000;
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, guesser, { recovery_hash: hash }, { code: "GUESS11" }))).body.code, "wrong_code");
  for (let i = 0; i < 9; i += 1) {
    await bare("POST", "/recover", await request(room, KITCHEN, guesser, { recovery_hash: hash }, { code: `GUESS${i}` }));
  }
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, guesser, { recovery_hash: hash }, { code: "GUESS99" }))).body.code, "recovery_locked");
  // A stranger who keeps it locked can't keep the kitchen out: its right code still works.
  const back = await bare("POST", "/recover", await request(room, KITCHEN, await Custody.newDeviceKey(), { recovery_hash: hash }, { code: "RIGHTCODE234" }));
  assert.equal(back.status, 200, JSON.stringify(back.body));
});

test("a stranger's refused requests leave nothing in the room, so they can't fill it", async () => {
  const { room, relay, call, bare } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("RIGHTCODE234") });
  const before = (await relay.store.get(`room/${room}`)).bytes;
  const hash = await Relay.seatHash("ANYTHING2345");
  for (let i = 0; i < 300; i += 1) {
    const stranger = await Custody.newDeviceKey();
    assert.equal((await bare("POST", "/recover", await request(room, "https://x.example", stranger, { recovery_hash: hash }, { code: "RIGHTCODE234" }))).body.code, "no_recovery");
    assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, stranger, { sites: [SHELTER] }))).body.code, "wrong_device");
  }
  assert.equal((await relay.store.get(`room/${room}`)).bytes, before, "no bytes kept for them");
  assert.equal(Object.keys(await relay.nonces(room, "recover")).length + Object.keys(await relay.nonces(room, "seats")).length, 0);
  const mark = await Relay.sign({ room, site: KITCHEN, at: new Date(clock).toISOString(), lot_key: "roast-veg", mark: "gone" }, donor);
  assert.equal((await bare("PUT", "/marks", mark)).status, 201, "a real write still lands");
});

test("a room takes at most 200 new-links requests in ten minutes, and keeps only the last 20 handover notes", async () => {
  const { room, relay, call, bare } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("CODE00000000") });
  for (let i = 0; i < 200; i += 1) {
    assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: [SHELTER] }))).status, 200);
  }
  assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: [SHELTER] }))).body.code, "busy");
  clock += 11 * 60000;
  assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: [SHELTER] }))).status, 200, "the window passed");
  // 21 takeovers: the 21st works, and the oldest note goes.
  let code = "CODE00000000";
  for (let i = 1; i <= 21; i += 1) {
    clock += 1000;
    const next = `CODE${String(i).padStart(8, "2")}`;
    const taken = await bare("POST", "/recover", await request(room, KITCHEN, await Custody.newDeviceKey(), { recovery_hash: await Relay.seatHash(next) }, { code }));
    assert.equal(taken.status, 200, `${i}: ${JSON.stringify(taken.body)}`);
    code = next;
  }
  assert.equal((await relay.store.list(`${room}/handover/`)).length, 20);
});

test("a takeover whose answer was lost, sent again by the same phone, is told it's done", async () => {
  const { room, call, bare } = await fresh();
  const { chain, id } = await offered();
  await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("RIGHTCODE234") });
  const tablet = await Custody.newDeviceKey();
  const next = await Relay.seatHash("NEWCODE22222");
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, tablet, { recovery_hash: next }, { code: "RIGHTCODE234" }))).status, 200);
  // The answer never came, so the phone sends the same new code again, with the code it knows.
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, tablet, { recovery_hash: next }, { code: "RIGHTCODE234" }))).status, 200);
  assert.equal((await bare("POST", "/recover", await request(room, KITCHEN, await Custody.newDeviceKey(), { recovery_hash: next }, { code: "RIGHTCODE234" }))).body.code, "wrong_code", "only that phone");
});

test("a signed request can't be sent twice, or to the other route", async () => {
  const { room, call, bare } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("RIGHTCODE234") });
  const asked = await request(room, KITCHEN, donor, { sites: [SHELTER] });
  assert.equal((await bare("POST", "/seats", asked)).status, 200);
  assert.equal((await bare("POST", "/seats", asked)).body.code, "replayed", "a copied request mints no seats");
  const asRecover = await request(room, KITCHEN, donor, { sites: [SHELTER], recovery_hash: await Relay.seatHash("X") }, { code: "RIGHTCODE234" });
  assert.equal((await bare("POST", "/seats", asRecover)).body.code, "bad_record", "signed for recover, sent to seats");
  const noNonce = await Relay.sign({ op: "seats", room, site: KITCHEN, at: new Date(clock).toISOString(), sites: [SHELTER] }, donor);
  assert.equal((await bare("POST", "/seats", noNonce)).body.code, "bad_record");
});

test("a card or mark sent again, as the outbox does after a lost answer, is held once", async () => {
  const { room, call } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const mark = { room, site: KITCHEN, lot_key: "roast-veg|2026-12-20", mark: "gone", reason: "spoiled" };
  assert.equal((await call("PUT", "/marks", await Relay.sign({ ...mark, at: new Date(clock).toISOString() }, donor))).status, 201);
  clock += 60000;
  assert.equal((await call("PUT", "/marks", await Relay.sign({ ...mark, at: new Date(clock).toISOString() }, donor))).status, 200);
  const held = await call("GET", "/marks");
  assert.equal(held.body.marks.length, 1);
});

test("a site that's in makes new links for the sites that aren't: the old link stops working", async () => {
  const { room, call, bare, seats } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  assert.deepEqual((await call("GET", "")).body.waiting.sort(), [BAKERY, SHELTER].sort());
  const stranger = await Custody.newDeviceKey();
  assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, stranger, { sites: [SHELTER] }))).body.code, "wrong_device");
  assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: [KITCHEN] }))).body.code, "bad_sites", "a site that's in gets no new seat");
  assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: ["https://taker.example"] }))).body.code, "bad_sites", "nor a site the room never invited");
  const fresher = await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: [SHELTER] }));
  assert.equal(fresher.status, 200);
  const phone = await Custody.newDeviceKey();
  const card = async (seat) => (await bare("PUT", "/cards", { ...(await Relay.sign({ room, from: SHELTER, to: KITCHEN, at: new Date(clock).toISOString(), until: new Date(clock + 3600000).toISOString(), card: { takes: ["hot"] } }, phone)), seat })).body.code;
  assert.equal(await card(seats[SHELTER]), "no_seat", "the first link stopped working");
  assert.equal(await card(fresher.body.seats[SHELTER]), undefined);
  assert.deepEqual((await call("GET", "")).body.waiting, [BAKERY]);
});

test("a recover or seats request whose body was changed after signing is refused, even with the right code or key", async () => {
  const { room, call, bare } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain, recovery_hash: await Relay.seatHash("RIGHTCODE234") });
  const tablet = await Custody.newDeviceKey();
  const recover = await request(room, KITCHEN, tablet, { recovery_hash: await Relay.seatHash("NEWCODE22222") }, { code: "RIGHTCODE234" });
  recover.body.recovery_hash = await Relay.seatHash("THEIRCODE234");
  assert.equal((await bare("POST", "/recover", recover)).body.code, "bad_signature");
  const seats = await request(room, KITCHEN, donor, { sites: [SHELTER] });
  seats.body.sites = [BAKERY];
  assert.equal((await bare("POST", "/seats", seats)).body.code, "bad_signature");
  // Signed as sent, each goes through.
  assert.equal((await bare("POST", "/seats", await request(room, KITCHEN, donor, { sites: [SHELTER] }))).status, 200);
});

test("the size limit counts bytes, not characters", async () => {
  const { bare } = await fresh();
  const max = Relay.RULES.max_body_bytes;
  // Under the limit in characters, over it in bytes: three bytes a character.
  const note = "€".repeat(Math.floor(max / 2));
  assert.ok(note.length < max);
  assert.equal((await bare("PUT", "/cards", { note })).status, 413);
  assert.notEqual((await bare("PUT", "/cards", { note: "e".repeat(Math.floor(max / 2)) })).status, 413);
});

test("a room holds at most max_chains runs; a run it holds can still move on", async () => {
  const { call } = await fresh();
  const max = Relay.RULES.max_chains;
  Relay.RULES.max_chains = 2;
  try {
    const donor = await Custody.newDeviceKey();
    const runs = [];
    for (const item of ["roast-veg", "chicken-rice", "green-salad"]) {
      const slip = (await Kitchen.checkout({ item_id: item })).slip;
      runs.push({ id: await Custody.hash(slip), chain: await Custody.append([slip], "offered", { to: SHELTER, portions: 10 }, donor) });
    }
    assert.equal((await call("PUT", `/chains/${runs[0].id}`, { chain: runs[0].chain })).status, 201);
    assert.equal((await call("PUT", `/chains/${runs[1].id}`, { chain: runs[1].chain })).status, 201);
    assert.equal((await call("PUT", `/chains/${runs[2].id}`, { chain: runs[2].chain })).body.code, "room_full");
    const moved = await Custody.append(runs[0].chain, "accepted", {}, await Custody.newDeviceKey());
    assert.equal((await call("PUT", `/chains/${runs[0].id}`, { chain: moved })).status, 200);
  } finally {
    Relay.RULES.max_chains = max;
  }
});

test("offers other keys sign can't push a donor's out: its first two offers of a lot stay proof", async () => {
  const { relay, call } = await fresh();
  const { chain, id, donor } = await offered();
  const elsewhere = async (key, to) => {
    const room = (await relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN] }))).body;
    const offer = await Custody.append([chain[0]], "offered", { to, portions: 40 }, key);
    return relay.handle("PUT", `/v1/rooms/${room.id}/chains/${id}`, JSON.stringify({ chain: offer, seat: room.seats[KITCHEN] }));
  };
  // Strangers offer the public ticket first, many times over.
  for (let i = 0; i < 6; i += 1) {
    assert.equal((await elsewhere(await Custody.newDeviceKey(), `https://s${i}.example`)).status, 201);
  }
  assert.equal((await call("PUT", `/chains/${id}`, { chain })).body.double_offer, null);
  for (let i = 0; i < 6; i += 1) {
    await elsewhere(await Custody.newDeviceKey(), `https://t${i}.example`);
  }
  const second = await elsewhere(donor, BAKERY);
  assert.equal(second.body.double_offer?.key, donor.public_x, "the donor's second offer is shown");
  assert.equal(await Custody.hash(second.body.double_offer.other[1]), await Custody.hash(chain[1]));
  // A third offer is shown against the first; the pair kept is the earliest.
  const third = await elsewhere(donor, "https://u.example");
  assert.equal(await Custody.hash(third.body.double_offer.other[1]), await Custody.hash(chain[1]));
  const held = await relay.store.get(Relay.lotPlace(chain));
  assert.equal(held.offers.length, 2);
  assert.equal(await Custody.hash(held.offers[0][1]), await Custody.hash(chain[1]));
  assert.equal(held.offers[1][1].data.to, BAKERY);
  // A run the donor withdrew offers nothing, so it shows no double offer.
  const gone = await call("PUT", `/chains/${id}`, { chain: await Custody.append(chain, "withdrawn", { reason: "sent elsewhere" }, donor) });
  assert.equal(gone.body.state, "withdrawn");
  assert.equal(gone.body.double_offer, null);
});

test("a read checks only the runs that moved since the relay last looked", async () => {
  const { relay, call } = await fresh();
  const { chain, id, donor } = await offered();
  await call("PUT", `/chains/${id}`, { chain });
  const verify = Custody.verify;
  let checks = 0;
  Custody.verify = (...args) => {
    checks += 1;
    return verify.apply(Custody, args);
  };
  try {
    assert.equal((await call("GET", "/chains")).body.chains[0].state, "offered");
    assert.equal(checks, 0, "the write already checked it");
    const moved = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
    await relay.store.put(`${(await call("GET", "")).body.room}/chain/${id}`, moved);
    checks = 0;
    assert.equal((await call("GET", "/chains")).body.chains[0].state, "accepted", "a run that moved is checked again");
    assert.equal(checks, 1);
    // The memory is bounded.
    const max = Relay.RULES.max_described;
    Relay.RULES.max_described = 1;
    try {
      await call("GET", `/chains/${id}`);
      const slip = (await Kitchen.checkout({ item_id: "chicken-rice" })).slip;
      const two = await Custody.append([slip], "offered", { to: SHELTER, portions: 10 }, donor);
      assert.equal((await call("PUT", `/chains/${await Custody.hash(slip)}`, { chain: two })).status, 201);
      assert.equal(relay.described.size, 1);
    } finally {
      Relay.RULES.max_described = max;
    }
  } finally {
    Custody.verify = verify;
  }
});

test("an acceptance stamped ahead into a wave not yet open is refused until it opens; a fast clock otherwise is fine", async () => {
  const { call } = await fresh();
  const claimed = await Kitchen.checkout({ item_id: "roast-veg" });
  const donor = await Custody.newDeviceKey();
  const chain = await Custody.append([claimed.slip], "offered", { to: SHELTER, portions: 40, waves: [0, 4, 8] }, donor);
  const id = await Custody.hash(claimed.slip);
  assert.equal((await call("PUT", `/chains/${id}`, { chain })).status, 201);
  const offeredMs = Date.parse(chain[1].at);
  const acceptAt = async (realMs, stampMs) => {
    clock = stampMs;
    const signed = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
    clock = realMs;
    return call("PUT", `/chains/${id}`, { chain: signed });
  };
  // A far driver at real minute 3 stamps minute 8, when the offer opens to everyone.
  const early = await acceptAt(offeredMs + 3 * 60000, offeredMs + 8 * 60000);
  assert.equal(early.status, 425);
  assert.equal(early.body.code, "too_early");
  assert.equal(early.body.opens_at, new Date(offeredMs + 8 * 60000).toISOString());
  // Stamped 2 minutes fast, but in the wave that is open: taken.
  const fast = await acceptAt(offeredMs + 1 * 60000, offeredMs + 3 * 60000);
  assert.equal(fast.status, 200, JSON.stringify(fast.body));
});

test("an acceptance stamped just inside the next wave is taken within wave_ahead_ms of it", async () => {
  const { call } = await fresh();
  const claimed = await Kitchen.checkout({ item_id: "roast-veg" });
  const chain = await Custody.append([claimed.slip], "offered", { to: SHELTER, waves: [0, 4, 8] }, await Custody.newDeviceKey());
  const id = await Custody.hash(claimed.slip);
  await call("PUT", `/chains/${id}`, { chain });
  const opens = Date.parse(chain[1].at) + 8 * 60000;
  clock = opens;
  const signed = await Custody.append(chain, "accepted", {}, await Custody.newDeviceKey());
  clock = opens - Relay.RULES.wave_ahead_ms - 1000;
  assert.equal((await call("PUT", `/chains/${id}`, { chain: signed })).body.code, "too_early");
  clock = opens - Relay.RULES.wave_ahead_ms + 1000;
  assert.equal((await call("PUT", `/chains/${id}`, { chain: signed })).status, 200);
});

test("health endpoints return 200 ok without opening a room", async () => {
  const relay = new Relay(new MemoryRelayStore());
  for (const path of ["/health", "/v1/health"]) {
    const res = await relay.handle("GET", path);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
  }
});
