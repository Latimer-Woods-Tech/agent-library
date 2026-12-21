// One hostile history of a food run, against the real code: the kitchen's Library (slips,
// openItem, lease) and Custody (append, verify, doorCheck), the shelter's Intake
// (checkArrival, signArrival, reportProblem) and the Relay over a MemoryRelayStore.
//
// Parties: K the kitchen (its door is ShelfPage.door, re-told here since script.js is DOM
// code), D1 and D2 driver phones, S the shelter, R the relay, A an adversary with its own
// keys only, C a copycat phone holding a copy of a driver's chain. Each has its own clock,
// set into the shared Custody.now / Library.now / Intake.now before it acts.
import { readFile } from "node:fs/promises";
import { Custody } from "../../../sites/kitchen/custody.js";
import { Library as Kitchen, MemoryStore } from "../../../sites/kitchen/library.js";
import { Intake } from "../../../sites/shelter/intake.js";
import { Relay, MemoryRelayStore } from "../../../relay/relay.js";
import { Clock, Net, PROFILES, MIN, HOUR, DAY, rng, mix, seededKey, short, extendsChain } from "./core.mjs";

const ROOT = new URL("../../../", import.meta.url);
export const META = JSON.parse(await readFile(new URL("sites/kitchen/agent-manifest.json", ROOT), "utf8")).slips;
const KITCHEN = META.issuer_origin;
const SHELTER = "https://shelter.agentlibrary.example";
const LEASE_MIN = META.lease_minutes ?? 45;

Kitchen.SHARDS = new Map();
Kitchen.loadShard = async (day) => {
  try {
    return JSON.parse(await readFile(new URL(`sites/kitchen/slips/${day}.json`, ROOT), "utf8"));
  } catch {
    return null;
  }
};
Intake.origin = SHELTER;
Intake.loadSlipMeta = async () => META;

const ITEMS = ["roast-veg", "chicken-rice", "bread", "green-salad"];
const HONEST = ["K", "D1", "D2", "S"];
const ADV_ACTS = ["mutate", "reorder", "dropLink", "splice", "replay", "phantomOffer", "claimReceiver", "squat", "extendSafe", "inflate", "reuseChallenge", "copyRace", "forgeWithdraw", "resignAll"];

/**
 * The plan of one history: what can go wrong in it, as a list a shrinker can cut down.
 */
export function planCustody(runSeed, profileName) {
  const r = rng(mix("plan-custody", runSeed));
  const p = PROFILES[profileName];
  const day = r.int(0, 80);
  const start = Date.parse("2026-12-20T00:00:00Z") + day * DAY + r.int(6 * 60, 19 * 60) * MIN + r.int(0, 29) * MIN;
  const skew = {};
  for (const party of [...HONEST, "A", "C"]) skew[party] = Math.round(r.float(-2.5 * MIN, 2.5 * MIN));
  skew.R = r.int(-1000, 1000);
  const faults = [];
  const add = (chance, fault) => r.chance(chance) && faults.push(fault);
  add(0.12, { k: "beyondSkew", party: r.pick(HONEST), ms: Math.round(r.pick([-1, 1]) * r.float(6 * MIN, 40 * MIN)) });
  add(0.12, { k: "noToKey" });
  add(0.25, { k: "noBag" });
  add(0.2, { k: "relayless" });
  add(0.2, { k: "volatileDoor" });
  add(0.55, { k: "d2" });
  add(0.3, { k: "d2Stubborn" });
  for (let i = 0; i < 3; i += 1) {
    if (r.chance(p.partitionChance)) {
      faults.push({ k: "partition", a: r.pick([...HONEST]), b: r.pick(["R", "*"]), at: Math.round(r.float(-5 * MIN, 90 * MIN)), ms: Math.round(r.float(...p.partitionMs)) });
    }
  }
  add(0.15, { k: "crash", party: r.pick(HONEST), at: Math.round(r.float(0, 90 * MIN)), ms: Math.round(r.float(1 * MIN, 40 * MIN)), persist: r.chance(0.5) });
  add(0.05, { k: "vanish", party: r.pick(["D1", "D2", "K", "S"]), at: Math.round(r.float(0, 120 * MIN)) });
  if (p.drawerMs) faults.push({ k: "drawer", party: r.pick(HONEST), at: Math.round(r.float(0, 60 * MIN)), ms: p.drawerMs });
  if (p.blackoutMs) faults.push({ k: "blackout", at: Math.round(r.float(-2 * HOUR, 6 * HOUR)), ms: Math.round(r.float(...p.blackoutMs)) });
  add(0.06, { k: "withdraw", at: Math.round(r.float(1 * MIN, 60 * MIN)) });
  add(0.03, { k: "lost" });
  add(0.06, { k: "short" });
  add(0.15, { k: "problem", after: Math.round(r.float(1 * HOUR, 30 * HOUR)) });
  add(0.1, { k: "slowDriver", ms: Math.round(r.float(30 * MIN, 3 * HOUR)) });
  const acts = r.int(0, 3);
  for (let i = 0; i < acts; i += 1) faults.push({ k: "adv", act: r.pick(ADV_ACTS), at: Math.round(r.float(0, 150 * MIN)), n: r.int(0, 1000) });
  return { runSeed, profile: profileName, kind: "custody", start, item: r.pick(ITEMS), skew, faults };
}

export async function runCustody(plan, options = {}) {
  const w = new CustodyWorld(plan, options);
  await w.setup();
  await w.play();
  await w.judge();
  return w;
}

