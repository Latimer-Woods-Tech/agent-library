// Matching a standing request to tonight's lots: kind, diet tags and allergens are checked
// in code from the donor's own catalog, never guessed from a title. Written against whatever
// catalog the site has, so the kitchen and bakery share it byte for byte.
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Library, MemoryStore } = await import("../library.js");
const { Requests } = await import("../requests.js");
const { Stock } = await import("../stock.js");
let clock = Date.parse("2026-12-20T18:00:00Z");
Library.now = () => clock;
Library.storage = new MemoryStore();
Stock.plan = null;
const FROM = "https://shelter.example";
const UNTIL = new Date(clock + 3 * 3600000).toISOString();
const ITEMS = Library.CATALOG.items;
const LENT = Library.itemIds().filter((id) => !ITEMS[id].reference_only);
const ALL_KINDS = Requests.RULES.takes;

/**
 * The ids that fit a fresh card with these needs.
 */
function fitsFor(needs) {
  const left = Requests.leave({ takes: ALL_KINDS, portions: 10, until: UNTIL, ...needs }, FROM);
  assert.equal(left.ok, true, left.reason);
  return Requests.fits(left.card);
}

test("every released lot says what it contains, from the kitchen's own fixed list", () => {
  for (const id of LENT) {
    assert.ok(Array.isArray(ITEMS[id].contains), `${id} has no contains list`);
    for (const c of ITEMS[id].contains) {
      assert.ok(Requests.RULES.avoids.includes(c), `${id} contains "${c}", which a card can't name`);
    }
  }
  for (const h of Library.TERMS.handles ?? []) {
    assert.ok(Requests.RULES.avoids.includes(h), `the kitchen handles "${h}", which a card can't name`);
  }
});

test("the kitchen handles everything its lots contain, and each label names the rest as traces", () => {
  const handles = Library.TERMS.handles ?? [];
  for (const id of LENT) {
    for (const c of ITEMS[id].contains) {
      assert.ok(handles.includes(c), `${id} contains ${c}, so the kitchen handles it`);
    }
    const label = ITEMS[id].preview?.label ?? "";
    for (const h of handles.filter((x) => !ITEMS[id].contains.includes(x))) {
      assert.ok(label.includes(h.replace("_", " ")), `${id}'s label doesn't say the kitchen handles ${h}`);
    }
    assert.doesNotMatch(label, /\bsafe\b|allergen-free|free from/i, `${id}'s label promises something`);
  }
});

test("a lot containing what a card avoids never fits, and one the kitchen handles says may_contain", () => {
  for (const avoid of Requests.RULES.avoids) {
    const fits = fitsFor({ avoid: [avoid] });
    for (const fit of fits) {
      assert.ok(!ITEMS[fit.item_id].contains.includes(avoid), `${fit.item_id} contains ${avoid} but fit`);
      assert.equal(fit.may_contain?.includes(avoid) ?? false, (Library.TERMS.handles ?? []).includes(avoid), `${fit.item_id} may_contain for ${avoid}`);
    }
    const expected = LENT.filter((id) => !ITEMS[id].contains.includes(avoid)).sort();
    assert.deepEqual(fits.map((f) => f.item_id).sort(), expected, `avoid ${avoid}`);
  }
  assert.ok(fitsFor({}).every((fit) => !fit.may_contain), "no avoid, no trace warning");
});

test("a card that asks for no traces gets no lot that may carry them", () => {
  for (const avoid of Requests.RULES.avoids) {
    const fits = fitsFor({ avoid: [avoid], no_traces: true });
    assert.ok(fits.every((fit) => !fit.may_contain), `avoid ${avoid}, no traces`);
    if ((Library.TERMS.handles ?? []).includes(avoid)) {
      assert.deepEqual(fits, [], `the kitchen handles ${avoid}, so nothing it makes fits`);
    } else {
      assert.deepEqual(fits.map((f) => f.item_id).sort(), fitsFor({ avoid: [avoid] }).map((f) => f.item_id).sort());
    }
  }
  assert.equal(Requests.leave({ takes: ALL_KINDS, portions: 10, until: UNTIL, no_traces: "yes" }, FROM).code, "bad_request");
});

