// One history of issuer equivocation (a double release), against the real code: a donor
// with the kitchen's own key signs one lot to two shelters, and everyone else is honest.
//
//   E1  the same slip offered twice: [slip, offered S1] and [slip, offered S2]. One chain id,
//       so a relay room that holds both sees a fork (409).
//   E2  two slips for the same lot: slot 0 to S1, slot 1 (a later window, the same day) to
//       S2. Same lotKey, different chain ids: a relay holds both without a conflict.
//   E3  offered to S1, then offered to S2 (a fork, as E1) and withdrawn on S1's branch; the
//       withdrawal may reach S1 late, or only the relay.
//
// The kitchen's door stays honest (it hands each lotKey over once), so at most one branch is
// ever honored. Measured per history: which honest receivers (S1, S2, D1, D2) end up holding
// a valid-looking commitment the door never honors, and when each first holds something that
// shows it (a second K-signed offer of the lot, a withdrawal of its branch, a relay 409 with
// another branch, or a refusal at the door).
import { Custody } from "../../../sites/kitchen/custody.js";
import { Library as Kitchen, MemoryStore } from "../../../sites/kitchen/library.js";
import { Intake } from "../../../sites/shelter/intake.js";
import { Relay, MemoryRelayStore } from "../../../relay/relay.js";
import { META } from "./custody-world.mjs";
import { Clock, Net, PROFILES, MIN, HOUR, DAY, rng, mix, seededKey, short } from "./core.mjs";

const KITCHEN = META.issuer_origin;
const SHELTERS = { S1: "https://shelter-one.agentlibrary.example", S2: "https://shelter-two.agentlibrary.example" };
const ITEMS = ["roast-veg", "chicken-rice", "bread"];
const RECEIVERS = ["S1", "D1", "S2", "D2"];
const BRANCH = { S1: "A", D1: "A", S2: "B", D2: "B" };

export function planEquivocation(runSeed, profileName) {
  const r = rng(mix("plan-equivocation", runSeed));
  const p = PROFILES[profileName];
  const day = r.int(0, 80);
  const start = Date.parse("2026-12-20T00:00:00Z") + day * DAY + r.int(6 * 60, 19 * 60) * MIN + r.int(0, 29) * MIN;
  const variant = r.pick(["E1", "E2", "E3"]);
  const skew = {};
  // Small skews: the custody histories cover skew (G2); here it would only add noise.
  for (const party of ["K", ...RECEIVERS]) skew[party] = Math.round(r.float(-15000, 15000));
  skew.R = r.int(-1000, 1000);
  const faults = [];
  const add = (chance, fault) => r.chance(chance) && faults.push(fault);
  add(0.5, { k: "sameRoom" });
  add(0.15, { k: "noRelay" });
  add(variant === "E3" ? 0.5 : 0, { k: "withdrawHidden" });
  add(variant === "E3" ? 0.2 : 0, { k: "withdrawAtDoor" });
  // Each side of the double release partitioned from the relay, or from each other.
  for (let i = 0; i < 2; i += 1) {
    if (r.chance(p.partitionChance)) faults.push({ k: "partition", a: r.pick(RECEIVERS), b: r.pick(["R", "*"]), at: Math.round(r.float(-5 * MIN, 60 * MIN)), ms: Math.round(r.float(...p.partitionMs)) });
  }
  if (p.drawerMs) faults.push({ k: "drawer", party: r.pick(RECEIVERS), at: Math.round(r.float(0, 30 * MIN)), ms: p.drawerMs });
  if (p.blackoutMs) faults.push({ k: "blackout", at: Math.round(r.float(-2 * HOUR, 6 * HOUR)), ms: Math.round(r.float(...p.blackoutMs)) });
  add(0.1, { k: "slowDriver", party: r.pick(["D1", "D2"]), ms: Math.round(r.float(20 * MIN, 2 * HOUR)) });
  const item = r.pick(ITEMS);
  const gap = Math.round(r.float(0, 20 * MIN));
  // Who knows whom, drawn last so the rest of the plan is the same with or without peers: a
  // shelter and its own driver always, and each pair across the two runs half the time.
  const peers = [["S1", "D1"], ["S2", "D2"]];
  for (const pair of [["S1", "S2"], ["S1", "D2"], ["D1", "S2"], ["D1", "D2"]]) if (r.chance(0.5)) peers.push(pair);
  return { runSeed, profile: profileName, kind: "equivocation", variant, start, item, gap, skew, faults, peers };
}