class CustodyWorld {
  constructor(plan, options) {
    this.plan = plan;
    this.has = (k) => plan.faults.some((f) => f.k === k);
    this.faults = (k) => plan.faults.filter((f) => f.k === k);
    this.p = PROFILES[plan.profile];
    this.r = rng(mix("exec", plan.runSeed));
    this.clock = new Clock(plan.start);
    this.lines = [];
    this.traceOn = options.trace ?? true;
    this.net = new Net(this.clock, this.p, rng(mix("net", plan.runSeed)), this.lines);
    this.skew = { ...plan.skew };
    for (const f of this.faults("beyondSkew")) this.skew[f.party] = f.ms;
    this.violations = [];
    this.notes = {};
    this.accepted = [];
    this.honestLinks = new Set();
    this.relayless = this.has("relayless");
    this.alive = { K: true, D1: true, D2: true, S: true };
    this.gone = new Set();
  }

  log(party, text) {
    if (this.traceOn) {
      const m = (this.clock.t - this.plan.start) / MIN;
      this.lines.push(`${m >= 0 ? "+" : ""}${m.toFixed(1)}m ${party}: ${text}`);
    }
  }

  note(name, n = 1) {
    this.notes[name] = (this.notes[name] ?? 0) + n;
  }

  violate(inv, detail) {
    this.violations.push({ inv, detail });
    this.log("!!", `${inv} ${detail}`);
  }

  local(party) {
    return this.clock.t + (this.skew[party] ?? 0);
  }

  as(party) {
    const t = this.local(party);
    Custody.now = () => t;
    Kitchen.now = () => t;
    Intake.now = () => t;
  }

  name(key) {
    return this.keyNames.get(key) ?? `?${short(key)}`;
  }

