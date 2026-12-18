// Exchanges with many parties: pet care with hours, shifts (many takers on one post), rings (a
// swap that happens for everyone or no one), and the time bank worked out from them.
// Run from the repo: node --test "protocol/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Exchange } = await import("../exchange.js");
const { Custody } = await import("../../sites/kitchen/custody.js");
const START = Date.parse("2026-12-20T10:00:00Z");
let clock = START;
Custody.now = () => clock;
const until = () => new Date(clock + 3 * 86400000).toISOString();
const later = (minutes) => {
  clock += minutes * 60000;
};
const keys = (n) => Promise.all(Array.from({ length: n }, () => Custody.newDeviceKey()));
const code = async (chain) => (await Exchange.verify(chain)).code;

test("pet care: minutes count only once the owner confirms", async () => {
  clock = START;
  const [owner, sitter] = await keys(2);
  let chain = await Exchange.post("pet_care", { care: "walk", pets: 2, days: 1 }, until(), owner);
  chain = await Exchange.append(chain, "accepted", { taker_key: sitter.public_x, spot: "park-gate" }, owner);
  chain = await Exchange.append(chain, "done", { minutes: 45 }, sitter);
  const unconfirmed = await Exchange.verify(chain);
  assert.equal(unconfirmed.ok, true, unconfirmed.reason);
  assert.deepEqual(unconfirmed.minutes, [], "a claim of hours alone counts for nothing");
  assert.equal(await code(await Exchange.append(chain, "confirmed", {}, sitter)), "wrong_signer", "the sitter can't confirm their own hours");
  chain = await Exchange.append(chain, "confirmed", {}, owner);
  const verified = await Exchange.verify(chain);
  assert.equal(verified.state, "confirmed");
  assert.deepEqual(verified.minutes, [{ from: sitter.public_x, to: owner.public_x, minutes: 45 }]);
  for (const minutes of [5, 721, 30.5]) {
    const accepted = await Exchange.append(chain.slice(0, 2), "done", { minutes }, sitter);
    assert.equal(await code(accepted), "bad_field", `minutes ${minutes}`);
  }
  assert.equal(await code(await Exchange.post("pet_care", { care: "walk", pets: 9 }, until(), owner)), "bad_field");
});

test("shifts: each slot holds its first taker, and a slot left undone may be taken again", async () => {
  clock = START;
  const [poster, a, b, c] = await keys(4);
  let chain = await Exchange.post("shifts", { task: "meal", slots: 3 }, until(), poster);
  chain = await Exchange.append(chain, "took", { slot: 1 }, a);
  chain = await Exchange.append(chain, "took", { slot: 2 }, b);
  assert.equal(await code(await Exchange.append(chain, "took", { slot: 1 }, c)), "out_of_order", "slot 1 is held");
  assert.equal(await code(await Exchange.append(chain, "took", { slot: 4 }, c)), "bad_field", "there is no slot 4");
  assert.equal(await code(await Exchange.append(chain, "took", { slot: 3 }, poster)), "self_accept");
  assert.equal(await code(await Exchange.append(chain, "done", { slot: 2, minutes: 60 }, a)), "wrong_signer", "a can't finish b's slot");
  chain = await Exchange.append(chain, "done", { slot: 1, minutes: 90 }, a);
  chain = await Exchange.append(chain, "confirmed", { slot: 1 }, poster);
  chain = await Exchange.append(chain, "rated", { slot: 1, stars: 5 }, a);
  later(13 * 60);
  chain = await Exchange.append(chain, "took", { slot: 2 }, c);
  chain = await Exchange.append(chain, "released", { slot: 2, reason: "cant_make_it" }, c);
  chain = await Exchange.append(chain, "took", { slot: 2 }, a);
  const verified = await Exchange.verify(chain);
  assert.equal(verified.ok, true, verified.reason);
  assert.equal(verified.strands["slot:1"].state, "confirmed");
  assert.deepEqual(verified.strands["slot:1"].ratings, { [a.public_x]: 5 });
  assert.equal(verified.strands["slot:2"].taker, a.public_x);
  assert.equal(verified.strands["slot:3"].state, "post");
  assert.deepEqual(verified.minutes, [{ from: a.public_x, to: poster.public_x, minutes: 90 }]);
  assert.equal(verified.closed, false);
  const withdrawn = await Exchange.append(chain, "withdrawn", { reason: "not_needed" }, poster);
  assert.equal((await Exchange.verify(withdrawn)).closed, true);
  assert.equal(await code(await Exchange.append(withdrawn, "took", { slot: 3 }, b)), "out_of_order", "nothing after a withdrawal");
});

