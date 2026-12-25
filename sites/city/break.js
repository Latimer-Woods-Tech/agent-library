// The "Break it" panel's three attacks, run against the city as it is now (script.js shows
// them). Each one takes the city's live records, makes its copy, and asks the same checks the
// city runs: Custody.verify, Credit.record, Vouch.record, and the city's own invariants. What
// they answer is what the panel shows; nothing here decides a verdict. The attacks never write
// to the relay or change a record the city holds; only "unplug the relay" changes the city, by
// switching on the relay-down trouble a visitor can switch on anyway.
//
// No DOM code: the page and the node tests (tests/break.test.mjs) run it alike.
import { Custody } from "./custody.js";
import { Credit } from "./credit.js";
import { Vouch } from "./vouch.js";
import { seededKey, mix, MIN } from "./sim.js";

// The site a crooked courier names as its own receiver. It's no receiver this city knows.
export const SYBIL_SITE = "https://sybil.quillbrook.example";

// A driver's phone with a lot on board, on its way to the receiver's door.
const ON_ROAD = ["to receiver", "at receiver"];

/**
 * Run fn with the protocol's clock set to the city's, as the city's own checks run.
 */
async function onCityClock(city, fn) {
  const saved = Custody.now;
  Custody.now = () => city.clock.t;
  try {
    return await fn();
  } finally {
    Custody.now = saved;
  }
}

/**
 * Flip one bit of one decimal digit: 0 and 1 swap, 2 and 3, and so on. An hour such as 23
 * stays an hour (22), so the text still reads as a time and only the signature can catch it.
 */
function flipDigit(text, at) {
  const digit = Number(text[at]);
  if (!Number.isInteger(digit) || text[at] === " ") throw new Error(`no digit at ${at} in ${text}`);
  return text.slice(0, at) + String(digit ^ 1) + text.slice(at + 1);
}

const verdict = (v) => (v.ok ? { ok: true, state: v.state } : { ok: false, code: v.code, at_link: v.at_link, reason: v.reason });

export class Break {
  /**
   * One character changed in one link of a chain, on a copy. The ticket (link 0) has its end
   * time moved by an hour; a link that counts portions has the count changed; any other link
   * has the minute it was signed changed. Each is one digit, one bit apart.
   *
   * :param chain: A chain.
   * :param i: Which link, 0 to chain.length - 1.
   * :return: {chain, field, before, after}: the changed copy, and what changed.
   */
  static flipOne(chain, i) {
    if (!Number.isInteger(i) || i < 0 || i >= chain.length) throw new RangeError(`no link ${i} in a chain of ${chain.length}`);
    const copy = structuredClone(chain);
    const link = copy[i];
    if (i === 0) {
      // ISO time: the hour's last digit is at 12.
      const before = link.due_at;
      link.due_at = flipDigit(before, 12);
      return { chain: copy, field: "due_at", before, after: link.due_at };
    }
    if (Number.isInteger(link.data?.portions)) {
      const before = String(link.data.portions);
      const after = flipDigit(before, before.length - 1);
      link.data.portions = Number(after);
      return { chain: copy, field: "data.portions", before, after };
    }
    // The minute's last digit is at 15.
    const before = link.at;
    link.at = flipDigit(before, 15);
    return { chain: copy, field: "at", before, after: link.at };
  }

  /**
   * A run's longest chain the city holds: the relay's copy, or the last one signed locally.
   */
  static chainOf(run) {
    return [run.held, run.local].filter(Array.isArray).sort((a, b) => b.length - a.length)[0] ?? null;
  }

  /**
   * The runs a receiver signed for, newest first.
   *
   * :param city: The City.
   * :return: [{id, run, chain}].
   */
  static delivered(city) {
    return [...city.runs.values()]
      .filter((run) => run.end === "received" && Break.chainOf(run)?.some((link) => link.event === "received"))
      .map((run) => ({ id: run.id, run, chain: Break.chainOf(run) }))
      .sort((a, b) => Date.parse(b.chain.at(-1).at) - Date.parse(a.chain.at(-1).at));
  }

  /**
   * Forge a record: one character changed in one link of a delivered run's chain, then
   * Custody.verify on the forged copy and on the untouched chain, with the donor's own key.
   *
   * :param city: The City.
   * :param runId: A delivered run's id (from delivered()).
   * :param i: Which link to change.
   * :return: A promise of {id, title, donor, receiver, links, i, event, field, before, after,
   *     forged, honest}: forged and honest are Custody.verify's verdicts, or null when the run
   *     isn't a delivered one.
   */
  static async forge(city, runId, i) {
    const found = Break.delivered(city).find((x) => x.id === runId);
    if (!found) return null;
    const { run, chain } = found;
    const donor = city.parties.get(run.donor);
    const flipped = Break.flipOne(chain, i);
    return onCityClock(city, async () => ({
      id: run.id,
      title: run.title,
      donor: donor.org,
      receiver: city.parties.get(run.receiver).org,
      links: chain.length,
      i,
      event: i === 0 ? "ticket" : chain[i].event,
      field: flipped.field,
      before: flipped.before,
      after: flipped.after,
      check: "Custody.verify",
      forged: verdict(await Custody.verify(flipped.chain, { donorKey: donor.key.public_x })),
      honest: verdict(await Custody.verify(chain, { donorKey: donor.key.public_x })),
    }));
  }