  async setup() {
    const seed = this.plan.runSeed;
    this.keys = {};
    for (const party of ["K", "D1", "D2", "S", "A", "C"]) this.keys[party] = await seededKey(mix(seed, party));
    this.keyNames = new Map(Object.entries(this.keys).map(([n, k]) => [k.public_x, n]));
    Kitchen.storage = new MemoryStore();
    // Set per run: another world (equivocation) swaps the shelter's origin and key.
    Intake.origin = SHELTER;
    Intake.loadSlipMeta = async () => META;
    Intake.storage = null;
    const values = new Map();
    Intake.storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
    const sKey = this.keys.S;
    Intake.keyStore = { get: async () => sKey, put: async () => {} };
    this.as("K");
    const claimed = await Kitchen.checkout({ item_id: this.plan.item });
    if (!claimed.ok) throw new Error(`checkout failed: ${claimed.reason}`);
    this.slip = claimed.slip;
    this.lot = Custody.lotKey(this.slip);
    this.due = Date.parse(this.slip.due_at);
    this.pickupBy = Date.parse(Kitchen.pickupBy(this.slip));
    this.id = await Custody.hash(this.slip);
    // A second, unrelated run the adversary can splice links from.
    Kitchen.storage = new MemoryStore();
    const other = await Kitchen.checkout({ item_id: this.plan.item === "bread" ? "roast-veg" : "bread" });
    let decoy = await this.sign("K", [other.slip], "offered", { to: SHELTER, portions: 10 });
    decoy = await this.sign("D1", decoy, "accepted", {});
    this.decoy = decoy;
    this.bag = this.has("noBag") ? null : "ABCD".split("").map(() => Custody.RULES.bag_letters[this.r.int(0, Custody.RULES.bag_letters.length - 1)]).join("");
    this.portions = this.r.int(5, 60);
    // The kitchen's door state.
    this.gate = { code: null, collected: new Set(), withdrawn: new Set() };
    // Each party's view of the run, and its outbox to the relay.
    this.view = { K: null, D1: null, D2: null, S: null };
    this.outbox = { K: null, D1: null, D2: null, S: null };
    this.endedByS = null;
    this.truth = { holder: null, handovers: [], where: "kitchen" };
    this.driver = { D1: { want: true, gaveUp: false, accepted: false }, D2: { want: this.has("d2"), gaveUp: false, accepted: false } };
    this.lastRelayChain = null;
    if (!this.relayless) {
      this.relay = new Relay(new MemoryRelayStore(), { issuers: { [KITCHEN]: META }, now: () => this.clock.t + this.skew.R });
      this.as("R");
      const opened = await this.relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN, SHELTER] }));
      this.room = opened.body.id;
      this.seats = opened.body.seats;
    }
    for (const f of this.faults("partition")) this.net.partitions.push({ a: f.a, b: f.b, from: this.plan.start + f.at, to: this.plan.start + f.at + f.ms });
    for (const f of this.faults("blackout")) this.net.blackout = [this.plan.start + f.at, this.plan.start + f.at + f.ms];
    this.log("setup", `${this.plan.profile} item=${this.plan.item} issued=${this.slip.issued_at} pickup_by=${new Date(this.pickupBy).toISOString()} due=${this.slip.due_at} skew=${JSON.stringify(this.skew)} relay=${!this.relayless}`);
  }

  async sign(party, chain, event, data) {
    this.as(party);
    const out = await Custody.append(chain, event, data, this.keys[party]);
    if (HONEST.includes(party)) this.honestLinks.add(await Custody.hash(out.at(-1)));
    return out;
  }

  async honest(chain) {
    for (let i = 1; i < chain.length; i += 1) if (!this.honestLinks.has(await Custody.hash(chain[i]))) return false;
    return chain[0]?.signature === this.slip.signature || chain[0]?.signature === this.decoy[0].signature;
  }

  /**
   * An honest checker took this chain as good: check who signed each role.
   */
  async took(checker, chain, what) {
    this.accepted.push({ checker, chain, what, t: this.clock.t });
    const K = this.keys.K.public_x;
    const S = this.keys.S.public_x;
    for (let i = 1; i < chain.length; i += 1) {
      const by = Custody.RULES.events[chain[i].event]?.by;
      const inv = checker.endsWith("(client)") ? "I1c" : "I1";
      if (by === "donor" && chain[i].key !== K) this.violate(inv, `${checker} ${what}: "${chain[i].event}" at link ${i} signed by ${this.name(chain[i].key)}, not the kitchen's device`);
      if (by === "destination" && chain[i].key !== S) this.violate(inv, `${checker} ${what}: "${chain[i].event}" at link ${i} signed by ${this.name(chain[i].key)}, not the shelter's device`);
    }
  }

  async rejected(checker, chain, code, reason) {
    if (code === "bad_time" && (await this.honest(chain))) {
      const signers = [...new Set(chain.slice(1).map((l) => this.name(l.key)))];
      const involved = [...new Set([checker, ...signers])];
      let pairMax = 0;
      for (const a of involved) for (const b of involved) pairMax = Math.max(pairMax, Math.abs((this.skew[a] ?? 0) - (this.skew[b] ?? 0)));
      const detail = `${checker} refused an honest chain: ${reason} (${involved.map((p) => `${p} ${Math.round((this.skew[p] ?? 0) / 1000)}s`).join(", ")}; widest pair ${Math.round(pairMax / 1000)}s)`;
      if (pairMax <= Custody.RULES.max_skew_ms) this.violate("I6", detail);
      else this.note("honest_bad_time_beyond_skew");
    }
  }

  /**
   * Food handed on past a time limit: past it by more than the checker's own clock error
   * breaks I3; within it, the limit held to that clock's accuracy.
   */
  overrun(limitName, limitMs, checker) {
    const over = this.clock.t - limitMs;
    if (over < 0) return;
    if (over > Math.abs(this.skew[checker] ?? 0)) this.violate("I3", `${checker} handed on the lot ${(over / 1000).toFixed(0)}s past ${limitName} (its clock ${Math.round((this.skew[checker] ?? 0) / 1000)}s off)`);
    else this.note(`${limitName}_overrun_within_clock_error`);
  }

  // --- the parties -------------------------------------------------------------------

  up(party) {
    return !this.gone.has(party) && !(this.net.off.has(party) && this.clock.t < this.net.off.get(party));
  }

  /**
   * A party considers a chain it got: keep it when it verifies and extends its own.
   */
  async consider(party, chain, from) {
    if (!this.up(party) || !Array.isArray(chain) || chain.length < 1) return;
    this.as(party);
    if ((await Custody.hash(chain[0])) !== this.id) return;
    const mine0 = this.view[party];
    if (mine0 && chain.length <= mine0.length && JSON.stringify(chain.at(-1)) === JSON.stringify(mine0[chain.length - 1]) && !(party === "S" && this.endedByS)) return;
    const v = await Custody.verify(chain, party === "K" ? { donorKey: this.keys.K.public_x } : {});
    if (!v.ok) {
      await this.rejected(party, chain, v.code, v.reason);
      return;
    }
    const mine = this.view[party];
    if (party === "S") {
      // The shelter keeps no record of what it ended: a copy that comes back is checked afresh.
      if (this.endedByS && !Custody.RULES.final.includes(v.state)) {
        const arrival = await Intake.checkArrival(chain);
        if (arrival.ok) this.violate("I8", `shelter, which already signed "${this.endedByS}", is shown the run as open again ("${v.state}", from ${from}) and its checkArrival passes`);
      }
    }
    if (!mine || (await extendsChain(chain, mine))) {
      if (mine && chain.length === mine.length) return;
      this.view[party] = chain;
      await this.took(`${party}(client)`, chain, `kept ${v.state} from ${from}`);
      this.log(party, `keeps ${v.state} (${chain.length} links) from ${from}`);
      await this.react(party, v);
    } else if (!(await extendsChain(mine, chain))) {
      this.note("fork_seen");
      this.log(party, `sees a fork from ${from}: its ${mine.at(-1).event} vs ${v.state}`);
      this.forks = (this.forks ?? 0) + 1;
    }
  }

  async react(party, v) {
    if ((party === "D1" || party === "D2") && v.state === "offered" && this.driver[party].want && !this.driver[party].accepted && !this.driver[party].gaveUp) {
      this.driver[party].accepted = true;
      const think = party === "D1" ? this.r.float(0.5 * MIN, 6 * MIN) : this.r.float(0.2 * MIN, 8 * MIN);
      this.clock.after(think, () => this.accept(party), `${party} accept`);
    }
  }

  async publish(party, chain) {
    this.view[party] = chain;
    if (this.relayless) {
      for (const to of HONEST) {
        if (to !== party) for (let n = 0; n < 4; n += 1) this.clock.after(n * this.p.retry, () => this.up(party) && this.net.send(party, to, "chain", () => this.consider(to, chain, party)));
      }
      return;
    }
    const waiting = this.outbox[party];
    if (!waiting || waiting.length <= chain.length) this.outbox[party] = chain;
    this.flush(party);
  }

  flush(party) {
    if (this.relayless || !this.outbox[party] || this.flushing?.[party]) return;
    this.flushing = { ...this.flushing, [party]: true };
    const tick = () => {
      this.flushing[party] = false;
      const chain = this.outbox[party];
      if (!chain || this.clock.t > this.plan.start + this.p.horizon) return;
      if (this.p.dtn && this.sentVersion?.[party] === chain.length) {
        // A bundle in custody is the network's to deliver: not sent again.
      } else if (this.up(party)) {
        this.sentVersion = { ...this.sentVersion, [party]: chain.length };
        const site = { K: KITCHEN, S: SHELTER }[party];
        const body = JSON.stringify({ chain, ...(site ? { seat: this.seats[site] } : {}) });
        this.net.send(party, "R", "PUT chain", async () => {
          this.as("R");
          const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/chains/${this.id}`, body);
          await this.relayAnswered(party, chain, res);
        });
      }
      if (this.outbox[party]) {
        this.flushing[party] = true;
        const back = this.net.off.get(party);
        this.clock.after(back && back !== Infinity && back > this.clock.t ? back - this.clock.t : this.p.retry, tick, `${party} flush`);
      }
    };
    this.clock.after(0, tick, `${party} flush`);
  }

  async relayAnswered(party, chain, res) {
    if (res.status === 200 || res.status === 201) {
      const held = await this.relay.store.get(`${this.room}/chain/${this.id}`);
      await this.took("R", held, `PUT from ${party}`);
      this.lastRelayChain = held;
    } else if (res.status === 400 && res.body.code === "bad_ticket") {
      this.note("relay_refused_ticket_past_safe_until");
      this.log("R", `refuses ${party}'s record: ${res.body.reason}`);
    } else if (res.status === 400) {
      await this.rejected("R", chain, res.body.code, res.body.reason);
      this.log("R", `refuses ${party}: ${res.body.code}`);
    }
    // The answer travels back.
    this.net.send("R", party, `PUT ${res.status}`, async () => {
      if (this.outbox[party] && this.outbox[party].length <= chain.length) this.outbox[party] = null;
      if (res.status === 409) {
        this.log(party, `relay says conflict: the room holds ${res.body.chain.at(-1).event}`);
        this.note("relay_conflict");
        if ((party === "D1" || party === "D2") && !this.driver[party].stubborn) {
          const held = await Custody.verify(res.body.chain);
          if (held.ok && held.driver_key && held.driver_key !== this.keys[party].public_x && this.truth.holder !== party) {
            this.driver[party].gaveUp = true;
            this.log(party, "gives up: another phone holds the run");
          }
        }
        await this.consider(party, res.body.chain, "R");
      }
    });
  }

  poll(party) {
    const every = this.p.poll;
    const tick = () => {
      if (this.clock.t > this.plan.start + this.p.horizon || this.gone.has(party)) return;
      const settled = this.view[party] && Custody.RULES.final.includes(this.view[party].at(-1).event) && !this.outbox[party];
      const late = this.clock.t > this.due + HOUR;
      if (this.up(party) && !this.relayless && !this.net.down(party, "R", this.clock.t)) {
        this.net.send(party, "R", "GET", async () => {
          this.as("R");
          const res = await this.relay.handle("GET", `/v1/rooms/${this.room}/chains/${this.id}`);
          if (res.status === 200 && !this.p.dtn) {
            this.net.send("R", party, "chain", () => this.consider(party, res.body.chain, "R"));
          } else if (res.status === 200) {
            // A GET is not held in custody: the answer comes back only if the hop is up.
            if (!this.net.down("R", party, this.clock.t)) this.net.send("R", party, "chain", () => this.consider(party, res.body.chain, "R"));
          }
        });
      }
      const back = this.net.off.get(party);
      // A driver looking for work polls often; once it holds a run, or for the kitchen and
      // the shelter, every few polls is enough.
      const eager = (party === "D1" || party === "D2") && !this.driver[party].accepted && !this.driver[party].gaveUp;
      const wait = back && back !== Infinity && back > this.clock.t ? back - this.clock.t : settled || late ? 6 * HOUR : every * (eager ? 1 : 5) * this.r.float(0.7, 1.3);
      this.clock.after(wait, tick, `${party} poll`);
    };
    this.clock.after(this.r.float(0, every), tick, `${party} poll`);
  }

  async accept(party) {
    if (!this.up(party) || this.driver[party].gaveUp) return;
    const mine = this.view[party];
    if (!mine || mine.at(-1).event !== "offered") {
      this.log(party, `won't accept: its record ends ${mine?.at(-1).event ?? "nowhere"}`);
      return;
    }
    const chain = await this.sign(party, mine, "accepted", {});
    this.log(party, "accepts");
    await this.publish(party, chain);
    if (party === "D2" && this.has("d2Stubborn")) this.driver.D2.stubborn = true;
    const drive = this.r.float(5 * MIN, 35 * MIN) + (this.faults("slowDriver")[0]?.ms ?? 0);
    this.clock.after(drive, () => this.atDoor(party), `${party} at door`);
  }

  /**
   * ShelfPage.door: the kitchen's door, with the driver standing at it.
   */
  async door(chain, presenter) {
    if (!this.up("K") && this.gone.has("K")) return { ok: false, code: "no_door" };
    this.as("K");
    if (!this.relayless && !this.net.down("K", "R", this.clock.t) && !this.p.dtn && this.net.r.chance(1 - this.p.drop)) {
      this.as("R");
      const held = await this.relay.handle("GET", `/v1/rooms/${this.room}/chains/${this.id}`);
      this.as("K");
      const shown = await Custody.verify(chain);
      const heldV = held.status === 200 ? await Custody.verify(held.body.chain) : { ok: false };
      if (heldV.ok && shown.ok && heldV.driver_key && heldV.driver_key !== shown.driver_key) {
        return { ok: false, code: "not_holder", reason: "Another phone holds this run in the room now." };
      }
    } else {
      this.note("door_offline_check");
    }
    const opened = await Kitchen.openItem({ slip_id: chain[0]?.slip_id, signature: chain[0]?.signature });
    if (!opened.ok) return opened;
    if (!this.gate.code) return { ok: false, code: "wrong_challenge" };
    const collected = this.gate.collected;
    const result = await Custody.doorCheck(chain, {
      donorKey: this.keys.K.public_x,
      challenge: this.gate.code,
      collected: { has: async (k) => collected.has(k) },
      withdrawn: { has: async (k) => this.gate.withdrawn.has(k) },
    });
    if (result.ok) {
      this.gate.code = null;
      collected.add(result.lot_key);
      this.truth.handovers.push({ to: presenter, driverKey: result.driver_key, t: this.clock.t });
      await this.took("K", chain, "door handover");
      if (this.truth.handovers.length > 1) this.violate("I2", `door handed lot ${this.lot} over ${this.truth.handovers.length} times: ${this.truth.handovers.map((h) => `${h.to}@+${((h.t - this.plan.start) / MIN).toFixed(1)}m`).join(", ")}${this.has("volatileDoor") ? " (door storage blocked)" : ""}`);
      this.overrun("pickup_by", this.pickupBy, "K");
      this.overrun("safe_until", this.due, "K");
    }
    return result;
  }

  async atDoor(party) {
    if (!this.up(party) || this.driver[party].gaveUp) return;
    const mine = this.view[party];
    if (!mine || mine.at(-1).event !== "accepted" || mine.at(-1).key !== this.keys[party].public_x) {
      this.log(party, `at the door, but its record ends ${mine?.at(-1).event ?? "nowhere"}`);
      if (mine && mine.at(-1).event === "accepted") this.note("driver_at_door_not_holder");
      return;
    }
    if (!this.up("K")) {
      this.log(party, "at the door: the kitchen's page is down");
      this.note("door_page_down");
      this.clock.after(10 * MIN, () => this.atDoor(party), `${party} at door again`);
      return;
    }
    this.as("K");
    this.gate.code = Custody.challenge();
    const chain = await this.sign(party, mine, "picked_up", { challenge: this.gate.code });
    // In a room the phone sends its pickup before the door checks it.
    await this.publish(party, chain);
    const result = await this.door(chain, party);
    this.log("K", `door for ${party}: ${result.ok ? "handed over" : result.code}`);
    this.note(`door_${result.ok ? "ok" : result.code}`);
    if (!result.ok) {
      if (result.code === "not_collected") this.note("lease_passed_before_driver_reached_door");
      return;
    }
    this.truth.holder = party;
    this.truth.where = "driver";
    this.markCollected();
    const lost = this.has("lost");
    const shortOf = this.has("short");
    const trip = this.r.float(10 * MIN, 50 * MIN);
    this.clock.after(trip / 2, async () => {
      if (!this.up(party)) return;
      let c = this.view[party];
      c = await this.sign(party, c, "checkpoint", { temp_c: this.r.int(58, 70), source: "manual" });
      if (shortOf) c = await this.sign(party, c, "short", { portions_left: Math.max(1, this.portions - this.r.int(1, 4)), reason: "spilled" });
      if (lost) {
        c = await this.sign(party, c, "lost", { reason: "crash" });
        this.truth.where = "lost";
      }
      await this.publish(party, c);
    }, `${party} on the way`);
    if (!lost) this.clock.after(trip, () => this.atShelter(party), `${party} at shelter`);
  }

  markCollected() {
    if (this.relayless) return;
    let tries = 0;
    const send = async () => {
      if (tries++ > 6 || !this.up("K")) return;
      // RelayLink signs a mark again when it sends it: a signature carries its time.
      this.as("K");
      const body = { room: this.room, site: KITCHEN, at: new Date(this.local("K")).toISOString(), lot_key: this.lot, mark: "collected" };
      const env = await Relay.sign(body, this.keys.K);
      const text = JSON.stringify({ ...env, seat: this.seats[KITCHEN] });
      const sentAt = this.clock.t;
      this.net.send("K", "R", "PUT mark", async () => {
        this.as("R");
        const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/marks`, text);
        if (res.status >= 400) {
          this.note(`mark_${res.body.code}`);
          if (res.body.code === "bad_time") this.log("R", `refuses the kitchen's collected mark: signed ${((this.clock.t - sentAt) / MIN).toFixed(1)}m ago`);
        } else {
          this.note("mark_ok");
          tries = 99;
        }
      });
      this.clock.after(this.p.retry, send, "K mark retry");
    };
    this.clock.after(0, send, "K mark");
  }

  async atShelter(party) {
    if (this.gone.has(party) || this.gone.has("S")) {
      this.note("driver_or_shelter_gone_with_lot");
      return;
    }
    const chain = this.view[party];
    if (!chain) {
      this.note("driver_lost_record_holding_lot");
      this.log(party, "at the shelter with the lot but no record (crashed, not kept)");
      return;
    }
    this.as("S");
    let res = await Intake.signArrival(chain, "received", null, { bag: this.bag ?? undefined, counted: this.r.chance(0.2) && chain.every((l) => l.event !== "short") ? this.r.int(1, this.portions) : undefined });
    if (!res.ok && (res.code === "past_safe_until" || res.code === "too_warm" || res.code === "too_cold")) {
      res = await Intake.signArrival(chain, "refused", res.code === "past_safe_until" ? "past_safe_until" : "too_cold", {});
    }
    this.log("S", `door for ${party}: ${res.ok ? res.event : res.code}`);
    this.note(`shelter_${res.ok ? res.event : res.code}`);
    if (!res.ok) {
      if (res.code === "not_picked_up") this.note("shelter_sees_no_pickup_on_record");
      return;
    }
    if (this.endedByS) this.violate("I8", `shelter signed a second ending "${res.event}" for a run it already ended "${this.endedByS}"`);
    this.endedByS = res.event;
    this.honestLinks.add(await Custody.hash(res.chain.at(-1)));
    await this.took("S", res.chain, `signArrival ${res.event}`);
    if (res.event === "received") this.overrun("safe_until", this.due, "S");
    this.truth.where = res.event === "received" ? "shelter" : "refused";
    this.view.S = res.chain;
    await this.publish("S", res.chain);
    this.view[party] = res.chain;
    await this.publish(party, res.chain);
    const problem = this.faults("problem")[0];
    if (problem && res.event === "received") {
      this.clock.after(problem.after, async () => {
        if (!this.up("S")) return;
        this.as("S");
        const out = await Intake.reportProblem(this.view.S, "spoiled");
        this.note(`problem_${out.ok ? "ok" : out.code}`);
        if (out.ok) {
          this.honestLinks.add(await Custody.hash(out.chain.at(-1)));
          await this.publish("S", out.chain);
        }
      }, "S problem");
    }
  }

  async withdraw() {
    if (!this.up("K")) return;
    const mine = this.view.K;
    if (!mine || !["offered", "accepted"].includes(mine.at(-1).event) || this.truth.handovers.length) return;
    const chain = await this.sign("K", mine, "withdrawn", { reason: "spoiled" });
    this.gate.withdrawn.add(this.lot);
    this.truth.where = "withdrawn";
    this.log("K", "withdraws the lot");
    await this.publish("K", chain);
  }

  crash(party, ms, persist) {
    if (this.gone.has(party)) return;
    this.log(party, `crashes for ${(ms / MIN).toFixed(1)}m${persist ? "" : ", losing its record"}`);
    this.net.off.set(party, this.clock.t + ms);
    if (party === "K") {
      this.gate.code = null;
      if (this.has("volatileDoor")) this.gate.collected = new Set();
    }
    if (!persist && party !== "K") {
      this.view[party] = null;
      this.outbox[party] = null;
    }
    this.clock.after(ms, () => {
      this.log(party, "restarts");
      if (this.outbox[party]) this.flush(party);
    }, `${party} restart`);
  }

  // --- the adversary -------------------------------------------------------------------

  async captured() {
    // The adversary has the room link (or sniffs the peers): the latest chain it can read.
    const seen = [this.lastRelayChain, ...Object.values(this.view)].filter(Boolean);
    return seen.sort((a, b) => b.length - a.length)[0] ?? [this.slip];
  }

  async adversary(f) {
    const r = rng(mix("adv", this.plan.runSeed, f.n, f.act));
    const base = await this.captured();
    const A = this.keys.A;
    const asA = async (chain, event, data) => {
      this.as("A");
      return Custody.append(chain, event, data, A);
    };
    let forged = null;
    let tamper = false;
    const clone = (c) => JSON.parse(JSON.stringify(c));
    switch (f.act) {
      case "mutate": {
        if (base.length < 2) return;
        forged = clone(base);
        const i = r.int(1, forged.length - 1);
        const fields = ["at", "event", "data.portions", "data.to", "data.challenge", "key"];
        const which = r.pick(fields);
        if (which === "at") forged[i].at = new Date(Date.parse(forged[i].at) + r.int(1, 120) * MIN).toISOString();
        else if (which === "event") forged[i].event = r.pick(Object.keys(Custody.RULES.events).filter((e) => e !== forged[i].event));
        else if (which === "key") forged[i].key = this.keys.A.public_x;
        else forged[i].data = { ...forged[i].data, [which.slice(5)]: which === "data.portions" ? 999 : which === "data.to" ? "https://evil.example" : "x" };
        tamper = true;
        break;
      }
      case "reorder": {
        if (base.length < 3) return;
        forged = clone(base);
        const i = r.int(1, forged.length - 2);
        [forged[i], forged[i + 1]] = [forged[i + 1], forged[i]];
        tamper = true;
        break;
      }
      case "dropLink": {
        if (base.length < 3) return;
        forged = clone(base);
        forged.splice(r.int(1, forged.length - 2), 1);
        tamper = true;
        break;
      }
      case "splice": {
        if (base.length < 2) return;
        forged = clone(base);
        forged.splice(r.int(1, forged.length - 1), 0, clone(this.decoy[r.int(1, this.decoy.length - 1)]));
        tamper = true;
        break;
      }
      case "extendSafe": {
        forged = clone(base);
        forged[0].due_at = new Date(Date.parse(forged[0].due_at) + 6 * HOUR).toISOString();
        tamper = base.length > 1;
        if (!tamper) {
          // On a bare ticket nothing chains to it: re-sign a whole run on the stretched slip.
          forged = await asA(forged, "offered", { to: SHELTER, to_key: this.keys.S.public_x, portions: 40 });
          forged = await asA(forged, "accepted", {});
          forged = await asA(forged, "picked_up", { challenge: "x" });
          this.as("C");
          forged = await Custody.append(forged, "checkpoint", {}, this.keys.C);
        }
        break;
      }
      case "inflate": {
        const offer = base.findIndex((l) => l.event === "offered");
        if (offer < 1) return;
        forged = clone(base);
        forged[offer].data.portions = (forged[offer].data.portions ?? 10) * 10;
        tamper = true;
        break;
      }
      case "resignAll": {
        // Rebuild the run with every link signed by the adversary's own key.
        forged = [clone(this.slip)];
        let prev = null;
        for (const link of base.slice(1)) {
          if (link.event === "accepted" && prev === "A") {
            this.as("C");
            forged = await Custody.append(forged, link.event, link.data, this.keys.C);
            prev = "C";
          } else {
            forged = await asA(forged, link.event, link.data);
            prev = "A";
          }
        }
        if (forged.length < 2) return;
        break;
      }
      case "phantomOffer": {
        // The slip is public: offer it from the adversary's key, to the shelter's own device.
        forged = await asA([clone(this.slip)], "offered", { to: SHELTER, to_key: this.keys.S.public_x, kind: ["hot"], portions: 40 });
        this.as("C");
        forged = await Custody.append(forged, "accepted", {}, this.keys.C);
        forged = await Custody.append(forged, "picked_up", { challenge: "made-up" }, this.keys.C);
        break;
      }
      case "claimReceiver": {
        if (!["picked_up", "checkpoint", "short"].includes(base.at(-1).event)) {
          // Not yet on the way: claim the donor's role instead.
          forged = await asA(clone(base), "withdrawn", { reason: "gone" });
        } else {
          forged = await asA(clone(base), "received", { site: SHELTER, portions: 1 });
        }
        break;
      }
      case "forgeWithdraw": {
        forged = await asA([clone(this.slip)], "withdrawn", { reason: "gone" });
        break;
      }
      case "squat": {
        if (base.at(-1).event !== "offered") return;
        forged = await asA(clone(base), "accepted", {});
        break;
      }
      case "replay": {
        if (base.length < 2) return;
        forged = clone(base.slice(0, r.int(1, base.length - 1)));
        break;
      }
      case "reuseChallenge": {
        // An old pickup shown at the door again, by the adversary or a copy of it.
        const pick = base.findIndex((l) => l.event === "picked_up");
        if (pick < 1) return;
        const res = await this.door(base.slice(0, pick + 1), "A");
        this.note(`adv_reuse_${res.ok ? "OK" : res.code}`);
        if (res.ok) this.violate("I2", "door handed over on a re-used pickup code");
        return;
      }
      case "copyRace": {
        // The copycat phone shows the honest driver's own signed pickup first, at the door.
        const pick = base.findIndex((l) => l.event === "picked_up");
        if (pick < 1 || !this.gate.code || base[pick].data.challenge !== this.gate.code) {
          // Before the honest pickup: the copycat must sign the code itself.
          if (base.at(-1).event !== "accepted") return;
          if (!this.up("K")) return;
          this.as("K");
          this.gate.code = Custody.challenge();
          this.as("C");
          const copy = await Custody.append(base, "picked_up", { challenge: this.gate.code }, this.keys.C);
          const res = await this.door(copy, "C");
          this.note(`adv_copy_${res.ok ? "OK" : res.code}`);
          if (res.ok) this.violate("I1", "door handed the lot to a copied chain signed by another phone");
          return;
        }
        const res = await this.door(base.slice(0, pick + 1), "C");
        this.note(`adv_copyrace_${res.ok ? "OK" : res.code}`);
        if (res.ok) {
          this.truth.holder = "C";
          this.note("copy_race_won");
        }
        return;
      }
      default:
        return;
    }
    if (!forged) return;
    this.log("A", `${f.act}: forges ${forged.slice(1).map((l) => l.event).join(">")}`);
    await this.inject(f.act, forged, tamper);
  }

  async inject(act, forged, tamper) {
    // Straight at the checkers: the verifier on every honest clock, the shelter's door, the
    // kitchen's door, the relay (no seat), and each honest phone.
    for (const party of HONEST) {
      this.as(party);
      const v = await Custody.verify(forged);
      if (tamper && v.ok) this.violate("I4", `${act}: verify on ${party}'s clock passes a tampered chain`);
    }
    this.as("S");
    const arrival = await Intake.checkArrival(forged);
    this.note(`adv_${act}_shelter_${arrival.ok ? "OK" : arrival.code}`);
    if (arrival.ok) {
      if (tamper) this.violate("I4", `${act}: the shelter's checkArrival passes a tampered chain`);
      await this.took("S", forged, `checkArrival of adversary ${act}`);
      if (this.endedByS) this.violate("I8", `shelter, which already signed "${this.endedByS}", passes checkArrival on an adversary's ${act} copy`);
    }
    if (!this.relayless) {
      this.net.send("A", "R", `PUT ${act}`, async () => {
        this.as("R");
        const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/chains/${this.id}`, JSON.stringify({ chain: forged }));
        this.note(`adv_${act}_relay_${res.status}${res.body.code ? `_${res.body.code}` : ""}`);
        if (res.status < 300) {
          if (tamper) this.violate("I4", `${act}: the relay stored a tampered chain`);
          const held = await this.relay.store.get(`${this.room}/chain/${this.id}`);
          this.lastRelayChain = held;
          await this.took("R", held, `PUT of adversary ${act}`);
          if (act === "squat") this.note("relay_run_squatted_by_stranger");
        }
      });
    }
    for (const party of HONEST) this.net.send("A", party, act, () => this.consider(party, forged, "A"));
  }

  // --- the history -------------------------------------------------------------------

  async play() {
    const start = this.plan.start;
    for (const f of this.faults("drawer")) {
      this.clock.at(start + f.at, () => {
        this.log(f.party, "goes in a drawer for a week");
        this.net.off.set(f.party, this.clock.t + f.ms);
        this.clock.after(f.ms, () => {
          this.log(f.party, "is out of the drawer");
          if (this.outbox[f.party]) this.flush(f.party);
        }, `${f.party} out of drawer`);
      }, "drawer");
    }
    for (const f of this.faults("crash")) this.clock.at(start + f.at, () => this.crash(f.party, f.ms, f.persist), "crash");
    for (const f of this.faults("vanish")) {
      this.clock.at(start + f.at, () => {
        this.log(f.party, "is gone for good");
        this.gone.add(f.party);
        this.net.off.set(f.party, Infinity);
      }, "vanish");
    }
    for (const f of this.faults("withdraw")) this.clock.at(start + f.at, () => this.withdraw(), "withdraw");
    for (const f of this.faults("adv")) this.clock.at(start + f.at, () => this.adversary(f), `adv ${f.act}`);
    // The kitchen offers tonight's lot to the shelter's device.
    this.clock.at(start, async () => {
      const data = { to: SHELTER, kind: ["hot"], portions: this.portions, ...(this.has("noToKey") ? {} : { to_key: this.keys.S.public_x }), ...(this.bag ? { bag: this.bag } : {}) };
      const chain = await this.sign("K", [this.slip], "offered", data);
      this.log("K", `offers ${this.portions} portions${data.to_key ? "" : " (no receiver key)"}`);
      await this.publish("K", chain);
      for (const party of HONEST) this.poll(party);
      if (this.relayless) {
        // Drivers hear of it from a peer (a mesh, a text): the publish above.
      }
    }, "offer");
    this.events = await this.clock.run(start + this.p.horizon, 60000);
  }

  // --- the end of the history: what everyone holds ----------------------------------

  async judge() {
    this.as("R");
    const views = { ...this.view };
    if (!this.relayless) views.R = await this.relay.store.get(`${this.room}/chain/${this.id}`);
    // I8: one ending per run. The distinct final links among what honest parties hold.
    const endings = new Map();
    for (const [party, chain] of Object.entries(views)) {
      if (!chain) continue;
      const fin = chain.findIndex((l) => Custody.RULES.final.includes(l.event));
      if (fin > 0) {
        const h = await Custody.hash(chain[fin]);
        if (!endings.has(h)) endings.set(h, { event: chain[fin].event, by: this.name(chain[fin].key), holders: [] });
        endings.get(h).holders.push(party);
      }
    }
    if (endings.size > 1) this.violate("I8", `two endings for one run: ${[...endings.values()].map((e) => `${e.event} by ${e.by} (held by ${e.holders.join(",")})`).join(" vs ")}`);
    // Views that never converge: neither extends the other, with no rule saying which holds.
    const held = Object.entries(views).filter(([, c]) => c);
    const forks = [];
    for (let i = 0; i < held.length; i += 1) {
      for (let j = i + 1; j < held.length; j += 1) {
        const [pa, a] = held[i];
        const [pb, b] = held[j];
        if (!(await extendsChain(a, b)) && !(await extendsChain(b, a))) forks.push(`${pa}:${a.slice(1).map((l) => `${l.event}/${this.name(l.key)}`).join(">")} | ${pb}:${b.slice(1).map((l) => `${l.event}/${this.name(l.key)}`).join(">")}`);
      }
    }
    if (forks.length) this.violate("I8b", `honest records never converge (no merge rule): ${forks[0]}`);
    // I9: the relay's record of who has the lot matches the door's handover.
    if (views.R && this.truth.handovers.length === 1) {
      const v = await Custody.verify(views.R);
      const handed = this.truth.handovers[0].driverKey;
      if (v.ok && v.driver_key && v.driver_key !== handed) this.violate("I9", `the relay's record names ${this.name(v.driver_key)} as driver (${v.state}); the door handed the lot to ${this.name(handed)}`);
    }
    // I7: every non-final state ends, or someone may end it, or it lapses. Custody.verify reports
    // `lapsed` for a run not ended by its due_at (custody.js RULES.ended), so a run stuck after
    // pickup is still shown for what it is once safe-until passes. Checked as of a minute past due.
    const lapses = async (chain) => {
      const saved = Custody.now;
      Custody.now = () => Math.max(saved(), this.due + MIN);
      try {
        const v = await Custody.verify(chain);
        return v.ok && v.lapsed;
      } finally {
        Custody.now = saved;
      }
    };
    const where = this.truth.where;
    if (where === "driver") {
      const holder = this.truth.holder;
      const reason = this.gone.has(holder) ? `${holder} is gone with the lot` : this.gone.has("S") ? "the shelter is gone" : !this.view[holder] ? `${holder} lost its record` : "the run never reached an end";
      const held = Object.values(views).filter(Boolean);
      if (held.length && (await Promise.all(held.map(lapses))).every(Boolean)) this.note("custody_stuck_but_lapses");
      else this.violate("I7", `stuck after pickup: ${reason}; no record anyone holds lapses at safe-until`);
    }
    for (const [party, chain] of Object.entries(views)) {
      if (!chain) continue;
      const last = chain.at(-1).event;
      if (["picked_up", "checkpoint", "short", "rerouted"].includes(last)) {
        const v = await Custody.verify(chain);
        const pickedBy = v.ok ? this.name(v.driver_key) : "?";
        if (!this.truth.handovers.some((h) => h.driverKey === v.driver_key)) {
          if (await lapses(chain)) {
            this.note("custody_unhanded_pickup_lapses");
            continue;
          }
          this.violate("I7", `${party} holds a run "${last}" by ${pickedBy}, but the door never handed it over, and it never lapses`);
          break;
        }
      }
    }
    this.result = { endings: [...endings.values()].map((e) => e.event), where, handovers: this.truth.handovers.length };
  }
}
