// One hostile history of a neighbour exchange, against the real code: Exchange (post,
// append, offer, verify, lapsedAt, timebank) and the Relay's exchange and offer routes over a
// MemoryRelayStore.
//
// Parties: P the poster, T1..T3 neighbours' phones, R the relay, A an adversary with its own
// keys only (it may also take a slot or claim an item, as any neighbour may). Profiles:
//   help, pet_care  P accepts one offer (taker_key), the taker signs done {minutes}, P confirms.
//   ride            P accepts, the taker signs met, P completed, the taker confirmed (60 min lapse).
//   sale            the first neighbour to sign taken holds it; P met, completed; taker confirmed.
//   shifts          two slots; neighbours race to sign took; done {minutes}; P confirms each.
import { Exchange } from "../../exchange.js";
import { Custody } from "../../../sites/kitchen/custody.js";
import { Relay, MemoryRelayStore } from "../../../relay/relay.js";
import { Clock, Net, PROFILES, MIN, HOUR, DAY, rng, mix, seededKey, short, extendsChain } from "./core.mjs";

const KINDS = ["help", "pet_care", "ride", "sale", "shifts"];
const TAKERS = ["T1", "T2", "T3"];
const HONEST = ["P", ...TAKERS];
const ADV_ACTS = ["inflate", "resignDone", "forgeConfirm", "swapTaker", "splice", "reorder", "replay", "selfDeal", "dupFeed", "lateOffer"];
const FIELDS = {
  help: { task: "groceries" },
  pet_care: { care: "walk", pets: 1, days: 1 },
  ride: { purpose: "medical", seats: 1, cost_share: true },
  sale: { item: "furniture", free: true },
  shifts: { task: "meal", slots: 2 },
};
const MAX_SKEW = Exchange.RULES.max_skew_ms;

export function planExchange(runSeed, profileName) {
  const r = rng(mix("plan-exchange", runSeed));
  const p = PROFILES[profileName];
  const day = r.int(0, 80);
  const start = Date.parse("2026-12-20T00:00:00Z") + day * DAY + r.int(6 * 60, 20 * 60) * MIN;
  const skew = {};
  for (const party of [...HONEST, "A"]) skew[party] = Math.round(r.float(-2.5 * MIN, 2.5 * MIN));
  skew.R = r.int(-1000, 1000);
  const faults = [];
  const add = (chance, fault) => r.chance(chance) && faults.push(fault);
  add(0.12, { k: "beyondSkew", party: r.pick(HONEST), ms: Math.round(r.pick([-1, 1]) * r.float(6 * MIN, 40 * MIN)) });
  add(0.6, { k: "t2" });
  add(0.3, { k: "t3" });
  // The poster also hands the acceptance to the taker in person (a QR on the doorstep).
  add(0.35, { k: "inPerson" });
  for (let i = 0; i < 3; i += 1) {
    if (r.chance(p.partitionChance)) faults.push({ k: "partition", a: r.pick(HONEST), b: r.pick(["R", "*"]), at: Math.round(r.float(-5 * MIN, 4 * HOUR)), ms: Math.round(r.float(...p.partitionMs)) });
  }
  add(0.2, { k: "crash", party: r.pick(HONEST), at: Math.round(r.float(0, 6 * HOUR)), ms: Math.round(r.float(1 * MIN, 2 * HOUR)), persist: r.chance(0.5) });
  add(0.06, { k: "vanish", party: r.pick(HONEST), at: Math.round(r.float(0, 12 * HOUR)) });
  if (p.drawerMs) faults.push({ k: "drawer", party: r.pick(HONEST), at: Math.round(r.float(0, 3 * HOUR)), ms: p.drawerMs });
  if (p.blackoutMs) faults.push({ k: "blackout", at: Math.round(r.float(-2 * HOUR, 12 * HOUR)), ms: Math.round(r.float(...p.blackoutMs)) });
  add(0.15, { k: "slowTaker", ms: Math.round(r.float(2 * HOUR, 30 * HOUR)) });
  add(0.08, { k: "withdraw", at: Math.round(r.float(10 * MIN, 8 * HOUR)) });
  add(0.06, { k: "backOut" });
  const acts = r.int(0, 3);
  for (let i = 0; i < acts; i += 1) faults.push({ k: "adv", act: r.pick(ADV_ACTS), at: Math.round(r.float(0, 30 * HOUR)), n: r.int(0, 1000) });
  return { runSeed, profile: profileName, kind: "exchange", ex: r.pick(KINDS), start, skew, faults };
}

