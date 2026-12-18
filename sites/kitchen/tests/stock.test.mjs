// What a donor has on hand: lots turn up during each round at seeded random times, the same
// for every site and visitor, and a gone lot stays gone until it turns up again.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Library, MemoryStore } = await import("../library.js");
const { Stock } = await import("../stock.js");
let clock = Date.parse("2026-12-20T18:00:00Z");
Library.now = () => clock;
Library.storage = new MemoryStore();
const PLAN = Stock.plan;
const ROUND = PLAN.round_minutes * 60000;
const LENT = Library.itemIds().filter((id) => !Library.CATALOG.items[id].reference_only);

/**
 * How many lots can be taken at each minute of a round.
 */
function readyCounts(index) {
  const counts = [];
  for (let minute = 0; minute < PLAN.round_minutes; minute += 1) {
    clock = index * ROUND + minute * 60000;
    counts.push(LENT.filter((id) => !Library.availability(id)).length);
  }
  return counts;
}

test("each lot in the plan turns up inside its own range, or not at all that round", () => {
  for (const [lot, plan] of Object.entries(PLAN.lots)) {
    let missed = 0;
    for (let index = 1000; index < 1200; index += 1) {
      const ready = Stock.readyAt(lot, index);
      if (ready === null) {
        missed += 1;
        continue;
      }
      const minute = (ready - index * ROUND) / 60000;
      assert.ok(minute >= plan.from && minute <= plan.to, `${lot} at minute ${minute}`);
    }
    // 200 rounds: the miss rate is near 1 - chance.
    assert.ok(Math.abs(missed / 200 - (1 - (plan.chance ?? 1))) < 0.12, `${lot} missed ${missed} of 200`);
  }
});

test("the same round comes out the same every time, and rounds differ", () => {
  const first = Object.keys(PLAN.lots).map((lot) => Stock.readyAt(lot, 5000));
  assert.deepEqual(Object.keys(PLAN.lots).map((lot) => Stock.readyAt(lot, 5000)), first);
  const rounds = new Set();
  for (let index = 5000; index < 5020; index += 1) {
    rounds.add(JSON.stringify(Object.keys(PLAN.lots).map((lot) => (Stock.readyAt(lot, index) ?? 0) - index * ROUND)));
  }
  assert.ok(rounds.size > 10, "rounds should vary");
});

test("supply only grows during a round, and something is always there from the start", () => {
  for (let index = 2000; index < 2030; index += 1) {
    const counts = readyCounts(index);
    assert.ok(counts[0] >= 1, "a round starts with at least one lot");
    for (let i = 1; i < counts.length; i += 1) {
      assert.ok(counts[i] >= counts[i - 1], `round ${index} lost a lot at minute ${i} without anyone withdrawing it`);
    }
  }
});

test("a lot not ready yet says when, and a half waits for its whole lot", () => {
  for (let index = 3000; ; index += 1) {
    const [lot, ready] = Object.keys(PLAN.lots).map((id) => [id, Stock.readyAt(id, index)]).find(([, at]) => at !== null && at > index * ROUND) ?? [];
    if (!lot) {
      continue;
    }
    clock = ready - 60000;
    const early = Library.checkCheckout({ item_id: lot });
    assert.equal(early.code, "not_ready");
    assert.match(early.reason, new RegExp(new Date(ready).toISOString().slice(11, 16)));
    for (const half of Library.itemIds().filter((id) => Library.CATALOG.items[id].part_of === lot)) {
      assert.equal(Library.availability(half)?.code, "not_ready");
    }
    clock = ready;
    assert.equal(Library.availability(lot), null);
    break;
  }
});

test("a gone lot stays gone for the round, takes its halves or whole with it, and comes back next round", () => {
  const index = 4000;
  clock = index * ROUND + (PLAN.round_minutes - 1) * 60000;
  const lot = LENT.find((id) => !Library.CATALOG.items[id].part_of && Library.itemIds().some((h) => Library.CATALOG.items[h].part_of === id) && !Library.availability(id));
  const [half, other] = Library.itemIds().filter((id) => Library.CATALOG.items[id].part_of === lot);
  assert.equal(Stock.withdraw(lot, "lost it").code, "bad_reason");
  assert.equal(Stock.withdraw("nothing", "eaten").code, "not_in_catalog");
  assert.equal(Stock.withdraw(half, "dropped").ok, true);
  assert.equal(Library.availability(half).code, "gone");
  assert.equal(Library.availability(lot).code, "gone", "the whole lot is short a half");
  assert.equal(Library.availability(other), null, "the other half is still there");
  clock += 60000;
  assert.notEqual(Library.availability(lot)?.code, "gone", "a new round starts with nothing gone");
});

test("a lot handed over at the door stays out for the round, even after its pickup time", () => {
  const index = 4100;
  clock = index * ROUND + (PLAN.round_minutes - 1) * 60000;
  const lot = LENT.find((id) => !Library.CATALOG.items[id].part_of && Library.itemIds().some((h) => Library.CATALOG.items[h].part_of === id) && !Library.availability(id));
  const [half] = Library.itemIds().filter((id) => Library.CATALOG.items[id].part_of === lot);
  assert.equal(Stock.collect(lot).ok, true);
  assert.equal(Library.availability(lot).code, "collected");
  assert.equal(Library.availability(half).code, "collected", "its halves left with it");
  assert.equal(Library.checkCheckout({ item_id: lot }).code, "collected");
  assert.equal(Stock.withdraw(lot, "eaten").code, "collected", "a collected lot can't be marked gone");
  clock += 60000;
  assert.equal(Library.availability(lot)?.code ?? null, Stock.availability(lot)?.code ?? null);
  assert.notEqual(Library.availability(lot)?.code, "collected", "a new round starts fresh");
});
