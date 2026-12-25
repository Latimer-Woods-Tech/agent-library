// The city's engine (city.js) run headless for one seed: thirty hours of donors, drivers,
// receivers and neighbours against the real relay in this process, with every forger act, a
// donor who releases one lot twice, and the relay down for a while. Every check here is the
// real code's: the test reads the city's ledger and the relay's store and asks the protocol
// again.
// Run from the repo: node --test "sites/city/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { City, FORGER_ACTS, HOUR, MIN } = await import("../city.js");
const { Custody } = await import("../custody.js");
const { Credit } = await import("../credit.js");
const { Exchange } = await import("../exchange.js");
const { Slips } = await import("../slips.js");

const SEED = 4242;

/**
 * Run a city for a seed: the trouble and forgeries at fixed times, so a second run of the
 * same seed does exactly the same.
 *
 * :param seed: The seed.
 * :param hours: How long.
 * :return: A promise of {city, forged, double, sybil}.
 */
async function runCity(seed, hours) {
  const city = await City.create(seed);
  const forged = [];
  let double = null;
  let sybil = null;
  const marks = [
    [2, async () => {
      double = await city.doubleRelease();
    }],
    [5, async () => {
      for (const act of ["tamper", "copied", "weak_key", "respelled", "end_time", "phantom", "withdraw", "jump_queue", "fake_stamp", "read_note", "fake_note", "fake_vouch"]) forged.push(await city.forge(act));
    }],
    [6, async () => city.setRelayDown(true)],
    [7, async () => city.setRelayDown(false)],
    [9, async () => {
      forged.push(await city.forge("replay"));
    }],
    [hours - 1, async () => {
      for (const act of ["inflate", "confirm"]) forged.push(await city.forge(act));
      sybil = await city.sybil();
    }],
  ];
  let at = 0;
  for (const [hour, fn] of marks) {
    if (hour > hours) continue;
    await city.advance((hour - at) * HOUR);
    at = hour;
    // A task is an event: it runs when the clock does.
    const done = city.task(fn);
    await city.advance(0);
    await done;
  }
  await city.advance((hours - at) * HOUR);
  await city.timebank();
  return { city, forged, double, sybil };
}

const run = runCity(SEED, 30);

test("every link an honest phone signed verifies with the real code, in the ledger and at the relay", async () => {
  const { city } = await run;
  assert.equal(city.honestFailures.length, 0, JSON.stringify(city.honestFailures.slice(0, 5)));
  assert.ok(city.invariants().honest_links.ok);
  const signed = city.ledger.filter((e) => e.check === "Custody.verify" && e.role !== "forger");
  // 90: a donor that picks the same item twice in a window now offers that lot once, so there
  // are no duplicate offers (or their lapses) to count; more of the runs that remain are received.
  assert.ok(signed.length > 90, `only ${signed.length} run links`);
  // Each run the relay holds checks again, here, with its donor's key: ticket and chain.
  Custody.now = () => city.clock.t;
  let held = 0;
  for (const room of city.rooms.filter((x) => x.kind === "food")) {
    for (const chain of await city.store.list(`${room.id}/chain/`)) {
      const donor = city.byOrigin.get(chain[0].issuer_origin);
      const v = await Custody.verify(chain, { donorKey: donor.key.public_x });
      assert.ok(v.ok, `${v.code}: ${v.reason}`);
      const slip = await Slips.verify(chain[0], donor.meta, { nowMs: Date.parse(chain[0].issued_at), expectedOrigin: donor.origin });
      assert.equal(slip.state, "verified");
      held += 1;
    }
  }
  // Drivers go by a street post to be stamped between runs, so fewer runs fit in the 30 hours.
  assert.ok(held > 15, `the relay holds only ${held} runs`);
  for (const chain of await city.store.list(`${city.boardRoom.id}/exchange/`)) {
    const v = await Exchange.verify(chain, { nowMs: city.clock.t });
    assert.ok(v.ok, `${v.code}: ${v.reason}`);
  }
  // The city ran: runs ended in more than one way, and exchanges were confirmed.
  const s = city.stats();
  // Drivers go by a shop or a donor's door to be stamped between runs: fewer runs fit.
  assert.ok(s.ended.received > 12, JSON.stringify(s));
  assert.ok(s.portions > 300);
  assert.ok(s.confirmed > 3, JSON.stringify(s));
});

