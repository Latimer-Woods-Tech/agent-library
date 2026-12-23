// Randomized city runs: a seeded city, then a seeded schedule of trouble, forgeries, double
// releases, sybils and acts a visitor could take as any party, at random times. After each
// history the invariants are asked again with the real code: the city's own (door once,
// safe-until, honest links, forgeries, time bank), every run and exchange the relay holds,
// and that nothing threw. A failure prints the seed and its schedule, so it replays.
//
//   node sites/city/tests/fuzz.mjs --runs 20 --seed 1
//   node sites/city/tests/fuzz.mjs --only 7 --seed 1 --trace
//   node sites/city/tests/fuzz.mjs --replay '<schedule JSON printed with a failure>'
//
// Not in run-all (one history takes about a minute); tests/city.test.mjs is the fixed one.
import { City, FORGER_ACTS, REASONS, HOUR, MIN } from "../city.js";
import { Custody } from "../custody.js";
import { Exchange } from "../exchange.js";
import { Slips } from "../slips.js";
import { rng } from "../sim.js";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);

const ACTS = ["relay", "relay", "profile", "blackout", "drawer", "skew", "clear", "double", "forge", "forge", "sybil", "release", "take", "receive", "problem", "withdraw", "post", "offer", "step", "step"];

/**
 * A schedule for one history: how long the city runs and what happens when. Acts name their
 * targets by a number, resolved against the city at the time (whichever run or party it
 * lands on), so the schedule itself is plain JSON.
 */
export function plan(seed) {
  const r = rng(seed);
  const hours = r.int(8, 30);
  const acts = [];
  for (let t = r.int(5, 40) * MIN; t < hours * HOUR; t += r.int(10, 120) * MIN) {
    const act = r.pick(ACTS);
    acts.push({ t, act, n: r.int(0, 1e6), m: r.int(0, 1e6), on: r.chance(0.5) });
  }
  return { seed, citySeed: r.int(1, 2 ** 31), hours, acts };
}

const VISITOR = new Set(["release", "take", "receive", "problem", "withdraw", "post", "offer", "step"]);
const pickOf = (list, n) => (list.length ? list[n % list.length] : null);

function act(city, a, out) {
  const runs = [...city.runs.values()];
  const open = runs.filter((x) => !x.end);
  switch (a.act) {
    case "relay": return city.setRelayDown(a.on);
    case "profile": return city.setProfile(pickOf(["normal", "rural", "mars"], a.n));
    case "blackout": return city.blackout((10 + (a.n % 170)) * MIN);
    case "drawer": return city.drawer(a.on ? null : pickOf(city.drivers, a.n)?.id);
    case "skew": return city.skew(pickOf(city.drivers, a.n)?.id, (6 + (a.m % 20)) * MIN);
    case "clear": return city.clearTrouble();
    case "double": return city.doubleRelease();
    case "forge": return city.forge(pickOf(Object.keys(FORGER_ACTS), a.n)).then((f) => out.forged.push(f));
    case "sybil": return city.sybil();
  }
  // A visitor acting as one party: its own choices stop for the act, then it runs itself again.
  // (The next act lets it run itself again even if this one never answers.)
  const as = (p, fn) => {
    if (!p) return null;
    city.be(p.id);
    return fn(p).finally(() => city.be(null));
  };
  switch (a.act) {
    case "release": return as(pickOf(city.donors, a.n), (p) => city.releaseAs(p.id));
    case "take": return as(pickOf(city.drivers, a.n), (p) => city.takeRun(p.id, pickOf(open, a.m)?.id ?? "none"));
    case "receive": {
      const run = pickOf(open.filter((x) => x.driver), a.m);
      const choice = a.on ? { event: "received" } : { event: "refused", reason: pickOf(REASONS.refused, a.n) };
      return run ? as(city.parties.get(run.receiver), (p) => city.receiveAs(p.id, run.id, choice)) : null;
    }
    case "problem": {
      const run = pickOf(runs.filter((x) => x.end === "received"), a.m);
      return run ? as(city.parties.get(run.receiver), (p) => city.problemAs(p.id, run.id, pickOf(REASONS.problem, a.n))) : null;
    }
    case "withdraw": {
      const run = pickOf(open, a.m);
      return run ? as(city.parties.get(run.donor), (p) => city.withdrawAs(p.id, run.id)) : null;
    }
    case "post": return as(pickOf(city.neighbours, a.n), (p) => city.postAs(p.id, pickOf(["help", "lend", "ride", "pet_care", "shifts", "ring"], a.m)));
    case "offer": return as(pickOf(city.neighbours, a.n), (p) => city.offerAs(p.id, pickOf([...city.exchanges.keys()], a.m) ?? "none"));
    case "step": {
      const n = pickOf(city.neighbours, a.n);
      const ex = pickOf([...(n?.ex.keys() ?? [])], a.m);
      const what = pickOf(["accept", "take", "done", "confirm", "handed_over", "joined", "met", "completed", "returned"], a.m >> 4);
      return ex ? as(n, (p) => city.stepAs(p.id, ex, what, 15 + (a.n % 240))) : null;
    }
  }
  throw new Error(`no act ${a.act}`);
}

