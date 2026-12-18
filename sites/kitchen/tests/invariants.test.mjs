// Random sequences of claims, releases, offers, door checks and clock jumps against the
// donor's own rules, checking after every step that the rules still hold: never more
// tickets than the terms allow, never a lot and its half at once, never a safe time past the
// lot's hold, a door check that agrees with the ticket's times, and refusals that change
// nothing. Seeded, so a failure names the seed and step that reproduce it.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { Library, MemoryStore } = await import("../library.js");
const { Requests } = await import("../requests.js");
const START = Date.parse("2026-12-20T09:05:00Z");
let clock = START;
Library.now = () => clock;
Library.loadShard = async (day) => {
  try {
    return JSON.parse(await readFile(new URL(`../slips/${day}.json`, import.meta.url), "utf8"));
  } catch {
    return null;
  }
};

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];
const STEPS = 250;
const IDS = [...Library.itemIds(), "no-such-lot"];
const CALLERS = ["https://shelter.example", "https://pantry.example", "https://third.example", "not an origin"];
const TAGS = ["hot", "cold", "shelf-stable", "raw"];

/**
 * A small seeded random number generator (mulberry32).
 *
 * :param seed: The seed.
 * :return: A function giving numbers in [0, 1).
 */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Everything the donor keeps, as text, so a refusal can be shown to change nothing.
 */
function snapshot() {
  return JSON.stringify([Library.loans(), Requests.active()]);
}

/**
 * Check the rules that must hold after every step.
 *
 * :param where: The seed and step, for the failure message.
 */
async function checkRules(where) {
  const loans = Library.loans();
  assert.ok(loans.length <= Library.TERMS.max_loans, `${where}: ${loans.length} tickets`);
  const ids = loans.map((loan) => loan.item_id);
  assert.equal(new Set(ids).size, ids.length, `${where}: a lot held twice`);
  for (const loan of loans) {
    const item = Library.CATALOG.items[loan.item_id];
    assert.ok(item && !item.reference_only, `${where}: ticket for ${loan.item_id}`);
    assert.ok(!ids.includes(item.part_of), `${where}: ${loan.item_id} held with its whole lot`);
    const issued = Date.parse(loan.issued_at);
    const due = Date.parse(loan.due_at);
    assert.equal(due - issued, Library.holdMinutes(loan.item_id) * 60000, `${where}: ${loan.item_id} safe time is not its hold`);
    if (loan.pickup_by) {
      assert.ok(Date.parse(loan.pickup_by) <= due, `${where}: pickup after safe time`);
    }
    const door = await Library.openItem({ slip_id: loan.slip_id, signature: loan.signature });
    if (clock < issued) {
      assert.equal(door.code, "not_yet", `${where}: door let in an early ticket`);
    } else {
      assert.equal(door.ok, true, `${where}: door refused a live ticket: ${door.code}`);
    }
    const forged = await Library.openItem({ slip_id: loan.slip_id, signature: `${loan.signature.slice(0, -2)}AA` });
    assert.equal(forged.ok, false, `${where}: door took a forged signature`);
  }
  const cards = Requests.active();
  assert.ok(cards.length <= Requests.RULES.max_cards, `${where}: ${cards.length} cards`);
  assert.equal(new Set(cards.map((card) => card.from)).size, cards.length, `${where}: two cards from one receiver`);
  for (const card of cards) {
    for (const offer of card.offers) {
      const tags = Library.CATALOG.items[offer.item_id]?.tags ?? [];
      assert.ok(tags.some((tag) => card.takes.includes(tag)), `${where}: offered ${offer.item_id} to a card that doesn't take it`);
    }
  }
}

/**
 * One random step. A refusal must leave the donor's state as it was.
 *
 * :param next: The random number generator.
 * :param where: The seed and step.
 */
async function step(next, where, tally) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const before = snapshot();
  const kind = pick(["claim", "claim", "release", "card", "offer", "wait"]);
  let result = { ok: true };
  if (kind === "claim") {
    const id = pick(IDS);
    const slot = Math.floor(next() * 7) - 1;
    const offered = Library.CATALOG.items[id] && slot >= 0 && slot <= Library.slotsAhead(id) ? Library.slots(id)[slot] : null;
    result = await Library.checkout({ item_id: id, slot: slot });
    if (result.ok) {
      assert.equal(result.slip.issued_at, offered.starts_at, `${where}: ticket for ${id} slot ${slot} starts at the wrong time`);
    }
  } else if (kind === "release") {
    const loan = pick(Library.loans());
    result = Library.returnItem({ slip_id: loan?.slip_id ?? "no-such-ticket" });
  } else if (kind === "card") {
    const takes = TAGS.filter(() => next() < 0.5);
    const until = new Date(clock + Math.floor(next() * 30 - 2) * 3600000).toISOString();
    result = Requests.leave({ takes: takes, portions: Math.floor(next() * 600), min_minutes_left: Math.floor(next() * 200), until: until }, pick(CALLERS));
  } else if (kind === "offer") {
    // Mostly a real card and a lot that fits it, so offers succeed as well as fail.
    const card = next() < 0.7 ? pick(Requests.active()) : null;
    const fits = card ? Requests.fits(card) : [];
    const id = fits.length && next() < 0.8 ? pick(fits).item_id : pick(IDS);
    result = await Requests.offer({ from: card?.from ?? pick(CALLERS), item_id: id, slot: Math.floor(next() * 3) });
  } else {
    clock += Math.floor(next() * 120) * 60000;
  }
  tally[`${kind} ${result.ok ? "ok" : "refused"}`] = (tally[`${kind} ${result.ok ? "ok" : "refused"}`] ?? 0) + 1;
  if (!result.ok) {
    assert.equal(typeof result.code, "string", `${where}: ${kind} refused without a code`);
    assert.equal(snapshot(), before, `${where}: refused ${kind} (${result.code}) changed something`);
  }
  await checkRules(`${where} after ${kind}`);
}

for (const seed of SEEDS) {
  test(`random claims, offers and clock jumps keep the rules (seed ${seed})`, async () => {
    clock = START;
    Library.storage = new MemoryStore();
    Library.SHARDS.clear();
    const next = random(seed);
    const tally = {};
    for (let n = 0; n < STEPS; n += 1) {
      await step(next, `seed ${seed} step ${n}`, tally);
    }
    // The sequence must reach the paths that change things, not only refusals.
    for (const kind of ["claim", "release", "card", "offer"]) {
      assert.ok(tally[`${kind} ok`] > 0, `seed ${seed}: no ${kind} succeeded: ${JSON.stringify(tally)}`);
    }
  });
}