test("honest couriers earn credit and a record, counted only from runs a known donor offered and its named receiver ended", async () => {
  const { city } = await run;
  // 15 of 16 received lots for seed 4242: the one rerouted to another receiver's key earns
  // nothing, since only the driver named that receiver (credit.js, Credit.witnessed).
  assert.ok(city.counts.credit_lots >= 12, JSON.stringify(city.counts));
  assert.ok(city.counts.credits_milli > 300000, JSON.stringify(city.counts));
  assert.equal(city.creditViolations.length, 0);
  // The co-op's statements and vouches for the drivers' current keys carry what they earned.
  const statements = city.drivers.reduce((n, d) => n + (d.credit?.credits_milli ?? 0), 0);
  const runs = city.drivers.reduce((n, d) => n + (d.vouch?.record.runs ?? 0), 0);
  const kept = city.drivers.reduce((n, d) => n + (d.vouch?.record.kept ?? 0), 0);
  assert.ok(statements > 100000 && runs >= 4 && kept >= 4, JSON.stringify({ statements, runs, kept }));
});

test("each lot leaves a door at most once, and never after its lease or its end time", async () => {
  const { city } = await run;
  for (const [lot, list] of city.handovers) assert.equal(list.length, 1, `${lot} left a door ${list.length} times`);
  assert.ok(city.handovers.size > 12);
  assert.equal(city.safeViolations.length, 0);
  const inv = city.invariants();
  assert.ok(inv.door_once.ok && inv.end_times.ok);
  // Each handover was a door's real doorCheck saying ok.
  assert.equal(city.ledger.filter((e) => e.check === "Custody.doorCheck" && e.verdict === "ok" && e.kind === "door").length, city.handovers.size);
});

test("every forger act is refused, each by the code that should refuse it", async () => {
  const { forged } = await run;
  const tried = forged.filter((f) => !f.skipped);
  assert.deepEqual(tried.map((f) => f.act).sort(), Object.keys(FORGER_ACTS).sort(), JSON.stringify(forged.filter((f) => f.skipped)));
  for (const f of tried) assert.ok(f.refused, `${f.act} got through: ${JSON.stringify(f.checks)}`);
  const by = Object.fromEntries(tried.map((f) => [f.act, f.checks.map((c) => c.verdict)]));
  assert.deepEqual(by.tamper, ["bad_signature", "bad_signature"]);
  assert.deepEqual(by.copied, ["wrong_signer", "wrong_signer"]);
  // A weak key or a respelled one fails isKey, so its signature never checks.
  assert.deepEqual(by.weak_key, ["bad_signature", "bad_signature"]);
  assert.deepEqual(by.respelled, ["bad_signature", "bad_signature"]);
  // The ticket's own signature, then the offer's link to the ticket, then the relay's ticket check.
  assert.deepEqual(by.end_time, ["bad_signature", "broken_chain", "bad_ticket"]);
  assert.equal(by.phantom[0], "not_our_offer");
  // The relay already holds the donor's honest record of this ticket: 409, it keeps that one.
  assert.ok(["not_our_offer", "conflict"].includes(by.phantom[1]));
  assert.equal(by.withdraw[0], "wrong_signer");
  // Before the donor's district's turn: no stamp, then a real driver's stamp on the forger's phone.
  assert.deepEqual(by.jump_queue, ["not_your_turn", "wrong_phone"]);
  // A stamp signed by no post the city knows, then a post's real stamp with its time moved.
  assert.deepEqual(by.fake_stamp, ["unknown_place", "bad_signature"]);
  // A drop-off sealed to another phone: refused by name, unopenable by key, and re-addressing breaks its signature.
  assert.deepEqual(by.read_note, ["not_for_this_phone", "sealed", "bad_signature"]);
  assert.deepEqual(by.fake_note, ["not_the_sender"]);
  // A vouch the forger signed, a real one shown for another phone, a real one with a better record.
  assert.deepEqual(by.fake_vouch, ["unknown_coop", "wrong_phone", "bad_signature"]);
  assert.ok(["wrong_challenge", "not_collected", "already_collected"].includes(by.replay[0]), by.replay.join());
  assert.equal(by.replay[1], "already_collected");
  assert.equal(by.inflate[0], "bad_signature");
  assert.equal(by.confirm[0], "wrong_signer");
});