/**
 * Run one schedule. Returns {failures: [text], stats, ledgerHash}.
 */
export async function runOne(schedule, options = {}) {
  const city = await City.create(schedule.citySeed);
  const out = { forged: [] };
  const failures = [];
  const pending = [];
  let at = 0;
  for (const a of schedule.acts) {
    await city.advance(a.t - at);
    city.be(null);
    at = a.t;
    // An act that waits on the network answers from a later event, or never (a phone in a
    // drawer gets no reply): the clock goes on either way, and what never answered is counted.
    const where = `act ${a.act} at ${(a.t / HOUR).toFixed(2)}h`;
    const entry = { where, settled: false };
    pending.push(entry);
    // Trouble and forgeries run as one event; a visitor's act is its own event already (the
    // city's *As methods), and an event that waited on another would wait forever.
    Promise.resolve(VISITOR.has(a.act) ? act(city, a, out) : city.task(() => act(city, a, out))).then(
      () => (entry.settled = true),
      (error) => {
        entry.settled = true;
        failures.push(`${where} threw: ${error.stack?.split("\n").slice(0, 3).join(" | ")}`);
      },
    );
    await city.advance(0);
    if (options.trace) console.log(`${(a.t / HOUR).toFixed(2)}h ${a.act}`);
  }
  try {
    city.clearTrouble();
    // Two hours of calm so outboxes empty and the relay holds what the phones signed.
    await city.advance(schedule.hours * HOUR - at + 2 * HOUR);
    await city.timebank();
  } catch (error) {
    failures.push(`the end threw: ${error.stack?.split("\n").slice(0, 3).join(" | ")}`);
  }
  for (const [name, inv] of Object.entries(city.invariants())) if (!inv.ok) failures.push(`invariant ${name}: ${inv.text}`);
  for (const f of out.forged) if (!f.skipped && !f.refused) failures.push(`forgery ${f.act} got through: ${JSON.stringify(f.checks)}`);
  // What the relay holds, checked again here with each donor's key.
  Custody.now = () => city.clock.t;
  for (const room of city.rooms.filter((x) => x.kind === "food")) {
    for (const chain of await city.store.list(`${room.id}/chain/`)) {
      const donor = city.byOrigin.get(chain[0].issuer_origin);
      const v = await Custody.verify(chain, { donorKey: donor.key.public_x });
      if (!v.ok) failures.push(`relay holds a run that fails Custody.verify: ${v.code}`);
      const slip = await Slips.verify(chain[0], donor.meta, { nowMs: Date.parse(chain[0].issued_at), expectedOrigin: donor.origin });
      if (slip.state !== "verified") failures.push(`relay holds a ticket that fails Slips.verify: ${slip.state}`);
    }
  }
  for (const room of city.rooms.filter((x) => x.kind === "board")) {
    for (const chain of await city.store.list(`${room.id}/exchange/`)) {
      const v = await Exchange.verify(chain, { nowMs: city.clock.t });
      if (!v.ok) failures.push(`relay holds an exchange that fails Exchange.verify: ${v.code}`);
    }
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(city.ledger)));
  const unanswered = pending.filter((x) => !x.settled).map((x) => x.where);
  return { failures, stats: city.stats(), ledgerHash: Buffer.from(digest).toString("hex").slice(0, 16), forged: out.forged.length, unanswered };
}

async function main() {
  if (opt("replay", null)) {
    const schedule = JSON.parse(opt("replay"));
    const res = await runOne(schedule, { trace: true });
    console.log(res.failures.length ? res.failures.join("\n") : "no failure");
    return;
  }
  const seed = Number(opt("seed", 1));
  const runs = Number(opt("runs", 10));
  const only = opt("only", null);
  // --repeat: every history runs twice, and the two ledgers must be the same.
  const repeat = flag("repeat");
  let failed = 0;
  for (let i = 0; i < runs; i += 1) {
    if (only !== null && String(i) !== only) continue;
    const schedule = plan(seed * 100003 + i);
    const started = Date.now();
    const res = await runOne(schedule, { trace: flag("trace") });
    if (repeat) {
      const again = await runOne(schedule);
      if (again.ledgerHash !== res.ledgerHash) res.failures.push(`the same schedule gave a different ledger (${res.ledgerHash} vs ${again.ledgerHash})`);
    }
    const s = res.stats;
    console.log(`run ${i}: ${schedule.hours}h, ${schedule.acts.length} acts, ${res.forged} forgeries, received ${s.ended.received}, refused ${s.ended.refused}, lapsed ${s.ended.lapsed}, confirmed ${s.confirmed}, ${res.unanswered.length} acts never answered, ${((Date.now() - started) / 1000).toFixed(0)}s: ${res.failures.length ? "FAIL" : "ok"}`);
    if (res.failures.length) {
      failed += 1;
      for (const f of res.failures.slice(0, 8)) console.log(`  ${f}`);
      console.log(`  replay: node sites/city/tests/fuzz.mjs --replay '${JSON.stringify(schedule)}'`);
    }
  }
  console.log(`${failed} of ${only === null ? runs : 1} histories failed`);
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
