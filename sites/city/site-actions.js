// Registers Quillbrook's operations with the agent runtime, one group per sector of the city:
// donors, receivers, drivers, neighbours, the time bank, and trouble (the stress tests).
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Every rule stays in city.js and the protocol files it runs: each action is an act the page's
// own buttons also take, as the same party with the same key, so an assistant can do nothing
// a visitor can't, and the city's checks decide every link.
import { App } from "./script.js";
import { FORGER_ACTS, REASONS, DISTRICTS, MIN, clockText } from "./city.js";

const SECTORS = { donor: "donors", receiver: "receivers", driver: "drivers", neighbour: "neighbours" };
const PROFILES = ["help", "lend", "ride", "pet_care", "shifts", "ring"];
const STEPS = ["accept", "take", "done", "confirm", "handed_over", "joined", "met", "completed", "returned"];
const TROUBLE = ["relay_down", "relay_back", "network_normal", "network_rural", "network_mars", "blackout", "drawer", "skew", "clear"];
const ATTACKS = ["double_release", "forger", "sybil"];

const party = (role) => ({ type: "string", minLength: 3, maxLength: 16, description: `The ${role}'s id from website_list_parties, such as "${role}-1".` });
const RUN = { type: "string", minLength: 64, maxLength: 64, description: "The run's id from website_get_runs, copied exactly." };
const EXCHANGE = { type: "string", minLength: 64, maxLength: 64, description: "The exchange's id from website_get_exchanges, copied exactly." };

/**
 * The time a run or step happened, as the page shows it.
 */
const when = (t) => (t ? clockText(t) : null);