test("the time bank counts only minutes both sides signed", async () => {
  const { city, sybil } = await run;
  const bank = city.timebankView;
  assert.ok(bank.ok, JSON.stringify({ minutes: bank.minutes, truth: bank.truth }));
  assert.ok(bank.minutes > 0);
  // Again from the relay's store: each done step with minutes, counted only if its strand was
  // confirmed by the other side.
  let confirmed = 0;
  let unconfirmed = 0;
  const verified = [];
  for (const room of city.rooms.filter((x) => x.kind === "board")) {
    for (const chain of await city.store.list(`${room.id}/exchange/`)) {
      const v = await Exchange.verify(chain, { nowMs: city.clock.t });
      verified.push(v);
      for (const link of chain) {
        if (link.event !== "done" || !link.data.minutes) continue;
        const strand = v.strands[link.data.slot ? `slot:${link.data.slot}` : "main"];
        if (["confirmed", "rated"].includes(strand.state) || chain.some((l) => l.event === "confirmed" && (l.data.slot ?? null) === (link.data.slot ?? null))) {
          confirmed += link.data.minutes;
        } else {
          unconfirmed += link.data.minutes;
        }
      }
    }
  }
  const given = Object.values(Exchange.timebank(verified)).reduce((s, x) => s + x.given, 0);
  assert.equal(given, confirmed);
  assert.equal(bank.minutes, confirmed);
  assert.equal(bank.waiting, unconfirmed);
  // The open issue: two keys one person holds can mint hours, and the protocol can't tell.
  assert.equal(sybil.verdict, "ok");
  assert.equal(sybil.minutes, 720);
});

test("a donor's double release: both records verify, the door refuses the second, the relay proves it", async () => {
  const { city, double } = await run;
  assert.ok(double, "no double release was set up");
  assert.ok(double.sameKey);
  const runs = double.runs.map((id) => city.runs.get(id));
  // Both tickets and offers verify on their own.
  for (const r of runs) {
    const v = await Custody.verify(r.local);
    assert.ok(v.ok);
  }
  // The relay passes on proof of the double offer, which anyone can check from the two offers.
  const proof = await Custody.doubleOffer(runs[0].local, runs[1].local);
  assert.ok(proof);
  assert.equal(proof.lot_key, double.lotKey);
  // At most one of the two left the door.
  assert.ok((city.handovers.get(double.lotKey) ?? []).length <= 1);
});

test("the same seed gives the same city and the same ledger", async () => {
  const a = await runCity(SEED, 10);
  const b = await runCity(SEED, 10);
  const text = (city) => city.ledger.map((e) => [e.t, e.kind, e.id, e.event, e.party, e.verdict, e.check, e.note].join("|")).join("\n");
  assert.ok(a.city.ledger.length > 100);
  assert.equal(text(a.city), text(b.city));
  const c = await City.create(SEED + 1);
  await c.advance(3 * HOUR);
  assert.notEqual(text(c), text(a.city).split("\n").slice(0, c.ledger.length).join("\n"));
  assert.ok(MIN > 0);
});

test("a booked lot doesn't leave its door before the time in its signed offer", async () => {
  const c = await City.create(SEED + 2);
  const window = 30 * MIN;
  // Just after a window opens, so the booked time fits in the lease.
  await c.advance(HOUR + window - ((c.clock.t + HOUR) % window) + MIN);
  const donor = c.donors[0];
  let run = null;
  const done = c.task(async () => {
    run = await c.release(donor, { readyIn: 20 });
  });
  await c.advance(0);
  await done;
  assert.ok(run?.readyAt, "the lot wasn't booked");
  const offered = run.local.find((link) => link.event === "offered");
  assert.equal(Date.parse(offered.data.ready_at), run.readyAt);
  // Past the last wave, so whose turn it is doesn't come into it.
  await c.advance(9 * MIN);
  const pickup = async () => {
    const d = c.drivers[0];
    c.as(d);
    const accepted = await Custody.append(run.local, "accepted", { to: offered.data.to, box: d.card, ...(d.vouch ? { vouch: d.vouch } : {}) }, d.key);
    const challenge = c.newChallenge();
    return c.doorVerdict(donor, await Custody.append(accepted, "picked_up", { challenge }, d.key), challenge);
  };
  const early = await pickup();
  assert.equal(early.code, "not_ready");
  await c.advance(run.readyAt - c.clock.t + MIN);
  const later = await pickup();
  assert.notEqual(later.code, "not_ready");
});