  /**
   * The rule the co-op counted credit by before it asked who signed (credit.js, deep-security
   * a1): every chain that verifies, split by Credit.split. A toy, kept only to show what the
   * attack would have earned; the city never counts by it.
   *
   * :return: A promise of {lots, credits_milli}.
   */
  static async oldRule(chains, keys) {
    const out = { lots: 0, credits_milli: 0 };
    for (const chain of chains) {
      const split = Credit.split(chain, await Custody.verify(chain));
      const mine = split?.to.filter((part) => keys.has(part.key)) ?? [];
      if (!mine.length) continue;
      out.lots += 1;
      out.credits_milli += mine.reduce((sum, part) => sum + part.milli, 0);
    }
    return out;
  }

  /**
   * What the co-op's own code makes of one chain, for one courier's keys: Custody.verify,
   * whether the offer's signer is the donor key it knows and the end's signer the receiver the
   * offer names, then Credit.record and Vouch.record as the co-op runs them.
   */
  static async judge(city, chain, keys) {
    const verify = async (c) => Custody.verify(c);
    const offered = chain.find((link) => link.event === "offered");
    const end = chain.findLast((link) => link.event === "received" || link.event === "refused");
    const known = city.coopDonors.get(chain[0].issuer_origin);
    const v = await Custody.verify(chain);
    return {
      verify: { ...verdict(v), named_by: v.receiver_named_by ?? null },
      donor_known: !!offered && offered.key === known,
      receiver_named: !!end && !!offered && end.key === offered.data?.to_key,
      credit: await Credit.record([chain], keys, verify, { donors: city.coopDonors }),
      vouch: await Vouch.record([chain], keys, verify, { donors: city.coopDonors }),
      old_rule: await Break.oldRule([chain], keys),
    };
  }

  /**
   * Sybil courier: one courier fakes a delivery between keys it holds, to farm credit.
   *
   * Three fresh keys sign a donor's offer, the run, and "received", on a real ticket copied
   * from the room (anyone may read it). Then a real phone in the city, with a real offer,
   * signs a reroute to a receiver key it holds itself. Each chain goes to the co-op's real
   * Credit.record and Vouch.record. Neither chain is put to the relay.
   *
   * :param city: The City.
   * :return: A promise of {skipped} when the room holds no ticket yet, else {ticket, fake,
   *     reroute, honest}: reroute is null when no phone has picked up a lot this shift, and
   *     honest is what the same code counts for a real courier's runs, or null.
   */
  static async sybil(city) {
    return onCityClock(city, async () => {
      const chains = await city.roomChains();
      const newest = chains.map(({ chain }) => chain).filter((chain) => chain.some((link) => link.event === "offered")).at(-1);
      if (!newest) return { skipped: true };
      const ticket = newest[0];
      const n = (city.sybilTries = (city.sybilTries ?? 0) + 1);
      const [fakeDonor, phone, fakeReceiver] = await Promise.all(["donor", "phone", "receiver"].map((role) => seededKey(mix(city.seed, "sybil", role, n))));
      // The fake run: an offer of 40 portions worth 40 credits, the courier's own pickup code,
      // and its own receiver counting all 40.
      let fake = [ticket];
      fake = await Custody.append(fake, "offered", { to: SYBIL_SITE, to_key: fakeReceiver.public_x, kind: ["ambient"], portions: 40, value: { credits: 40 } }, fakeDonor);
      fake = await Custody.append(fake, "accepted", { to: SYBIL_SITE }, phone);
      fake = await Custody.append(fake, "picked_up", { challenge: "any-code-it-likes" }, phone);
      fake = await Custody.append(fake, "received", { site: SYBIL_SITE, portions: 40 }, fakeReceiver);
      const donor = city.byOrigin.get(ticket.issuer_origin);
      const out = {
        ticket: { item_id: ticket.item_id, donor: donor.org },
        fake: { ...(await Break.judge(city, fake, new Set([phone.public_x]))), with_donor_key: verdict(await Custody.verify(fake, { donorKey: donor.key.public_x })) },
        reroute: null,
        honest: null,
      };
      // A real phone, its current key, a real offer it picked up: cut its chain there and
      // reroute the lot to the courier's own receiver key.
      for (const { chain } of [...chains].reverse()) {
        const at = chain.findIndex((link) => link.event === "picked_up");
        const d = at > 0 ? city.drivers.find((x) => x.key.public_x === chain[at].key) : null;
        if (!d) continue;
        const runDonor = city.byOrigin.get(chain[0].issuer_origin);
        let crooked = chain.slice(0, at + 1);
        crooked = await Custody.append(crooked, "rerouted", { to: SYBIL_SITE, to_key: fakeReceiver.public_x, reason: "receiver_full" }, d.key);
        // The bag code is on the offer, which the courier holds: its receiver names it too.
        const { portions, bag } = crooked.find((link) => link.event === "offered").data;
        crooked = await Custody.append(crooked, "received", { site: SYBIL_SITE, portions, ...(bag ? { bag } : {}) }, fakeReceiver);
        out.reroute = { driver: d.label, donor: runDonor.org, ...(await Break.judge(city, crooked, d.keys)), with_donor_key: verdict(await Custody.verify(crooked, { donorKey: runDonor.key.public_x })) };
        break;
      }
      // The same code on a real courier's real runs: what it does count.
      const all = [];
      for (const room of city.rooms.filter((x) => x.kind === "food")) all.push(...(await city.store.list(`${room.id}/chain/`)));
      const last = Break.delivered(city).find((x) => x.run.driver);
      const courier = last ? city.parties.get(last.run.driver) : null;
      if (courier?.keys) {
        const credit = await Credit.record(all, courier.keys, (chain) => Custody.verify(chain), { donors: city.coopDonors });
        out.honest = { driver: courier.label, ...credit };
      }
      return out;
    });
  }

