// The "Break it" panel's attacks (break.js), run on a live city for one seed: each one's
// verdict comes from the real checks, and the attacks change no record the city holds.
// Run from the repo: node --test "sites/city/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { City, HOUR } = await import("../city.js");
const { Break } = await import("../break.js");
const { Custody } = await import("../custody.js");

const SEED = 7;
const city = await City.create(SEED);
await city.advance(3 * HOUR);

test("one character changes in one link, and nothing else", () => {
  const [{ chain }] = Break.delivered(city);
  const before = JSON.stringify(chain);
  for (let i = 0; i < chain.length; i += 1) {
    const flipped = Break.flipOne(chain, i);
    const a = Custody.canonical(chain[i]);
    const b = Custody.canonical(flipped.chain[i]);
    assert.equal(a.length, b.length, `link ${i} keeps its length`);
    assert.equal([...a].filter((ch, k) => ch !== b[k]).length, 1, `link ${i}: one character`);
    for (let j = 0; j < chain.length; j += 1) if (j !== i) assert.deepEqual(flipped.chain[j], chain[j]);
    assert.notEqual(flipped.before, flipped.after);
    if (flipped.field !== "data.portions") assert.ok(Number.isFinite(Date.parse(flipped.after)), `${flipped.after} still reads as a time`);
  }
  assert.equal(Break.flipOne(chain, 0).field, "due_at");
  assert.equal(Break.flipOne(chain, 1).field, "data.portions");
  assert.equal(JSON.stringify(chain), before, "the city's own chain is untouched");
  assert.throws(() => Break.flipOne(chain, chain.length), RangeError);
});

test("a forged link fails Custody.verify, and the untouched chain still verifies", async () => {
  const [{ id, chain }] = Break.delivered(city);
  for (let i = 0; i < chain.length; i += 1) {
    const r = await Break.forge(city, id, i);
    assert.equal(r.forged.ok, false, `link ${i} forged`);
    // A changed ticket changes its hash, so link 1 no longer follows it.
    assert.deepEqual([r.forged.code, r.forged.at_link], i === 0 ? ["broken_chain", 1] : ["bad_signature", i]);
    assert.deepEqual(r.honest, { ok: true, state: "received" });
  }
  assert.equal(await Break.forge(city, "0".repeat(64), 1), null, "only a delivered run");
});

test("a sybil courier earns nothing: the co-op counts only a known donor's offer and the receiver it names", async () => {
  const ledger = city.ledger.length;
  const r = await Break.sybil(city);
  // Every link signed: the chain alone verifies. The donor's own key says it isn't its offer.
  assert.deepEqual(r.fake.verify, { ok: true, state: "received", named_by: "donor" });
  assert.equal(r.fake.with_donor_key.code, "not_our_offer");
  assert.equal(r.fake.donor_known, false);
  assert.deepEqual(r.fake.credit, { lots: 0, credits_milli: 0 });
  assert.deepEqual(r.fake.vouch, { runs: 0, kept: 0, broken: 0 });
  // The toy rule (every chain that verifies) would have paid it: the 40 credits the fake offer named.
  assert.deepEqual(r.fake.old_rule, { lots: 1, credits_milli: 40000 });
  // A real phone rerouting a real offer to its own key: the donor is known, the receiver isn't.
  assert.ok(r.reroute, "a phone picked up a lot in three hours");
  assert.equal(r.reroute.verify.ok, true);
  assert.equal(r.reroute.verify.named_by, "driver");
  assert.equal(r.reroute.donor_known, true);
  assert.equal(r.reroute.receiver_named, false);
  assert.deepEqual(r.reroute.credit, { lots: 0, credits_milli: 0 });
  assert.equal(r.reroute.vouch.runs, 0);
  assert.ok(r.reroute.old_rule.credits_milli > 0);
  // The same code does pay a real courier for its real runs.
  assert.ok(r.honest && r.honest.credits_milli > 0 && r.honest.lots > 0, JSON.stringify(r.honest));
  assert.equal(city.ledger.length, ledger, "the attack writes nothing to the city");
});

test("with the relay unplugged, lots on the road still arrive and every invariant holds", async () => {
  const r = await Break.unplug(city);
  assert.equal(r.was_off, true, "the relay was off for the whole outage");
  assert.equal(city.net.relayDown, false, "and back on after");
  assert.ok(r.runs.length > 0, "a lot was on the road");
  assert.ok(r.runs.every((run) => run.end), JSON.stringify(r.runs));
  assert.ok(r.links.ok > 0 && r.links.refused === 0, JSON.stringify(r.links));
  assert.ok(r.outbox.down > r.outbox.before, "records wait in outboxes while it's off");
  assert.ok(r.outbox.after < r.outbox.down, "and go once it's back");
  assert.deepEqual(r.during, { held: 8, of: 8, broken: [] });
  assert.deepEqual(r.after, { held: 8, of: 8, broken: [] });
  const events = city.ledger.filter((e) => e.kind === "trouble").map((e) => e.event);
  assert.deepEqual(events.slice(-2), ["relay down", "relay back"]);
});

test("a relay already down stays down", async () => {
  city.setRelayDown(true);
  const r = await Break.unplug(city, { wait: 30, minutes: 10 });
  assert.equal(r.relay_back, false);
  assert.equal(r.after, null);
  assert.equal(city.net.relayDown, true);
  city.setRelayDown(false);
});