test("a car that breaks down hands its lot on: only the named phone takes it over, and the first can't sign after", async () => {
  const c = await City.create(SEED + 3);
  let d = null;
  // Wait for a driver on the way to a receiver while another phone is free to take over.
  const free = (x) => x.onShift && !x.task && !x.manual && x.card;
  for (let n = 0; n < 400 && !d; n += 1) {
    await c.advance(5 * MIN);
    if (c.drivers.some(free)) d = c.drivers.find((x) => x.task?.phase === "to receiver" && x.chain?.at(-1)?.event !== "handed_on");
  }
  assert.ok(d, "no driver was on the way to a receiver with another free");
  const id = d.task.run;
  const first = d.key;
  const done = c.task(() => c.handOn(d, id));
  await c.advance(0);
  await done;
  const handed = d.chain.at(-1);
  assert.equal(handed.event, "handed_on", "nobody was free to take the lot over");
  const helper = c.byKey.get(handed.data.to_key);
  assert.ok(helper && helper !== d);
  await c.advance(3 * HOUR);
  const run = c.runs.get(id);
  const chain = await c.store.get(`${run.room}/chain/${id}`);
  const took = chain.find((link) => link.event === "took_over");
  assert.equal(took?.key, handed.data.to_key);
  assert.ok(["received", "refused", "lost"].includes(run.end), run.end);
  const saved = Custody.now;
  Custody.now = () => c.clock.t;
  assert.equal((await Custody.verify(chain)).ok, true);
  // After the handoff, the first phone's links are refused, and so is a third phone taking over.
  const upTo = chain.slice(0, chain.indexOf(took) + 1);
  assert.equal((await Custody.verify(await Custody.append(upTo, "checkpoint", {}, first))).code, "wrong_signer");
  const atHandoff = chain.slice(0, chain.findIndex((link) => link.event === "handed_on") + 1);
  const other = c.drivers.find((x) => x !== d && x !== helper);
  assert.equal((await Custody.verify(await Custody.append(atHandoff, "took_over", {}, other.key))).code, "wrong_signer");
  // A received lot's credit is shared by both phones, as the handoff's share says, and adds up.
  const split = Credit.split(chain, await Custody.verify(chain));
  if (run.end === "received") {
    assert.deepEqual(split.to.map((part) => part.key), [first.public_x, handed.data.to_key]);
    assert.equal(split.to[0].milli + split.to[1].milli, split.credits_milli);
    const share = handed.data.share;
    assert.equal(split.to[0].milli, share === undefined ? Math.floor(split.credits_milli / 2) : Math.floor((split.credits_milli * share) / 1000));
  } else {
    assert.equal(split, null);
  }
  Custody.now = saved;
});

test("the city never calls a lot safe: its words, its desk's words and its log say end time", async () => {
  const { readFile } = await import("node:fs/promises");
  // Code names like past_safe_until and safeViolations are not words a visitor reads.
  const said = (text) => text.match(/[^\n]{0,30}\bsafe\b[^\n]{0,30}/gi) ?? [];
  for (const file of ["city.js", "site.js", "site-actions.js", "city_desk.hocon", "city_desk.network.json"]) {
    assert.deepEqual(said(await readFile(new URL(`../${file}`, import.meta.url), "utf8")), [], file);
  }
  const city = await City.create(SEED);
  await city.advance(6 * HOUR);
  for (const act of Object.keys(FORGER_ACTS)) await city.forge(act);
  const log = city.ledger.map((e) => `${e.event} ${e.note ?? ""} ${e.reason ?? ""}`).join("\n");
  assert.deepEqual(said(log), [], "the city's log");
  assert.deepEqual(said(JSON.stringify([FORGER_ACTS, await city.invariants()])), [], "the forger's acts and the invariants");
});
