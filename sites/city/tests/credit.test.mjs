// Courier credits (credit.js): the split on one lot, the co-op's count over many, and its
// signed statement. The split rules themselves are pinned by the custody vectors; these test
// what the vectors can't: counting each lot once, and a statement nobody can edit or borrow.
import assert from "node:assert/strict";
import test from "node:test";

const { Credit } = await import("../credit.js");
const { Custody } = await import("../custody.js");
const { seededKey } = await import("../sim.js");

const START = Date.parse("2026-12-20T19:30:00.000Z");
const MIN = 60000;
const keys = {};
for (const [i, name] of ["donor", "a", "b", "c", "shelter", "coop", "other"].entries()) keys[name] = await seededKey(9000 + i);
const ticket = (item) => ({ slip_id: `s_${item}`, item_id: item, issuer_origin: "https://kitchen.example", terms_version: "1", terms_hash: "ab".repeat(32), issued_at: "2026-12-20T19:00:00.000Z", due_at: "2026-12-20T23:00:00.000Z", signature: "00" });

/**
 * A run: offered with a value, carried by each holder in turn (handing on with the shares
 * given), then ended.
 */
async function run({ item = "soup", part, credits = 10, portions = 10, holders = [keys.a], shares = [], end = "received", counted } = {}) {
  let t = START;
  const saved = Custody.now;
  Custody.now = () => t;
  try {
    const next = async (chain, event, data, key) => {
      t += MIN;
      return Custody.append(chain, event, data, key);
    };
    let chain = await next([ticket(item)], "offered", { to: "https://shelter.example", to_key: keys.shelter.public_x, portions, value: { credits }, ...(part ? { part } : {}) }, keys.donor);
    chain = await next(chain, "accepted", {}, holders[0]);
    chain = await next(chain, "picked_up", { challenge: "c1" }, holders[0]);
    for (let i = 1; i < holders.length; i += 1) {
      chain = await next(chain, "handed_on", { to_key: holders[i].public_x, reason: "end of shift", ...(shares[i - 1] === undefined ? {} : { share: shares[i - 1] }) }, holders[i - 1]);
      chain = await next(chain, "took_over", {}, holders[i]);
    }
    if (end === "received") chain = await next(chain, "received", { site: "https://shelter.example", ...(counted ? { portions: counted } : {}) }, keys.shelter);
    if (end === "refused") chain = await next(chain, "refused", { site: "https://shelter.example", reason: "too warm" }, keys.shelter);
    if (end === "lost") chain = await next(chain, "lost", { reason: "dropped" }, holders.at(-1));
    return chain;
  } finally {
    Custody.now = saved;
  }
}

async function verify(chain) {
  const saved = Custody.now;
  Custody.now = () => START + 6 * 60 * MIN;
  try {
    return await Custody.verify(chain);
  } finally {
    Custody.now = saved;
  }
}

const coop = { id: "coop-1", key: keys.coop };
// The donor keys the co-op knows, by the ticket's kitchen.
const donors = new Map([["https://kitchen.example", keys.donor.public_x]]);
const record = (chains, mine) => Credit.record(chains, mine, verify, { donors });
const split = async (chain) => Credit.split(chain, await verify(chain));
const coops = new Map([[keys.coop.public_x, { id: "coop-1" }]]);

test("a lot counts once, however many copies of its chain the relay holds", async () => {
  const chain = await run({ credits: 12 });
  const counted = await record([chain, structuredClone(chain), chain], new Set([keys.a.public_x]));
  assert.deepEqual(counted, { lots: 1, credits_milli: 12000 });
});

test("two chains for one lot (a fork) count once between them, never twice", async () => {
  const one = await run({ credits: 12, holders: [keys.a] });
  const two = await run({ credits: 12, holders: [keys.b] });
  assert.equal((await split(one)).lot, (await split(two)).lot);
  const both = new Set([keys.a.public_x, keys.b.public_x]);
  assert.deepEqual(await record([one, two], both), { lots: 1, credits_milli: 12000 });
});

test("the parts of a split lot are separate lots", async () => {
  const chains = [await run({ part: 1, credits: 5 }), await run({ part: 2, credits: 7 })];
  assert.deepEqual(await record(chains, new Set([keys.a.public_x])), { lots: 2, credits_milli: 12000 });
});