  /**
   * The city's invariants, counted.
   *
   * :return: A promise of {held, of, broken: [names]}.
   */
  static async invariants(city) {
    // The time bank invariant reads the board rooms: read them again first.
    if (city.boardRoom) await city.timebank();
    const all = Object.entries(city.invariants());
    const broken = all.filter(([, v]) => !v.ok).map(([k]) => k);
    return { held: all.length - broken.length, of: all.length, broken };
  }

  /**
   * Unplug the relay: wait (on the city's clock) for a lot to be on the road, switch the
   * relay-down trouble on, and run the city until those lots' runs end or minutes run out.
   * Then plug it back in and run a few more minutes, so the outboxes can empty. If the relay
   * was already down, it stays down.
   *
   * :param city: The City. Call it when nothing else is running the clock.
   * :param options: wait (minutes to wait for a lot on the road), minutes (longest outage),
   *     after (minutes with the relay back).
   * :return: A promise of {waited, from, to, minutes, runs: [{id, title, end}], links: {ok,
   *     refused}, ended: {how: n}, outbox: {before, down, after}, during, after, was_off,
   *     relay_back}: during and after are invariants() with the relay down and once it is back
   *     (after is null when it stays down); was_off says the relay was still down at the end.
   */
  static async unplug(city, { wait = 180, minutes = 60, after = 10 } = {}) {
    const wasDown = city.net.relayDown;
    const onRoad = () => city.drivers.filter((d) => ON_ROAD.includes(d.task?.phase)).map((d) => d.task.run);
    let waited = 0;
    while (!onRoad().length && waited < wait) {
      await city.advance(MIN);
      waited += 1;
    }
    const ids = onRoad();
    const from = city.clock.t;
    const seen = city.ledger.length;
    const outboxBefore = city.stats().outbox;
    if (!wasDown) city.setRelayDown(true);
    let down = 0;
    // With lots on the road, until each run has ended; with none, half an hour.
    while (down < minutes && (ids.length ? ids.some((id) => !city.runs.get(id)?.end) : down < 30)) {
      await city.advance(MIN);
      down += 1;
    }
    // Read before it is plugged back in: the relay really was off for all of it.
    const wasOff = city.net.relayDown;
    const entries = city.ledger.slice(seen).filter((e) => e.kind === "run" && e.check === "Custody.verify");
    const ended = {};
    for (const id of ids) {
      const how = city.runs.get(id)?.end ?? "still on the road";
      ended[how] = (ended[how] ?? 0) + 1;
    }
    const out = {
      waited,
      from,
      to: city.clock.t,
      minutes: down,
      runs: ids.map((id) => ({ id, title: city.runs.get(id)?.title, end: city.runs.get(id)?.end ?? null })),
      ended,
      links: { ok: entries.filter((e) => e.verdict === "ok").length, refused: entries.filter((e) => e.verdict !== "ok").length },
      outbox: { before: outboxBefore, down: city.stats().outbox, after: null },
      during: await Break.invariants(city),
      after: null,
      was_off: wasOff,
      relay_back: !wasDown,
    };
    if (!wasDown) {
      city.setRelayDown(false);
      await city.advance(after * MIN);
      out.outbox.after = city.stats().outbox;
      out.after = await Break.invariants(city);
    }
    return out;
  }
}