export async function runEquivocation(plan, options = {}) {
  const w = new EquivocationWorld(plan, options);
  await w.setup();
  await w.play();
  await w.judge();
  return w;
}

class EquivocationWorld {
  constructor(plan, options) {
    this.plan = plan;
    this.has = (k) => plan.faults.some((f) => f.k === k);
    this.faults = (k) => plan.faults.filter((f) => f.k === k);
    this.p = PROFILES[plan.profile];
    this.r = rng(mix("exec-eq", plan.runSeed));
    this.clock = new Clock(plan.start);
    this.lines = [];
    this.traceOn = options.trace ?? true;
    // Hops to the relay use the profile. On Mars the parties are all local (a settlement)
    // and only the relay is on Earth, so local hops are city hops; elsewhere they share it.
    this.net = new Net(this.clock, this.p, rng(mix("net", plan.runSeed)), this.lines);
    this.lnet = this.p.dtn ? new Net(this.clock, PROFILES.normal, rng(mix("lnet", plan.runSeed)), this.lines) : this.net;
    this.violations = [];
    this.notes = {};
    this.skew = plan.skew;
    this.relayless = this.has("noRelay");
    // Peers pass each other the offers they hold (Custody.offerOf). Off: the relay is the only
    // way one run's receivers hear of the other's offer.
    this.gossipOn = options.gossip ?? true;
    this.grng = rng(mix("gossip", plan.runSeed));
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

  as(party) {
    const t = this.clock.t + (this.skew[party] ?? 0);
    Custody.now = () => t;
    Kitchen.now = () => t;
    Intake.now = () => t;
    if (party === "S1" || party === "S2") {
      Intake.origin = SHELTERS[party];
      const key = this.keys[party];
      Intake.keyStore = { get: async () => key, put: async () => {} };
    }
  }

  up(party) {
    return !(this.net.off.has(party) && this.clock.t < this.net.off.get(party));
  }

  hop(from, to) {
    return from === "R" || to === "R" ? this.net : this.lnet;
  }

  async setup() {
    const seed = this.plan.runSeed;
    this.keys = {};
    for (const party of ["K", ...RECEIVERS]) this.keys[party] = await seededKey(mix(seed, party));
    this.keyNames = new Map(Object.entries(this.keys).map(([n, k]) => [k.public_x, n]));
    const values = new Map();
    Intake.storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
    this.as("K");
    Kitchen.storage = new MemoryStore();
    const a = await Kitchen.checkout({ item_id: this.plan.item });
    if (!a.ok) throw new Error(`checkout failed: ${a.reason}`);
    this.slipA = a.slip;
    if (this.plan.variant === "E2") {
      // The second slip: a later window of the same lot, claimed from a fresh store (a
      // dishonest donor, or a second kitchen device that doesn't share the first's loans).
      Kitchen.storage = new MemoryStore();
      const b = await Kitchen.checkout({ item_id: this.plan.item, slot: 1 });
      if (!b.ok) throw new Error(`slot 1 checkout failed: ${b.reason}`);
      this.slipB = b.slip;
    } else {
      this.slipB = this.slipA;
    }
    this.lot = Custody.lotKey(this.slipA);
    this.lotB = Custody.lotKey(this.slipB);
    if (this.lot !== this.lotB) this.note("lotkey_split_across_midnight");
    this.due = Math.min(Date.parse(this.slipA.due_at), Date.parse(this.slipB.due_at));
    this.ids = { A: await Custody.hash(this.slipA), B: await Custody.hash(this.slipB) };
    this.gate = { code: null, collected: new Set(), withdrawn: new Set() };
    this.view = { S1: null, D1: null, S2: null, D2: null };
    this.seen = { S1: [], D1: [], S2: [], D2: [] };
    this.learned = {};
    this.proof = {};
    this.handover = null;
    this.held = {};
    if (!this.relayless) {
      this.relay = new Relay(new MemoryRelayStore(), { issuers: { [KITCHEN]: META }, now: () => this.clock.t + this.skew.R });
      this.as("R");
      this.rooms = {};
      if (this.has("sameRoom")) {
        const opened = await this.relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN, SHELTERS.S1, SHELTERS.S2] }));
        this.rooms.A = this.rooms.B = { id: opened.body.id, seats: opened.body.seats };
      } else {
        for (const [b, s] of [["A", "S1"], ["B", "S2"]]) {
          const opened = await this.relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [KITCHEN, SHELTERS[s]] }));
          this.rooms[b] = { id: opened.body.id, seats: opened.body.seats };
        }
      }
    }
    for (const f of this.faults("partition")) this.net.partitions.push({ a: f.a, b: f.b, from: this.plan.start + f.at, to: this.plan.start + f.at + f.ms });
    for (const f of this.faults("blackout")) this.net.blackout = [this.plan.start + f.at, this.plan.start + f.at + f.ms];
    for (const f of this.faults("drawer")) {
      this.net.off.set(f.party, this.plan.start + f.at + f.ms);
      if (this.lnet !== this.net) this.lnet.off.set(f.party, this.plan.start + f.at + f.ms);
    }
    // Peer hops are local (city) hops, on their own net so they don't change the others' draws.
    this.gnet = new Net(this.clock, this.p.dtn ? PROFILES.normal : this.p, rng(mix("gnet", seed)), this.lines);
    this.gnet.partitions = this.net.partitions;
    this.gnet.off = this.lnet.off;
    if (!this.p.dtn) this.gnet.blackout = this.net.blackout;
    this.book = Object.fromEntries(RECEIVERS.map((p) => [p, new Map()]));
    this.log("setup", `${this.plan.profile} ${this.plan.variant} lot=${this.lot} slips=${short(this.ids.A)}${this.ids.B !== this.ids.A ? `,${short(this.ids.B)}` : ""} relay=${this.relayless ? "none" : this.has("sameRoom") ? "one room" : "two rooms"}`);
  }

  async sign(party, chain, event, data) {
    this.as(party);
    return Custody.append(chain, event, data, this.keys[party]);
  }

  /**
   * Party learns its commitment won't be honored. how says from what.
   */
  learn(party, how) {
    if (this.learned[party]) return;
    this.learned[party] = { t: this.clock.t, how };
    this.log(party, `can tell its run won't be honored: ${how}`);
  }

  /**
   * A receiver gets a chain (from K, from the relay, from its own driver or shelter). It
   * keeps the first branch it holds; anything else K signed for the same lot is evidence.
   */
  async receive(party, chain, from) {
    if (!this.up(party) || !Array.isArray(chain) || chain.length < 2) return;
    const kept = this.view[party];
    if (kept && chain.length <= kept.length && JSON.stringify(chain.at(-1)) === JSON.stringify(kept[chain.length - 1])) return;
    const text = JSON.stringify(chain);
    if (this.seen[party].some((s) => s.text === text)) return;
    this.as(party);
    const v = await Custody.verify(chain, { donorKey: this.keys.K.public_x });
    if (!v.ok) {
      this.note(`eq_${party}_rejects_${v.code}`);
      return;
    }
    if (Custody.lotKey(chain[0]) !== this.lot) return;
    const mine = this.view[party];
    const h1 = await Custody.hash(chain[1]);
    if (!mine) {
      if (chain[1].event !== "offered" || chain[1].data?.to !== SHELTERS[party === "D1" ? "S1" : party === "D2" ? "S2" : party]) return;
      this.view[party] = chain;
      this.seen[party].push({ h1, to: chain[1].data.to, withdrawn: v.state === "withdrawn" });
      this.log(party, `holds ${v.state} to ${chain[1].data.to === SHELTERS.S1 ? "S1" : "S2"} (from ${from})`);
      await this.share(party, chain);
      if (v.state === "withdrawn") this.learn(party, "its own copy arrived withdrawn");
      if (party === "D1" || party === "D2") this.clock.after(this.r.float(0.5 * MIN, 6 * MIN), () => this.accept(party), `${party} accept`);
      return;
    }
    if (this.seen[party].length < 6) this.seen[party].push({ text, h1: null });
    const mineH1 = await Custody.hash(mine[1]);
    if (h1 === mineH1) {
      if (chain.length > mine.length && (await Custody.hash(chain[mine.length - 1])) === (await Custody.hash(mine.at(-1)))) this.view[party] = chain;
      if (v.state === "withdrawn") this.learn(party, `a withdrawal of its branch (from ${from})`);
      return;
    }
    // A different offer of the same lot, signed by the same donor key.
    if (!this.seen[party].some((s) => s.h1 === h1)) this.seen[party].push({ h1, to: chain[1].data?.to, withdrawn: v.state === "withdrawn" });
    if (v.state !== "withdrawn") await this.share(party, chain);
    const live = this.seen[party].filter((s) => s.h1 && !s.withdrawn);
    this.learn(party, `a second ${chain[1].event} of ${this.lot} by the donor (from ${from})`);
    if (live.length >= 2 && !this.proof[party]) {
      this.proof[party] = this.clock.t;
      this.log(party, "holds two live offers of one lot signed by one key: a proof of double release");
    }
  }

  /**
   * The party keeps an offer it holds to pass to its peers, and passes it on now.
   */
  async share(party, chain) {
    const offer = await Custody.offerOf(chain);
    if (!offer) return;
    const h = await Custody.hash(offer[1]);
    if (this.book[party].has(h)) return;
    this.book[party].set(h, offer);
    this.gossip(party);
  }

  /**
   * Every offer the party holds, to every peer it knows. A peer checks each as it would a
   * chain from anyone (receive: Custody.verify, then a second offer of its lot is evidence).
   */
  gossip(party) {
    if (!this.gossipOn || !this.up(party) || !this.book[party].size) return;
    for (const [a, b] of this.plan.peers ?? []) {
      const peer = a === party ? b : b === party ? a : null;
      if (!peer) continue;
      for (const offer of this.book[party].values()) {
        this.note("eq_gossip_sent");
        this.gnet.send(party, peer, "offer", () => this.receive(peer, offer, `${party}, a peer`));
      }
    }
  }

  send(from, to, chain, what) {
    this.hop(from, to).send(from, to, what, () => this.receive(to, chain, from));
  }

  /**
   * PUT a chain to the room its branch lives in; a 409 brings the held chain back.
   */
  put(party, chain, branch) {
    if (this.relayless) return;
    const room = this.rooms[branch];
    const id = this.ids[branch];
    const body = JSON.stringify({ chain, ...(party === "K" ? { seat: room.seats[KITCHEN] } : {}) });
    let tries = 0;
    const go = () => {
      if (tries++ > 8 || this.clock.t > this.plan.start + this.p.horizon) return;
      this.net.send(party, "R", "PUT chain", async () => {
        this.as("R");
        const res = await this.relay.handle("PUT", `/v1/rooms/${room.id}/chains/${id}`, body);
        tries = 99;
        if (res.status === 409) {
          this.note("eq_relay_409");
          if (!this.held.relay409) this.held.relay409 = this.clock.t;
        }
        if (res.status === 400) this.note(`eq_relay_${res.body.code}`);
        await this.relayNow();
        if (party !== "K") {
          this.net.send("R", party, `PUT ${res.status}`, async () => {
            if (res.status === 409) await this.receive(party, res.body.chain, "R 409");
            await this.relayProof(party, res.body);
          });
        }
      });
      if (!this.p.dtn) this.clock.after(this.p.retry, go, `${party} PUT retry`);
    };
    go();
  }

  /**
   * The relay's lot index (relay.js noteOffer) names a second offer of this lot, from any room:
   * the party takes the other signed offer and checks it as it would one from a peer.
   */
  async relayProof(party, body) {
    if (!body?.double_offer?.other) return;
    this.note("eq_relay_double_offer");
    await this.receive(party, body.double_offer.other, "R double_offer");
  }

  /**
   * When the relay first holds two K-signed records of one lot (a 409, or two chains in one
   * room): the room's GET /chains already shows both to anyone who lists it.
   */
  async relayNow() {
    if (this.held.relayBoth) return;
    // The time is read before the await, so a slow verify can't move it.
    const t = this.clock.t;
    if (this.held.relay409) this.held.relayBoth = this.held.relay409;
    else if (this.has("sameRoom") && this.ids.A !== this.ids.B) {
      const list = await this.relay.chainsFor(this.rooms.A.id);
      if (list.filter((c) => Custody.lotKey(c.chain[0]) === this.lot).length >= 2) this.held.relayBoth = t;
    }
  }

  poll(party) {
    if (this.relayless) return;
    const branch = BRANCH[party];
    const tick = () => {
      if (this.clock.t > this.plan.start + this.p.horizon || this.clock.t > this.due + 2 * HOUR || this.proof[party]) return;
      if (this.up(party)) {
        this.net.send(party, "R", "GET", async () => {
          this.as("R");
          const res = await this.relay.handle("GET", `/v1/rooms/${this.rooms[branch].id}/chains/${this.ids[branch]}`);
          if (res.status === 200 && !(this.p.dtn && this.net.down("R", party, this.clock.t))) {
            this.net.send("R", party, "chain", async () => {
              await this.receive(party, res.body.chain, "R");
              await this.relayProof(party, res.body);
            });
          }
        });
      }
      const back = this.net.off.get(party);
      this.clock.after(back > this.clock.t ? back - this.clock.t : Math.max(this.p.poll * 5, 15 * MIN) * this.r.float(0.7, 1.3), tick, `${party} poll`);
    };
    this.clock.after(this.r.float(0, this.p.poll), tick, `${party} poll`);
  }

  async accept(party) {
    if (!this.up(party)) return;
    const mine = this.view[party];
    if (!mine || mine.at(-1).event !== "offered") return;
    const chain = await this.sign(party, mine, "accepted", {});
    this.view[party] = chain;
    this.log(party, "accepts");
    const shelter = party === "D1" ? "S1" : "S2";
    this.send(party, shelter, chain, "accepted");
    this.put(party, chain, BRANCH[party]);
    const slip = chain[0];
    const opens = Date.parse(slip.issued_at);
    const drive = this.r.float(3 * MIN, 20 * MIN) + (this.faults("slowDriver").find((f) => f.party === party)?.ms ?? 0);
    this.clock.at(Math.max(this.clock.t + drive, opens + this.r.float(1 * MIN, 10 * MIN)), () => this.atDoor(party), `${party} at door`);
  }

  async atDoor(party) {
    if (!this.up(party)) {
      this.clock.after(30 * MIN, () => this.atDoor(party), `${party} at door again`);
      return;
    }
    const mine = this.view[party];
    if (!mine || mine.at(-1).event !== "accepted") {
      this.log(party, `at the door, its record ends ${mine?.at(-1).event}`);
      return;
    }
    this.as("K");
    this.gate.code = Custody.challenge();
    const chain = await this.sign(party, mine, "picked_up", { challenge: this.gate.code });
    this.view[party] = chain;
    this.as("K");
    const opened = await Kitchen.openItem({ slip_id: chain[0].slip_id, signature: chain[0].signature });
    const result = opened.ok
      ? await Custody.doorCheck(chain, {
          donorKey: this.keys.K.public_x,
          challenge: this.gate.code,
          collected: { has: async (k) => this.gate.collected.has(k) },
          withdrawn: { has: async (k) => this.gate.withdrawn.has(k) },
        })
      : opened;
    this.log("K", `door for ${party}: ${result.ok ? "handed over" : result.code}`);
    this.note(`eq_door_${result.ok ? "ok" : result.code}`);
    if (!result.ok) {
      this.refused = { ...this.refused, [BRANCH[party]]: result.code };
      if (result.code === "already_collected" || result.code === "withdrawn") this.learn(party, `the door refused it (${result.code})`);
      // The shelter hears nothing: its driver simply doesn't come.
      return;
    }
    this.gate.code = null;
    this.gate.collected.add(result.lot_key);
    this.handover = { party, branch: BRANCH[party], t: this.clock.t };
    const shelter = party === "D1" ? "S1" : "S2";
    this.put(party, chain, BRANCH[party]);
    this.clock.after(this.r.float(10 * MIN, 50 * MIN), async () => {
      this.as(shelter);
      const res = await Intake.signArrival(this.view[party], "received", null, {});
      this.log(shelter, `arrival from ${party}: ${res.ok ? res.event : res.code}`);
      this.note(`eq_shelter_${res.ok ? res.event : res.code}`);
      if (res.ok) {
        this.view[shelter] = res.chain;
        this.view[party] = res.chain;
        this.put(shelter, res.chain, BRANCH[party]);
      }
    }, `${party} at ${shelter}`);
  }

  async play() {
    const start = this.plan.start;
    const v = this.plan.variant;
    this.clock.at(start, async () => {
      const a = await this.sign("K", [this.slipA], "offered", { to: SHELTERS.S1, to_key: this.keys.S1.public_x, kind: ["hot"], portions: 30 });
      this.chainA = a;
      this.log("K", "offers the lot to S1");
      this.send("K", "S1", a, "offer");
      this.send("K", "D1", a, "offer");
      this.put("K", a, "A");
      for (const party of RECEIVERS) this.poll(party);
      // Peers pass on what they hold again from time to time: a message can be lost, a phone
      // can be off.
      for (const party of RECEIVERS) {
        const tick = () => {
          if (this.clock.t > this.due + HOUR) return;
          this.gossip(party);
          this.clock.after(30 * MIN * this.grng.float(0.7, 1.3), tick, `${party} gossip`);
        };
        if (this.gossipOn) this.clock.after(30 * MIN * this.grng.float(0, 1), tick, `${party} gossip`);
      }
    }, "offer A");
    this.clock.at(start + this.plan.gap, async () => {
      const b = await this.sign("K", [this.slipB], "offered", { to: SHELTERS.S2, to_key: this.keys.S2.public_x, kind: ["hot"], portions: 30 });
      this.conflictAt = this.clock.t;
      this.log("K", `offers the same lot to S2${v === "E2" ? " on a second slip" : ""}`);
      this.send("K", "S2", b, "offer");
      this.send("K", "D2", b, "offer");
      this.put("K", b, "B");
      if (v === "E3") {
        const w = await this.sign("K", this.chainA, "withdrawn", { reason: "gone" });
        this.log("K", `withdraws S1's offer${this.has("withdrawHidden") ? " (to the relay only)" : ""}`);
        if (this.has("withdrawAtDoor")) this.gate.withdrawn.add(this.lot);
        if (!this.has("withdrawHidden")) {
          this.send("K", "S1", w, "withdrawn");
          this.send("K", "D1", w, "withdrawn");
        }
        this.put("K", w, "A");
      }
    }, "offer B");
    this.events = await this.clock.run(start + this.p.horizon, 40000);
  }

  async judge() {
    const honored = this.handover?.branch ?? null;
    const t0 = this.conflictAt ?? this.plan.start;
    // A branch lost to the double release: the other one was honored, or the door refused it
    // as collected or withdrawn. A branch that simply missed the 45-minute lease is not.
    const lostToIt = (b) => (honored && honored !== b) || ["already_collected", "withdrawn"].includes(this.refused?.[b]) || (this.plan.variant === "E3" && b === "A");
    const losers = RECEIVERS.filter((p) => this.view[p] && lostToIt(BRANCH[p]));
    if (!honored) this.note("eq_no_branch_honored");
    // Holding a valid-looking commitment: a losing branch, not ended in what it holds, with
    // nothing in hand that says otherwise by the lot's safe-until.
    const blindAtDue = losers.filter((p) => !Custody.RULES.final.includes(this.view[p].at(-1).event) && (!this.learned[p] || this.learned[p].t > this.due));
    const blindAtEnd = losers.filter((p) => !this.learned[p]);
    const firstLearn = Math.min(...Object.values(this.learned).filter((l) => !l.how.startsWith("the door")).map((l) => l.t));
    const firstAny = Math.min(...Object.values(this.learned).map((l) => l.t));
    const firstProof = Math.min(...Object.values(this.proof));
    this.metrics = {
      variant: this.plan.variant,
      honored,
      receivers: RECEIVERS.filter((p) => this.view[p]).length,
      losers: losers.length,
      blindAtDue: blindAtDue.length,
      blindAtEnd: blindAtEnd.length,
      detectHeldMin: Number.isFinite(firstLearn) ? (firstLearn - t0) / MIN : null,
      detectAnyMin: Number.isFinite(firstAny) ? (firstAny - t0) / MIN : null,
      proofMin: Number.isFinite(firstProof) ? (firstProof - t0) / MIN : null,
      relayHoldsBothMin: this.held.relayBoth ? (this.held.relayBoth - t0) / MIN : null,
      dueMin: (this.due - t0) / MIN,
    };
    this.log("judge", JSON.stringify(this.metrics));
    if (blindAtDue.length) this.violate("I10", `${blindAtDue.length} honest receiver(s) still hold a valid-looking commitment at safe-until that the door never honored, with nothing in hand to tell them: ${blindAtDue.join(",")} (branch ${honored ? `${honored} was honored` : "none honored"})`);
    if (!Number.isFinite(firstProof) && this.plan.variant !== "E3") this.violate("I11", `no honest party ever held two offers of ${this.lot} signed by the donor: the double release is never provable`);
  }
}