test("a courier's count takes only its own keys' parts", async () => {
  const chain = await run({ credits: 10, holders: [keys.a, keys.b], shares: [300] });
  assert.deepEqual(await record([chain], new Set([keys.a.public_x])), { lots: 1, credits_milli: 3000 });
  assert.deepEqual(await record([chain], new Set([keys.b.public_x])), { lots: 1, credits_milli: 7000 });
  assert.deepEqual(await record([chain], new Set([keys.c.public_x])), { lots: 0, credits_milli: 0 });
  // Both of one courier's shift keys: the whole lot.
  assert.deepEqual(await record([chain], new Set([keys.a.public_x, keys.b.public_x])), { lots: 1, credits_milli: 10000 });
});

test("refused, lost and unfinished lots, and chains that don't verify, earn nothing", async () => {
  const none = new Set([keys.a.public_x]);
  for (const end of ["refused", "lost", "open"]) {
    assert.deepEqual(await record([await run({ end })], none), { lots: 0, credits_milli: 0 }, end);
  }
  const edited = await run({ credits: 10 });
  edited[1].data.value.credits = 10000;
  assert.equal((await verify(edited)).ok, false);
  assert.deepEqual(await record([edited], none), { lots: 0, credits_milli: 0 });
});

test("passing a lot round and round mints nothing", async () => {
  const holders = [keys.a, keys.b, keys.a, keys.c, keys.b, keys.a];
  for (const shares of [[], [1000, 1000, 1000, 1000, 1000], [0, 0, 0, 0, 0], [999, 1, 500, 333, 0], [500, undefined, 500, 500, 500]]) {
    const chain = await run({ credits: 7, portions: 3, holders, shares, counted: 2 });
    const parts = await split(chain);
    assert.equal(parts.credits_milli, Math.floor((7000 * 2) / 3));
    assert.equal(parts.to.reduce((sum, part) => sum + part.milli, 0), parts.credits_milli, JSON.stringify(shares));
    assert.ok(parts.to.every((part) => part.milli >= 0));
    assert.deepEqual(parts.to.map((part) => part.key), [keys.a.public_x, keys.b.public_x, keys.c.public_x]);
  }
});

test("the co-op's statement checks, and can't be edited, borrowed or forged", async () => {
  const record = { lots: 3, credits_milli: 41500 };
  const statement = await Credit.sign(coop, keys.a.public_x, record, START);
  assert.deepEqual(await Credit.verify(statement, { coops, phone: keys.a.public_x }), { ok: true, coop: "coop-1", lots: 3, credits_milli: 41500, at: new Date(START).toISOString() });
  const code = async (s, phone = keys.a.public_x) => (await Credit.verify(s, { coops, phone })).code;
  assert.equal(await code({ ...statement, credits_milli: 99000 }), "bad_signature");
  assert.equal(await code({ ...statement, lots: 4 }), "bad_signature");
  assert.equal(await code({ ...statement, phone: keys.b.public_x }), "bad_signature");
  assert.equal(await code(statement, keys.b.public_x), "wrong_phone");
  assert.equal(await code(await Credit.sign({ id: "coop-1", key: keys.other }, keys.a.public_x, record, START)), "unknown_coop");
  assert.equal(await code(await Credit.sign({ id: "coop-2", key: keys.coop }, keys.a.public_x, record, START)), "unknown_coop");
  for (const bad of [null, {}, { ...statement, kind: "vouch" }, { ...statement, credits_milli: -1 }, { ...statement, credits_milli: 1.5 }, { ...statement, lots: "3" }]) {
    assert.equal(await code(bad), "bad_credit", JSON.stringify(bad)?.slice(0, 60));
  }
});

test("an offer of no portions is refused, and the split never divides by it", async () => {
  for (const portions of [0, -5]) {
    const chain = await run({ credits: 100, portions });
    assert.equal((await verify(chain)).code, "bad_link");
    // A checker that let it through (an older page) must not take the count down with it.
    const good = await run({ credits: 100 });
    const parts = Credit.split(chain, { ...(await verify(good)), portions, portions_left: 3, received_portions: null });
    assert.equal(parts.credits_milli, 100000);
  }
});