export async function runExchange(plan, options = {}) {
  const w = new ExchangeWorld(plan, options);
  await w.setup();
  await w.play();
  await w.judge();
  return w;
}

class ExchangeWorld {
  constructor(plan, options) {
    this.plan = plan;
    this.has = (k) => plan.faults.some((f) => f.k === k);
    this.faults = (k) => plan.faults.filter((f) => f.k === k);
    this.p = PROFILES[plan.profile];
    this.prof = Exchange.PROFILES[plan.ex];
    this.r = rng(mix("exec-ex", plan.runSeed));
    this.clock = new Clock(plan.start);
    this.lines = [];
    this.traceOn = options.trace ?? true;
    this.net = new Net(this.clock, this.p, rng(mix("net", plan.runSeed)), this.lines);
    // Neighbours meet on one street: on Mars only the relay is far away.
    this.lnet = this.p.dtn ? new Net(this.clock, PROFILES.normal, rng(mix("lnet", plan.runSeed)), this.lines) : this.net;
    this.skew = { ...plan.skew };
    for (const f of this.faults("beyondSkew")) this.skew[f.party] = f.ms;
    this.violations = [];
    this.notes = {};
    this.gone = new Set();
    this.signed = [];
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
    if (this.violations.some((v) => v.inv === inv && v.detail === detail)) return;
    this.violations.push({ inv, detail });
    this.log("!!", `${inv} ${detail}`);
  }

  local(party) {
    return this.clock.t + (this.skew[party] ?? 0);
  }

  as(party) {
    const t = this.local(party);
    Custody.now = () => t;
  }

  up(party) {
    return !this.gone.has(party) && !(this.net.off.has(party) && this.clock.t < this.net.off.get(party));
  }

  name(key) {
    return this.keyNames.get(key) ?? `?${short(key)}`;
  }

  hop(from, to) {
    return from === "R" || to === "R" ? this.net : this.lnet;
  }