test("a diet needs its tag on the lot: a title that sounds vegan isn't enough", () => {
  for (const diet of Requests.RULES.diets) {
    const fits = fitsFor({ diet: [diet] });
    assert.deepEqual(fits.map((f) => f.item_id).sort(), LENT.filter((id) => ITEMS[id].tags.includes(diet)).sort(), diet);
  }
  const both = fitsFor({ diet: ["vegan"], avoid: ["wheat"] });
  assert.ok(both.every((f) => ITEMS[f.item_id].tags.includes("vegan") && !ITEMS[f.item_id].contains.includes("wheat")));
});

test("a lot with no contains list never fits a card that avoids anything", () => {
  const id = LENT[0];
  const saved = ITEMS[id].contains;
  delete ITEMS[id].contains;
  try {
    assert.ok(!fitsFor({ avoid: ["sesame"] }).some((f) => f.item_id === id), "unknown contents is not 'none'");
    assert.ok(fitsFor({}).some((f) => f.item_id === id), "it still fits a card with no allergies");
  } finally {
    ITEMS[id].contains = saved;
  }
});

test("needs off the fixed lists are refused, not dropped, and the card keeps what was asked", () => {
  for (const bad of [{ diet: ["halal"] }, { avoid: ["nuts"] }, { avoid: "peanuts" }, { diet: [""] }]) {
    const left = Requests.leave({ takes: ["hot"], portions: 10, until: UNTIL, ...bad }, FROM);
    assert.equal(left.code, "bad_request", JSON.stringify(bad));
    assert.match(left.reason, /ask the kitchen/);
  }
  const left = Requests.leave({ takes: ["cold"], portions: 10, until: UNTIL, diet: ["vegan", "vegan"], avoid: ["peanuts", "tree_nuts"] }, FROM);
  assert.deepEqual([left.card.diet, left.card.avoid], [["vegan"], ["peanuts", "tree_nuts"]]);
  assert.deepEqual([Requests.offersFor(FROM).request.diet, Requests.offersFor(FROM).request.avoid], [["vegan"], ["peanuts", "tree_nuts"]]);
});

test("a card past its until time is deleted from the donor's storage, not just hidden", () => {
  fitsFor({ avoid: ["celery"] });
  assert.match(Library.store().getItem(Requests.KEY), /celery/);
  const saved = clock;
  clock = Date.parse(UNTIL) + 1;
  try {
    assert.deepEqual(Requests.active(), []);
    assert.doesNotMatch(Library.store().getItem(Requests.KEY), /celery/);
  } finally {
    clock = saved;
  }
});

test("a donor that writes bag codes signs one into each offer; one that doesn't, none", async () => {
  Library.storage = new MemoryStore();
  const { Custody } = await import("../custody.js");
  const { readFile } = await import("node:fs/promises");
  Library.SHARDS = new Map();
  Library.loadShard = async (day) => JSON.parse(await readFile(new URL(`../slips/${day}.json`, import.meta.url), "utf8"));
  // Each offer is of a lot (and its halves) not offered before: a ticket holds a lot once.
  const used = new Set();
  const offerOne = async (from) => {
    const left = Requests.leave({ takes: ALL_KINDS, portions: 10, until: UNTIL }, from);
    const fit = Requests.fits(left.card).find((f) => !used.has(f.item_id) && !used.has(f.part_of ?? f.item_id));
    used.add(fit.part_of ?? fit.item_id);
    const offered = await Requests.offer({ from: from, item_id: fit.item_id });
    assert.equal(offered.ok, true, offered.reason);
    return offered.custody[1].data;
  };
  assert.equal(Requests.bagCodes(), false, "off until the donor turns it on");
  assert.equal((await offerOne("https://one.example")).bag, undefined);
  Requests.setBagCodes(true);
  const data = await offerOne("https://two.example");
  assert.equal(Custody.isBagCode(data.bag), true, data.bag);
  assert.match(data.bag, /^[A-HJ-NP-Z2-9]{4}$/);
  Requests.setBagCodes(false);
});