/**
 * A chain built link by link, each a minute apart: [event, data, key] after the ticket.
 */
async function build(links, item = "soup") {
  let t = START;
  const saved = Custody.now;
  Custody.now = () => t;
  try {
    let chain = [ticket(item)];
    for (const [event, data, key] of links) {
      t += MIN;
      chain = await Custody.append(chain, event, data, key);
    }
    return chain;
  } finally {
    Custody.now = saved;
  }
}

test("one person with a public ticket and fresh keys earns nothing (deep-security a1)", async () => {
  const [fakeDonor, driver, fakeShelter] = [await seededKey(9100), await seededKey(9101), await seededKey(9102)];
  const mine = new Set([driver.public_x]);
  const tail = (receiver) => [
    ["accepted", { to: "https://shelter.example", by: "2099-01-01T00:00:00Z" }, driver],
    ["picked_up", { challenge: "anything" }, driver],
    ["received", { site: "https://shelter.example", portions: 40 }, receiver],
  ];
  // Every key the attacker's own: the chain verifies and splits, but no donor the co-op knows offered it.
  const sybil = await build([["offered", { to: "https://shelter.example", to_key: fakeShelter.public_x, portions: 40, value: { credits: 10000 } }, fakeDonor], ...tail(fakeShelter)]);
  assert.equal((await verify(sybil)).ok, true);
  assert.equal((await split(sybil)).credits_milli, 10000000);
  assert.equal(Credit.witnessed(sybil, await verify(sybil), donors), null);
  assert.deepEqual(await record([sybil], mine), { lots: 0, credits_milli: 0 });
  // The real donor's offer naming no receiver key: any key could have signed received.
  const unnamed = await build([["offered", { to: "https://shelter.example", portions: 40, value: { credits: 100 } }, keys.donor], ...tail(fakeShelter)]);
  assert.deepEqual(await record([unnamed], mine), { lots: 0, credits_milli: 0 });
  // A co-op that names no donors counts nothing at all.
  const honest = await run({ credits: 10 });
  const a = new Set([keys.a.public_x]);
  assert.deepEqual(await Credit.record([honest], a, verify), { lots: 0, credits_milli: 0 });
  // A donor key the co-op knows for another kitchen doesn't count for this one.
  assert.deepEqual(await Credit.record([honest], a, verify, { donors: new Map([["https://bakery.example", keys.donor.public_x]]) }), { lots: 0, credits_milli: 0 });
  // A Set of a kitchen's keys works as one key does.
  assert.deepEqual(await Credit.record([honest], a, verify, { donors: new Map([["https://kitchen.example", new Set([keys.other.public_x, keys.donor.public_x])]]) }), { lots: 1, credits_milli: 10000 });
  // The receiver's refusal is the end it signed too, but a refused lot still earns nothing.
  const refused = await run({ credits: 10, end: "refused" });
  assert.equal(Credit.witnessed(refused, await verify(refused), donors).event, "refused");
  assert.deepEqual(await record([refused], a), { lots: 0, credits_milli: 0 });
});

test("a driver that reroutes a real offer to its own second key earns nothing", async () => {
  const [driver, sybil] = [await seededKey(9103), await seededKey(9104)];
  const chain = await build([
    ["offered", { to: "https://shelter.example", to_key: keys.shelter.public_x, portions: 10, value: { credits: 500 } }, keys.donor],
    ["accepted", { to: "https://shelter.example" }, driver],
    ["picked_up", { challenge: "x" }, driver],
    ["rerouted", { to: "https://sybil.example", to_key: sybil.public_x }, driver],
    ["received", { site: "https://sybil.example", portions: 10 }, sybil],
  ]);
  const v = await verify(chain);
  assert.equal(v.ok, true);
  assert.equal(v.receiver_named_by, "driver");
  assert.deepEqual(await record([chain], new Set([driver.public_x])), { lots: 0, credits_milli: 0 });
  // Whatever a checker's result says, the end's key isn't the one the donor's offer names.
  assert.equal(Credit.witnessed(chain, { ...v, receiver_named_by: "donor" }, donors), null);
  // A failed check is never witnessed.
  assert.equal(Credit.witnessed(await run(), { ok: false }, donors), null);
});
