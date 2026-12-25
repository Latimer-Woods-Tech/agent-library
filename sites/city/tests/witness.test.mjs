// Places that sign (witness.js): a stamp says which phone a place saw, and when; the door uses
// the latest stamp to check whose turn it was to take a run. These pin every answer, so a check
// that stops working fails here and not only, by chance, somewhere in the city.
import assert from "node:assert/strict";
import test from "node:test";

const { Witness, WAVES, STAMP_MAX_AGE_MIN } = await import("../witness.js");
const { Custody } = await import("../custody.js");

const START = Date.parse("2026-12-20T19:30:00.000Z");
const MIN = 60000;
const postKey = await Custody.newDeviceKey();
const post = { id: "post-nw-1", district: 0, key: postKey };
const places = new Map([[postKey.public_x, { id: post.id, district: post.district }]]);
const phone = await Custody.newDeviceKey();

test("a stamp from a place the city knows, for this phone, at about this time", async () => {
  const stamp = await Witness.stamp(post, phone.public_x, "code-1", START);
  const code = async (s, atMs = START, options = {}) => (await Witness.verify(s, { places, phone: phone.public_x, atMs, ...options })).code;
  assert.deepEqual(await Witness.verify(stamp, { places, phone: phone.public_x, atMs: START }), { ok: true, district: 0, at: START });
  assert.equal(await code(null), "bad_stamp");
  // The post's own key, signing a district the city doesn't know it in.
  assert.equal(await code(await Witness.stamp({ ...post, district: 3 }, phone.public_x, "code-1", START)), "unknown_place");
  assert.equal(await code(await Witness.stamp({ ...post, id: "post-se-9" }, phone.public_x, "code-1", START)), "unknown_place");
  assert.equal(await code({ ...stamp, challenge: "code-2" }), "bad_signature");
  assert.equal(await code(stamp, START, { phone: (await Custody.newDeviceKey()).public_x }), "wrong_phone");
  // Up to five minutes of clock between phone and place; more is a stamp from later on.
  assert.equal((await Witness.verify(stamp, { places, phone: phone.public_x, atMs: START - 5 * MIN })).ok, true);
  assert.equal(await code(stamp, START - 6 * MIN), "stamp_later");
  // A stamp says where the phone was for an hour, no more.
  assert.equal((await Witness.verify(stamp, { places, phone: phone.public_x, atMs: START + STAMP_MAX_AGE_MIN * MIN })).ok, true);
  assert.equal(await code(stamp, START + (STAMP_MAX_AGE_MIN + 1) * MIN), "stale_stamp");
});

test("districts that share a border are near; the diagonal ones aren't", () => {
  for (const [a, b, near] of [[0, 0, true], [0, 1, true], [0, 2, true], [0, 3, false], [1, 2, false], [1, 3, true], [2, 3, true]]) {
    assert.equal(Witness.near(a, b), near, `${a} ${b}`);
    assert.equal(Witness.near(b, a), near, `${b} ${a}`);
  }
  assert.equal(Witness.opensAt(WAVES, START, 0, 0), START + WAVES[0] * MIN);
  assert.equal(Witness.opensAt(WAVES, START, 0, 1), START + WAVES[1] * MIN);
  assert.equal(Witness.opensAt(WAVES, START, 0, 3), START + WAVES[2] * MIN, "a diagonal district waits for the last wave");
  assert.equal(Witness.opensAt(WAVES, START, 0, null), START + WAVES[2] * MIN, "no stamp, the last wave");
});

test("an offer reaches its own district, then the near ones, then everyone", () => {
  assert.equal(Witness.reach(WAVES, START, START - MIN), null);
  assert.equal(Witness.reach(WAVES, START, START + (WAVES[1] - 1) * MIN), "own");
  assert.equal(Witness.reach(WAVES, START, START + WAVES[1] * MIN), "near");
  assert.equal(Witness.reach(WAVES, START, START + (WAVES[2] - 1) * MIN), "near");
  assert.equal(Witness.reach(WAVES, START, START + WAVES[2] * MIN), "all");
});

test("the door's turn check: a run taken before its district's turn is refused", async () => {
  const ticket = { slip_id: "s1", item_id: "soup", issuer_origin: "https://kitchen.example", issued_at: "2026-12-20T19:00:00.000Z", due_at: "2026-12-20T23:00:00.000Z", signature: "x" };
  const donor = await Custody.newDeviceKey();
  Custody.now = () => START + 30 * MIN;
  const offer = async (data = { waves: WAVES }) => Custody.append([ticket], "offered", { to: "https://shelter.example", ...data }, donor);
  const take = async (chain, minutes, seen) => {
    Custody.now = () => START + minutes * MIN;
    return Custody.append(chain, "accepted", seen ? { seen } : {}, phone);
  };
  Custody.now = () => START;
  const offered = await offer();
  const atMin = async (m) => Witness.stamp(post, phone.public_x, "c", START + m * MIN);
  const check = (chain, donorDistrict = 0) => Witness.turnCheck(chain, { places, donorDistrict });
  assert.deepEqual(await check(await take(offered, 1, await atMin(1))), { ok: true, reach: "own", district: 0 });
  assert.equal((await check(await take(offered, 1, await atMin(1)), 1)).code, "not_your_turn", "a near district, in the own wave");
  assert.deepEqual(await check(await take(offered, 5, await atMin(5)), 1), { ok: true, reach: "near", district: 0 });
  assert.equal((await check(await take(offered, 5, await atMin(5)), 3)).code, "not_your_turn", "a diagonal district, in the near wave");
  assert.equal((await check(await take(offered, 1))).code, "not_your_turn", "no stamp before the last wave");
  assert.equal((await check(await take(offered, 1, await atMin(-70)))).code, "stale_stamp");
  assert.deepEqual(await check(await take(offered, 9)), { ok: true, reach: "all", district: null });
  // An offer with no waves is open to all from the start.
  Custody.now = () => START;
  assert.deepEqual(await check(await take(await offer({}), 1)), { ok: true, reach: "all", district: null });
});