test("ring: nothing moves until all have joined, and each hand-off is signed by who got it", async () => {
  clock = START;
  const [a, b, c, outsider] = await keys(4);
  const legs = [
    { from: a.public_x, to: b.public_x, item: "tool" },
    { from: b.public_x, to: c.public_x, item: "books" },
    { from: c.public_x, to: a.public_x, item: "kitchen" },
  ];
  let chain = await Exchange.post("ring", { legs }, until(), a);
  chain = await Exchange.append(chain, "joined", {}, a);
  chain = await Exchange.append(chain, "joined", {}, b);
  assert.equal(await code(await Exchange.append(chain, "handed_over", { leg: 0 }, b)), "out_of_order", "c hasn't joined");
  assert.equal(await code(await Exchange.append(chain, "joined", {}, outsider)), "wrong_signer");
  assert.equal(await code(await Exchange.append(chain, "joined", {}, b)), "joined_twice");
  chain = await Exchange.append(chain, "joined", {}, c);
  assert.equal((await Exchange.verify(chain)).state, "set");
  assert.equal(await code(await Exchange.append(chain, "withdrawn", { reason: "other" }, c)), "out_of_order", "no pulling out once set");
  assert.equal(await code(await Exchange.append(chain, "handed_over", { leg: 0 }, a)), "wrong_signer", "the giver can't sign that it arrived");
  for (const [leg, key] of [[0, b], [1, c], [2, a]]) chain = await Exchange.append(chain, "handed_over", { leg }, key);
  const verified = await Exchange.verify(chain);
  assert.equal(verified.ok && verified.state, "done", verified.reason);
  assert.equal(verified.closed, true);
});

test("ring: a member pulling out before all join, or a slow join, calls it off for everyone", async () => {
  clock = START;
  const [a, b, c] = await keys(3);
  const legs = [
    { from: a.public_x, to: b.public_x, item: "tool" },
    { from: b.public_x, to: c.public_x, item: "books" },
    { from: c.public_x, to: a.public_x, item: "kitchen" },
  ];
  let chain = await Exchange.post("ring", { legs }, until(), a);
  chain = await Exchange.append(chain, "joined", {}, a);
  const off = await Exchange.append(chain, "withdrawn", { reason: "cant_make_it" }, b);
  assert.equal((await Exchange.verify(off)).state, "withdrawn");
  assert.equal(await code(await Exchange.append(off, "joined", {}, c)), "out_of_order");
  later(49 * 60);
  assert.equal((await Exchange.verify(chain)).state, "lapsed");
  assert.equal(await code(await Exchange.append(chain, "joined", {}, b)), "lapsed");
  for (const bad of [legs.slice(0, 1), [...legs, legs[0]], [{ ...legs[0], to: a.public_x }], [{ ...legs[0], name: "Ana" }, legs[1]], [{ ...legs[0], item: "car" }, legs[1]]]) {
    assert.equal(await code(await Exchange.post("ring", { legs: bad }, until(), a)), "bad_field", JSON.stringify(bad).slice(0, 60));
  }
});

test("time bank: hours given and received per key, only from chains that verify", async () => {
  clock = START;
  const [x, y, z] = await keys(3);
  const help = async (poster, helper, minutes, confirm) => {
    let chain = await Exchange.post("help", { task: "groceries" }, until(), poster);
    chain = await Exchange.append(chain, "accepted", { taker_key: helper.public_x }, poster);
    chain = await Exchange.append(chain, "done", { minutes }, helper);
    return confirm ? Exchange.append(chain, "confirmed", {}, poster) : chain;
  };
  const chains = [await help(x, y, 60, true), await help(z, y, 30, true), await help(y, x, 120, true), await help(x, z, 600, false)];
  const forged = structuredClone(chains[0]);
  forged[2].data = { minutes: 720 };
  const results = await Promise.all([...chains, forged].map((chain) => Exchange.verify(chain)));
  assert.deepEqual(Exchange.timebank(results), {
    [y.public_x]: { given: 90, received: 120 },
    [x.public_x]: { given: 120, received: 60 },
    [z.public_x]: { given: 0, received: 30 },
  });
});
