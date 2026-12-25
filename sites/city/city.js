// Quillbrook: a fictional city running the real ticket protocol, all inside one page. Six
// donors release signed tickets and offer lots; fifteen volunteer drivers' phones take runs
// (the first write wins at the relay); doors sign and check one-time codes; five receivers
// sign how each run ended; thirty neighbours help, lend, ride, mind pets, take shifts and
// swap in rings, and the time bank counts only minutes both sides signed.
//
// Every party holds its own Ed25519 device key, made in the page from the seed. Every link is
// made by the real Custody.append or Exchange.append and checked by the real Custody.verify,
// Exchange.verify, Custody.doorCheck and Slips.verify; the relay is the real relay.js over a
// store in memory. Nothing here decides a verdict: the city only asks the protocol and writes
// down what it said, in the ledger.
//
// No DOM code: the page (script.js) and the node tests (tests/city.test.mjs) run it alike.
// No network: the relay is in this page, and the "network" is a seeded delay and loss model.
// The map is a drawing on a grid: no GPS, no addresses, no names of people (only role labels
// such as "Driver 7"). Each lot's end time and the temperature rule are the demo's own rule,
// not food-safety advice.
import { Custody } from "./custody.js";
import { Exchange } from "./exchange.js";
import { Slips } from "./slips.js";
import { Relay, MemoryRelayStore } from "./relay.js";
import { Witness, WAVES, STAMP_MAX_AGE_MIN } from "./witness.js";
import { DoorNote } from "./door-note.js";
import { Vouch } from "./vouch.js";
import { Credit } from "./credit.js";
import { rng, mix, seededKey, seededBytes, Clock, Net, PROFILES, MIN, HOUR, DAY } from "./sim.js";

export { MIN, HOUR, DAY };

// --- THE CITY --------------------------------------------------------------------------
// The city's first morning (UTC, which is the city's own clock: it has no time zone).
export const START = Date.parse("2026-12-21T11:00:00Z");
const MIDNIGHT = Date.parse("2026-12-21T00:00:00Z");
const WINDOW = 30 * MIN;
// About this share of lots is booked ahead: offered before it's ready.
const BOOKED_SHARE = 0.3;
// A driver at a donor's door takes at most this many more of its lots for the same receiver.
const MAX_RIDERS = 2;
const LEASE_MINUTES = 45;
const TERMS_VERSION = "2026-12-21.1";
// Minutes to drive one block, and to park and walk to a door.
const BLOCK_MS = 1.5 * MIN;
const PARK_MS = 2 * MIN;
// How long a food room takes new runs before the next opens.
const ROOM_HOURS = 3;

export const GRID = { cols: 10, rows: 7 };
export const AVENUES = ["Lantern Row", "Kiln Street", "Ferrous Way", "Tanners Walk", "Bellwether Avenue", "Quarry Lane", "Ropewalk", "Glassmakers Row", "Cinder Street", "Weir Road"];
export const STREETS = ["Harbour Street", "Mill Street", "Saltpan Road", "Thistle Street", "Chandler Street", "Larkspur Road", "North Bank"];
export const DISTRICTS = ["Harbourside", "Millrace", "Old Quarry", "Thistle Hill"];

// Donors: what each lot is, how long until it ends under the demo's own end-time rule, and
// when in the day the donor releases lots (minutes after midnight).
const DONORS = [
  { slug: "lantern-row-kitchen", org: "Lantern Row Kitchen", type: "kitchen", releases: [[12 * 60, 14 * 60], [19 * 60, 21 * 60]], items: [
    { id: "stew-trays", title: "Stew trays", tags: ["hot"], portions: [16, 40], hold: 150 },
    { id: "rice-boxes", title: "Rice boxes", tags: ["hot"], portions: [12, 30], hold: 120 },
    { id: "salad-tubs", title: "Salad tubs", tags: ["cold"], portions: [10, 24], hold: 240 },
  ] },
  { slug: "millrace-bakery", org: "Millrace Bakery", type: "bakery", releases: [[16 * 60 + 30, 18 * 60 + 30]], items: [
    { id: "day-loaves", title: "Day's loaves", tags: ["ambient"], portions: [20, 50], hold: 480 },
    { id: "bread-rolls", title: "Bread rolls", tags: ["ambient"], portions: [30, 80], hold: 480 },
  ] },
  { slug: "copperleaf-grocer", org: "Copperleaf Grocer", type: "grocer", releases: [[11 * 60, 12 * 60 + 30], [20 * 60, 21 * 60]], items: [
    { id: "veg-crates", title: "Vegetable crates", tags: ["ambient"], portions: [20, 60], hold: 600 },
    { id: "dairy-crates", title: "Dairy crates", tags: ["cold"], portions: [10, 30], hold: 300 },
  ] },
  { slug: "saltpan-canteen", org: "Saltpan Canteen", type: "kitchen", releases: [[13 * 60, 14 * 60 + 30], [20 * 60, 21 * 60 + 30]], items: [
    { id: "soup-urns", title: "Soup urns", tags: ["hot"], portions: [20, 45], hold: 150 },
    { id: "sandwich-trays", title: "Sandwich trays", tags: ["cold"], portions: [12, 30], hold: 240 },
  ] },
  { slug: "kiln-street-bakehouse", org: "Kiln Street Bakehouse", type: "bakery", releases: [[15 * 60, 17 * 60]], items: [
    { id: "pastry-boxes", title: "Pastry boxes", tags: ["ambient"], portions: [15, 40], hold: 420 },
  ] },
  { slug: "northbank-commissary", org: "Northbank Commissary", type: "kitchen", releases: [[12 * 60 + 30, 13 * 60 + 30], [18 * 60 + 30, 20 * 60 + 30]], items: [
    { id: "curry-pans", title: "Curry pans", tags: ["hot"], portions: [20, 50], hold: 150 },
    { id: "fruit-cups", title: "Fruit cups", tags: ["cold"], portions: [20, 40], hold: 300 },
  ] },
];

// Receivers: what each takes, and how many portions a day it has room for.
const RECEIVERS = [
  { slug: "harbour-night-shelter", org: "Harbour Night Shelter", type: "shelter", takes: ["hot", "cold", "ambient"], cap: 140 },
  { slug: "wickfield-pantry", org: "Wickfield Pantry", type: "pantry", takes: ["ambient", "cold"], cap: 160 },
  { slug: "thistle-street-fridge", org: "Thistle Street Fridge", type: "fridge", takes: ["cold", "ambient"], cap: 50 },
  { slug: "underhill-shelter", org: "Underhill Shelter", type: "shelter", takes: ["hot", "cold", "ambient"], cap: 120 },
  { slug: "ashgrove-pantry", org: "Ashgrove Pantry", type: "pantry", takes: ["ambient", "cold"], cap: 130 },
];

const DRIVER_COUNT = 15;
// Street posts that stamp a phone passing by (see witness.js): two in each district.
const POSTS_PER_DISTRICT = 2;
// Which door a receiver takes lots at: in the drop-off note, sealed to the phone carrying the lot.
const DOORS = ["The side door, ring twice", "The loading bay, knock on the shutter", "The yard gate, the code is on the bag", "The back door by the bike rack", "The ramp past the bins"];
const NEIGHBOUR_COUNT = 30;

// Neighbour exchanges, by how often each is posted. No "sale": nothing here has a price.
const EXCHANGE_KINDS = [["help", 3], ["lend", 2], ["ride", 2], ["pet_care", 2], ["shifts", 1], ["ring", 1]];
const RING_ITEMS = ["tool", "kitchen", "outdoor", "kids", "books", "clothes"];
const REASONS = {
  refused: ["too_warm", "too_cold", "past_safe_until", "wrong_contents", "damaged", "no_room", "not_expected", "other"],
  lost: ["spilled", "too_warm", "too_cold", "vehicle", "other"],
  short: ["spilled", "damaged_pack", "too_warm", "other"],
  rerouted: ["receiver_full", "receiver_closed", "no_answer", "other"],
  handed_on: ["vehicle", "unwell", "other"],
  problem: Custody.RULES.problem_reasons,
};
export { REASONS };

// The forger's acts. Each is tried against the real code and must be refused.
export const FORGER_ACTS = {
  tamper: "Change a signed offer's portion count",
  replay: "Replay an old pickup at the donor's door",
  copied: "Copy another phone's accepted run and sign the pickup",
  weak_key: "Sign as a weak key (a point of small order)",
  respelled: "Respell a real driver's key",
  end_time: "Stretch a ticket's end time by six hours",
  phantom: "Offer a donor's lot from the forger's own key",
  withdraw: "Withdraw a donor's lot from the forger's key",
  inflate: "Inflate the minutes on a neighbour's done step",
  confirm: "Confirm a neighbour's done step from the forger's key",
  jump_queue: "Take a run before its district's turn, with no stamp or another phone's",
  fake_stamp: "Sign a street post's stamp with the forger's own key",
  read_note: "Open a drop-off note sealed to another driver's phone",
  fake_vouch: "Show a door a co-op's vouch the forger signed, borrowed or edited",
  fake_note: "Hand a driver a drop-off note as if from its donor",
};
// --- END THE CITY ----------------------------------------------------------------------

const encoder = new TextEncoder();

async function sha256hex(text) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A run anyone may take: offered, given back ("released"), or accepted and lapsed.
 */
function takeableState(item) {
  return item.state === "offered" || item.state === "released" || (item.state === "accepted" && item.lapsed);
}

/**
 * The receiver a run was offered to, from its signed offer.
 */
function offeredTo(chain) {
  return chain?.find((link) => link.event === "offered")?.data?.to ?? null;
}

/**
 * When a booked lot is ready, from its signed offer (null: ready when offered).
 */
function readyAt(chain) {
  const at = Date.parse(chain?.find((link) => link.event === "offered")?.data?.ready_at ?? "");
  return Number.isFinite(at) ? at : null;
}

/**
 * Whether chain b starts with every link of chain a (b is a or a longer copy of it).
 */
function extendsChain(b, a) {
  return Array.isArray(a) && Array.isArray(b) && b.length >= a.length && a.every((link, i) => Custody.canonical(link) === Custody.canonical(b[i]));
}

/**
 * The city's clock as people in it read it: "Day 1, 13:05".
 *
 * :param t: Milliseconds since the epoch.
 * :return: The text.
 */
export function clockText(t) {
  const day = Math.floor((t - MIDNIGHT) / DAY) + 1;
  return `Day ${day}, ${new Date(t).toISOString().slice(11, 16)}`;
}

/**
 * One city: its parties, its relay, its clock, and the ledger of every link and check.
 */
export class City {
  /**
   * Make a city from a seed: the same seed gives the same streets, keys and history.
   *
   * :param seed: A whole number.
   * :param options: {quiet: true} skips the neighbours (a faster city for some tests).
   * :return: A promise of the City.
   */
  static async create(seed, options = {}) {
    const city = new City(seed, options);
    await city.setup();
    return city;
  }

  constructor(seed, options = {}) {
    this.seed = Number(seed) >>> 0;
    this.options = options;
    this.clock = new Clock(START);
    this.r = rng(mix("city", this.seed));
    this.net = new Net(this.clock, rng(mix("net", this.seed)));
    this.ledger = [];
    this.version = 0;
    this.parties = new Map();
    this.byOrigin = new Map();
    this.byKey = new Map();
    this.donors = [];
    this.receivers = [];
    this.drivers = [];
    this.neighbours = [];
    this.runs = new Map();
    this.exchanges = new Map();
    this.rooms = [];
    this.foodRoom = null;
    this.boardRoom = null;
    // Every lot a door handed over, by its lot key: the door's at-most-once rule, checked.
    this.handovers = new Map();
    this.safeViolations = [];
    this.creditViolations = [];
    this.honestFailures = [];
    this.turnViolations = [];
    this.vouchViolations = [];
    this.verifiedRuns = new Map();
    this.forgeries = [];
    this.doubles = [];
    this.confirms = [];
    this.counts = { received: 0, refused: 0, lost: 0, withdrawn: 0, not_collected: 0, door_refused: 0, lapsed: 0, short: 0, portions: 0, confirmed: 0, forks: 0, races_lost: 0, relay_writes: 0, relay_refused: 0, stamps: 0, turn_refused: 0, promises_kept: 0, promises_broken: 0, eta_n: 0, eta_err_ms: 0, eta_late: 0, notes_sealed: 0, notes_public: 0, not_vouched: 0, shift_keys: 0, booked: 0, booked_taken: 0, booked_waits: 0, riders: 0, trips_batched: 0, released: 0, handoffs: 0, credits_offered: 0, credits_milli: 0, credit_lots: 0 };
    // Where phones were, as places signed it (witness.js), and the signed drive times between places.
    this.places = new Map();
    this.posts = [];
    this.legs = new Map();
    this.trouble = { relayDown: false, profile: "normal", blackout: null, drawer: null, skew: null };
    this.timebankView = { ok: true, minutes: 0, truth: 0, waiting: 0, keys: {}, checked_at: null };
  }

  // --- Setting up -----------------------------------------------------------------------

  async setup() {
    const r = rng(mix("layout", this.seed));
    // Every corner of the grid, shuffled: each building takes one.
    const corners = [];
    for (let x = 0; x < GRID.cols; x += 1) for (let y = 0; y < GRID.rows; y += 1) corners.push({ x, y });
    for (let i = corners.length - 1; i > 0; i -= 1) {
      const j = Math.floor(r.next() * (i + 1));
      [corners[i], corners[j]] = [corners[j], corners[i]];
    }
    const place = () => corners.pop();
    const seedOf = (...parts) => mix(this.seed, ...parts);
    for (const [i, d] of DONORS.entries()) {
      const origin = `https://${d.slug}.quillbrook.example`;
      const key = await seededKey(seedOf("donor-device", i));
      const ticketKey = await seededKey(seedOf("donor-ticket", i));
      const terms = { shelf: d.org, version: TERMS_VERSION, slip_window_minutes: 30, lease_minutes: LEASE_MINUTES, end_time: "the demo's own rule", billing: "none" };
      const meta = {
        protocol: Slips.PROTOCOL,
        alg: "Ed25519",
        issuer_origin: origin,
        key_id: (await sha256hex(ticketKey.public_x)).slice(0, 16),
        public_key_jwk: { kty: "OKP", crv: "Ed25519", x: ticketKey.public_x },
        terms_version: TERMS_VERSION,
        terms_hash: await sha256hex(Custody.canonical(terms)),
        lease_minutes: LEASE_MINUTES,
      };
      this.add({ id: `donor-${i + 1}`, role: "donor", label: `Donor ${i + 1}`, org: d.org, type: d.type, origin, pos: place(), key, ticketKey, meta, items: d.items, releases: d.releases, collected: new Set(), withdrawn: new Set() });
    }
    for (const [i, d] of RECEIVERS.entries()) {
      const origin = `https://${d.slug}.quillbrook.example`;
      this.add({ id: `receiver-${i + 1}`, role: "receiver", label: `Receiver ${i + 1}`, org: d.org, type: d.type, origin, pos: place(), key: await seededKey(seedOf("receiver", i)), takes: d.takes, cap: d.cap, load: 0, chains: new Map(), view: new Map(), waiting: [] });
    }
    for (let i = 0; i < DRIVER_COUNT; i += 1) {
      this.add({ id: `driver-${i + 1}`, role: "driver", label: `Driver ${i + 1}`, pos: { ...corners[Math.floor(r.next() * corners.length)] }, key: await seededKey(seedOf("driver", i)), onShift: false, task: null, chain: null, leg: null });
    }
    // Street posts on corners no building took, two per district; then every place that can
    // stamp a phone: the posts and the donors' and receivers' doors.
    // Each donor's door and each driver's phone has a key-agreement key too, for drop-off notes
    // (door-note.js); each receiver has its drop-off: which door, at which corner.
    for (const p of [...this.donors, ...this.receivers, ...this.drivers]) {
      p.member = await Exchange.newMemberKey();
      p.card = await Exchange.member(p.member, p.key);
    }
    // Each receiver's order to each donor: its drop-off, sealed to that donor's card.
    for (const [i, rcv] of this.receivers.entries()) {
      rcv.door = `${DOORS[i % DOORS.length]}, ${STREETS[rcv.pos.y]} at ${AVENUES[rcv.pos.x]}`;
      rcv.orders = new Map();
      for (const donor of this.donors) rcv.orders.set(donor.id, await DoorNote.give(rcv, `order:${rcv.origin}`, donor.card, { door: rcv.door, pos: rcv.pos }));
    }
    for (let q = 0; q < 4; q += 1) {
      const free = corners.filter((c) => Witness.districtOf(c, GRID) === q).slice(0, POSTS_PER_DISTRICT);
      for (const pos of free) {
        const n = this.posts.length + 1;
        this.posts.push({ id: `post-${n}`, role: "post", label: `Shop ${n}`, pos, district: q, key: await seededKey(seedOf("post", n)) });
      }
    }
    for (const p of [...this.donors, ...this.receivers, ...this.posts]) {
      p.district = Witness.districtOf(p.pos, GRID);
      this.places.set(p.key.public_x, { id: p.id, district: p.district, pos: p.pos });
    }
    if (!this.options.quiet) {
      for (let i = 0; i < NEIGHBOUR_COUNT; i += 1) {
        this.add({ id: `neighbour-${i + 1}`, role: "neighbour", label: `Neighbour ${i + 1}`, pos: { x: r.float(0, GRID.cols - 1), y: r.float(0, GRID.rows - 1) }, key: await seededKey(seedOf("neighbour", i)), ex: new Map(), offered: new Set(), plans: new Set() });
      }
    }
    // The forger: its own keys only, as anyone's. It may read what the room shows anyone.
    this.forger = this.add({ id: "forger", role: "forger", label: "Forger", pos: { x: -0.8, y: GRID.rows - 1 }, key: await seededKey(seedOf("forger")) });
    this.forgerTwin = await seededKey(seedOf("forger-twin"));
    this.relayParty = { id: "relay", role: "relay", label: "Relay", pos: { x: (GRID.cols - 1) / 2, y: -0.8 } };
    const issuers = Object.fromEntries(this.donors.map((d) => [d.origin, d.meta]));
    this.store = new MemoryRelayStore();
    this.relay = new Relay(this.store, { issuers, now: () => this.clock.t });
    // The couriers' co-op every donor's door trusts (vouch.js); each driver starts with a key
    // the co-op vouched for, and a new one each shift.
    this.coop = { id: "coop-1", role: "coop", label: "Couriers' co-op", org: "Quillbrook Couriers' Co-op", key: await seededKey(seedOf("coop")) };
    this.coops = new Map([[this.coop.key.public_x, { id: this.coop.id }]]);
    // The donors the co-op knows, each kitchen's own device key: a courier's record and credit
    // count only runs one of them offered (credit.js, Credit.witnessed).
    this.coopDonors = new Map(this.donors.map((x) => [x.origin, x.key.public_x]));
    for (const d of this.drivers) {
      d.keys = new Set([d.key.public_x]);
      d.shift = 0;
      // Lots carried with the main run on one trip: [{id, chain}].
      d.riders = [];
      d.vouch = await Vouch.sign(this.coop, d.key.public_x, { runs: 0, kept: 0, broken: 0 }, this.clock.t, this.clock.t + DAY);
    }
    await this.openFoodRoom();
    if (!this.options.quiet) {
      await this.openBoardRoom();
    }
    this.planDay(Math.floor((START - MIDNIGHT) / DAY));
  }