/**
 * Describes the city's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    for (const definition of SiteActions.definitions()) {
      actions.register(definition);
    }
  }

  static definitions() {
    return [
      // Reading the city: every sector reads these.
      {
        name: "get_city",
        description: "Read Quillbrook now: the clock, the seed, how many parties each sector has, the counters (runs received, refused, lost, lapsed; exchanges confirmed; time bank minutes; forgeries refused; messages lost), the trouble in force, and each invariant with whether it holds. Changes nothing.",
        effect: "read",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: SiteActions.city,
      },
      {
        name: "list_parties",
        description: "List one sector's parties: each with its id, label, organization (donors and receivers only; people are never named), and what it is doing now (a driver's run and phase, a receiver's load and who waits at its door, a neighbour's exchanges). Changes nothing.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["sector"],
          properties: { sector: { type: "string", enum: Object.values(SECTORS) } },
        },
        execute: SiteActions.parties,
      },
      {
        name: "get_runs",
        description: "List food runs, newest first: id, what and how many portions, donor, receiver, driver, state (offered, accepted, picked_up, or how it ended), safe-until and pickup-by times, and whether the lot was promised twice. Filter by state (open or ended) or by one party. Changes nothing.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            which: { type: "string", enum: ["open", "ended", "all"], description: "open if not said." },
            party: { type: "string", minLength: 3, maxLength: 16 },
            limit: { type: "integer", minimum: 1, maximum: 30 },
          },
        },
        execute: SiteActions.runs,
      },
      {
        name: "get_exchanges",
        description: "List neighbours' exchanges (help, lend, ride, pet_care, shifts, ring), newest first: id, kind, the poster, its fields, and its state as the relay holds it. Filter by kind or by one neighbour. Changes nothing.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            profile: { type: "string", enum: PROFILES },
            party: party("neighbour"),
            limit: { type: "integer", minimum: 1, maximum: 30 },
          },
        },
        execute: SiteActions.exchanges,
      },
      {
        name: "get_record",
        description: "Read one run's or exchange's whole signed chain, each link checked again by the real code (Slips.verify, Custody.verify or Exchange.verify over the chain up to it): event, signer (a role, never a name), time, data and verdict. Changes nothing.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["id"],
          properties: { id: { type: "string", minLength: 64, maxLength: 64, description: "A run's or an exchange's id, copied exactly." } },
        },
        execute: SiteActions.record,
      },
      {
        name: "get_timebank",
        description: "Read the time bank: minutes given and got per neighbour, counted only from exchanges both sides signed, checked against what posters confirmed, and the minutes still waiting for a confirm. Changes nothing.",
        effect: "read",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: SiteActions.timebank,
      },
      {
        name: "run_clock",
        description: "Move the city's clock on, as the page's Skip button does: every party acts on its own meanwhile, and replies over the network arrive. Returns the new time and what changed in the counters.",
        effect: "write",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["minutes"],
          properties: { minutes: { type: "integer", minimum: 5, maximum: 720 } },
        },
        execute: SiteActions.runClock,
      },
      {
        name: "be_party",
        description: "Act as one party, as the page's \"Be\" list does: its own automatic choices stop, so a receiver waits at its door for the visitor's choice and a donor releases only when asked. Give no party to let the whole city run itself again. Signs nothing.",
        effect: "write",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: { party: { type: "string", minLength: 3, maxLength: 16 } },
        },
        execute: SiteActions.be,
      },
      // Donors.
      {
        name: "release_food",
        description: "As a donor: sign a ticket for one of its lots and offer it to a receiver with room, as the donor's own site does. The city picks the lot and the receiver. Returns the run, or ok false (no_room) when no receiver has room today.",
        effect: "irreversible",
        inputSchema: { type: "object", additionalProperties: false, required: ["donor"], properties: { donor: party("donor") } },
        execute: (args) => SiteActions.act(["donor", args.donor], () => App.city.releaseAs(args.donor)),
      },
      {
        name: "withdraw_lot",
        description: "As a donor: withdraw one of its own open lots (dropped, gone). Its door refuses that lot from then on.",
        effect: "irreversible",
        inputSchema: { type: "object", additionalProperties: false, required: ["donor", "run"], properties: { donor: party("donor"), run: RUN } },
        execute: (args) => SiteActions.act(["donor", args.donor], () => App.city.withdrawAs(args.donor, args.run)),
      },
      // Drivers.
      {
        name: "take_run",
        description: "As a driver's phone: read the run at the relay and accept it. The first acceptance the relay holds wins; a phone that loses the race is told so.",
        effect: "irreversible",
        inputSchema: { type: "object", additionalProperties: false, required: ["driver", "run"], properties: { driver: party("driver"), run: RUN } },
        execute: (args) => SiteActions.act(["driver", args.driver], () => App.city.takeRun(args.driver, args.run)),
      },
      // Receivers.
      {
        name: "receive_run",
        description: "As a receiver, with a driver at its door: receive the lot, or refuse it with a reason. Its own page checks the chain first; a lot past safe-until or with a broken chain can only be refused. Use be_party first, or the receiver chooses on its own when the driver arrives.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["receiver", "run", "event"],
          properties: {
            receiver: party("receiver"),
            run: RUN,
            event: { type: "string", enum: ["received", "refused"] },
            reason: { type: "string", enum: REASONS.refused, description: "Needed for refused." },
          },
        },
        execute: (args) => SiteActions.act(["receiver", args.receiver], () => App.city.receiveAs(args.receiver, args.run, args.event === "refused" ? { event: "refused", reason: args.reason } : { event: "received" })),
      },
      {
        name: "report_problem",
        description: "As a receiver: report a problem with a lot it already received, with a reason. It is added to the run's record.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["receiver", "run", "reason"],
          properties: { receiver: party("receiver"), run: RUN, reason: { type: "string", enum: REASONS.problem } },
        },
        execute: (args) => SiteActions.act(["receiver", args.receiver], () => App.city.problemAs(args.receiver, args.run, args.reason)),
      },
      // Neighbours.
      {
        name: "post_exchange",
        description: "As a neighbour: post one exchange of this kind, its fields filled by the city from fixed lists (no names, addresses, times or prices exist anywhere). Pet care is unpaid; paid childcare and eldercare aren't offered.",
        effect: "irreversible",
        inputSchema: { type: "object", additionalProperties: false, required: ["neighbour", "profile"], properties: { neighbour: party("neighbour"), profile: { type: "string", enum: PROFILES } } },
        execute: (args) => SiteActions.act(["neighbour", args.neighbour], () => App.city.postAs(args.neighbour, args.profile)),
      },
      {
        name: "offer_on",
        description: "As a neighbour: offer to take an open exchange someone else posted.",
        effect: "irreversible",
        inputSchema: { type: "object", additionalProperties: false, required: ["neighbour", "exchange"], properties: { neighbour: party("neighbour"), exchange: EXCHANGE } },
        execute: (args) => SiteActions.act(["neighbour", args.neighbour], () => App.city.offerAs(args.neighbour, args.exchange)),
      },
      {
        name: "exchange_step",
        description: "As a neighbour: the next step its own side can sign on an exchange: accept (the earliest offer, as poster), take (a free shift slot), done (with minutes), confirm (as poster), handed_over, joined (a ring's member), met or completed (a ride), returned (a lend). The protocol refuses a step that isn't this side's or isn't next, and says why.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["neighbour", "exchange", "step"],
          properties: {
            neighbour: party("neighbour"),
            exchange: EXCHANGE,
            step: { type: "string", enum: STEPS },
            minutes: { type: "integer", minimum: 15, maximum: 720, description: "For done: minutes it took." },
          },
        },
        execute: (args) => SiteActions.act(["neighbour", args.neighbour], () => App.city.stepAs(args.neighbour, args.exchange, args.step, args.minutes ?? 60)),
      },
      // Trouble: what the city has to survive.
      {
        name: "set_trouble",
        description: "Make trouble, as the page's Trouble buttons do: the relay down or back, the network (normal city signal, rural one bar, Mars light delay), a blackout for some minutes, a driver's phone in a drawer for a day, a phone's clock 12 minutes fast (toggles), or clear it all. Signs nothing.",
        effect: "write",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["what"],
          properties: {
            what: { type: "string", enum: TROUBLE },
            minutes: { type: "integer", minimum: 10, maximum: 600, description: "For blackout. 120 if not said." },
            driver: party("driver"),
          },
        },
        execute: SiteActions.trouble,
      },
      {
        name: "attack",
        description: "Try an attack the protocol must survive, and report the real checks' verdicts: double_release (a donor promises one lot to two receivers), forger (every forgery: tamper, replay, a copied chain, a weak key, a stretched safe-until, and more; or one named act), or sybil (one person with two keys minting time bank minutes, an open issue).",
        effect: "write",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["kind"],
          properties: {
            kind: { type: "string", enum: ATTACKS },
            act: { type: "string", enum: Object.keys(FORGER_ACTS), description: "For forger: one act only. All if not said." },
          },
        },
        execute: SiteActions.attack,
      },
    ];
  }

  // --- Reading ------------------------------------------------------------------------------

  static async city() {
    await App.ready;
    const c = App.city;
    return {
      ok: true,
      time: clockText(c.clock.t),
      seed: c.seed,
      playing: App.playing,
      sectors: { donors: c.donors.length, receivers: c.receivers.length, drivers: c.drivers.length, neighbours: c.neighbours.length, relays: 1 },
      counters: c.stats(),
      trouble: SiteActions.troubleNow(),
      invariants: c.invariants(),
      acting_as: [...c.parties.values()].find((p) => p.manual)?.id ?? null,
    };
  }

  static troubleNow() {
    const t = App.city.trouble;
    return {
      relay_down: t.relayDown,
      network: t.profile,
      blackout_until: t.blackout && t.blackout[1] > App.city.clock.t ? clockText(t.blackout[1]) : null,
      phone_in_drawer: t.drawer?.party ?? null,
      clock_fast: t.skew?.party ?? null,
    };
  }

  static async parties(args) {
    await App.ready;
    const c = App.city;
    const role = Object.keys(SECTORS).find((k) => SECTORS[k] === args.sector);
    const list = { donor: c.donors, receiver: c.receivers, driver: c.drivers, neighbour: c.neighbours }[role] ?? [];
    return { ok: true, sector: args.sector, parties: list.map((p) => SiteActions.partyView(p)) };
  }

  static partyView(p) {
    const c = App.city;
    const base = { id: p.id, label: p.label, ...(p.org ? { org: p.org } : {}), ...(p.district !== undefined ? { district: DISTRICTS[p.district] } : {}), you_act_as_it: p.manual };
    if (p.role === "donor") {
      const mine = [...c.runs.values()].filter((r) => r.donor === p.id);
      return { ...base, kind: p.type, lots: p.items.map((i) => i.title), open_runs: mine.filter((r) => !r.end).length, runs: mine.length };
    }
    if (p.role === "receiver") {
      return { ...base, kind: p.type, takes: p.takes, room_today: Math.max(0, p.cap - p.load), at_door: p.waiting.map((w) => ({ run: w.run, driver: w.driver ?? null })) };
    }
    if (p.role === "driver") {
      // Where a street post last stamped its phone (offers there reach it first), and its record
      // of signed door times kept and broken.
      const stamp = c.freshStamp(p);
      return { ...base, on_shift: p.onShift, run: p.task?.run ?? null, also_carrying: (p.riders ?? []).map((x) => x.id), phase: p.task?.phase ?? null, stamped_in: stamp ? DISTRICTS[stamp.district] : null, stamped_at: stamp ? when(Date.parse(stamp.at)) : null, promises: p.promises ?? { kept: 0, broken: 0 }, shift_key: `${p.key.public_x.slice(0, 12)}…`, vouched_by: p.vouch ? c.coop.org : null, coop_record: p.vouch?.record ?? null };
    }
    return { ...base, exchanges: p.ex.size };
  }

  static runView(run) {
    const c = App.city;
    return {
      id: run.id,
      what: run.title,
      portions: run.portions,
      donor: `${run.donor} (${c.parties.get(run.donor).org})`,
      receiver: `${run.receiver} (${c.parties.get(run.receiver).org})`,
      driver: run.driver,
      state: run.end ?? run.state,
      safe_until: when(run.due),
      pickup_by: when(run.pickupBy),
      ...(run.readyAt ? { booked_ready_at: when(run.readyAt) } : {}),
      ...(run.batched ? { same_trip_as: run.batched } : {}),
      promised_twice: !!run.double,
      ...(run.promise ? { door_by: when(run.promise.by), door_promise_kept: run.promise.kept } : {}),
      ...(run.sealed ? { drop_off: run.sealed.rerouted ? "rerouted: the new receiver's public address" : "sealed to the driver's phone; nobody else can read it" } : {}),
      ...(run.eta ? { eta: when(run.eta.at), eta_from: run.eta.from === "record" ? "signed times of past runs" : "distance" } : {}),
    };
  }

  static async runs(args = {}) {
    await App.ready;
    const which = args.which ?? "open";
    const list = [...App.city.runs.values()]
      .filter((r) => (which === "all" ? true : which === "open" ? !r.end : !!r.end))
      .filter((r) => !args.party || [r.donor, r.receiver, r.driver].includes(args.party))
      .reverse()
      .slice(0, args.limit ?? 12);
    return { ok: true, time: clockText(App.city.clock.t), runs: list.map((r) => SiteActions.runView(r)) };
  }

  static async exchanges(args = {}) {
    await App.ready;
    const c = App.city;
    const me = args.party ? c.parties.get(args.party) : null;
    const list = [...c.exchanges.values()]
      .filter((x) => !args.profile || x.profile === args.profile)
      .filter((x) => !me || me.ex.has(x.id))
      .reverse()
      .slice(0, args.limit ?? 12);
    const views = [];
    for (const x of list) {
      const view = await SiteActions.settled(c.exchangeView(x.id));
      const { legs, ...fields } = x.fields;
      views.push({ id: x.id, kind: x.profile, poster: x.poster, fields: legs ? { ...fields, legs: legs.length } : fields, state: view?.verdict ?? "unknown", steps: view?.links.length ?? 0 });
    }
    return { ok: true, exchanges: views };
  }

  static async record(args) {
    await App.ready;
    const c = App.city;
    const view = c.runs.has(args.id) ? await SiteActions.settled(c.chainView(args.id)) : c.exchanges.has(args.id) ? await SiteActions.settled(c.exchangeView(args.id)) : null;
    if (!view) return { ok: false, code: "no_record", reason: "No run or exchange has that id." };
    return {
      ok: true,
      kind: c.runs.has(args.id) ? "run" : "exchange",
      verdict: view.verdict,
      links: view.links.map((l) => ({ i: l.i, event: l.event, signer: l.signer.label, at: l.at ? clockText(Date.parse(l.at)) : null, verdict: l.verdict, check: l.check, data: l.data })),
    };
  }

  static async timebank() {
    await App.ready;
    const c = App.city;
    const bank = await App.serial(() => c.timebank());
    const keys = Object.entries(bank.keys).map(([key, x]) => ({ neighbour: c.byKey.get(key)?.id ?? "unknown key", given: x.given, received: x.received }));
    return { ok: true, holds: bank.ok, minutes: bank.minutes, confirmed_by_posters: bank.truth, waiting_for_confirm: bank.waiting, per_neighbour: keys };
  }

  // --- Acting -------------------------------------------------------------------------------

  /**
   * Run one of the city's acts and wait for its answer, moving a paused clock on so a reply
   * over the network can arrive (the page's own settle). [role, id] names who acts: an id that
   * isn't a party of that role is refused before anything is signed.
   */
  static async act([role, id], start) {
    await App.ready;
    if (App.city.parties.get(id)?.role !== role) return { ok: false, code: "no_party", reason: `No ${role} has the id ${id}; website_list_parties lists them.` };
    const result = await App.settle(start());
    App.renderParty?.(true);
    return SiteActions.plain(result);
  }

  /**
   * A read the city runs as an event: answered as soon as the clock moves.
   */
  static settled(promise) {
    return App.settle(promise);
  }

  /**
   * What an act returned, without keys or whole chains: the agent needs the outcome only.
   */
  static plain(result) {
    if (!result || typeof result !== "object") return { ok: !!result };
    const out = { ok: result.ok !== false };
    for (const name of ["code", "reason", "verdict", "state"]) if (result[name] !== undefined) out[name] = result[name];
    if (result.run) out.run = SiteActions.runView(result.run);
    if (result.record?.id) out.exchange = { id: result.record.id, kind: result.record.profile, poster: result.record.poster };
    return out;
  }

  static async runClock(args) {
    await App.ready;
    const c = App.city;
    const before = c.stats();
    for (let left = args.minutes * MIN; left > 0; left -= 5 * MIN) {
      await App.serial(() => c.advance(Math.min(left, 5 * MIN)));
    }
    await App.serial(() => c.timebank());
    App.render();
    const after = c.stats();
    const changed = {};
    for (const [k, v] of Object.entries(after.ended)) if (v !== before.ended[k]) changed[k] = v - before.ended[k];
    for (const k of ["confirmed", "timebank", "forks", "races_lost", "dropped"]) if (after[k] !== before[k]) changed[k] = after[k] - before[k];
    return { ok: true, time: clockText(c.clock.t), changed, invariants_broken: Object.entries(c.invariants()).filter(([, v]) => !v.ok).map(([k]) => k) };
  }

  static async be(args = {}) {
    await App.ready;
    if (args.party && !App.city.parties.has(args.party)) return { ok: false, code: "no_party", reason: "No party has that id." };
    App.pick(args.party ?? null);
    return { ok: true, acting_as: args.party ?? null };
  }

  static async trouble(args) {
    await App.ready;
    const c = App.city;
    const what = args.what;
    if (what === "relay_down" || what === "relay_back") {
      c.setRelayDown(what === "relay_down");
    } else if (what.startsWith("network_")) {
      c.setProfile(what.slice("network_".length));
      document.getElementById("net").value = c.trouble.profile;
    } else if (what === "blackout") {
      c.blackout((args.minutes ?? 120) * MIN);
    } else if (what === "drawer") {
      if (!c.drawer(args.driver ?? null)) return { ok: false, code: "no_driver", reason: "No driver to put away." };
    } else if (what === "skew") {
      c.skew(args.driver ?? null);
    } else if (what === "clear") {
      await App.trouble("clear");
    }
    App.render();
    return { ok: true, trouble: SiteActions.troubleNow(), note: c.ledger.at(-1)?.note ?? "" };
  }

  static async attack(args) {
    await App.ready;
    const c = App.city;
    if (args.kind === "double_release") {
      const record = await App.settle(c.task(() => c.doubleRelease()));
      App.render();
      return record?.runs ? { ok: true, lot: record.lotKey, runs: record.runs, same_lot_key: record.sameKey, note: "Both tickets and both offers verify. The door hands the lot over once; watch both runs." } : { ok: false, code: "nothing_to_promise", reason: "No donor has a lot it could promise twice right now. Run the clock to a release window." };
    }
    if (args.kind === "sybil") {
      const result = await App.settle(c.task(() => c.sybil()));
      return { ok: true, verdict: result.verdict, minutes_minted: result.minutes, note: "An open issue: only membership (who vouches for a key) can stop one person holding two keys." };
    }
    const acts = args.act ? [args.act] : Object.keys(FORGER_ACTS);
    const results = [];
    for (const act of acts) {
      const f = await App.settle(c.task(() => c.forge(act)));
      results.push({ act, tried: !f?.skipped, refused: !!f?.refused, checks: (f?.checks ?? []).map((x) => `${x.check}: ${x.verdict}`) });
    }
    App.renderForgeries();
    const tried = results.filter((r) => r.tried);
    return { ok: true, tried: tried.length, refused: tried.filter((r) => r.refused).length, got_through: tried.filter((r) => !r.refused).map((r) => r.act), skipped: results.filter((r) => !r.tried).map((r) => r.act), results };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
export { SiteActions, SECTORS };