  async setup() {
    const seed = this.plan.runSeed;
    this.keys = {};
    for (const party of [...HONEST, "A", "A2"]) this.keys[party] = await seededKey(mix(seed, "ex", party));
    this.keyNames = new Map(Object.entries(this.keys).map(([n, k]) => [k.public_x, n]));
    this.relay = new Relay(new MemoryRelayStore(), { now: () => this.clock.t + this.skew.R });
    this.as("R");
    const opened = await this.relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [] }));
    this.room = opened.body.id;
    this.view = { P: null, T1: null, T2: null, T3: null };
    this.outbox = { P: null, T1: null, T2: null, T3: null };
    this.want = { T1: true, T2: this.has("t2"), T3: this.has("t3") };
    this.busy = {};
    // What happened, by the world's own account: minutes each taker really did and P confirmed.
    this.truth = { confirmed: new Map(), worked: new Map() };
    this.honestLinks = new Set();
    for (const f of this.faults("partition")) this.net.partitions.push({ a: f.a, b: f.b, from: this.plan.start + f.at, to: this.plan.start + f.at + f.ms });
    for (const f of this.faults("blackout")) this.net.blackout = [this.plan.start + f.at, this.plan.start + f.at + f.ms];
    this.log("setup", `${this.plan.profile} ${this.plan.ex} skew=${JSON.stringify(this.skew)}`);
  }

  async sign(party, chain, event, data) {
    this.as(party);
    const out = await Exchange.append(chain, event, data, this.keys[party]);
    if (HONEST.includes(party)) this.honestLinks.add(out.at(-1).sig);
    return out;
  }

  /**
   * Who may sign each step, by the world's own account of the exchange (not Exchange.verify's).
   */
  roleOk(chain) {
    const P = this.keys.P.public_x;
    const takers = new Map();
    for (let i = 1; i < chain.length; i += 1) {
      const l = chain[i];
      const strand = "slot" in (l.data ?? {}) ? l.data.slot : "main";
      const rule = this.prof.events[l.event];
      if (!rule) return `step ${i} "${l.event}"`;
      if (l.event === "accepted") takers.set(strand, l.data.taker_key);
      if (l.event === "took" || l.event === "taken") takers.set(strand, l.key);
      if (l.event === "released") takers.delete(strand);
      const want = rule.by === "poster" ? [P] : rule.by === "taker" ? [takers.get(strand)] : [P, takers.get(strand)];
      if (!want.includes(l.key)) return `step ${i} "${l.event}" signed by ${this.name(l.key)}, which is not the ${rule.by}`;
    }
    return chain[0].key === P ? null : `post signed by ${this.name(chain[0].key)}`;
  }

  /**
   * An honest checker took this chain as good.
   */
  async took(checker, chain, what) {
    const bad = this.roleOk(chain);
    if (bad) this.violate("I1", `${checker} accepted a record where ${bad} (${what})`);
    const forged = chain.slice(1).find((l) => !this.honestLinks.has(l.sig) && !["A", "A2"].includes(this.name(l.key)));
    if (forged) this.violate("I4", `${checker} accepted a step "${forged.event}" no honest party signed, under ${this.name(forged.key)}'s key (${what})`);
  }

  async rejected(checker, chain, code, reason) {
    if (code !== "bad_time") return;
    if (!chain.slice(1).every((l) => this.honestLinks.has(l.sig))) return;
    const signers = [...new Set([chain[0], ...chain.slice(1)].map((l) => this.name(l.key)))];
    const worst = Math.max(...signers.map((s) => Math.abs((this.skew[s] ?? 0) - (this.skew[checker] ?? 0))));
    const own = Math.max(...[...signers, checker].map((s) => Math.abs(this.skew[s] ?? 0)));
    if (own <= MAX_SKEW / 2 + 1 && signers.every((s) => Math.abs(this.skew[s] ?? 0) <= MAX_SKEW)) {
      this.violate("I6", `${checker} refuses an honest record as bad_time with every clock within ${(MAX_SKEW / 2 / MIN).toFixed(1)}m of true time (widest pair ${(worst / 1000).toFixed(0)}s): ${reason}`);
    } else {
      this.note("bad_time_beyond_skew");
    }
  }

  // --- the parties ---------------------------------------------------------------------

  /**
   * A phone keeps a record it got when it verifies and extends its own.
   */
  async consider(party, chain, from) {
    if (!this.up(party) || !Array.isArray(chain) || !chain.length || chain[0].sig !== this.post?.sig) return;
    const mine = this.view[party];
    if (mine && chain.length <= mine.length && chain.at(-1).sig === mine[chain.length - 1]?.sig) return;
    this.as(party);
    const v = await Exchange.verify(chain);
    if (!v.ok) {
      await this.rejected(party, chain, v.code, v.reason);
      return;
    }
    if (!mine || (await extendsChain(chain, mine))) {
      this.view[party] = chain;
      await this.took(party, chain, `kept ${chain.at(-1).event ?? "post"} from ${from}`);
      this.log(party, `keeps ${chain.length > 1 ? chain.at(-1).event : "the post"} (${chain.length}) from ${from}`);
      await this.react(party, v);
    } else if (!(await extendsChain(mine, chain))) {
      if (from.startsWith("R") && !this.outbox[party]) {
        // Board.list: the room's copy is the record, unless the outbox holds a newer one; a
        // step the room refused leaves the outbox (Board.refused). The relay's first PUT wins.
        this.view[party] = chain;
        this.note("ex_relay_copy_wins_fork");
        this.log(party, `takes the room's copy over its own (its ${mine.at(-1).event} is dropped)`);
        await this.took(party, chain, `room copy from ${from}`);
        await this.react(party, v);
        return;
      }
      this.note("ex_fork_seen");
      if (!this.forkLogged?.[party]) {
        this.forkLogged = { ...this.forkLogged, [party]: true };
        this.log(party, `sees a fork from ${from}: its ${mine.at(-1).event} vs ${chain.at(-1).event}`);
      }
    }
  }

  async publish(party, chain, direct = []) {
    this.view[party] = chain;
    const waiting = this.outbox[party];
    if (!waiting || waiting.length <= chain.length) this.outbox[party] = chain;
    for (const to of direct) this.lnet.send(party, to, "in person", () => this.consider(to, chain, party));
    this.flush(party);
  }

  flush(party) {
    if (!this.outbox[party] || this.flushing?.[party]) return;
    this.flushing = { ...this.flushing, [party]: true };
    const tick = () => {
      this.flushing[party] = false;
      const chain = this.outbox[party];
      if (!chain || this.clock.t > this.plan.start + this.p.horizon || this.gone.has(party)) return;
      if (this.p.dtn && this.sentVersion?.[party] === chain.length) {
        // A bundle in custody is the network's to deliver.
      } else if (this.up(party)) {
        this.sentVersion = { ...this.sentVersion, [party]: chain.length };
        const body = JSON.stringify({ chain });
        this.net.send(party, "R", "PUT exchange", async () => {
          this.as("R");
          const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/exchanges/${this.id}`, body);
          if (res.status < 300) await this.took("R", await this.relay.store.get(`${this.room}/exchange/${this.id}`), `PUT from ${party}`);
          else if (res.status === 400) {
            this.note(`ex_relay_${res.body.code}`);
            await this.rejected("R", chain, res.body.code, res.body.reason);
          }
          this.net.send("R", party, `PUT ${res.status}`, async () => {
            if (this.outbox[party] && this.outbox[party].length <= chain.length && this.outbox[party].at(-1).sig === chain.at(-1).sig) this.outbox[party] = null;
            if (res.status === 409) {
              this.note("ex_relay_conflict");
              this.log(party, `relay says conflict: the room holds ${res.body.chain.at(-1).event ?? "the post"}`);
              await this.consider(party, res.body.chain, "R 409");
            }
          });
        });
      }
      if (this.outbox[party]) {
        this.flushing[party] = true;
        const back = this.net.off.get(party);
        this.clock.after(back && back !== Infinity && back > this.clock.t ? back - this.clock.t : this.p.retry * 3, tick, `${party} flush`);
      }
    };
    this.clock.after(0, tick, `${party} flush`);
  }

  poll(party) {
    const tick = async () => {
      if (this.clock.t > this.plan.start + this.p.horizon || this.gone.has(party)) return;
      const mine = this.view[party];
      const v = mine ? (this.as(party), await Exchange.verify(mine)) : null;
      const settled = v?.ok && (v.closed || (party !== "P" && !this.involved(party, mine) && v.state !== "post"));
      if (this.up(party) && !this.net.down(party, "R", this.clock.t)) {
        this.net.send(party, "R", "GET", async () => {
          this.as("R");
          const res = await this.relay.handle("GET", `/v1/rooms/${this.room}/exchanges/${this.id}`);
          const offers = party === "P" ? await this.relay.handle("GET", `/v1/rooms/${this.room}/offers?post=${this.id}`) : null;
          if (res.status === 200 && !(this.p.dtn && this.net.down("R", party, this.clock.t))) {
            this.net.send("R", party, "exchange", async () => {
              await this.consider(party, res.body.chain, "R");
              if (offers?.status === 200) await this.offersIn(offers.body.offers);
            });
          }
        });
      }
      const back = this.net.off.get(party);
      const wait = back && back !== Infinity && back > this.clock.t ? back - this.clock.t : settled ? 12 * HOUR : (this.clock.t - this.plan.start > 12 * HOUR ? 2 * HOUR : Math.max(this.p.poll * 5, 15 * MIN)) * this.r.float(0.7, 1.3);
      this.clock.after(wait, tick, `${party} poll`);
    };
    this.clock.after(this.r.float(0, this.p.poll), tick, `${party} poll`);
  }

  involved(party, chain) {
    const k = this.keys[party].public_x;
    return chain.some((l) => l.key === k || l.data?.taker_key === k);
  }

  /**
   * What a phone does when its record moves on.
   */
  async react(party, v) {
    const ex = this.plan.ex;
    const chain = this.view[party];
    const last = chain.at(-1);
    const me = this.keys[party].public_x;
    if (party !== "P" && this.want[party] && !this.busy[party]) {
      if (v.state === "post" && v.open && (ex === "help" || ex === "pet_care" || ex === "ride")) {
        this.busy[party] = "offered";
        this.clock.after(this.r.float(1 * MIN, 30 * MIN), () => this.sendOffer(party), `${party} offer`);
      } else if (ex === "sale" && v.state === "post" && v.open) {
        this.busy[party] = "taking";
        this.clock.after(this.r.float(1 * MIN, 20 * MIN), async () => {
          if (!this.up(party) || this.view[party]?.length !== 1) return;
          const c = await this.sign(party, this.view[party], "taken", {});
          this.log(party, "claims it");
          await this.publish(party, c);
        }, `${party} take`);
      } else if (ex === "shifts") {
        const free = Object.entries(v.strands).filter(([k, s]) => k.startsWith("slot:") && (s.state === "post" || s.state === "released"));
        if (free.length) {
          this.busy[party] = "taking";
          const slot = Number(this.r.pick(free)[0].split(":")[1]);
          this.clock.after(this.r.float(1 * MIN, 20 * MIN), async () => {
            if (!this.up(party) || !this.view[party]) return;
            const c = await this.sign(party, this.view[party], "took", { slot });
            this.log(party, `takes slot ${slot}`);
            this.mySlot = { ...this.mySlot, [party]: slot };
            await this.publish(party, c);
            this.clock.after(this.workTime(), () => this.work(party), `${party} work`);
          }, `${party} take`);
        }
      }
    }
    if (party !== "P" && ((last.event === "accepted" && last.data.taker_key === me) || (last.event === "taken" && last.key === me)) && this.busy[party] !== "working") {
      this.busy[party] = "working";
      this.clock.after(this.workTime(), () => this.work(party), `${party} work`);
    }
    if (party === "P") await this.posterSteps(v);
    if (party !== "P" && last.event === "completed" && v.taker_key === me) {
      const c = await this.sign(party, chain, "confirmed", {});
      this.log(party, "confirms");
      await this.publish(party, c);
    }
  }

  workTime() {
    const slow = this.faults("slowTaker")[0]?.ms ?? 0;
    return (this.plan.ex === "ride" ? this.r.float(10 * MIN, 50 * MIN) : this.r.float(30 * MIN, 8 * HOUR)) + slow;
  }

  async sendOffer(party) {
    if (!this.up(party)) return;
    let tries = 0;
    const go = async () => {
      if (tries++ > 4 || !this.up(party)) return;
      // Board.offer signs the note when it sends it.
      this.as(party);
      const note = await Exchange.offer(this.post, this.keys[party]);
      this.net.send(party, "R", "PUT offer", async () => {
        this.as("R");
        const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/offers?post=${this.id}`, JSON.stringify(note));
        this.note(`ex_offer_${res.status < 300 ? "ok" : res.body.code}`);
        if (res.status === 400 && res.body.code === "bad_time") this.log("R", `refuses ${party}'s offer: signed ${((this.clock.t - Date.parse(note.body.at) + this.skew[party]) / MIN).toFixed(1)}m before it arrived`);
        if (res.status < 300) tries = 99;
      });
      this.clock.after(this.p.retry * 3, go, `${party} offer retry`);
    };
    await go();
  }

  async offersIn(notes) {
    if (!this.up("P") || !this.view.P || this.view.P.length !== 1) return;
    this.as("P");
    const ok = [];
    for (const n of notes) if (await Exchange.offerOk(n, this.post)) ok.push(n);
    if (!ok.length) return;
    const pick = this.r.pick(ok);
    const data = { taker_key: pick.key, ...(this.plan.ex !== "help" ? { spot: "corner" } : {}) };
    const c = await this.sign("P", this.view.P, "accepted", data);
    this.log("P", `accepts ${this.name(pick.key)}`);
    const taker = this.name(pick.key);
    await this.publish("P", c, this.has("inPerson") && HONEST.includes(taker) ? [taker] : []);
  }

  async posterSteps(v) {
    const chain = this.view.P;
    const last = chain.at(-1);
    if (!this.up("P")) return;
    if (last.event === "done") {
      const c = await this.sign("P", chain, "confirmed", "slot" in last.data ? { slot: last.data.slot } : {});
      this.log("P", `confirms ${last.data.minutes} minutes from ${this.name(last.key)}`);
      this.truth.confirmed.set(`${"slot" in last.data ? last.data.slot : "main"}|${last.key}`, last.data.minutes);
      await this.publish("P", c);
    } else if (last.event === "taken") {
      const c = await this.sign("P", chain, "met", { spot: "corner" });
      await this.publish("P", c);
      this.clock.after(this.r.float(10 * MIN, 60 * MIN), async () => {
        if (this.up("P") && this.view.P?.at(-1).sig === c.at(-1).sig) await this.publish("P", await this.sign("P", c, "completed", {}));
      }, "P completes");
    } else if (last.event === "met" && this.plan.ex === "ride") {
      const c = await this.sign("P", chain, "completed", {});
      await this.publish("P", c);
    }
  }

  async work(party) {
    if (!this.up(party) || !this.view[party]) return;
    const chain = this.view[party];
    const v = (this.as(party), await Exchange.verify(chain));
    if (!v.ok) return;
    const me = this.keys[party].public_x;
    const ex = this.plan.ex;
    if (this.has("backOut") && party === "T1" && ex !== "shifts") {
      if (v.state === "accepted" || v.state === "taken") await this.publish(party, await this.sign(party, chain, "backed_out", { reason: "cant_make_it" }));
      return;
    }
    if (ex === "shifts") {
      const slot = this.mySlot[party];
      const s = v.strands[`slot:${slot}`];
      if (s.state !== "took" || s.taker !== me) {
        this.log(party, `slot ${slot} is no longer its own (${s.state})`);
        this.note("ex_worked_but_slot_retaken");
        return;
      }
      const minutes = this.r.int(15, 300);
      this.truth.worked.set(`${slot}|${me}`, minutes);
      this.log(party, `did slot ${slot}: ${minutes} minutes`);
      await this.publish(party, await this.sign(party, chain, "done", { slot, minutes }));
      return;
    }
    if (v.taker_key !== me) return;
    if (ex === "ride") {
      if (v.state === "accepted") await this.publish(party, await this.sign(party, chain, "met", {}));
      return;
    }
    if (ex === "sale") return;
    if (v.state !== "accepted") return;
    const minutes = this.r.int(15, 720);
    this.truth.worked.set(`main|${me}`, minutes);
    this.log(party, `did it: ${minutes} minutes`);
    await this.publish(party, await this.sign(party, chain, "done", { minutes }));
  }

  crash(party, ms, persist) {
    if (!this.up(party)) return;
    this.log(party, `crashes for ${(ms / MIN).toFixed(0)}m${persist ? "" : ", losing what it held"}`);
    this.net.off.set(party, this.clock.t + ms);
    if (this.lnet !== this.net) this.lnet.off.set(party, this.clock.t + ms);
    if (!persist) {
      this.view[party] = party === "P" ? null : this.view[party];
      this.outbox[party] = null;
      if (party !== "P") {
        this.view[party] = null;
        this.busy[party] = null;
      }
    }
    this.clock.after(ms, () => {
      this.log(party, "is back");
      if (party === "P" && !this.view.P) this.lost = true;
      this.flush(party);
    }, `${party} back`);
  }

  // --- the adversary -------------------------------------------------------------------

  async adversary(f) {
    const r = rng(mix("adv", this.plan.runSeed, f.n));
    const base = this.view.P ?? this.view.T1 ?? [this.post];
    const C = (c) => JSON.parse(JSON.stringify(c));
    let forged = null;
    let what = f.act;
    const doneAt = base.findIndex((l) => l.event === "done");
    const acceptAt = base.findIndex((l) => l.event === "accepted");
    switch (f.act) {
      case "inflate":
        if (doneAt < 0) return;
        forged = C(base.slice(0, doneAt + 1));
        forged[doneAt].data.minutes = 720;
        break;
      case "resignDone": {
        if (doneAt < 0) return;
        this.as("A");
        const prefix = base.slice(0, doneAt);
        forged = await Exchange.append(prefix, "done", { ...base[doneAt].data, minutes: 720 }, this.keys.A);
        break;
      }
      case "forgeConfirm":
        if (doneAt < 0 || base.at(-1).event !== "done") return;
        this.as("A");
        forged = await Exchange.append(base, "confirmed", "slot" in base.at(-1).data ? { slot: base.at(-1).data.slot } : {}, this.keys.A);
        break;
      case "swapTaker":
        if (acceptAt < 0) return;
        forged = C(base);
        forged[acceptAt].data.taker_key = this.keys.A.public_x;
        break;
      case "splice": {
        this.as("A");
        const other = await Exchange.post(this.plan.ex, FIELDS[this.plan.ex], new Date(this.local("A") + 3 * DAY).toISOString(), this.keys.A);
        const step = this.plan.ex === "sale" ? "taken" : this.plan.ex === "shifts" ? "took" : null;
        if (!step) return;
        const theirs = await Exchange.append(other, step, step === "took" ? { slot: 1 } : {}, this.keys.A2);
        forged = [...base, theirs[1]];
        break;
      }
      case "reorder":
        if (base.length < 3) return;
        forged = C(base);
        [forged[1], forged[2]] = [forged[2], forged[1]];
        break;
      case "replay":
        // An old version, sent to everyone: honest phones must not go back to it.
        forged = base.slice(0, Math.max(1, r.int(1, base.length - 1)));
        what = "replay (old version)";
        for (const to of HONEST) this.lnet.send("A", to, "replay", () => this.consider(to, forged, "A"));
        this.net.send("A", "R", "PUT replay", async () => {
          this.as("R");
          await this.relay.handle("PUT", `/v1/rooms/${this.room}/exchanges/${this.id}`, JSON.stringify({ chain: forged }));
        });
        return;
      case "selfDeal": {
        // Two keys of one person, both "sides" signing: the timebank can't tell.
        this.as("A");
        let c = await Exchange.post("help", { task: "company" }, new Date(this.local("A") + DAY).toISOString(), this.keys.A);
        c = await Exchange.append(c, "accepted", { taker_key: this.keys.A2.public_x }, this.keys.A);
        c = await Exchange.append(c, "done", { minutes: 720 }, this.keys.A2);
        c = await Exchange.append(c, "confirmed", {}, this.keys.A);
        const v = await Exchange.verify(c);
        if (v.ok && Exchange.timebank([v])[this.keys.A2.public_x]?.given === 720) this.note("ex_timebank_self_dealt_720");
        return;
      }
      case "dupFeed": {
        const chain = this.view.P;
        if (!chain) return;
        this.as("P");
        const v = await Exchange.verify(chain);
        const once = Exchange.timebank([v]);
        const twice = Exchange.timebank([v, v]);
        const k = Object.keys(once)[0];
        if (k && twice[k].given + twice[k].received > once[k].given + once[k].received) this.note("ex_timebank_counts_a_copy_twice");
        return;
      }
      case "lateOffer": {
        // A offers, then sends the note again an hour later: the relay must judge its time.
        this.as("A");
        const note = await Exchange.offer(this.post, this.keys.A);
        this.clock.after(HOUR, async () => {
          this.as("R");
          const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/offers?post=${this.id}`, JSON.stringify(note));
          if (res.status < 300) this.violate("I4", "the relay took an offer note signed an hour before it arrived");
        }, "late offer");
        return;
      }
    }
    if (!forged) return;
    this.log("A", `sends a forged record (${what})`);
    for (const to of HONEST) {
      this.lnet.send("A", to, what, async () => {
        if (!this.up(to)) return;
        this.as(to);
        const v = await Exchange.verify(forged);
        if (v.ok && !(await extendsChain(this.view[to] ?? [], forged))) {
          this.violate("I4", `${to} verifies a tampered record (${what})`);
        }
        await this.consider(to, forged, "A");
      });
    }
    this.net.send("A", "R", `PUT ${what}`, async () => {
      this.as("R");
      const res = await this.relay.handle("PUT", `/v1/rooms/${this.room}/exchanges/${this.id}`, JSON.stringify({ chain: forged }));
      if (res.status < 300) this.violate("I4", `the relay stores a tampered record (${what})`);
    });
  }

  async play() {
    const start = this.plan.start;
    for (const f of this.faults("drawer")) {
      this.clock.at(start + f.at, () => {
        this.log(f.party, "goes in a drawer for a week");
        this.net.off.set(f.party, this.clock.t + f.ms);
        if (this.lnet !== this.net) this.lnet.off.set(f.party, this.clock.t + f.ms);
        this.clock.after(f.ms, () => this.flush(f.party), `${f.party} out of drawer`);
      }, "drawer");
    }
    for (const f of this.faults("crash")) this.clock.at(start + f.at, () => this.crash(f.party, f.ms, f.persist), "crash");
    for (const f of this.faults("vanish")) {
      this.clock.at(start + f.at, () => {
        this.log(f.party, "is gone for good");
        this.gone.add(f.party);
        this.net.off.set(f.party, Infinity);
        if (this.lnet !== this.net) this.lnet.off.set(f.party, Infinity);
      }, "vanish");
    }
    for (const f of this.faults("withdraw")) {
      this.clock.at(start + f.at, async () => {
        const c = this.view.P;
        if (!this.up("P") || !c) return;
        const v = (this.as("P"), await Exchange.verify(c));
        if (!v.ok || !this.prof.events.withdrawn.after.includes(v.state)) return;
        this.log("P", "withdraws the post");
        await this.publish("P", await this.sign("P", c, "withdrawn", { reason: this.plan.ex === "sale" ? "not_available" : this.plan.ex === "ride" ? "found_ride" : "not_needed" }));
      }, "withdraw");
    }
    for (const f of this.faults("adv")) this.clock.at(start + f.at, () => this.adversary(f), `adv ${f.act}`);
    this.clock.at(start, async () => {
      this.as("P");
      const until = new Date(this.local("P") + (this.plan.ex === "ride" ? 6 * HOUR : 2 * DAY)).toISOString();
      const chain = await Exchange.post(this.plan.ex, FIELDS[this.plan.ex], until, this.keys.P);
      this.post = chain[0];
      this.honestLinks.add(this.post.sig);
      this.id = await Custody.hash(this.post);
      this.log("P", `posts ${this.plan.ex}`);
      await this.publish("P", chain);
      for (const party of HONEST) this.poll(party);
    }, "post");
    this.events = await this.clock.run(start + this.p.horizon, 30000);
  }

  // --- the end of the history ------------------------------------------------------------

  async judge() {
    const end = this.clock.t;
    Custody.now = () => end;
    const views = { ...this.view, R: await this.relay.store.get(`${this.room}/exchange/${this.id}`) };
    // I8b: honest records that never converge.
    const held = Object.entries(views).filter(([, c]) => c);
    for (let i = 0; i < held.length; i += 1) {
      for (let j = i + 1; j < held.length; j += 1) {
        const [pa, a] = held[i];
        const [pb, b] = held[j];
        if (!(await extendsChain(a, b)) && !(await extendsChain(b, a))) {
          this.violate("I8b", `honest records never converge (no merge rule): ${pa}:${a.slice(1).map((l) => `${l.event}/${this.name(l.key)}`).join(">")} | ${pb}:${b.slice(1).map((l) => `${l.event}/${this.name(l.key)}`).join(">")}`);
          i = held.length;
          break;
        }
      }
    }
    // I5: minutes. Per key, what every honest phone's own record would count (Board.hours:
    // one record per id, the one it holds) must not exceed what that key really did and was
    // confirmed for; and the union over phones (a key's hours as a reader adds them up from
    // the copies it was shown) must not either.
    const truthBy = {};
    for (const [k, m] of this.truth.confirmed) {
      const key = k.split("|")[1];
      truthBy[key] = (truthBy[key] ?? 0) + m;
    }
    const verified = [];
    for (const [party, c] of held) {
      const v = await Exchange.verify(c, { nowMs: end });
      if (!v.ok) continue;
      verified.push(v);
      const bank = Exchange.timebank([v]);
      for (const [key, h] of Object.entries(bank)) {
        if (h.given > (truthBy[key] ?? 0)) this.violate("I5", `${party}'s record credits ${this.name(key)} with ${h.given} minutes given; it did and was confirmed for ${truthBy[key] ?? 0}`);
      }
    }
    const union = Exchange.timebank(verified);
    for (const [key, h] of Object.entries(union)) {
      if (h.given > (truthBy[key] ?? 0)) {
        this.note("ex_timebank_union_overcounts");
        this.log("judge", `timebank over every honest copy credits ${this.name(key)} with ${h.given}m (did ${truthBy[key] ?? 0}m): no dedup by exchange id`);
      }
    }
    for (const [k, m] of this.truth.worked) {
      if (!this.truth.confirmed.has(k)) {
        this.note("ex_work_never_confirmed");
        this.log("judge", `${this.name(k.split("|")[1])} did ${m} minutes that were never confirmed`);
      }
    }
    // I7: a strand left open past its lapse, in a state no rule lapses and no one left can end.
    const best = views.R ?? views.P;
    if (best) {
      const v = await Exchange.verify(best, { nowMs: end });
      if (v.ok) {
        const lastAt = Date.parse(best.at(-1).at ?? best[0].at);
        for (const [name, s] of Object.entries(v.strands)) {
          if (name.startsWith("leg:")) continue;
          if (name === "main" && this.plan.ex === "shifts") continue;
          if (["post", "released", ...this.prof.closed].includes(s.state)) continue;
          const lapses = ["accepted", "taken"].includes(s.state) || (s.state === "took");
          if (lapses) continue;
          if (end - lastAt < this.prof.lapse_minutes * MIN) continue;
          const next = Object.entries(this.prof.events).filter(([, rule]) => Array.isArray(rule.after) && rule.after.includes(s.state)).map(([e, rule]) => `${e} by ${rule.by}`);
          const gone = [...this.gone].join(",");
          this.violate("I7", `${this.plan.ex} ${name} sits at "${s.state}" (only ${next.join(" or ")} can follow) with no lapse rule${gone ? `; ${gone} gone` : ""}`);
        }
      }
    }
    this.result = { state: best?.at(-1).event };
  }
}