  add(party) {
    const p = { skew: 0, outbox: new Map(), seats: {}, manual: false, ...party };
    this.parties.set(p.id, p);
    if (p.origin) this.byOrigin.set(p.origin, p);
    if (p.key) this.byKey.set(p.key.public_x, p);
    ({ donor: this.donors, receiver: this.receivers, driver: this.drivers, neighbour: this.neighbours })[p.role]?.push(p);
    return p;
  }

  /**
   * Open a food room on the relay: one seat per donor and receiver. The relay checks every run
   * in a room each time a phone lists it, so the city opens a new room every few hours.
   */
  async openFoodRoom() {
    const sites = [...this.donors, ...this.receivers];
    Custody.now = () => this.clock.t;
    const reply = await this.relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: sites.map((p) => p.origin) }));
    const room = { id: reply.body.id, n: this.rooms.length + 1, kind: "food", opened: this.clock.t, expires: Date.parse(reply.body.expires_at) };
    this.rooms.push(room);
    this.foodRoom = room;
    for (const p of sites) p.seats[room.id] = reply.body.seats[p.origin];
    this.log({ kind: "note", event: "room opened", party: "relay", verdict: reply.body.ok ? "ok" : reply.body.code, check: "relay", note: `Food room ${room.n}: ${sites.length} seats, one per donor and receiver, until ${clockText(room.expires)}.` });
  }

  /**
   * Open the neighbours' board room: no seats (a neighbour's key is a person's, not a site's).
   */
  async openBoardRoom() {
    Custody.now = () => this.clock.t;
    const reply = await this.relay.handle("POST", "/v1/rooms", JSON.stringify({ sites: [] }));
    const room = { id: reply.body.id, n: this.rooms.length + 1, kind: "board", opened: this.clock.t, expires: Date.parse(reply.body.expires_at) };
    this.rooms.push(room);
    this.boardRoom = room;
    this.log({ kind: "note", event: "room opened", party: "relay", verdict: reply.body.ok ? "ok" : reply.body.code, check: "relay", note: `Neighbours' board room ${room.n}, until ${clockText(room.expires)}.` });
  }

  /**
   * Schedule one day: the donors' releases, the drivers' shifts, the neighbours' posts and
   * reads, and the next day.
   *
   * :param day: Days since the city's first midnight.
   */
  planDay(day) {
    const base = MIDNIGHT + day * DAY;
    const r = rng(mix("day", this.seed, day));
    const later = (t, p, fn) => t >= this.clock.t && this.at(t, p, fn);
    // A new food room every few hours keeps each phone's list short; a run stays in the room
    // it was offered in.
    for (let h = 2; h < 24; h += ROOM_HOURS) later(base + h * HOUR, null, () => this.openFoodRoom());
    if (day > 0) {
      this.at(base + 4 * HOUR, null, () => {
        for (const rcv of this.receivers) rcv.load = 0;
      });
      if (!this.options.quiet && day % 5 === 0) {
        this.at(base + 4 * HOUR, null, () => this.openBoardRoom());
      }
    }
    for (const donor of this.donors) {
      for (const [lo, hi] of donor.releases) {
        // A lot is released at the start of a ticket window, so the driver has the whole lease.
        const at = base + (Math.floor(r.int(lo, hi) / 30) * 30) * MIN;
        const count = 1 + (r.chance(0.5) ? 1 : 0) + (r.chance(0.2) ? 1 : 0);
        for (let k = 0; k < count; k += 1) later(at + k * 1000, donor, () => (donor.manual ? null : this.release(donor)));
      }
    }
    for (const [i, d] of this.drivers.entries()) {
      // Staggered shifts from late morning to late night; some drivers work two.
      const shifts = [[11 + (i % 5) * 2.2, 4 + r.float(0, 1.5)]];
      if (r.chance(0.3)) shifts.push([(shifts[0][0] + 7) % 24, 3]);
      for (const [startH, lengthH] of shifts) {
        const from = base + Math.round(startH * HOUR + r.int(-20, 20) * MIN);
        const to = from + Math.round(lengthH * HOUR);
        later(from, d, async () => {
          d.onShift = true;
          if (!d.task) await this.newShift(d, to + 2 * HOUR);
          return d.task || d.leg ? this.poll(d) : this.checkIn(d, () => this.poll(d));
        });
        later(to, d, () => {
          d.onShift = false;
        });
      }
    }
    for (const rcv of this.receivers) {
      for (let t = base + 10 * HOUR + r.int(0, 20) * MIN; t < base + 24 * HOUR; t += 20 * MIN) later(t, rcv, () => this.receiverPoll(rcv));
    }
    if (!this.options.quiet) {
      for (const n of this.neighbours) {
        if (r.chance(0.45)) {
          later(base + r.int(8 * 60, 21 * 60) * MIN, n, () => (n.manual ? null : this.post(n)));
        }
        for (let t = base + r.int(7 * 60, 9 * 60) * MIN; t < base + 23 * HOUR; t += r.int(50, 110) * MIN) later(t, n, () => this.boardPoll(n));
      }
    }
    this.clock.at(base + DAY, () => this.planDay(day + 1));
  }

  // --- Clocks, network and the ledger -------------------------------------------------------

  /**
   * Run fn at time t as party p: with p's own clock in Custody.now. A phone that is off does
   * nothing until it is on again.
   */
  at(t, p, fn) {
    this.clock.at(t, async () => {
      if (p && this.net.isOff(p.id)) {
        this.at(this.net.off.get(p.id), p, fn);
        return;
      }
      this.as(p);
      await fn();
    });
  }

  as(p) {
    const skew = p?.skew ?? 0;
    Custody.now = () => this.clock.t + skew;
  }

  nowOf(p) {
    return this.clock.t + (p?.skew ?? 0);
  }

  /**
   * One request from a phone to the relay, over the network: then runs with the reply, or
   * with null when the request or the reply was lost (after the phone stops waiting).
   */
  call(p, method, path, body, then) {
    const text = body ? JSON.stringify(body) : "";
    let answered = false;
    const finish = async (reply) => {
      if (answered) return;
      answered = true;
      if (this.net.isOff(p.id)) return;
      this.as(p);
      await then(reply);
    };
    this.net.send(p.id, async () => {
      Custody.now = () => this.clock.t;
      const reply = await this.relay.handle(method, path, text);
      this.net.send(p.id, () => finish(reply));
    });
    const wait = { normal: 30000, rural: 17 * MIN, mars: 50 * MIN }[this.net.profile];
    this.clock.after(wait, () => finish(null));
  }

  /**
   * Send a chain to the relay from a phone's outbox: the newest version of each chain, tried
   * again until the relay answers. onAnswer runs with each answer.
   *
   * :param kind: "chains" (a run) or "exchanges".
   */
  push(p, kind, id, chain, onAnswer) {
    const k = `${kind}/${id}`;
    const box = p.outbox.get(k);
    if (box) {
      box.chain = chain;
      box.onAnswer = onAnswer ?? box.onAnswer;
      if (!box.inFlight) this.flush(p, k);
      return;
    }
    p.outbox.set(k, { kind, id, chain, onAnswer, tries: 0, inFlight: false });
    this.flush(p, k);
  }

  flush(p, k) {
    const box = p.outbox.get(k);
    if (!box || box.inFlight) return;
    box.inFlight = true;
    const sent = box.chain;
    const room = (box.kind === "chains" ? this.runs.get(box.id)?.room : this.exchanges.get(box.id)?.room) ?? this.foodRoom.id;
    const seat = p.seats[room];
    this.call(p, "PUT", `/v1/rooms/${room}/${box.kind}/${box.id}`, { chain: sent, ...(seat ? { seat } : {}) }, async (reply) => {
      box.inFlight = false;
      if (!reply) {
        box.tries += 1;
        this.at(this.clock.t + PROFILES[this.net.profile].retry, p, () => this.flush(p, k));
        return;
      }
      if (box.chain === sent) {
        p.outbox.delete(k);
      } else {
        this.flush(p, k);
      }
      await this.answered(p, box.kind, box.id, sent, reply);
      await box.onAnswer?.(reply, sent);
    });
  }

  /**
   * Write down what the relay said to a write, and keep the city's copy of what it holds.
   */
  async answered(p, kind, id, sent, reply) {
    const record = kind === "chains" ? this.runs.get(id) : this.exchanges.get(id);
    const ok = reply.status === 200 || reply.status === 201;
    this.counts.relay_writes += 1;
    if (ok && record && (!record.held || sent.length >= record.held.length)) {
      record.held = sent;
    }
    if (reply.status === 409 && record) {
      record.held = reply.body.chain;
      // Two versions of one record that both verify: a fork the relay settled.
      const mine = kind === "chains" ? await Custody.verify(sent) : await Exchange.verify(sent);
      if (mine.ok && !extendsChain(reply.body.chain, sent)) {
        this.counts.forks += 1;
      }
    }
    if (!ok && reply.status !== 409) this.counts.relay_refused += 1;
    this.log({ kind: kind === "chains" ? "run" : "exchange", id, event: `relay PUT (${sent.at(-1).event ?? "post"})`, party: p.id, verdict: ok ? "ok" : reply.body.code, check: "relay", note: ok ? `${reply.status}: the relay holds ${sent.length} links.` : reply.body.reason });
  }

  /**
   * Add a ledger entry.
   *
   * :param entry: {kind, id, event, party, verdict, check, note}.
   * :return: The entry, with seq and t.
   */
  log(entry) {
    const p = this.parties.get(entry.party);
    const e = { seq: this.ledger.length, t: this.clock.t, kind: entry.kind, id: entry.id ? entry.id.slice(0, 8) : null, event: entry.event, party: entry.party, role: entry.role ?? p?.role ?? entry.party, label: p?.label ?? (entry.party === "relay" ? "Relay" : entry.party), verdict: entry.verdict, check: entry.check, note: entry.note ?? "", ok: entry.verdict === "ok" || entry.verdict === "verified" };
    this.ledger.push(e);
    this.version += 1;
    return e;
  }

  /**
   * Check a link the party just signed, as its own phone does, and write it in the ledger.
   * An honest party's link that doesn't verify breaks an invariant, unless that phone's clock
   * was set wrong on purpose (the clock-skew trouble) or a visitor is acting as it: a visitor
   * can ask for any step, and the phone refusing a wrong one is the check working.
   */
  async signed(kind, id, chain, p, options = {}) {
    this.as(p);
    const v = kind === "run" ? await Custody.verify(chain, options) : await Exchange.verify(chain);
    const link = chain.at(-1);
    const role = kind === "exchange" ? this.exchangeRole(chain, link.key) : p.role;
    this.log({ kind, id, event: chain.length === 1 ? (kind === "run" ? "ticket" : `post (${chain[0].profile})`) : link.event, party: p.id, role, verdict: v.ok ? "ok" : v.code, check: kind === "run" ? "Custody.verify" : "Exchange.verify", note: v.ok ? "" : v.reason });
    if (!v.ok && p.role !== "forger" && !p.skew && !p.manual) {
      this.honestFailures.push({ kind, id, event: link.event, code: v.code, party: p.id, reason: v.reason });
    }
    return v;
  }

  exchangeRole(chain, key) {
    if (key === chain[0].key) return "poster";
    return chain[0].profile === "ring" ? "member" : "taker";
  }

  // --- Donors -------------------------------------------------------------------------------

  /**
   * Sign a ticket (slip v1) with the donor's ticket key: its fields, then the signature over
   * Slips.payload, as the donor's site does.
   */
  async signTicket(donor, itemId, issuedMs, dueMs) {
    const due = Math.floor(dueMs / 1000).toString(36);
    const tag = (await sha256hex(`${donor.meta.terms_hash}|${due}|${itemId}`)).slice(0, 8);
    const slip = {
      slip_id: `s_${due}_${donor.meta.terms_hash.slice(0, 6)}_${tag}`,
      item_id: itemId,
      issuer_origin: donor.origin,
      terms_version: TERMS_VERSION,
      terms_hash: donor.meta.terms_hash,
      issued_at: new Date(issuedMs).toISOString(),
      due_at: new Date(dueMs).toISOString(),
    };
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, donor.ticketKey.privateKey, Slips.payload(slip));
    return { ...slip, signature: Slips.hex(new Uint8Array(signature)) };
  }

  chooseReceiver(donor, item, portions, not = null) {
    const fits = this.receivers.filter((rcv) => rcv !== not && rcv.takes.includes(item.tags[0]) && rcv.load + portions <= rcv.cap);
    fits.sort((a, b) => this.blocks(donor.pos, a.pos) + a.load / 20 - (this.blocks(donor.pos, b.pos) + b.load / 20));
    return fits[0] ?? null;
  }

  /**
   * A donor releases a lot: signs a ticket for the current window, offers it to a receiver
   * from its own device, and sends the chain to the room.
   *
   * :param donor: The donor.
   * :param options: item, issuedAt, to (a receiver), double (the double-release trouble's id).
   * :return: A promise of the run, or null when no receiver has room.
   */
  async release(donor, options = {}) {
    this.as(donor);
    const item = options.item ?? this.r.pick(donor.items);
    const portions = this.r.int(item.portions[0], item.portions[1]);
    const receiver = options.to ?? this.chooseReceiver(donor, item, portions);
    if (!receiver) {
      this.log({ kind: "note", event: "no receiver", party: donor.id, verdict: "no_room", check: "donor", note: `No receiver has room for ${item.title.toLowerCase()} today.` });
      return null;
    }
    const issued = options.issuedAt ?? Math.floor(this.nowOf(donor) / WINDOW) * WINDOW;
    const due = issued + item.hold * MIN;
    const pickupBy = Math.min(issued + LEASE_MINUTES * MIN, due);
    // Some lots are booked ahead: offered now, ready at a set time, so a driver can be on the way
    // before the lot is packed. The time is in the signed offer, and the door holds to it.
    const readyIn = options.readyIn ?? (options.double ? 0 : this.r.chance(BOOKED_SHARE) ? this.r.int(10, 25) : 0);
    const readyAt = readyIn ? Math.ceil((this.nowOf(donor) + readyIn * MIN) / MIN) * MIN : null;
    const booked = readyAt !== null && readyAt <= pickupBy - 12 * MIN ? readyAt : null;
    // One item id per lot (the lot key is item_id@day): the base id and the release time.
    const lotId = options.lotId ?? `${item.id}-${new Date(issued).toISOString().slice(11, 16).replace(":", "")}${options.part ? `-${options.part}` : ""}`;
    const ticket = await this.signTicket(donor, lotId, issued, due);
    const id = await Custody.hash(ticket);
    // The same item twice in one window is the same lot, on the same ticket: offered once.
    if (this.runs.has(id)) return this.runs.get(id);
    const slip = await Slips.verify(ticket, donor.meta, { nowMs: this.nowOf(donor), expectedOrigin: donor.origin });
    const run = { id, room: this.foodRoom.id, roomN: this.foodRoom.n, donor: donor.id, receiver: receiver.id, driver: null, item: item.id, title: item.title, tags: item.tags, portions, lotKey: Custody.lotKey(ticket), issued, due, pickupBy, readyAt: booked, state: "offered", end: null, double: options.double ?? null, held: null, local: null, received: null, temp: null };
    this.runs.set(id, run);
    this.log({ kind: "run", id, event: "ticket", party: donor.id, verdict: slip.state, check: "Slips.verify", note: `${item.title}, ends ${clockText(due)} (the demo's own rule).${booked ? ` Booked: ready at ${clockText(booked)}.` : ""}` });
    const bag = Array.from(seededBytes(this.r, Custody.RULES.bag_length), (b) => Custody.RULES.bag_letters[b % Custody.RULES.bag_letters.length]).join("");
    // What the lot is worth to the couriers who carry it: a credit a portion, in the co-op's unit.
    const value = { credits: Math.min(portions ?? 1, Custody.RULES.max_credits) };
    this.counts.credits_offered += value.credits;
    const chain = await Custody.append([ticket], "offered", { to: receiver.origin, to_key: receiver.key.public_x, kind: item.tags, portions, bag, waves: WAVES, value, ...(booked ? { ready_at: new Date(booked).toISOString() } : {}) }, donor.key);
    run.bag = bag;
    run.local = chain;
    if (booked) this.counts.booked += 1;
    receiver.load += portions;
    await this.signed("run", id, chain, donor, { donorKey: donor.key.public_x });
    this.push(donor, "chains", id, chain);
    this.at(run.pickupBy, donor, () => this.windowClosed(run));
    this.at(run.due + 1000, null, () => this.safeUntilPassed(run));
    // Now and then a lot is gone before anyone collects it (dropped, eaten by staff).
    if (!options.double && this.r.chance(0.03)) {
      this.at(this.clock.t + this.r.int(5, 25) * MIN, donor, () => this.withdraw(donor, run));
    }
    return run;
  }

  /**
   * The donor withdraws a lot: on the room's latest record of it when the room answers, else
   * on its own copy. Its door refuses the lot from now on either way.
   */
  async withdraw(donor, run) {
    if (run.end || this.handovers.has(run.lotKey)) return;
    donor.withdrawn.add(run.lotKey);
    this.call(donor, "GET", `/v1/rooms/${run.room}/chains/${run.id}`, null, async (reply) => {
      const base = reply?.status === 200 ? reply.body.chain : run.local;
      const v = await Custody.verify(base, { donorKey: donor.key.public_x });
      if (!v.ok || !["offered", "accepted", "released"].includes(v.state)) return;
      const chain = await Custody.append(base, "withdrawn", { reason: "gone" }, donor.key);
      run.local = chain;
      await this.signed("run", run.id, chain, donor, { donorKey: donor.key.public_x });
      this.end(run, "withdrawn");
      this.push(donor, "chains", run.id, chain);
    });
  }

  windowClosed(run) {
    if (!run.end && !this.handovers.get(run.lotKey)?.some((h) => h.run === run.id)) {
      this.log({ kind: "run", id: run.id, event: "window closed", party: run.donor, verdict: "not_collected", check: "door window", note: "Nobody collected this ticket in its 45-minute lease. The lot stays with the donor." });
      this.end(run, "not_collected");
    }
  }

  async safeUntilPassed(run) {
    if (run.end && run.end !== "door_refused") return;
    const chain = run.held ?? run.local;
    Custody.now = () => this.clock.t;
    const v = await Custody.verify(chain);
    if (v.ok && v.lapsed) {
      this.log({ kind: "run", id: run.id, event: "lot ended", party: "relay", verdict: "lapsed", check: "Custody.verify", note: `The record stops at "${v.state}": past the lot's end time (the demo's own rule), the run has lapsed.` });
      if (!run.end) this.end(run, "lapsed");
    }
  }

  end(run, how) {
    if (run.end) return;
    run.end = how;
    run.state = how;
    this.counts[how] = (this.counts[how] ?? 0) + 1;
  }

  /**
   * The donor's door, as the donor's site checks it: who holds the run in the room (when the
   * room answers), the ticket's signature and window (as Library.openItem does), then
   * Custody.doorCheck over the code the door is showing.
   *
   * :return: A promise of {ok, code, reason, lot_key}.
   */
  async doorVerdict(donor, chain, challenge, held = null) {
    this.as(donor);
    if (held) {
      const hv = await Custody.verify(held);
      const sv = await Custody.verify(chain);
      if (hv.ok && sv.ok && hv.driver_key && hv.driver_key !== sv.driver_key) {
        return { ok: false, code: "not_holder", reason: "Another phone holds this run in the room now.", check: "relay + Custody.verify" };
      }
    }
    // Whose turn it was: a run accepted before its district's wave, or with a stamp that
    // doesn't check, doesn't leave this door.
    const turn = await Witness.turnCheck(chain ?? [], { places: this.places, donorDistrict: donor.district });
    if (!turn.ok) {
      return { ok: false, code: turn.code, reason: turn.reason, check: "district turn" };
    }
    const ticket = chain?.[0];
    const slip = await Slips.verify(ticket, donor.meta, { nowMs: this.nowOf(donor), expectedOrigin: donor.origin });
    if (slip.state !== "verified") {
      return { ok: false, code: slip.state, reason: slip.detail, check: "Slips.verify" };
    }
    const issued = Date.parse(ticket.issued_at);
    const pickupBy = Math.min(issued + LEASE_MINUTES * MIN, Date.parse(ticket.due_at));
    if (this.nowOf(donor) < issued) {
      return { ok: false, code: "not_yet", reason: `This ticket's window opens at ${clockText(issued)}.`, check: "door window" };
    }
    if (this.nowOf(donor) >= pickupBy) {
      return { ok: false, code: "not_collected", reason: `Nobody collected this ticket by ${clockText(pickupBy)}.`, check: "door window" };
    }
    const ready = readyAt(chain);
    if (ready !== null && this.nowOf(donor) < ready) {
      return { ok: false, code: "not_ready", reason: `This lot is booked for ${clockText(ready)}; it isn't ready yet.`, check: "door window" };
    }
    const result = await Custody.doorCheck(chain, {
      donorKey: donor.key.public_x,
      challenge,
      collected: { has: async (key) => donor.collected.has(key) },
      withdrawn: { has: async (key) => donor.withdrawn.has(key) },
    });
    if (!result.ok) return { ...result, check: "Custody.doorCheck" };
    // Last: a couriers' co-op this door trusts stands behind the phone that accepted.
    const accepted = chain.findLast((link) => link.event === "accepted");
    const vouch = await Vouch.verify(accepted.data?.vouch, { coops: this.coops, phone: accepted.key, atMs: this.nowOf(donor) });
    if (!vouch.ok) return { ok: false, code: vouch.code, reason: vouch.reason, check: "co-op vouch" };
    return { ...result, check: "Custody.doorCheck" };
  }

  newChallenge() {
    return Custody.toBase64Url(seededBytes(this.r, 16));
  }

  // --- Drivers ----------------------------------------------------------------------------

  blocks(a, b) {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  travelMs(a, b) {
    return Math.round(this.blocks(a, b) * BLOCK_MS + PARK_MS);
  }

  /**
   * Start a drive: the page draws the car along the grid from leg.from to leg.to.
   */
  drive(d, to, ms) {
    d.leg = { from: { ...d.pos }, to: { ...to }, t0: this.clock.t, t1: this.clock.t + ms };
  }

  /**
   * Where a driver's car is at a time (along the street grid, avenue first).
   *
   * :param d: A driver.
   * :param t: The time.
   * :return: {x, y}.
   */
  static positionOf(d, t) {
    const leg = d.leg;
    if (!leg || t >= leg.t1) return leg ? leg.to : d.pos;
    const f = Math.max(0, (t - leg.t0) / (leg.t1 - leg.t0));
    const dx = leg.to.x - leg.from.x;
    const dy = leg.to.y - leg.from.y;
    const total = Math.abs(dx) + Math.abs(dy) || 1;
    const along = f * total;
    if (along <= Math.abs(dx)) return { x: leg.from.x + Math.sign(dx) * along, y: leg.from.y };
    return { x: leg.to.x, y: leg.from.y + Math.sign(dy) * (along - Math.abs(dx)) };
  }

  arrive(d) {
    if (d.leg) d.pos = { ...d.leg.to };
    d.leg = null;
  }

  /**
   * A driver on shift with no run reads the room's runs now and then, and takes one it can
   * reach before the ticket's lease ends.
   */
  poll(d) {
    if (!d.onShift) return;
    if (!d.task && !d.manual && !d.leg && !this.freshStamp(d)) {
      this.checkIn(d, () => this.poll(d));
      return;
    }
    if (!d.task && !d.manual) {
      const room = this.foodRoom;
      this.call(d, "GET", `/v1/rooms/${room.id}/chains`, null, async (reply) => {
        if (reply?.status === 200 && !d.task && !d.manual) await this.consider(d, reply.body.chains);
      });
    }
    const every = this.net.profile === "mars" ? 20 * MIN : this.net.profile === "rural" ? 8 * MIN : 5 * MIN;
    this.at(this.clock.t + every + this.r.int(0, 60) * 1000, d, () => this.poll(d));
  }

  /**
   * The runs a driver could take now, from a room listing, nearest first: offered, or
   * accepted by a phone whose acceptance lapsed. Each is checked here, on the driver's phone.
   */
  async takeable(d, list) {
    const out = [];
    for (const item of list) {
      if (!takeableState(item)) continue;
      const ticket = item.chain[0];
      const donor = this.byOrigin.get(ticket.issuer_origin);
      if (!donor) continue;
      const pickupBy = Math.min(Date.parse(ticket.issued_at) + LEASE_MINUTES * MIN, Date.parse(ticket.due_at));
      if (this.opensFor(d, item.chain, donor) > this.nowOf(d)) continue;
      const eta = this.nowOf(d) + this.travelMs(C.pos(this, d), donor.pos);
      out.push({ item, donor, eta, pickupBy });
    }
    return out.sort((a, b) => a.eta - b.eta);
  }

  async consider(d, list) {
    const options = (await this.takeable(d, list)).filter((o) => o.eta < o.pickupBy - 2 * MIN);
    if (!options.length) return;
    const choice = options[0];
    // Batching: the donor's other open lots for the same door, ready no later, come as one offer.
    const to = offeredTo(choice.item.chain);
    const ready = readyAt(choice.item.chain) ?? 0;
    const siblings = [];
    for (const o of options.slice(1)) {
      if (siblings.length < MAX_RIDERS && o.donor === choice.donor && (readyAt(o.item.chain) ?? 0) <= ready && offeredTo(o.item.chain) === to) siblings.push(o.item.chain);
    }
    d.task = { run: choice.item.id, phase: "reading" };
    // Someone reads the offer before taking it: a few seconds to a minute and a half.
    this.at(this.clock.t + this.r.int(10, 90) * 1000, d, () => this.accept(d, choice.item.chain, choice.donor, siblings));
  }

  /**
   * Sign "accepted" on a run and send it: the relay keeps the first phone's.
   */
  async accept(d, chain, donor, siblings = []) {
    const id = await Custody.hash(chain[0]);
    const run = this.runs.get(id);
    const slip = await Slips.verify(chain[0], donor.meta, { nowMs: this.nowOf(d), expectedOrigin: donor.origin });
    const v = await Custody.verify(chain);
    if (slip.state !== "verified" || !v.ok) {
      this.log({ kind: "run", id, event: "driver reads offer", party: d.id, verdict: slip.state !== "verified" ? slip.state : v.code, check: slip.state !== "verified" ? "Slips.verify" : "Custody.verify", note: "The driver's phone won't take a run whose record doesn't check." });
      d.task = null;
      return;
    }
    // Read again as it signs: the phone's stamp may have gone stale while someone read the offer.
    if (this.opensFor(d, chain, donor) > this.nowOf(d)) {
      d.task = null;
      return;
    }
    // A lapsed acceptance is replaced; a run given back is taken after its "released".
    const base = chain.at(-1).event === "accepted" ? chain.slice(0, -1) : chain;
    // The phone promises a time at the donor's door, and shows where it is (its latest stamp).
    // A booked lot: the time is never before the lot is ready.
    const ready = readyAt(chain);
    const by = new Date(Math.ceil((Math.max(this.nowOf(d) + this.travelMs(C.pos(this, d), donor.pos), ready ?? 0) + 2 * MIN) / MIN) * MIN).toISOString();
    const seen = this.freshStamp(d);
    const next = await Custody.append(base, "accepted", { to: v.offered_to, by, box: d.card, ...(d.vouch ? { vouch: d.vouch } : {}), ...(seen ? { seen } : {}) }, d.key);
    d.task = { run: id, phase: "accepting" };
    d.chain = next;
    await this.signed("run", id, next, d);
    this.push(d, "chains", id, next, async (reply, sent) => {
      if (d.task?.run !== id) return;
      if (reply.status === 200 || reply.status === 201) {
        if (d.task.phase !== "accepting") return;
        if (run) {
          run.driver = d.id;
          run.state = "accepted";
        }
        // The lots offered with it: each its own acceptance, the relay keeping the first phone's.
        d.task.ahead = [];
        for (const other of siblings) if (this.opensFor(d, other, donor) <= this.nowOf(d)) this.acceptAlong(d, id, other, by);
        const ms = this.travelMs(d.pos, donor.pos);
        // Booked ahead: the driver sets off so it reaches the door as the lot is ready.
        const leave = ready === null ? this.clock.t : Math.max(this.clock.t, ready - ms);
        if (leave > this.clock.t) {
          d.task.phase = "booked";
          this.counts.booked_taken += 1;
          this.log({ kind: "run", id, event: "booked", party: d.id, verdict: "ok", check: "driver", note: `Taken ahead; ${d.label} sets off at ${clockText(leave)} for ${clockText(ready)}.` });
        }
        this.at(leave, d, () => {
          if (d.task?.run !== id) return;
          d.task.phase = "to donor";
          this.drive(d, donor.pos, ms);
          this.at(this.clock.t + ms, d, () => this.atDonor(d, id, donor));
        });
      } else if (reply.status === 409) {
        if (extendsChain(reply.body.chain, sent)) return;
        this.counts.races_lost += 1;
        this.log({ kind: "run", id, event: "lost the race", party: d.id, verdict: "conflict", check: "relay", note: "Another phone's acceptance reached the relay first; the relay sent back the record that holds." });
        d.task = null;
        d.chain = null;
      } else {
        d.task = null;
        d.chain = null;
      }
    });
  }

  /**
   * At the donor's door: the door asks the room who holds the run, shows a one-time code, the
   * driver's phone signs it, and the door checks.
   */
  async atDonor(d, id, donor) {
    this.arrive(d);
    if (d.task?.run !== id) return;
    d.task.phase = "at donor";
    this.call(donor, "GET", `/v1/rooms/${this.runs.get(id)?.room}/chains/${id}`, null, async (reply) => {
      await this.doorStep(d, id, donor, reply?.status === 200 ? reply.body.chain : null, !reply);
    });
  }

  async doorStep(d, id, donor, held, unreachable) {
    const run = this.runs.get(id);
    this.as(d);
    const base = d.chain.at(-1).event === "picked_up" ? d.chain.slice(0, -1) : d.chain;
    // Before the window opens the door turns the driver away for now: wait, then try again.
    const issued = Date.parse(base[0].issued_at);
    if (this.nowOf(donor) < issued) {
      this.log({ kind: "door", id, event: "door", party: donor.id, verdict: "not_yet", check: "door window", note: `The ticket's window opens at ${clockText(issued)}; ${d.label} waits.` });
      this.at(issued + 1000, d, () => this.doorStep(d, id, donor, held, unreachable));
      return;
    }
    // A booked lot isn't packed before its time: the driver waits at the door.
    const ready = readyAt(base);
    if (ready !== null && this.nowOf(donor) < ready) {
      this.log({ kind: "door", id, event: "door", party: donor.id, verdict: "not_ready", check: "door window", note: `Booked for ${clockText(ready)}; ${d.label} waits.` });
      this.counts.booked_waits += 1;
      this.at(ready + 1000, d, () => this.doorStep(d, id, donor, held, unreachable));
      return;
    }
    const challenge = this.newChallenge();
    const signed = await Custody.append(base, "picked_up", { challenge }, d.key);
    d.chain = signed;
    await this.signed("run", id, signed, d);
    // The driver's phone sends its pickup to the room (the door may read it from there).
    this.push(d, "chains", id, signed, (reply) => this.driverAnswer(d, id, reply));
    const result = await this.doorVerdict(donor, signed, challenge, held);
    this.log({ kind: "door", id, event: "door", party: donor.id, verdict: result.ok ? "ok" : result.code, check: result.check, note: result.ok ? `Handed over.${unreachable ? " The room didn't answer, so the door checked the record alone." : ""} Bag ${run?.bag ?? "?"}.` : result.reason });
    if (run?.double) this.doubleStep(run, result.ok ? `Door handed over ${run.title.toLowerCase()} on ticket ${run.double.which}.` : `Door refused ticket ${run.double.which}: ${result.code}.`, result.ok ? "ok" : result.code);
    if (!result.ok) {
      // The pickup link is signed but nothing left the door: the record lapses at the lot's end time.
      if (run && !run.end) {
        run.doorCode = result.code;
        if (result.check === "district turn") this.counts.turn_refused += 1;
        if (result.check === "co-op vouch") this.counts.not_vouched += 1;
        run.end = "door_refused";
        run.state = "door_refused";
        this.counts.door_refused += 1;
      }
      // The lots accepted with it go back to the room for another phone.
      await this.giveBack(d, d.task?.ahead ?? [], "main_lot_refused");
      d.task = null;
      return;
    }
    await this.handedOver(donor, d, id, signed, result.lot_key);
    d.runStamp = await this.stampFor(d, donor);
    await this.handDropOff(donor, d, id, signed);
    // Before leaving the door: the donor's other lots for the same receiver ride along.
    await this.stack(d, donor, id, async () => {
      if (d.task?.run !== id) return;
      d.task.phase = "to receiver";
      await this.toReceiver(d, id);
    });
  }

  /**
   * What follows a lot leaving a door: checked again apart from the door (its district's turn,
   * the co-op's vouch, its times), counted once per lot, and the door time kept or not.
   */
  async handedOver(donor, d, id, signed, lotKey) {
    const run = this.runs.get(id);
    const turn = await Witness.turnCheck(signed, { places: this.places, donorDistrict: donor.district });
    if (!turn.ok) this.turnViolations.push({ id, code: turn.code });
    const taker = signed.findLast((link) => link.event === "accepted");
    const vouched = await Vouch.verify(taker.data?.vouch, { coops: this.coops, phone: taker.key, atMs: this.clock.t });
    if (!vouched.ok) this.vouchViolations.push({ id, code: vouched.code });
    donor.collected.add(lotKey);
    const list = this.handovers.get(lotKey) ?? [];
    list.push({ run: id, t: this.clock.t, door: donor.id });
    this.handovers.set(lotKey, list);
    if (run && !(this.clock.t < run.pickupBy && this.clock.t < run.due)) {
      this.safeViolations.push({ id, what: "handover after the lease or the lot's end time" });
    }
    if (readyAt(signed) !== null && this.nowOf(donor) < readyAt(signed)) this.safeViolations.push({ id, what: "handover before a booked lot was ready" });
    if (run) {
      run.state = "picked_up";
      run.driver = d.id;
    }
    const promised = Date.parse(taker.data?.by ?? "");
    if (Number.isFinite(promised)) {
      const kept = Date.parse(signed.at(-1).at) <= promised;
      this.counts[kept ? "promises_kept" : "promises_broken"] += 1;
      d.promises = d.promises ?? { kept: 0, broken: 0 };
      d.promises[kept ? "kept" : "broken"] += 1;
      if (run) run.promise = { by: promised, kept };
    }
  }

  /**
   * Batching, at the donor's door: the phone reads the room for this donor's other open lots
   * going to the same receiver, and takes them one at a time, each with its own signed
   * acceptance (the relay keeps the first phone's, as always) and its own pickup the door
   * checks. Then go() drives them all on one trip. Only while the relay answers: a phone that
   * can't hear back doesn't sign for lots it may not hold.
   */
  async stack(d, donor, mainId, go) {
    const picks = [...(d.task?.ahead ?? [])];
    const read = !(this.trouble.relayDown || this.net.profile !== "normal" || d.manual);
    const dest = offeredTo(d.chain);
    const withList = async (list) => {
      for (const item of list) {
        if (!["offered", "released"].includes(item.state) || item.chain[0].issuer_origin !== donor.origin) continue;
        const id = await Custody.hash(item.chain[0]);
        const run = this.runs.get(id);
        if (id === mainId || !run || run.end || donor.withdrawn.has(run.lotKey)) continue;
        const v = await Custody.verify(item.chain);
        const ready = readyAt(item.chain);
        if (!v.ok || offeredTo(item.chain) !== dest || this.opensFor(d, item.chain, donor) > this.nowOf(d)) continue;
        if (!(this.nowOf(donor) < run.pickupBy - MIN) || (ready !== null && this.nowOf(donor) < ready)) continue;
        picks.push(item.chain);
      }
      const next = async () => {
        const chain = picks.shift();
        if (!chain || d.riders.length >= MAX_RIDERS || d.task?.run !== mainId) {
          // Lots this phone accepted but won't carry on this trip go back to the room.
          await this.giveBack(d, chain ? [chain, ...picks] : [], "trip_full");
          if (d.riders.length) {
            this.counts.trips_batched += 1;
            this.log({ kind: "run", id: mainId, event: "one trip", party: d.id, verdict: "ok", check: "driver", note: `${d.label} carries ${d.riders.length + 1} lots from ${donor.org} to one door on this trip.` });
          }
          return go();
        }
        await this.takeRider(d, donor, chain, mainId, next);
      };
      await next();
    };
    if (!read) return withList([]);
    this.call(d, "GET", `/v1/rooms/${this.foodRoom.id}/chains`, null, (reply) => withList(reply?.status === 200 ? reply.body.chains : []));
  }

  /**
   * Accept a lot offered with the main run, for the same trip; kept in d.task.ahead once the
   * relay holds this phone's acceptance.
   */
  async acceptAlong(d, mainId, chain, by) {
    const id = await Custody.hash(chain[0]);
    this.as(d);
    const accepted = await this.acceptLink(d, chain, by);
    await this.signed("run", id, accepted, d);
    let answered = false;
    this.push(d, "chains", id, accepted, (reply, sent) => {
      if (answered) return;
      answered = true;
      if ((reply.status === 200 || reply.status === 201) && d.task?.run === mainId) {
        d.task.ahead.push(accepted);
        const run = this.runs.get(id);
        if (run) {
          run.driver = d.id;
          run.state = "accepted";
        }
      } else if (reply.status === 409 && !extendsChain(reply.body.chain, sent)) this.counts.races_lost += 1;
    });
  }

  async acceptLink(d, chain, by) {
    const v = await Custody.verify(chain);
    const seen = this.freshStamp(d);
    return Custody.append(chain, "accepted", { to: v.offered_to, by, box: d.card, ...(d.vouch ? { vouch: d.vouch } : {}), ...(seen ? { seen } : {}) }, d.key);
  }

  /**
   * Give back runs this phone accepted and won't carry: each gets a signed "released", and the
   * room offers it again to any phone (custody.js).
   */
  async giveBack(d, chains, reason) {
    for (const chain of chains) {
      const last = chain.at(-1);
      if (last.event !== "accepted" || last.key !== d.key.public_x) continue;
      this.as(d);
      const id = await Custody.hash(chain[0]);
      const back = await Custody.append(chain, "released", { reason }, d.key);
      await this.signed("run", id, back, d);
      this.push(d, "chains", id, back);
      const run = this.runs.get(id);
      if (run && !run.end && run.driver === d.id) {
        run.driver = null;
        run.state = "released";
      }
      this.counts.released += 1;
      this.log({ kind: "run", id, event: "given back", party: d.id, verdict: "ok", check: "Custody.verify", note: `${d.label}'s phone gave the run back before the pickup (${reason}); any phone may take it now.` });
    }
  }

  /**
   * One more lot at the same door: accept it (unless the phone did when it took the main run),
   * and once the relay holds this phone's acceptance, sign the pickup and let the door check
   * it like any other.
   */
  async takeRider(d, donor, chain, mainId, next) {
    const id = await Custody.hash(chain[0]);
    const run = this.runs.get(id);
    this.as(d);
    if (chain.at(-1).event === "accepted") return this.pickRider(d, donor, id, run, chain, next);
    const accepted = await this.acceptLink(d, chain, new Date(Math.ceil((this.nowOf(d) + 2 * MIN) / MIN) * MIN).toISOString());
    await this.signed("run", id, accepted, d);
    let answered = false;
    this.push(d, "chains", id, accepted, async (reply, sent) => {
      if (answered) return;
      answered = true;
      if (!(reply.status === 200 || reply.status === 201) || d.task?.run !== mainId) {
        if (reply.status === 409 && !extendsChain(reply.body.chain, sent)) this.counts.races_lost += 1;
        return next();
      }
      await this.pickRider(d, donor, id, run, accepted, next);
    });
  }

  async pickRider(d, donor, id, run, accepted, next) {
    this.as(d);
    const challenge = this.newChallenge();
    const picked = await Custody.append(accepted, "picked_up", { challenge }, d.key);
    await this.signed("run", id, picked, d);
    this.push(d, "chains", id, picked, (answer) => this.driverAnswer(d, id, answer));
    const result = await this.doorVerdict(donor, picked, challenge);
    this.log({ kind: "door", id, event: "door", party: donor.id, verdict: result.ok ? "ok" : result.code, check: result.check, note: result.ok ? `Handed over on the same trip as another lot for the same door. Bag ${run?.bag ?? "?"}.` : result.reason });
    if (!result.ok) {
      if (run && !run.end) {
        run.doorCode = result.code;
        run.end = "door_refused";
        run.state = "door_refused";
        this.counts.door_refused += 1;
      }
      return next();
    }
    await this.handedOver(donor, d, id, picked, result.lot_key);
    await this.handDropOff(donor, d, id, picked);
    if (run) run.batched = d.task?.run ?? null;
    d.riders.push({ id, chain: picked });
    this.counts.riders += 1;
    await next();
  }

  driverAnswer(d, id, reply) {
    if (reply.status === 409 && d.task?.run === id) {
      // The room holds a longer record (the receiver's) or another phone's: keep the room's.
      if (!extendsChain(reply.body.chain, d.chain)) {
        this.log({ kind: "run", id, event: "record moved on", party: d.id, verdict: "conflict", check: "relay", note: "The room holds another phone's record of this run." });
      }
    }
  }

  /**
   * Drive the lot to its receiver: checkpoints with readings on the way, and now and then a
   * reroute, a short count or a loss, each a link the driver's phone signs.
   */
  async toReceiver(d, id, options = {}) {
    const run = this.runs.get(id);
    let dest = this.byOrigin.get((await Custody.verify(d.chain)).destination);
    // A trip with several lots for one door goes to that door: no reroute. Nor does a lot
    // already handed on: the phone that took it over goes where the record says.
    if (this.r.chance(0.04) && !d.riders.length && !options.handedOn) {
      const item = this.donors.find((x) => x.id === run.donor).items.find((i) => i.id === run.item);
      const other = this.chooseReceiver(dest, item, 0, dest);
      if (other) {
        const chain = await Custody.append(d.chain, "rerouted", { to: other.origin, to_key: other.key.public_x, reason: this.r.pick(REASONS.rerouted.slice(0, 3)) }, d.key);
        d.chain = chain;
        await this.signed("run", id, chain, d);
        this.push(d, "chains", id, chain, (reply) => this.driverAnswer(d, id, reply));
        dest = other;
        run.receiver = other.id;
        // The donor sealed the first receiver's door; the new one is a public address here.
        d.drop = null;
        run.sealed = { ...run.sealed, rerouted: true };
      }
    }
    // The phone drives to the corner its sealed note names (the receiver's, when rerouted).
    const to = d.drop?.pos ?? dest.pos;
    const ms = this.travelMs(d.pos, to);
    this.drive(d, to, ms);
    const hot = run.tags.includes("hot");
    const cold = run.tags.includes("cold");
    // A car's heater or cool box fails now and then: the readings say so.
    const fault = this.r.chance(0.06);
    const startTemp = hot ? this.r.float(64, 72) : this.r.float(1.5, 4);
    const rate = hot ? -(fault ? 0.7 : 0.15) : fault ? 0.3 : 0.02;
    const t0 = this.clock.t;
    const trouble = this.r.next();
    // Now and then the car breaks down on the way: the lot is handed on to another driver.
    const mishap = trouble < 0.015 ? "lost" : trouble < 0.06 ? "short" : trouble < 0.08 && !options.handedOn ? "breakdown" : null;
    const mishapAt = t0 + Math.round(ms * this.r.float(0.3, 0.8));
    const steps = [];
    // On the way: the phone signs its ETA as it leaves the donor's door, and again at each
    // street post it passes, with the post's stamp. The ETA comes from the signed times of past
    // runs between those places when there are some, else from the distance.
    if (!options.handedOn) steps.push({ t: t0 + 30 * 1000, what: "eta", place: this.parties.get(run.donor) });
    for (const post of this.postsOnRoute(d.leg)) steps.push({ t: post.t, what: "eta", place: post.post });
    if (hot || cold) for (let t = t0 + this.r.int(6, 10) * MIN; t < t0 + ms - MIN; t += this.r.int(7, 11) * MIN) steps.push({ t, what: "checkpoint" });
    if (mishap) steps.push({ t: mishapAt, what: mishap });
    steps.sort((a, b) => a.t - b.t);
    for (const step of steps) {
      this.at(step.t, d, async () => {
        if (d.task?.run !== id || d.task.phase !== "to receiver" || run.end) return;
        if (step.what === "breakdown") return this.handOn(d, id);
        let chain;
        if (step.what === "eta") {
          const stamp = step.place.role === "post" ? await this.stampFor(d, step.place) : d.runStamp;
          if (step.place.role === "post" && d.runStamp) this.learnLeg(d.runStamp, stamp);
          if (step.place.role === "post") d.runStamp = stamp;
          const eta = this.etaFrom(step.place, dest, this.clock.t);
          run.eta = { at: eta.at, from: eta.from, place: step.place.id };
          chain = await Custody.append(d.chain, "checkpoint", { eta: new Date(eta.at).toISOString(), eta_from: eta.from, ...(stamp ? { stamp } : {}) }, d.key);
        } else if (step.what === "checkpoint") {
          const temp = Math.round((startTemp + rate * ((step.t - t0) / MIN)) * 10) / 10;
          run.temp = temp;
          chain = await Custody.append(d.chain, "checkpoint", { temp_c: temp, source: this.r.chance(0.5) ? "sensor" : "manual" }, d.key);
        } else if (step.what === "short") {
          const sent = (await Custody.verify(d.chain)).portions_left ?? run.portions;
          if (sent < 3) return;
          chain = await Custody.append(d.chain, "short", { portions_left: sent - this.r.int(1, Math.min(6, sent - 1)), reason: this.r.pick(REASONS.short) }, d.key);
          this.counts.short += 1;
        } else {
          chain = await Custody.append(d.chain, "lost", { reason: this.r.pick(REASONS.lost) }, d.key);
        }
        d.chain = chain;
        await this.signed("run", id, chain, d);
        this.push(d, "chains", id, chain, (reply) => this.driverAnswer(d, id, reply));
        if (step.what === "lost") {
          // The whole bag is gone: each lot riding along gets its own signed loss.
          for (const rider of d.riders.splice(0)) {
            const lost = await Custody.append(rider.chain, "lost", { reason: chain.at(-1).data.reason }, d.key);
            await this.signed("run", rider.id, lost, d);
            this.push(d, "chains", rider.id, lost, (reply) => this.driverAnswer(d, rider.id, reply));
            this.end(this.runs.get(rider.id), "lost");
          }
          this.end(run, "lost");
          d.task = null;
          this.arrive(d);
          d.pos = C.round(C.pos(this, d));
        }
      });
    }
    this.at(t0 + ms, d, async () => {
      if (d.task?.run !== id || d.task.phase !== "to receiver" || run.end) return;
      this.arrive(d);
      d.task.phase = "at receiver";
      // The receiver's door stamps the phone: how long the drive really took, for the record.
      const stamp = await this.stampFor(d, dest);
      if (d.runStamp) this.learnLeg(d.runStamp, stamp);
      d.runStamp = null;
      // At the door, the phone forgets the drop-off.
      d.drop = null;
      if (run.eta) {
        const err = this.clock.t - run.eta.at;
        this.counts.eta_n += 1;
        this.counts.eta_err_ms += Math.abs(err);
        if (err > 3 * MIN) this.counts.eta_late += 1;
        run.eta.arrived = this.clock.t;
      }
      for (const rider of [...d.riders]) await this.atReceiver(dest, d, rider.id);
      await this.atReceiver(dest, d, id);
    });
  }

  /**
   * The car broke down on the way: the nearest free driver comes to it. The phone holding the
   * lot signs "handed_on" naming the other phone's key, for each lot in the car; that phone
   * signs "took_over" when it has them (custody.js), and the first phone seals the drop-off
   * again to it. No other phone can take the lots over, and the first can't sign for them after.
   */
  async handOn(d, id) {
    const run = this.runs.get(id);
    const here = C.round(C.pos(this, d));
    const helper = this.drivers.filter((x) => x !== d && x.onShift && !x.task && !x.manual && x.card).sort((a, b) => this.blocks(here, a.pos) - this.blocks(here, b.pos))[0];
    // Nobody free: the driver gets the car going again and drives on.
    if (!helper) return;
    d.pos = here;
    d.leg = null;
    d.task.phase = "broken down";
    const reason = this.r.pick(REASONS.handed_on);
    this.as(d);
    const lots = [{ id, held: d }, ...d.riders.map((rider) => ({ id: rider.id, held: rider }))];
    // The share of the lot's credit this phone keeps, which the helper's took_over agrees to:
    // half, three tenths, or none named (then the phones that held it split it equally).
    const share = [500, 300, undefined][mix(this.seed, "share", id) % 3];
    for (const lot of lots) {
      lot.held.chain = await Custody.append(lot.held.chain, "handed_on", { to_key: helper.key.public_x, reason, ...(share === undefined ? {} : { share }) }, d.key);
      await this.signed("run", lot.id, lot.held.chain, d);
      this.push(d, "chains", lot.id, lot.held.chain, (reply) => this.driverAnswer(d, lot.id, reply));
    }
    helper.task = { run: id, phase: "to handoff" };
    const ms = this.blocks(helper.pos, here) ? this.travelMs(helper.pos, here) : PARK_MS;
    this.drive(helper, here, ms);
    this.log({ kind: "run", id, event: "handed on", party: d.id, verdict: "ok", check: "Custody.verify", note: `${d.label}'s car stopped (${reason}). Its phone signed the ${lots.length > 1 ? `${lots.length} lots` : "lot"} on to ${helper.label}'s phone, which is on its way.` });
    this.at(this.clock.t + ms, helper, async () => {
      this.arrive(helper);
      if (run.end || d.task?.run !== id) {
        helper.task = null;
        if (d.task?.phase === "broken down") d.task = null;
        return;
      }
      this.as(helper);
      for (const lot of lots) {
        lot.held.chain = await Custody.append(lot.held.chain, "took_over", {}, helper.key);
        await this.signed("run", lot.id, lot.held.chain, helper);
        this.push(helper, "chains", lot.id, lot.held.chain, (reply) => this.driverAnswer(helper, lot.id, reply));
        const r = this.runs.get(lot.id);
        if (r) r.driver = helper.id;
      }
      // The drop-off travels sealed from the first phone to the new one, never in the open.
      helper.drop = null;
      if (d.drop) {
        this.as(d);
        const note = await DoorNote.give(d, id, helper.card, d.drop);
        const opened = await DoorNote.open(note, { run: id, fromKey: d.key.public_x, member: helper.member });
        if (opened.ok) helper.drop = opened.drop;
        else this.honestFailures.push({ kind: "door_note", id, event: "handed_on", code: opened.code, party: helper.id, reason: opened.reason });
      }
      helper.chain = d.chain;
      helper.riders = d.riders;
      helper.runStamp = null;
      helper.task = { run: id, phase: "to receiver" };
      // The first car is off the road for half an hour, then back on shift.
      this.at(this.clock.t + 30 * MIN, d, () => {
        if (d.task?.phase === "broken down") d.task = null;
      });
      d.chain = null;
      d.riders = [];
      d.drop = null;
      this.counts.handoffs += 1;
      this.log({ kind: "run", id, event: "took over", party: helper.id, verdict: "ok", check: "Custody.verify", note: `${helper.label}'s phone took over from ${d.label}'s; from here only it signs for the ${lots.length > 1 ? "lots" : "lot"}.` });
      await this.toReceiver(helper, id, { handedOn: true });
    });
  }

  // --- Places that sign (witness.js) ------------------------------------------------------

  /**
   * A place stamps a driver's phone, which checks the stamp as anyone would and keeps it.
   */
  async stampFor(d, place) {
    const stamp = await Witness.stamp(place, d.key.public_x, this.newChallenge(), this.clock.t);
    const v = await Witness.verify(stamp, { places: this.places, phone: d.key.public_x, atMs: this.clock.t });
    if (!v.ok) this.honestFailures.push({ kind: "stamp", id: place.id, event: "stamp", code: v.code, party: d.id, reason: v.reason });
    this.counts.stamps += 1;
    d.stamp = stamp;
    return stamp;
  }

  /**
   * The phone's latest stamp while it still says where the phone is, by the phone's clock.
   */
  freshStamp(d) {
    const s = d.stamp;
    return s && this.nowOf(d) - Date.parse(s.at) < (STAMP_MAX_AGE_MIN - 5) * MIN ? s : null;
  }

  /**
   * A new shift: a new device key for the phone (the street can't link it to yesterday's), and
   * the co-op's vouch for it, with the courier's record counted from the relay's signed chains.
   */
  async newShift(d, untilMs) {
    d.shift += 1;
    d.key = await seededKey(mix(this.seed, "driver-shift", d.id, d.shift));
    d.keys.add(d.key.public_x);
    this.byKey.set(d.key.public_x, d);
    d.card = await Exchange.member(d.member, d.key);
    d.stamp = null;
    const chains = [];
    for (const room of this.rooms.filter((x) => x.kind === "food")) chains.push(...(await this.store.list(`${room.id}/chain/`)));
    const record = await Vouch.record(chains, d.keys, (chain) => this.verifiedRun(chain), { donors: this.coopDonors });
    d.vouch = await Vouch.sign(this.coop, d.key.public_x, record, this.clock.t, untilMs);
    // The courier's credit, its own statement apart from the vouch (credit.js).
    const credit = await Credit.record(chains, d.keys, (chain) => this.verifiedRun(chain), { donors: this.coopDonors });
    d.credit = await Credit.sign(this.coop, d.key.public_x, credit, this.clock.t);
    this.counts.shift_keys += 1;
    this.log({ kind: "note", event: "new shift key", party: d.id, verdict: "ok", check: "Vouch.sign", note: `${d.label}'s phone has a new key for this shift; the co-op vouched for it (${record.runs} runs, ${record.kept} door times kept, ${record.broken} broken).` });
    this.log({ kind: "note", event: "credit", party: d.id, verdict: "ok", check: "Credit.sign", note: `The co-op counted ${credit.credits_milli / 1000} credits from ${credit.lots} lots ${d.label} carried, in its own unit (not money), in a statement apart from the vouch.` });
  }

  /**
   * A received lot's credit: the parts add up to it exactly, none is negative, and it is never
   * more than the lot's value, however many phones held it.
   */
  checkCredit(id, chain, v) {
    // Counted as the co-op counts it: only a lot a known donor offered and its named receiver ended.
    const split = Credit.witnessed(chain, v, this.coopDonors) ? Credit.split(chain, v) : null;
    if (!split) return;
    const value = chain.find((link) => link.event === "offered").data.value.credits * 1000;
    const sum = split.to.reduce((n, part) => n + part.milli, 0);
    if (split.to.some((part) => part.milli < 0) || sum !== split.credits_milli || split.credits_milli > value) this.creditViolations.push({ id, split });
    this.counts.credit_lots += 1;
    this.counts.credits_milli += split.credits_milli;
  }

  /**
   * Custody.verify on a chain the relay holds, once per chain length.
   */
  async verifiedRun(chain) {
    const k = `${await Custody.hash(chain[0])}:${chain.length}`;
    if (!this.verifiedRuns.has(k)) {
      const saved = Custody.now;
      Custody.now = () => this.clock.t;
      this.verifiedRuns.set(k, await Custody.verify(chain));
      Custody.now = saved;
    }
    return this.verifiedRuns.get(k);
  }

  /**
   * A driver on shift with no fresh stamp drives to the nearest place that stamps: a partner
   * shop or a donor's door, where drivers wait for runs anyway.
   */
  checkIn(d, then) {
    const here = C.round(C.pos(this, d));
    const post = [...this.posts, ...this.donors].reduce((a, b) => (this.blocks(here, b.pos) < this.blocks(here, a.pos) ? b : a));
    const ms = this.blocks(here, post.pos) ? this.travelMs(here, post.pos) : PARK_MS;
    d.pos = here;
    this.drive(d, post.pos, ms);
    this.at(this.clock.t + ms, d, async () => {
      // A run taken on the way (by a visitor) moved the car on: no stamp this time.
      if (d.leg?.to.x === post.pos.x && d.leg?.to.y === post.pos.y && !d.task) {
        this.arrive(d);
        await this.stampFor(d, post);
        this.log({ kind: "note", event: "stamped", party: d.id, verdict: "ok", check: "Witness.verify", note: `${post.org ?? post.label} stamped ${d.label}'s phone in ${DISTRICTS[post.district]}: offers there reach it first.` });
      }
      then();
    });
  }

  /**
   * At the pickup, the donor's door seals the drop-off to the card in the phone's acceptance,
   * and the phone opens it (door-note.js). A run accepted with no card gets no note: the
   * receiver's address is the public one.
   */
  async handDropOff(donor, d, id, chain) {
    const run = this.runs.get(id);
    const rcv = run ? this.parties.get(run.receiver) : null;
    const box = chain.findLast((link) => link.event === "accepted")?.data?.box;
    if (!rcv || !box) {
      this.counts.notes_public += 1;
      return;
    }
    // The door opens the receiver's sealed order, and seals the drop-off again to the phone.
    const order = await DoorNote.open(rcv.orders.get(donor.id), { run: `order:${rcv.origin}`, fromKey: rcv.key.public_x, member: donor.member });
    if (!order.ok) {
      this.honestFailures.push({ kind: "door_note", id, event: "order", code: order.code, party: donor.id, reason: order.reason });
      return;
    }
    const note = await DoorNote.give(donor, id, box, order.drop);
    const opened = await DoorNote.open(note, { run: id, fromKey: donor.key.public_x, member: d.member });
    this.lastNote = { note, driver: d.id, donor: donor.id };
    if (!opened.ok) {
      this.honestFailures.push({ kind: "door_note", id, event: "door_note", code: opened.code, party: d.id, reason: opened.reason });
      return;
    }
    d.drop = opened.drop;
    run.sealed = { to: d.id };
    this.counts.notes_sealed += 1;
    this.log({ kind: "run", id, event: "drop-off sealed", party: donor.id, verdict: "ok", check: "DoorNote.open", note: `${rcv.org} sealed its door to this donor; the donor's door sealed it again to ${d.label}'s phone only. The room never sees it.` });
  }

  /**
   * When a run's offer opens to this driver: by its district's wave (witness.js).
   */
  opensFor(d, chain, donor) {
    const offered = chain.find((link) => link.event === "offered");
    if (!offered || !Array.isArray(offered.data?.waves)) return 0;
    return Witness.opensAt(offered.data.waves, Date.parse(offered.at), donor.district, this.freshStamp(d)?.district ?? null);
  }

  /**
   * The street posts a drive passes (avenue first, then street), with when it passes each.
   */
  postsOnRoute(leg) {
    if (!leg) return [];
    const { from, to } = leg;
    const between = (v, a, b) => v > Math.min(a, b) && v < Math.max(a, b);
    const out = [];
    for (const post of this.posts) {
      const { x, y } = post.pos;
      let along = null;
      if (y === from.y && between(x, from.x, to.x)) along = Math.abs(x - from.x);
      else if (x === to.x && (between(y, from.y, to.y) || (y === from.y && x !== from.x))) along = Math.abs(to.x - from.x) + Math.abs(y - from.y);
      if (along !== null && !(x === to.x && y === to.y)) out.push({ post, t: leg.t0 + Math.round(along * BLOCK_MS) });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /**
   * Remember a drive between two places, from the two places' own signed times.
   */
  learnLeg(a, b) {
    const ms = Date.parse(b.at) - Date.parse(a.at);
    if (!(ms > 0) || a.place === b.place) return;
    const key = `${a.place}>${b.place}`;
    const list = this.legs.get(key) ?? [];
    list.push(ms);
    if (list.length > 20) list.shift();
    this.legs.set(key, list);
  }

  /**
   * When a drive from a place to a receiver should end: from the signed record of that drive
   * when it has two or more, else from the distance.
   */
  etaFrom(place, dest, now) {
    const seen = this.legs.get(`${place.id}>${dest.id}`) ?? [];
    if (seen.length >= 2) {
      const sorted = [...seen].sort((a, b) => a - b);
      return { at: now + sorted[Math.floor(sorted.length / 2)], from: "record" };
    }
    return { at: now + this.travelMs(place.pos, dest.pos), from: "distance" };
  }

  // --- Receivers --------------------------------------------------------------------------

  /**
   * The receiver's door policy, as the shelter site's own arrival check
   * does it: the chain, that it hasn't ended, that it comes here and to this device,
   * that it was picked up, the ticket (past its end time it may only be refused), then the demo's
   * temperature rule. The city's receivers also pass the donor's published device key, so an
   * offer signed by any other key is refused here too.
   */
  async checkArrival(rcv, chain) {
    this.as(rcv);
    const donor = this.byOrigin.get(chain[0]?.issuer_origin);
    const custody = await Custody.verify(chain, donor ? { donorKey: donor.key.public_x } : {});
    if (!custody.ok) return { ok: false, code: custody.code, reason: custody.reason, check: "Custody.verify" };
    if (Custody.RULES.final.includes(custody.state)) return { ok: false, code: "run_ended", reason: `This run already ended: ${custody.state}.`, check: "receiver policy" };
    if (custody.destination !== rcv.origin) return { ok: false, code: "wrong_destination", reason: `This run is going to ${custody.destination}.`, check: "receiver policy" };
    if (custody.receiver_key && custody.receiver_key !== rcv.key.public_x) return { ok: false, code: "wrong_device", reason: "The offer names another device's receiver key.", check: "receiver policy" };
    if (custody.state === "accepted") return { ok: false, code: "not_picked_up", reason: "The record has no pickup at the donor's door yet.", check: "receiver policy" };
    const slip = donor ? await Slips.verify(chain[0], donor.meta, { nowMs: this.nowOf(rcv), expectedOrigin: donor.origin }) : { state: "unknown_issuer" };
    if (slip.state !== "verified" && slip.state !== "loan_ended") return { ok: false, code: slip.state, reason: slip.detail, check: "Slips.verify" };
    const temperature = custody.kind ? Custody.temperatureOk(custody.kind, custody.readings) : { ok: true };
    const refuse = slip.state === "loan_ended" ? "past_safe_until" : !temperature.ok ? (custody.kind.includes("cold") ? "too_warm" : "too_cold") : null;
    return { ok: true, can_receive: !refuse, refuse_because: refuse, sent: custody.portions_left ?? custody.portions, bag: custody.bag, readings: custody.readings, check: "receiver policy", reason: !temperature.ok ? temperature.reason : "" };
  }

  async atReceiver(rcv, d, id) {
    if (rcv.manual) {
      rcv.waiting.push({ run: id, driver: d.id, since: this.clock.t });
      this.log({ kind: "door", id, event: "at your door", party: rcv.id, verdict: "ok", check: "receiver", note: `${d.label} is waiting at ${rcv.label}'s door. You decide.` });
      // Nobody answers in 40 minutes: the receiver's page goes back to its own policy.
      this.at(this.clock.t + 40 * MIN, rcv, async () => {
        if (rcv.waiting.some((w) => w.run === id)) await this.receive(rcv, id, null);
      });
      return;
    }
    await this.receive(rcv, id, null);
  }

  /**
   * Sign how a run ended at the receiver's door. choice is the person's ({event, counted,
   * reason}); null lets the receiver's own policy decide.
   *
   * :return: A promise of {ok, code, reason}.
   */
  async receive(rcv, id, choice) {
    const run = this.runs.get(id);
    const d = this.parties.get(run?.driver);
    const rider = d?.riders?.find((x) => x.id === id) ?? null;
    if (!run || !d || (d.task?.run !== id && !rider)) return { ok: false, code: "not_here", reason: "No driver is at this door with that run." };
    const held = rider ?? d;
    // A lot riding along leaves the driver's hands at this door, however it ends.
    const letGo = () => {
      if (rider) d.riders = d.riders.filter((x) => x !== rider);
      else d.task = null;
    };
    const arrival = await this.checkArrival(rcv, held.chain);
    if (!choice) {
      this.log({ kind: "door", id, event: "arrival check", party: rcv.id, verdict: !arrival.ok ? arrival.code : arrival.can_receive ? "ok" : arrival.refuse_because, check: arrival.check, note: arrival.reason });
    }
    if (!arrival.ok) {
      rcv.waiting = rcv.waiting.filter((w) => w.run !== id);
      letGo();
      return arrival;
    }
    let event;
    let data;
    if (choice) {
      if (choice.event === "received" && !arrival.can_receive) {
        return { ok: false, code: arrival.refuse_because, reason: `This lot can only be refused (${arrival.refuse_because}). ${arrival.reason}`.trim() };
      }
      event = choice.event;
      if (event === "received") {
        const counted = Number(choice.counted ?? arrival.sent);
        if (!Number.isInteger(counted) || counted < 1 || (arrival.sent && counted > arrival.sent)) {
          return { ok: false, code: "bad_count", reason: `Count from 1 to the ${arrival.sent} sent. None good: refuse it instead.` };
        }
        data = { site: rcv.origin, portions: counted, ...(arrival.bag ? { bag: arrival.bag } : {}) };
      } else {
        if (!REASONS.refused.includes(choice.reason)) return { ok: false, code: "bad_reason", reason: `Say why: ${REASONS.refused.join(", ")}.` };
        data = { site: rcv.origin, reason: choice.reason };
      }
    } else if (!arrival.can_receive) {
      event = "refused";
      data = { site: rcv.origin, reason: arrival.refuse_because };
    } else {
      // The door counts what came: now and then fewer than the record says.
      const counted = arrival.sent && this.r.chance(0.07) ? Math.max(1, arrival.sent - this.r.int(1, 3)) : arrival.sent;
      event = "received";
      data = { site: rcv.origin, ...(counted ? { portions: counted } : {}), ...(arrival.bag ? { bag: arrival.bag } : {}) };
    }
    this.as(rcv);
    const donor = this.byOrigin.get(held.chain[0].issuer_origin);
    const chain = await Custody.append(held.chain, event, data, rcv.key);
    const v = await this.signed("run", id, chain, rcv, { donorKey: donor.key.public_x });
    rcv.waiting = rcv.waiting.filter((w) => w.run !== id);
    rcv.chains.set(id, chain);
    held.chain = chain;
    letGo();
    run.local = chain;
    if (!v.ok) return { ok: false, code: v.code, reason: v.reason };
    if (event === "received") {
      if (!(this.clock.t < run.due)) this.safeViolations.push({ id, what: "received past the lot's end time" });
      run.received = data.portions ?? null;
      this.counts.portions += data.portions ?? 0;
      this.checkCredit(id, chain, v);
    }
    this.end(run, event);
    this.push(rcv, "chains", id, chain);
    // Opened later that night: now and then something is wrong inside.
    if (event === "received" && !choice && this.r.chance(0.06)) {
      this.at(this.clock.t + this.r.int(60, 600) * MIN, rcv, () => this.problem(rcv, id, this.r.pick(REASONS.problem.slice(0, 4))));
    }
    return { ok: true, event, chain };
  }

  /**
   * Report a problem found after a lot was received: from the device that signed received.
   */
  async problem(rcv, id, reason) {
    const chain = rcv.chains.get(id);
    if (!chain || chain.at(-1).event !== "received" || !REASONS.problem.includes(reason)) return { ok: false, code: "bad_request", reason: "Only a run this receiver signed received takes a problem report." };
    const run = this.runs.get(id);
    const donor = this.byOrigin.get(chain[0].issuer_origin);
    const next = await Custody.append(chain, "problem", { site: rcv.origin, reason }, rcv.key);
    const v = await this.signed("run", id, next, rcv, { donorKey: donor.key.public_x });
    if (!v.ok) return { ok: false, code: v.code, reason: v.reason };
    rcv.chains.set(id, next);
    if (run) {
      run.local = next;
      run.problem = reason;
    }
    this.push(rcv, "chains", id, next);
    return { ok: true };
  }

  /**
   * A receiver reads the runs coming to it. What it sees is what its own checks say: a
   * second ticket for a lot already promised looks exactly as good as the first.
   */
  receiverPoll(rcv) {
    this.call(rcv, "GET", `/v1/rooms/${this.foodRoom.id}/chains?site=${encodeURIComponent(rcv.origin)}`, null, async (reply) => {
      if (reply?.status !== 200) return;
      for (const item of reply.body.chains) {
        const donor = this.byOrigin.get(item.chain[0].issuer_origin);
        const v = await Custody.verify(item.chain, donor ? { donorKey: donor.key.public_x } : {});
        rcv.view.set(item.id, { state: v.ok ? v.state : "bad", verdict: v.ok ? "ok" : v.code, at: this.clock.t });
        // The relay's word that the donor offered this lot twice, checked here from the two
        // signed offers (a relay can't make the proof up, only pass it on).
        const twice = item.double_offer?.other ? await Custody.doubleOffer(item.chain, item.double_offer.other) : null;
        if (twice) rcv.view.get(item.id).double_offer = twice;
        const run = this.runs.get(item.id);
        if (run?.double && run.receiver === rcv.id && !run.double.seen && v.ok) {
          run.double.seen = true;
          this.doubleStep(run, twice
            ? `${rcv.label} reads ticket ${run.double.which}'s offer: Custody.verify says ok, and the relay passes on proof the donor offered ${twice.lot_key} twice; Custody.doubleOffer checks it. The receiver is warned before the drive.`
            : `${rcv.label} reads ticket ${run.double.which}'s offer: Custody.verify says ok. With no proof from the relay, it can't tell the lot was promised twice.`, twice ? "double_offer" : "ok");
        }
      }
    });
  }

  // --- Neighbours -------------------------------------------------------------------------

  fieldsFor(profile, n) {
    const r = this.r;
    switch (profile) {
      case "help": return { task: r.pick(["groceries", "errand", "yard", "moving", "tech", "company"]) };
      case "lend": return { item: r.pick(["tool", "kitchen", "outdoor", "kids", "books"]), days: r.int(1, 7) };
      // cost_share is false: no ride here involves money.
      case "ride": return { purpose: r.pick(["medical", "groceries", "work", "school", "errand"]), seats: r.int(1, 3), cost_share: false };
      case "pet_care": return { care: r.pick(["walk", "feed", "visit", "overnight"]), pets: r.int(1, 3), days: r.int(1, 3) };
      case "shifts": return { task: r.pick(["meal", "food_run", "visit", "chore"]), slots: r.int(2, 4) };
      case "ring": {
        const others = this.neighbours.filter((x) => x !== n);
        const a = others.splice(Math.floor(r.next() * others.length), 1)[0];
        const b = others.splice(Math.floor(r.next() * others.length), 1)[0];
        const keys = [n, a, b].map((x) => x.key.public_x);
        return { legs: keys.map((from, i) => ({ from, to: keys[(i + 1) % 3], item: r.pick(RING_ITEMS) })) };
      }
      default: return {};
    }
  }

  /**
   * A neighbour posts on the board: a signed post, sent to the board room.
   *
   * :param n: The neighbour.
   * :param profile: An exchange kind, else one by the city's mix.
   * :return: A promise of the exchange's record.
   */
  async post(n, profile = null) {
    this.as(n);
    if (!profile) {
      const total = EXCHANGE_KINDS.reduce((s, [, w]) => s + w, 0);
      let pick = this.r.next() * total;
      profile = EXCHANGE_KINDS.find(([, w]) => (pick -= w) < 0)[0];
    }
    const fields = this.fieldsFor(profile, n);
    const chain = await Exchange.post(profile, fields, new Date(this.nowOf(n) + 2 * DAY).toISOString(), n.key);
    const id = await Custody.hash(chain[0]);
    const record = { id, room: this.boardRoom.id, profile, poster: n.id, fields, held: null, created: this.clock.t };
    this.exchanges.set(id, record);
    n.ex.set(id, chain);
    await this.signed("exchange", id, chain, n);
    this.push(n, "exchanges", id, chain, (reply) => this.exchangeAnswer(n, id, reply));
    if (profile === "ring") {
      // The ring's other members hear of it from the poster; each reads it on its next look.
      for (const leg of fields.legs) {
        const m = this.byKey.get(leg.to);
        if (m && m !== n) m.ex.set(id, chain);
      }
    }
    return record;
  }

  /**
   * A neighbour reads the board: keeps the records it is in, offers on some open posts, takes
   * a slot now and then, and moves its own exchanges on.
   */
  boardPoll(n) {
    if (!this.boardRoom) return;
    this.call(n, "GET", `/v1/rooms/${this.boardRoom.id}/exchanges`, null, async (reply) => {
      if (reply?.status !== 200) return;
      const me = n.key.public_x;
      for (const item of reply.body.exchanges) {
        if (item.keys.includes(me) || n.ex.has(item.id)) {
          this.learn(n, item.id, item.chain);
        } else if (item.open && !n.manual && this.exchanges.has(item.id)) {
          await this.maybeJoin(n, item);
        }
      }
      if (!n.manual) {
        for (const id of [...n.ex.keys()]) await this.advanceExchange(n, id);
      }
    });
  }

  /**
   * Keep the longer of a phone's copy and the room's, when one extends the other; when they
   * fork, the room's holds (the relay kept the first write).
   */
  learn(n, id, chain) {
    const mine = n.ex.get(id);
    if (!mine || extendsChain(chain, mine)) {
      n.ex.set(id, chain);
    } else if (!extendsChain(mine, chain)) {
      n.ex.set(id, chain);
    }
  }

  async maybeJoin(n, item) {
    const post = item.chain[0];
    if (["help", "lend", "ride", "pet_care"].includes(post.profile) && !n.offered.has(item.id) && this.r.chance(0.12)) {
      n.offered.add(item.id);
      await this.offer(n, item.id, post);
    } else if (post.profile === "shifts" && this.r.chance(0.3)) {
      const v = await Exchange.verify(item.chain);
      const free = v.ok ? Object.entries(v.strands).find(([name, s]) => name.startsWith("slot:") && ["post", "released"].includes(s.state)) : null;
      if (free) {
        n.ex.set(item.id, item.chain);
        await this.step(n, item.id, "took", { slot: Number(free[0].split(":")[1]) });
      }
    }
  }

  /**
   * Offer on a post: a signed note beside the chain, so many neighbours can offer at once.
   */
  async offer(n, id, post) {
    this.as(n);
    const note = await Exchange.offer(post, n.key);
    const ok = await Exchange.offerOk(note, post);
    this.log({ kind: "exchange", id, event: "offer", party: n.id, role: "taker", verdict: ok ? "ok" : "bad_offer", check: "Exchange.offerOk" });
    this.call(n, "PUT", `/v1/rooms/${this.exchanges.get(id)?.room ?? this.boardRoom.id}/offers?post=${id}`, note, async (reply) => {
      if (!reply) return;
      if (reply.status !== 201) this.log({ kind: "exchange", id, event: "relay PUT (offer)", party: n.id, role: "taker", verdict: reply.body.code, check: "relay", note: reply.body.reason });
    });
    return { ok };
  }

  /**
   * Sign one step on an exchange and send it. A 409 means the room holds another version:
   * the phone keeps the room's and decides again on its next look.
   */
  async step(n, id, event, data) {
    this.as(n);
    const chain = n.ex.get(id);
    if (!chain) return { ok: false, code: "no_exchange" };
    // A step this exchange's profile doesn't have (a visitor's "met" on a help post): refused
    // here, as Exchange.verify would refuse it, rather than thrown.
    let next;
    try {
      next = await Exchange.append(chain, event, data, n.key);
    } catch (error) {
      return { ok: false, code: "bad_step", reason: error.message };
    }
    const v = await this.signed("exchange", id, next, n);
    if (!v.ok) return { ok: false, code: v.code, reason: v.reason };
    n.ex.set(id, next);
    if (event === "confirmed") {
      this.counts.confirmed += 1;
      const strand = data.slot ? `slot:${data.slot}` : "main";
      const pv = await Exchange.verify(chain);
      const done = [...chain].reverse().find((link) => link.event === "done" && (data.slot ? link.data.slot === data.slot : true));
      if (done?.data.minutes) {
        this.confirms.push({ id, strand, from: pv.strands[strand]?.taker, to: n.key.public_x, minutes: done.data.minutes, link: await Custody.hash(next.at(-1)) });
      }
    }
    this.push(n, "exchanges", id, next, (reply) => this.exchangeAnswer(n, id, reply));
    return { ok: true, chain: next };
  }

  exchangeAnswer(n, id, reply) {
    if (reply.status === 409) {
      n.ex.set(id, reply.body.chain);
      for (const plan of [...n.plans]) if (plan.startsWith(id)) n.plans.delete(plan);
    }
  }

  /**
   * Plan a step once: a person does it some time later, if it still applies then.
   */
  plan(n, id, what, delayMs, fn) {
    const key = `${id}|${what}`;
    if (n.plans.has(key)) return;
    n.plans.add(key);
    this.at(this.clock.t + delayMs, n, async () => {
      n.plans.delete(key);
      if (!n.manual) await fn();
    });
  }

  /**
   * Move an exchange on from this neighbour's side, by its profile and its state.
   */
  async advanceExchange(n, id) {
    const chain = n.ex.get(id);
    const v = chain ? await Exchange.verify(chain) : null;
    if (!v?.ok || v.closed) return;
    const me = n.key.public_x;
    const poster = v.poster_key === me;
    const r = this.r;
    const again = (what, ms, check, fn) => this.plan(n, id, what, ms, async () => {
      const now = await Exchange.verify(n.ex.get(id));
      if (now.ok && check(now)) await fn(now);
    });
    switch (v.profile) {
      case "help":
      case "pet_care":
      case "lend":
      case "ride": {
        if (poster && v.state === "post") {
          again("pick", r.int(20, 90) * MIN, (x) => x.state === "post", () => this.pickOffer(n, id));
        }
        if (v.profile === "help" || v.profile === "pet_care") {
          if (!poster && v.state === "accepted" && v.taker_key === me) {
            again("done", r.int(60, 360) * MIN, (x) => x.state === "accepted", () => this.step(n, id, "done", { minutes: r.int(2, 12) * 15 }));
          }
          // Most posters confirm; some never get round to it, and then nothing is counted.
          if (poster && v.state === "done" && !n.plans.has(`${id}|forgot`)) {
            if (r.chance(0.85)) {
              again("confirm", r.int(20, 360) * MIN, (x) => x.state === "done", () => this.step(n, id, "confirmed", {}));
            } else {
              n.plans.add(`${id}|forgot`);
            }
          }
          if (v.state === "confirmed" && v.ratings[me] === undefined && (poster || v.taker_key === me) && r.chance(0.3)) {
            again("rate", r.int(10, 120) * MIN, (x) => x.ratings[me] === undefined, () => this.step(n, id, "rated", { stars: r.int(3, 5) }));
          }
        }
        if (v.profile === "lend") {
          if (!poster && v.state === "accepted" && v.taker_key === me) {
            again("handed", r.int(60, 240) * MIN, (x) => x.state === "accepted", () => this.step(n, id, "handed_over", {}));
          }
          if (poster && v.state === "handed_over") {
            again("returned", r.int(8, 30) * HOUR, (x) => x.state === "handed_over", () => this.step(n, id, "returned", { condition: r.chance(0.85) ? "as_lent" : "worn" }));
          }
        }
        if (v.profile === "ride") {
          if (!poster && v.state === "accepted" && v.taker_key === me) {
            again("met", r.int(60, 240) * MIN, (x) => x.state === "accepted", () => this.step(n, id, "met", {}));
          }
          if (poster && v.state === "met") {
            again("completed", r.int(20, 60) * MIN, (x) => x.state === "met", () => this.step(n, id, "completed", {}));
          }
          if (!poster && v.state === "completed" && v.taker_key === me) {
            again("confirmed", r.int(10, 60) * MIN, (x) => x.state === "completed", () => this.step(n, id, "confirmed", {}));
          }
        }
        break;
      }
      case "shifts": {
        for (const [name, s] of Object.entries(v.strands)) {
          if (!name.startsWith("slot:")) continue;
          const slot = Number(name.split(":")[1]);
          if (s.taker === me && s.state === "took") {
            again(`done${slot}`, r.int(120, 480) * MIN, (x) => x.strands[name].state === "took" && x.strands[name].taker === me, () => this.step(n, id, "done", { slot, minutes: r.int(2, 8) * 15 }));
          }
          if (poster && s.state === "done" && r.chance(0.9)) {
            again(`confirm${slot}`, r.int(20, 240) * MIN, (x) => x.strands[name].state === "done", () => this.step(n, id, "confirmed", { slot }));
          }
        }
        break;
      }
      case "ring": {
        // Only the ring's own members join it; a neighbour who only sees it on the board doesn't.
        if (v.members.includes(me) && !v.joined.includes(me) && v.state === "post" && r.chance(0.85)) {
          again("join", r.int(10, 180) * MIN, (x) => x.state === "post" && !x.joined.includes(me), () => this.step(n, id, "joined", {}));
        }
        if (v.state === "set") {
          for (const [name, s] of Object.entries(v.strands)) {
            if (name.startsWith("leg:") && s.taker === me && s.state === "post") {
              const leg = Number(name.split(":")[1]);
              again(`leg${leg}`, r.int(60, 600) * MIN, (x) => x.strands[name].state === "post", () => this.step(n, id, "handed_over", { leg }));
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * The poster reads the offers on its post and accepts the earliest that checks.
   */
  pickOffer(n, id, done = () => {}) {
    const room = this.exchanges.get(id)?.room ?? this.boardRoom.id;
    // The answer comes as a later event: nothing here waits for it.
    this.call(n, "GET", `/v1/rooms/${room}/offers?post=${id}`, null, async (reply) => {
      const chain = n.ex.get(id);
      const notes = reply?.status === 200 ? reply.body.offers : [];
      const good = [];
      for (const note of notes) if (await Exchange.offerOk(note, chain[0])) good.push(note);
      good.sort((a, b) => a.body.at.localeCompare(b.body.at) || a.key.localeCompare(b.key));
      done(good[0] ? await this.step(n, id, "accepted", { taker_key: good[0].key }) : { ok: false, code: reply ? "no_offers" : "no_answer", reason: reply ? "Nobody has offered yet." : "The room didn't answer." });
    });
  }

  // --- The time bank ----------------------------------------------------------------------

  /**
   * The time bank from what the room holds: Exchange.timebank over every exchange the board
   * rooms hold that Exchange.verify passes, beside the city's own count of every confirm an
   * honest poster signed that the room holds. The two must agree; done steps nobody confirmed
   * are shown as waiting, and never counted.
   *
   * :return: A promise of {ok, minutes, truth, waiting, keys}.
   */
  async timebank() {
    Custody.now = () => this.clock.t;
    const verified = [];
    const held = new Map();
    let waiting = 0;
    for (const room of this.rooms.filter((x) => x.kind === "board")) {
      for (const chain of await this.store.list(`${room.id}/exchange/`)) {
        const v = await Exchange.verify(chain);
        verified.push(v);
        if (!v.ok) continue;
        held.set(v.id, new Set(await Promise.all(chain.map((link) => Custody.hash(link)))));
        for (const [name, s] of Object.entries(v.strands)) {
          if (s.state === "done") {
            const done = [...chain].reverse().find((link) => link.event === "done" && (name === "main" || `slot:${link.data.slot}` === name));
            waiting += done?.data.minutes ?? 0;
          }
        }
      }
    }
    const bank = Exchange.timebank(verified);
    const minutes = Object.values(bank).reduce((s, x) => s + x.given, 0);
    const counted = this.confirms.filter((c) => held.get(c.id)?.has(c.link));
    const truth = counted.reduce((s, c) => s + c.minutes, 0);
    const perKey = {};
    for (const c of counted) {
      perKey[c.from] = (perKey[c.from] ?? 0) + c.minutes;
    }
    const keysAgree = Object.entries(perKey).every(([key, m]) => bank[key]?.given === m) && Object.entries(bank).every(([key, x]) => (perKey[key] ?? 0) === x.given);
    this.timebankView = { ok: minutes === truth && keysAgree, minutes, truth, waiting, keys: bank, checked_at: this.clock.t };
    return this.timebankView;
  }

  // --- Trouble ----------------------------------------------------------------------------

  /**
   * Take the relay down or bring it back. Pages keep working alone: doors and receivers check
   * records themselves, and each phone's outbox tries again.
   */
  setRelayDown(down) {
    this.net.relayDown = !!down;
    this.trouble.relayDown = !!down;
    this.log({ kind: "trouble", event: down ? "relay down" : "relay back", party: "relay", verdict: "ok", check: "network", note: down ? "Nothing reaches the relay. Doors and receivers keep checking records on their own; outboxes wait." : "The relay answers again; outboxes empty." });
  }

  /**
   * Change every phone's network: "normal", "rural" (one bar) or "mars" (3-22 minutes each
   * way, held and sent on).
   */
  setProfile(name) {
    if (!PROFILES[name]) return;
    this.net.profile = name;
    this.trouble.profile = name;
    // A relay behind a slow link is set to take records that long in transit (max_transit_ms).
    this.relay.maxTransitMs = name === "mars" ? 50 * MIN : 0;
    this.log({ kind: "trouble", event: `network: ${name}`, party: "relay", verdict: "ok", check: "network", note: { normal: "City signal.", rural: "One bar: seconds to minutes per message, a third lost.", mars: `The relay is on Earth: ${Math.round(this.net.marsLight / MIN)} minutes each way. The city's relay is set to take records 50 minutes in transit (max_transit_ms).` }[name] });
  }

  /**
   * Nothing gets through for a while (a solar conjunction on the Mars link).
   */
  blackout(ms) {
    this.net.blackout = [this.clock.t, this.clock.t + ms];
    this.trouble.blackout = this.net.blackout;
    this.log({ kind: "trouble", event: "blackout", party: "relay", verdict: "ok", check: "network", note: `Nothing gets through until ${clockText(this.clock.t + ms)}. On the Mars link bundles wait at a custody node.` });
  }

  /**
   * Put one phone in a drawer for a day: a driver holding a run it hasn't picked up when there
   * is one, else any driver on shift. It does nothing until it wakes.
   *
   * :return: The party, or null.
   */
  drawer(partyId = null) {
    const p = partyId ? this.parties.get(partyId) : this.drivers.find((d) => d.task && ["accepting", "booked", "to donor"].includes(d.task.phase)) ?? this.drivers.find((d) => d.onShift && !d.task) ?? this.drivers[0];
    if (!p) return null;
    this.net.off.set(p.id, this.clock.t + DAY);
    this.trouble.drawer = { party: p.id, until: this.clock.t + DAY };
    this.log({ kind: "trouble", event: "phone in a drawer", party: p.id, verdict: "ok", check: "network", note: `${p.label}'s phone is off until ${clockText(this.clock.t + DAY)}.${p.task ? " Its acceptance lapses at the relay after 30 minutes, and another phone may take the run." : ""}` });
    return p;
  }

  /**
   * Set one phone's clock wrong: its links read later than the checkers' clocks allow.
   */
  skew(partyId = null, ms = 12 * MIN) {
    const p = partyId ? this.parties.get(partyId) : this.drivers.find((d) => d.onShift && !d.task) ?? this.drivers[1];
    if (p.skew) {
      p.skew = 0;
      this.trouble.skew = null;
    } else {
      p.skew = ms;
      this.trouble.skew = { party: p.id, ms };
    }
    this.log({ kind: "trouble", event: p.skew ? "clock fast" : "clock right", party: p.id, verdict: "ok", check: "clock", note: p.skew ? `${p.label}'s phone clock runs ${Math.round(ms / MIN)} minutes fast. Checkers allow 5 minutes, so its links are refused as bad_time.` : `${p.label}'s clock is right again.` });
    return p;
  }

  clearTrouble() {
    if (this.net.relayDown) this.setRelayDown(false);
    if (this.net.profile !== "normal") this.setProfile("normal");
    this.net.blackout = null;
    this.trouble.blackout = null;
    for (const p of this.parties.values()) if (p.skew) this.skew(p.id);
    if (this.trouble.drawer) {
      this.net.off.delete(this.trouble.drawer.party);
      this.trouble.drawer = null;
    }
  }

  /**
   * A donor releases one lot twice: a second signed ticket for the same lot and day, in the
   * next window, offered to another receiver. Both records verify everywhere. Only the door
   * can catch it, at the second handover (already_collected); the second receiver can't tell
   * until a driver comes back empty. An open issue, shown as such.
   *
   * :param donorId: The donor, else the first with a lot that can be promised twice today.
   * :return: A promise of the double-release record, or null.
   */
  async doubleRelease(donorId = null) {
    const now = this.clock.t;
    const issued = Math.floor(now / WINDOW) * WINDOW;
    const sameDay = (item) => new Date(issued + WINDOW + item.hold * MIN).toISOString().slice(0, 10) === new Date(issued + item.hold * MIN).toISOString().slice(0, 10);
    const donors = donorId ? [this.parties.get(donorId)] : this.donors;
    for (const donor of donors) {
      const item = donor.items.find(sameDay);
      if (!item) continue;
      const first = this.chooseReceiver(donor, item, 0);
      const second = this.chooseReceiver(donor, item, 0, first);
      if (!first || !second) continue;
      const record = { n: this.doubles.length + 1, donor: donor.id, item: item.id, title: item.title, runs: [], steps: [] };
      this.doubles.push(record);
      this.as(donor);
      const lotId = `${item.id}-${new Date(issued).toISOString().slice(11, 16).replace(":", "")}-twice`;
      const a = await this.release(donor, { item, lotId, to: first, double: { n: record.n, which: 1 } });
      const b = await this.release(donor, { item, lotId, to: second, issuedAt: issued + WINDOW, double: { n: record.n, which: 2 } });
      record.runs = [a.id, b.id];
      record.lotKey = a.lotKey;
      record.sameKey = a.lotKey === b.lotKey;
      this.doubleStep(a, `${donor.label} signs two tickets for ${item.title.toLowerCase()} today: ${a.lotKey} and ${b.lotKey}. Both verify (Slips.verify ok, Custody.verify ok).`, "ok");
      return record;
    }
    return null;
  }

  doubleStep(run, text, verdict) {
    const record = this.doubles.find((x) => x.n === run.double?.n);
    if (!record) return;
    record.steps.push({ t: this.clock.t, text, verdict });
    this.log({ kind: "run", id: run.id, event: "double release", party: run.donor, verdict, check: "open issue", note: text });
  }

  // --- The forger -------------------------------------------------------------------------

  async roomChains() {
    Custody.now = () => this.clock.t;
    const out = [];
    for (const room of this.rooms.filter((x) => x.kind === "food").slice(-2)) out.push(...(await this.store.list(`${room.id}/chain/`)).map((chain) => ({ room: room.id, chain })));
    return out;
  }

  async roomExchanges() {
    const out = [];
    for (const room of this.rooms.filter((x) => x.kind === "board")) out.push(...(await this.store.list(`${room.id}/exchange/`)).map((chain) => ({ room: room.id, chain })));
    return out;
  }

  /**
   * Put a forged record to the relay, as anyone may: what the relay says is written down.
   */
  async forgerPut(room, kind, chain) {
    Custody.now = () => this.clock.t;
    let id;
    try {
      id = await Custody.hash(chain[0]);
    } catch {
      id = "0".repeat(64);
    }
    const reply = await this.relay.handle("PUT", `/v1/rooms/${room}/${kind}/${id}`, JSON.stringify({ chain }));
    return { check: "relay", verdict: reply.status < 300 ? "ok" : reply.body.code };
  }

  /**
   * One act of forgery, tried against the real checks. It counts as refused only when every
   * check refused it; an act the code took would show here as accepted, and break the
   * invariant.
   *
   * :param act: A key of FORGER_ACTS.
   * :return: A promise of {act, title, refused, checks: [{check, verdict}]}, or {act, skipped}
   *     when the city has nothing yet to copy.
   */
  async forge(act) {
    const f = this.forger;
    this.as(f);
    const chains = await this.roomChains();
    const pickChain = (test) => {
      const found = chains.filter(({ chain }) => test(chain));
      return found.length ? found[found.length - 1] : null;
    };
    const has = (chain, event) => chain.some((link) => link.event === event);
    const upTo = (chain, event) => chain.slice(0, chain.findIndex((link) => link.event === event) + 1);
    const checks = [];
    const verifyRun = async (chain, options = {}) => {
      this.as(f);
      const v = await Custody.verify(chain, options);
      checks.push({ check: "Custody.verify", verdict: v.ok ? "ok" : v.code });
    };
    let target = null;
    switch (act) {
      case "tamper": {
        target = pickChain((c) => has(c, "offered"));
        if (!target) break;
        const copy = structuredClone(target.chain);
        copy[1].data.portions = (copy[1].data.portions ?? 10) + 25;
        await verifyRun(copy);
        checks.push(await this.forgerPut(target.room, "chains", copy));
        break;
      }
      case "replay": {
        target = pickChain((c) => has(c, "picked_up") && this.handovers.has(Custody.lotKey(c[0])));
        if (!target) break;
        const copy = upTo(target.chain, "picked_up");
        const donor = this.byOrigin.get(copy[0].issuer_origin);
        // The door shows a new code; the replayed pickup signed an old one. Even shown the old
        // code again, the lot has already left this door.
        const fresh = await this.doorVerdict(donor, copy, this.newChallenge());
        checks.push({ check: fresh.check, verdict: fresh.ok ? "ok" : fresh.code });
        this.as(donor);
        const same = await Custody.doorCheck(copy, { donorKey: donor.key.public_x, challenge: copy.at(-1).data.challenge, collected: { has: async (key) => donor.collected.has(key) }, withdrawn: { has: async (key) => donor.withdrawn.has(key) } });
        checks.push({ check: "Custody.doorCheck", verdict: same.ok ? "ok" : same.code });
        break;
      }
      case "copied": {
        target = pickChain((c) => has(c, "accepted"));
        if (!target) break;
        const copy = upTo(target.chain, "accepted");
        const challenge = this.newChallenge();
        const forged = await Custody.append(copy, "picked_up", { challenge }, f.key);
        await verifyRun(forged);
        const donor = this.byOrigin.get(copy[0].issuer_origin);
        this.as(donor);
        const door = await Custody.doorCheck(forged, { donorKey: donor.key.public_x, challenge, collected: { has: async () => false } });
        checks.push({ check: "Custody.doorCheck", verdict: door.ok ? "ok" : door.code });
        break;
      }
      case "weak_key": {
        target = pickChain((c) => has(c, "accepted"));
        if (!target) break;
        const copy = upTo(target.chain, "accepted");
        const weak = Custody.toBase64Url(Uint8Array.from([1, ...new Array(31).fill(0)]));
        const body = { v: 1, prev: await Custody.hash(copy.at(-1)), event: "picked_up", at: new Date(this.clock.t).toISOString(), data: { challenge: this.newChallenge() }, key: weak };
        // The identity point and zero: a "signature" some Ed25519 code accepts for any message.
        const sig = Custody.toBase64Url(Uint8Array.from([1, ...new Array(63).fill(0)]));
        await verifyRun([...copy, { ...body, sig }]);
        checks.push(await this.forgerPut(target.room, "chains", [...copy, { ...body, sig }]));
        break;
      }
      case "respelled": {
        target = pickChain((c) => has(c, "accepted"));
        if (!target) break;
        const copy = structuredClone(target.chain);
        const link = copy.find((l) => l.event === "accepted");
        // The key's last letter carries two unused bits: set one and the bytes don't change.
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        link.key = link.key.slice(0, -1) + alphabet[alphabet.indexOf(link.key.at(-1)) + 1];
        await verifyRun(copy);
        checks.push(await this.forgerPut(target.room, "chains", copy));
        break;
      }
      case "end_time": {
        target = pickChain((c) => has(c, "offered"));
        if (!target) break;
        const copy = structuredClone(target.chain);
        copy[0].due_at = new Date(Date.parse(copy[0].due_at) + 6 * HOUR).toISOString();
        const donor = this.byOrigin.get(copy[0].issuer_origin);
        const slip = await Slips.verify(copy[0], donor.meta, { nowMs: this.clock.t, expectedOrigin: donor.origin });
        checks.push({ check: "Slips.verify", verdict: slip.state });
        await verifyRun(copy);
        checks.push(await this.forgerPut(target.room, "chains", copy));
        break;
      }
      case "phantom": {
        target = pickChain((c) => has(c, "offered"));
        if (!target) break;
        const rcv = this.receivers[0];
        const forged = await Custody.append([target.chain[0]], "offered", { to: rcv.origin, kind: ["hot"], portions: 40 }, f.key);
        const donor = this.byOrigin.get(forged[0].issuer_origin);
        await verifyRun(forged, { donorKey: donor.key.public_x });
        checks.push(await this.forgerPut(target.room, "chains", forged));
        break;
      }
      case "withdraw": {
        target = pickChain((c) => has(c, "offered"));
        if (!target) break;
        const copy = upTo(target.chain, "offered");
        const forged = await Custody.append(copy, "withdrawn", { reason: "gone" }, f.key);
        await verifyRun(forged);
        checks.push(await this.forgerPut(target.room, "chains", forged));
        break;
      }
      case "inflate":
      case "confirm": {
        const found = (await this.roomExchanges()).filter(({ chain }) => chain.some((link) => link.event === "done" && link.data.minutes));
        target = found.length ? found[found.length - 1] : null;
        if (!target) break;
        const doneAt = target.chain.findIndex((link) => link.event === "done");
        let forged;
        if (act === "inflate") {
          forged = structuredClone(target.chain.slice(0, doneAt + 1));
          forged.at(-1).data.minutes = 720;
        } else {
          forged = await Exchange.append(target.chain.slice(0, doneAt + 1), "confirmed", target.chain[doneAt].data.slot ? { slot: target.chain[doneAt].data.slot } : {}, f.key);
        }
        const v = await Exchange.verify(forged);
        checks.push({ check: "Exchange.verify", verdict: v.ok ? "ok" : v.code });
        checks.push(await this.forgerPut(target.room, "exchanges", forged));
        break;
      }
      case "jump_queue": {
        // The forger's phone says it accepted a minute after the offer, before its district's
        // turn: once with no stamp, once showing a real driver's stamp from the donor's district.
        target = pickChain((c) => Array.isArray(c.find((link) => link.event === "offered")?.data?.waves));
        if (!target) break;
        const donor = this.byOrigin.get(target.chain[0].issuer_origin);
        const base = upTo(target.chain, "offered");
        const early = Date.parse(base.at(-1).at) + MIN;
        const borrowed = this.drivers.map((x) => x.stamp).find((st) => st?.district === donor.district) ?? null;
        for (const seen of [null, borrowed]) {
          const saved = Custody.now;
          Custody.now = () => early;
          const accepted = await Custody.append(base, "accepted", { to: base.at(-1).data.to, ...(seen ? { seen } : {}) }, f.key);
          const challenge = this.newChallenge();
          const picked = await Custody.append(accepted, "picked_up", { challenge }, f.key);
          Custody.now = saved;
          const door = await this.doorVerdict(donor, picked, challenge);
          checks.push({ check: door.check, verdict: door.ok ? "ok" : door.code });
        }
        break;
      }
      case "fake_stamp": {
        // A stamp the forger signs itself as a post in the donor's district; then a post's real
        // stamp for the forger's phone, its time moved back an hour.
        target = pickChain((c) => has(c, "offered"));
        if (!target) break;
        const donor = this.byOrigin.get(target.chain[0].issuer_origin);
        const post = this.posts.find((x) => x.district === donor.district) ?? this.posts[0];
        const now = this.clock.t;
        const own = await Witness.stamp({ id: post.id, district: post.district, key: f.key }, f.key.public_x, this.newChallenge(), now);
        const real = await Witness.stamp(post, f.key.public_x, this.newChallenge(), now);
        const moved = { ...real, at: new Date(now - HOUR).toISOString() };
        for (const stamp of [own, moved]) {
          const v = await Witness.verify(stamp, { places: this.places, phone: f.key.public_x, atMs: now });
          checks.push({ check: "Witness.verify", verdict: v.ok ? "ok" : v.code });
        }
        break;
      }
      case "fake_vouch": {
        // A vouch the forger signs itself as the co-op; a real driver's vouch shown for the
        // forger's phone; and a real vouch with its record made better.
        const real = this.drivers.map((x) => x.vouch).find(Boolean);
        target = real ? {} : null;
        if (!target) break;
        const now = this.clock.t;
        const own = await Vouch.sign({ id: this.coop.id, key: f.key }, f.key.public_x, { runs: 500, kept: 500, broken: 0 }, now, now + HOUR);
        const edited = { ...real, record: { ...real.record, kept: real.record.kept + 50 } };
        for (const [vouch, phone] of [[own, f.key.public_x], [real, f.key.public_x], [edited, real.phone]]) {
          const v = await Vouch.verify(vouch, { coops: this.coops, phone, atMs: Date.parse(vouch.at) });
          checks.push({ check: "Vouch.verify", verdict: v.ok ? "ok" : v.code });
        }
        break;
      }
      case "read_note": {
        // The forger overheard a drop-off note handed to another phone: it asks to open it as
        // itself, then tries the sealed bytes with its own key, then re-addresses it to itself.
        target = this.lastNote ? { id: this.lastNote.note.run } : null;
        if (!target) break;
        const { note } = this.lastNote;
        const donor = this.parties.get(this.lastNote.donor);
        f.member = f.member ?? (await Exchange.newMemberKey());
        const asSelf = await DoorNote.open(note, { run: note.run, fromKey: donor.key.public_x, member: f.member });
        checks.push({ check: "DoorNote.open", verdict: asSelf.ok ? "ok" : asSelf.code });
        const pair = await Exchange.pairKey(f.member, note.from.member, `ijustus-door-note-v1:${note.run}`, "door_note");
        const raw = await Exchange.unseal(pair, note.env, `door_note:${note.run}`);
        checks.push({ check: "Exchange.unseal", verdict: raw ? "ok" : "sealed" });
        const readdressed = await DoorNote.open({ ...note, to: f.member.public_x }, { run: note.run, fromKey: donor.key.public_x, member: f.member });
        checks.push({ check: "DoorNote.open", verdict: readdressed.ok ? "ok" : readdressed.code });
        break;
      }
      case "fake_note": {
        // A note sealed to a real driver's card, signed with the forger's own keys, sending the
        // lot to the forger's corner.
        target = pickChain((c) => !!c.findLast((link) => link.event === "accepted")?.data?.box);
        if (!target) break;
        const accepted = target.chain.findLast((link) => link.event === "accepted");
        const driver = this.byKey.get(accepted.key);
        const donor = this.byOrigin.get(target.chain[0].issuer_origin);
        if (!driver?.member) break;
        f.member = f.member ?? (await Exchange.newMemberKey());
        const card = await Exchange.member(f.member, f.key);
        const runId = await Custody.hash(target.chain[0]);
        const fake = await DoorNote.give({ key: f.key, member: f.member, card }, runId, accepted.data.box, { door: "Round the back", pos: { x: 0, y: GRID.rows - 1 } });
        const v = await DoorNote.open(fake, { run: runId, fromKey: donor.key.public_x, member: driver.member });
        checks.push({ check: "DoorNote.open", verdict: v.ok ? "ok" : v.code });
        break;
      }
      default:
        return { act, skipped: true, reason: "No such act." };
    }
    if (!target) {
      return { act, title: FORGER_ACTS[act], skipped: true, reason: "Nothing in the room to copy yet: let the city run a little." };
    }
    // The relay may answer 409 (it holds the honest record): refused either way.
    const refused = checks.every((c) => c.verdict !== "ok");
    const record = { act, title: FORGER_ACTS[act], refused, checks, t: this.clock.t };
    this.forgeries.push(record);
    let id = null;
    try {
      id = await Custody.hash(target.chain[0]);
    } catch {
      id = null;
    }
    this.log({ kind: "forgery", id, event: act, party: "forger", verdict: refused ? checks.map((c) => c.verdict).join(" / ") : "ok", check: checks.map((c) => c.check).join(" / "), note: refused ? `${FORGER_ACTS[act]}: refused.` : `${FORGER_ACTS[act]}: ACCEPTED by a check. This is a protocol bug.` });
    return record;
  }

  /**
   * The open issue the time bank can't close by itself: one person with two keys gives
   * themselves hours. Every step verifies; Exchange.timebank counts it. Shown, not hidden;
   * nothing here is sent to the city's board.
   *
   * :return: A promise of {minutes, verdict}.
   */
  async sybil() {
    this.as(this.forger);
    const a = this.forger.key;
    const b = this.forgerTwin;
    let chain = await Exchange.post("help", { task: "company" }, new Date(this.clock.t + DAY).toISOString(), a);
    chain = await Exchange.append(chain, "accepted", { taker_key: b.public_x }, a);
    chain = await Exchange.append(chain, "done", { minutes: 720 }, b);
    chain = await Exchange.append(chain, "confirmed", {}, a);
    const v = await Exchange.verify(chain);
    const bank = Exchange.timebank([v]);
    const minutes = bank[b.public_x]?.given ?? 0;
    this.log({ kind: "forgery", id: v.id, event: "two keys, one person", party: "forger", verdict: v.ok ? "ok" : v.code, check: "Exchange.verify + Exchange.timebank", note: `Open issue: ${minutes} minutes minted between two keys one person holds. Only membership (who vouches for a key) can stop it.` });
    return { minutes, verdict: v.ok ? "ok" : v.code };
  }

  // --- Running ----------------------------------------------------------------------------

  /**
   * Run the city forward.
   *
   * :param ms: How far.
   * :param maxEvents: At most this many events now (the page's frame budget).
   * :return: A promise of the events run.
   */
  async advance(ms, maxEvents = Infinity) {
    return this.clock.run(this.clock.t + ms, maxEvents);
  }

  async runUntil(t, maxEvents = Infinity) {
    return this.clock.run(t, maxEvents);
  }

  /**
   * Run fn as its own event, now, between the city's other events (so it sees one consistent
   * city, with the clock set), and get its result.
   *
   * :param fn: An async function.
   * :param p: The party it acts as, if any.
   * :return: A promise of fn's result.
   */
  task(fn, p = null) {
    return this.taskThen(async (resolve) => resolve(await fn()), p);
  }

  /**
   * As task, for an act that waits on the network: fn gets resolve, and calls it from the
   * reply's own event (an event never waits on a later one).
   */
  taskThen(fn, p = null) {
    return new Promise((resolve, reject) => {
      this.clock.at(this.clock.t, async () => {
        this.as(p);
        try {
          await fn(resolve);
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  // --- Being a party ----------------------------------------------------------------------

  /**
   * Act as one party: its automatic choices stop, and the page signs with its key instead.
   *
   * :param id: A party id, or null to let the city run itself again.
   */
  be(id) {
    for (const p of this.parties.values()) p.manual = false;
    const p = id ? this.parties.get(id) : null;
    if (p) p.manual = true;
    return p;
  }

  /**
   * As a driver: read the room and take one run (the first write wins at the relay).
   */
  takeRun(driverId, runId) {
    const d = this.parties.get(driverId);
    return this.taskThen((resolve) => {
      if (d.task) {
        resolve({ ok: false, code: "busy", reason: `${d.label} is already on a run.` });
        return;
      }
      const run = this.runs.get(runId);
      this.call(d, "GET", `/v1/rooms/${run?.room ?? this.foodRoom.id}/chains/${runId}`, null, async (reply) => {
        if (reply?.status !== 200) {
          resolve({ ok: false, code: reply ? reply.body.code : "no_answer", reason: reply ? reply.body.reason : "The relay didn't answer." });
          return;
        }
        if (!takeableState(reply.body)) {
          resolve({ ok: false, code: "taken", reason: `This run is ${reply.body.state} already.` });
          return;
        }
        const donor = this.byOrigin.get(reply.body.chain[0].issuer_origin);
        const opens = this.opensFor(d, reply.body.chain, donor);
        if (opens > this.nowOf(d)) {
          resolve({ ok: false, code: "not_your_turn", reason: `This offer reaches drivers in ${DISTRICTS[donor.district]} first; it opens to ${d.label}'s phone at ${clockText(opens)}.`, opens_at: opens });
          return;
        }
        d.onShift = true;
        await this.accept(d, reply.body.chain, this.byOrigin.get(reply.body.chain[0].issuer_origin));
        resolve({ ok: true, reason: "Accepted on this phone; the relay decides who holds it." });
      });
    }, d);
  }

  receiveAs(receiverId, runId, choice) {
    const rcv = this.parties.get(receiverId);
    return this.task(() => this.receive(rcv, runId, choice), rcv);
  }

  problemAs(receiverId, runId, reason) {
    const rcv = this.parties.get(receiverId);
    return this.task(() => this.problem(rcv, runId, reason), rcv);
  }

  releaseAs(donorId) {
    const donor = this.parties.get(donorId);
    return this.task(async () => {
      const run = await this.release(donor);
      return run ? { ok: true, run } : { ok: false, code: "no_room", reason: "No receiver has room today." };
    }, donor);
  }

  withdrawAs(donorId, runId) {
    const donor = this.parties.get(donorId);
    return this.task(async () => {
      const run = this.runs.get(runId);
      if (!run || run.donor !== donorId) return { ok: false, code: "not_ours", reason: "Only this donor's own lots." };
      await this.withdraw(donor, run);
      return { ok: true };
    }, donor);
  }

  postAs(neighbourId, profile) {
    const n = this.parties.get(neighbourId);
    return this.task(async () => ({ ok: true, record: await this.post(n, profile) }), n);
  }

  offerAs(neighbourId, exId) {
    const n = this.parties.get(neighbourId);
    return this.task(async () => {
      const chain = this.exchanges.get(exId)?.held;
      if (!chain) return { ok: false, code: "no_exchange", reason: "The room doesn't hold that post yet." };
      n.offered.add(exId);
      n.ex.set(exId, n.ex.get(exId) ?? chain);
      return this.offer(n, exId, chain[0]);
    }, n);
  }

  /**
   * As a neighbour, take the next step one's own side can sign on an exchange: accept the
   * earliest offer, take a free slot, sign done with minutes, confirm, hand over, join.
   */
  stepAs(neighbourId, exId, what, minutes = 60) {
    const n = this.parties.get(neighbourId);
    return this.taskThen(async (resolve) => {
      if (what === "accept") {
        // The room's answer comes as a later event, and resolves from there.
        if (!n.ex.has(exId)) {
          resolve({ ok: false, code: "no_exchange", reason: "This phone doesn't have that exchange." });
          return;
        }
        this.pickOffer(n, exId, resolve);
        return;
      }
      resolve(await this.stepNow(n, exId, what, minutes));
    }, n);
  }

  /**
   * One step from this neighbour's side, now: take, done, confirm, hand over, join, and the
   * lend and ride steps.
   */
  async stepNow(n, exId, what, minutes) {
    {
      const chain = n.ex.get(exId) ?? this.exchanges.get(exId)?.held;
      if (!chain) return { ok: false, code: "no_exchange", reason: "This phone doesn't have that exchange." };
      n.ex.set(exId, chain);
      const v = await Exchange.verify(chain);
      if (!v.ok) return { ok: false, code: v.code, reason: v.reason };
      const me = n.key.public_x;
      const slotOf = (states, taker) => Object.entries(v.strands).find(([name, s]) => name.startsWith("slot:") && states.includes(s.state) && (taker === undefined || s.taker === taker));
      if (what === "take") {
        const free = slotOf(["post", "released"]);
        return free ? this.step(n, exId, "took", { slot: Number(free[0].split(":")[1]) }) : { ok: false, code: "full", reason: "No slot is free." };
      }
      if (what === "done") {
        const slot = slotOf(["took"], me);
        return this.step(n, exId, "done", { ...(slot ? { slot: Number(slot[0].split(":")[1]) } : {}), minutes: Number(minutes) });
      }
      if (what === "confirm") {
        const slot = slotOf(["done"]);
        return this.step(n, exId, "confirmed", slot ? { slot: Number(slot[0].split(":")[1]) } : {});
      }
      if (what === "handed_over") {
        if (v.profile === "ring") {
          const leg = Object.entries(v.strands).find(([name, s]) => name.startsWith("leg:") && s.taker === me && s.state === "post");
          return leg ? this.step(n, exId, "handed_over", { leg: Number(leg[0].split(":")[1]) }) : { ok: false, code: "out_of_order", reason: "No hand-off comes to this phone now." };
        }
        return this.step(n, exId, "handed_over", {});
      }
      const data = { joined: {}, met: {}, completed: {}, returned: { condition: "as_lent" } }[what];
      return data ? this.step(n, exId, what, data) : { ok: false, code: "bad_request", reason: "No such step." };
    }
  }

  // --- Reading the city ---------------------------------------------------------------------

  /**
   * The counters the page shows.
   */
  stats() {
    const c = this.counts;
    const outbox = [...this.parties.values()].reduce((s, p) => s + p.outbox.size, 0);
    return {
      ended: { received: c.received, refused: c.refused, lost: c.lost, withdrawn: c.withdrawn, not_collected: c.not_collected, door_refused: c.door_refused, lapsed: c.lapsed },
      short: c.short,
      portions: c.portions,
      confirmed: c.confirmed,
      timebank: this.timebankView.minutes,
      forgeries_refused: this.forgeries.filter((x) => x.refused).length,
      forgeries_tried: this.forgeries.length,
      forks: c.forks,
      races_lost: c.races_lost,
      relay_writes: c.relay_writes,
      relay_refused: c.relay_refused,
      outbox,
      dropped: this.net.dropped,
      held: this.net.held,
      links: this.ledger.filter((e) => e.check === "Custody.verify" || e.check === "Exchange.verify").length,
      stamps: c.stamps,
      turn_refused: c.turn_refused,
      promises: { kept: c.promises_kept, broken: c.promises_broken },
      drop_offs: { sealed: c.notes_sealed, public: c.notes_public },
      couriers: { shift_keys: c.shift_keys, not_vouched: c.not_vouched },
      booked: { offered: c.booked, taken_ahead: c.booked_taken, waited_at_door: c.booked_waits },
      batched: { trips: c.trips_batched, lots_riding_along: c.riders },
      changed_hands: { handed_on: c.handoffs, given_back: c.released },
      credits: { offered: c.credits_offered, earned: c.credits_milli / 1000, lots: c.credit_lots },
      eta: { runs: c.eta_n, mean_error_min: c.eta_n ? Math.round((c.eta_err_ms / c.eta_n / MIN) * 10) / 10 : null, late: c.eta_late, legs_known: this.legs.size },
    };
  }

  /**
   * The invariants, checked against what happened: each {ok, text}.
   */
  invariants() {
    const twice = [...this.handovers.entries()].filter(([, list]) => list.length > 1);
    const forged = this.forgeries.filter((x) => !x.refused);
    return {
      door_once: { ok: twice.length === 0, text: twice.length ? `${twice.length} lots handed over twice: ${twice.map(([k]) => k).join(", ")}` : `Each lot left a door at most once (${this.handovers.size} handovers).` },
      end_times: { ok: this.safeViolations.length === 0, text: this.safeViolations.length ? `${this.safeViolations.length} handovers or receipts out of their times.` : "No lot handed over after its lease or before its booked time, or received past its end time (the demo's own rule)." },
      honest_links: { ok: this.honestFailures.length === 0, text: this.honestFailures.length ? `${this.honestFailures.length} honest links failed: ${[...new Set(this.honestFailures.map((x) => x.code))].join(", ")}` : "Every link an honest phone signed verifies with the real code." },
      vouched: { ok: this.vouchViolations.length === 0, text: this.vouchViolations.length ? `${this.vouchViolations.length} lots left a door to a phone no co-op vouched for.` : `Every lot left its door with a phone a co-op vouched for (${this.counts.not_vouched} refused, ${this.counts.shift_keys} shift keys).` },
      credits: { ok: this.creditViolations.length === 0, text: this.creditViolations.length ? `${this.creditViolations.length} lots split more credit than they were worth, or split it wrong.` : `Every received lot's credit split exactly between the phones that held it, never more than its value (${this.counts.credits_milli / 1000} of ${this.counts.credits_offered} credits offered).` },
      turns: { ok: this.turnViolations.length === 0, text: this.turnViolations.length ? `${this.turnViolations.length} lots left a door out of their district's turn.` : `No lot left a door out of its district's turn (${this.counts.turn_refused} early pickups refused).` },
      forgeries: { ok: forged.length === 0, text: forged.length ? `${forged.length} forgeries got through.` : `Every forgery tried was refused (${this.forgeries.length}).` },
      timebank: { ok: this.timebankView.ok, text: this.timebankView.ok ? `Time bank ${this.timebankView.minutes} min = the ${this.timebankView.truth} min honest posters confirmed. ${this.timebankView.waiting} min wait for a confirm and aren't counted.` : `Time bank ${this.timebankView.minutes} min, but posters confirmed ${this.timebankView.truth} min.` },
    };
  }

  /**
   * Who signed with a key: a role label, never a name.
   */
  signer(key) {
    if (key === this.forgerTwin?.public_x) return { label: "Forger (second key)", role: "forger" };
    const p = this.byKey.get(key) ?? this.posts.find((x) => x.key.public_x === key);
    return p ? { label: p.label, role: p.role, id: p.id } : { label: "unknown key", role: "unknown" };
  }

  /**
   * A run's whole chain, each link checked: the ticket by Slips.verify against the donor's
   * published key, and each later link by Custody.verify over the chain up to it.
   *
   * :param runId: The run's id.
   * :return: A promise of {run, links: [{i, event, at, signer, data, verdict}], verdict,
   *     entries}: entries are the ledger's lines for this run.
   */
  chainView(runId) {
    return this.task(async () => {
      const run = this.runs.get(runId);
      if (!run) return null;
      const chain = [run.held, run.local, ...[...this.parties.values()].map((p) => (p.chain && p.task?.run === runId ? p.chain : null))].filter(Boolean).sort((a, b) => b.length - a.length)[0];
      const donor = this.parties.get(run.donor);
      const links = [];
      const slip = await Slips.verify(chain[0], donor.meta, { nowMs: this.clock.t, expectedOrigin: donor.origin });
      links.push({ i: 0, event: "ticket", at: chain[0].issued_at, signer: { label: `${donor.label} (ticket key)`, role: "donor" }, data: { item_id: chain[0].item_id, due_at: chain[0].due_at }, verdict: slip.state, check: "Slips.verify" });
      for (let i = 1; i < chain.length; i += 1) {
        const v = await Custody.verify(chain.slice(0, i + 1), { donorKey: donor.key.public_x });
        const { challenge, ...data } = chain[i].data;
        links.push({ i, event: chain[i].event, at: chain[i].at, signer: this.signer(chain[i].key), data: challenge ? { ...data, challenge: `${challenge.slice(0, 6)}…` } : data, verdict: v.ok ? "ok" : v.code, check: "Custody.verify" });
      }
      const whole = await Custody.verify(chain, { donorKey: donor.key.public_x });
      return { run, links, verdict: whole.ok ? whole.state : whole.code, lapsed: !!whole.lapsed, entries: this.ledger.filter((e) => e.id === runId.slice(0, 8)) };
    });
  }

  /**
   * An exchange's whole chain, each step checked by Exchange.verify over the chain up to it.
   */
  exchangeView(exId) {
    return this.task(async () => {
      const record = this.exchanges.get(exId);
      if (!record) return null;
      const copies = [record.held, ...this.neighbours.map((n) => n.ex.get(exId))].filter(Boolean).sort((a, b) => b.length - a.length);
      const chain = copies[0];
      const links = [];
      for (let i = 0; i < chain.length; i += 1) {
        const v = await Exchange.verify(chain.slice(0, i + 1));
        const { taker_key: taker, ...data } = i === 0 ? chain[0].fields : chain[i].data;
        const shown = i === 0 && data.legs ? { legs: data.legs.map((leg) => `${this.signer(leg.from).label} → ${this.signer(leg.to).label}: ${leg.item}`) } : data;
        links.push({ i, event: i === 0 ? `post (${chain[0].profile})` : chain[i].event, at: chain[i].at, signer: this.signer(chain[i].key), data: taker ? { ...shown, taker: this.signer(taker).label } : shown, verdict: v.ok ? "ok" : v.code, check: "Exchange.verify" });
      }
      const whole = await Exchange.verify(chain);
      return { record, links, verdict: whole.ok ? whole.state : whole.code, minutes: whole.ok ? whole.minutes.reduce((s, m) => s + m.minutes, 0) : 0, entries: this.ledger.filter((e) => e.id === exId.slice(0, 8)) };
    });
  }
}

// Small helpers the engine shares with the page.
export const C = {
  pos: (city, d) => City.positionOf(d, city.clock.t),
  round: (p) => ({ x: Math.round(p.x), y: Math.round(p.y) }),
};
