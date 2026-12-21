// The survival simulator's engine: a seeded random source, deterministic device keys, a
// discrete-event clock, and the four network profiles. No protocol rules live here: the
// histories call the real custody.js, exchange.js, relay.js, library.js and intake.js.
import { Custody } from "../../../sites/kitchen/custody.js";

export const MIN = 60000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/**
 * mulberry32: a small seeded generator, the same numbers on every machine.
 */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    float: (lo, hi) => lo + next() * (hi - lo),
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
  };
}

/**
 * One 32-bit seed from several numbers or strings.
 */
export function mix(...parts) {
  let h = 2166136261;
  for (const part of parts) {
    for (const ch of String(part)) {
      h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    }
    h = Math.imul(h ^ 0x9e3779b9, 16777619);
  }
  return h >>> 0;
}

const PKCS8_ED25519 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
const keyCache = new Map();

/**
 * A device key made from a seed, in the shape Custody.newDeviceKey returns, so a history
 * prints the same keys every time it is replayed.
 */
export async function seededKey(seed) {
  if (keyCache.has(seed)) {
    return keyCache.get(seed);
  }
  const r = rng(mix("key", seed));
  const bytes = new Uint8Array(PKCS8_ED25519.length + 32);
  bytes.set(PKCS8_ED25519);
  for (let i = 0; i < 32; i += 1) bytes[PKCS8_ED25519.length + i] = Math.floor(r.next() * 256);
  const subtle = globalThis.crypto.subtle;
  const exportable = await subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await subtle.exportKey("jwk", exportable);
  const privateKey = await subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, false, ["sign"]);
  const publicKey = await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, true, ["verify"]);
  const key = { privateKey, publicKey, public_x: jwk.x };
  if (keyCache.size > 20000) keyCache.clear();
  keyCache.set(seed, key);
  return key;
}

/**
 * A discrete-event clock: events run in time order, one at a time, each awaited before the
 * next, so a party's clock can be set into the shared Custody.now before it acts.
 */
export class Clock {
  constructor(start) {
    this.t = start;
    this.seq = 0;
    this.heap = [];
  }

  at(t, fn, label = "") {
    const item = { t: Math.max(t, this.t), seq: this.seq++, fn, label };
    const h = this.heap;
    h.push(item);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (Clock.less(h[p], h[i])) break;
      [h[p], h[i]] = [h[i], h[p]];
      i = p;
    }
  }

  after(ms, fn, label) {
    this.at(this.t + ms, fn, label);
  }

  static less(a, b) {
    return a.t < b.t || (a.t === b.t && a.seq < b.seq);
  }

  pop() {
    const h = this.heap;
    const top = h[0];
    const last = h.pop();
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && Clock.less(h[l], h[m])) m = l;
        if (r < h.length && Clock.less(h[r], h[m])) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i], h[m]];
        i = m;
      }
    }
    return top;
  }

  async run(until, maxEvents = 20000) {
    let n = 0;
    while (this.heap.length && n < maxEvents) {
      if (this.heap[0].t > until) break;
      const ev = this.pop();
      this.t = ev.t;
      await ev.fn();
      n += 1;
    }
    return n;
  }
}

/**
 * The network profiles. Each says, per hop: how long a message takes, how often it is lost
 * or doubled, and whether held messages are stored and forwarded (a DTN bundle in custody)
 * or simply lost (the sender's outbox retries).
 *
 *   normal   city LTE/Wi-Fi: sub-second to seconds, rare loss, short partitions.
 *   rural    one bar: seconds to minutes, a third of messages lost, long dead spots.
 *   drawer   normal, but one phone is switched off in a drawer for a week, then wakes.
 *   mars     the relay is on Earth: 3-22 min one way, and a ~14 day solar conjunction when
 *            nothing gets through; bundles are held by custody relays (RFC 9171 style),
 *            forwarded when the link returns, and sometimes delivered twice.
 */
export const PROFILES = {
  normal: { delay: [50, 2500], drop: 0.01, dup: 0.01, dtn: false, poll: 60000, retry: 20000, partitionChance: 0.15, partitionMs: [5 * MIN, 60 * MIN], horizon: 3 * DAY },
  rural: { delay: [2000, 8 * MIN], drop: 0.35, dup: 0.05, dtn: false, poll: 2 * MIN, retry: 60000, partitionChance: 0.7, partitionMs: [10 * MIN, 3 * HOUR], horizon: 4 * DAY },
  drawer: { delay: [50, 2500], drop: 0.01, dup: 0.01, dtn: false, poll: 60000, retry: 20000, partitionChance: 0.1, partitionMs: [5 * MIN, 30 * MIN], drawerMs: 7 * DAY, horizon: 10 * DAY },
  mars: { delay: [3 * MIN, 22 * MIN], drop: 0, dup: 0.1, dtn: true, poll: 10 * MIN, retry: 50 * MIN, partitionChance: 0, partitionMs: [0, 0], blackoutMs: [13 * DAY, 15 * DAY], horizon: 20 * DAY },
};

/**
 * The network between parties. A hop is down during a partition, while a party is off
 * (crashed, in a drawer, vanished) or during the conjunction. Physical hand-offs (the
 * driver at the kitchen's door, at the shelter's door) don't use it.
 */
export class Net {
  constructor(clock, profile, r, trace) {
    this.clock = clock;
    this.p = profile;
    this.r = r;
    this.trace = trace;
    this.partitions = [];
    this.off = new Map();
    this.blackout = null;
    this.delayBase = r.float(profile.delay[0], profile.delay[1]);
    this.sent = 0;
    this.delivered = 0;
    this.dropped = 0;
    this.duplicated = 0;
  }

  down(a, b, t) {
    if (this.blackout && t >= this.blackout[0] && t < this.blackout[1]) return true;
    for (const [party, until] of this.off) {
      if ((party === a || party === b) && (until === Infinity || t < until)) return true;
    }
    return this.partitions.some((p) => t >= p.from && t < p.to && ((p.a === a && p.b === b) || (p.a === b && p.b === a) || (p.a === a && p.b === "*") || (p.a === b && p.b === "*")));
  }

  // When a hop that is down comes back: the latest end among what blocks it now.
  upAgain(a, b, t) {
    let end = t;
    if (this.blackout && t >= this.blackout[0] && t < this.blackout[1]) end = Math.max(end, this.blackout[1]);
    for (const [party, until] of this.off) if ((party === a || party === b) && t < until) end = Math.max(end, until);
    for (const p of this.partitions) if (t >= p.from && t < p.to && ((p.a === a && p.b === b) || (p.a === b && p.b === a) || (p.a === a && p.b === "*") || (p.a === b && p.b === "*"))) end = Math.max(end, p.to);
    return end;
  }

  delay() {
    if (this.p.dtn) {
      // One light-time per run (it changes over months, not hours), plus queueing.
      return this.delayBase + this.r.float(0, 60000);
    }
    const [lo, hi] = this.p.delay;
    // Mostly quick, a long tail: the square of a uniform leans low.
    const u = this.r.next();
    return lo + u * u * (hi - lo);
  }

  /**
   * Send one message. deliver runs at the receiver, or never.
   */
  send(from, to, what, deliver) {
    this.sent += 1;
    const t = this.clock.t;
    const copies = this.r.chance(this.p.dup) ? 2 : 1;
    if (copies === 2) this.duplicated += 1;
    for (let c = 0; c < copies; c += 1) {
      if (this.r.chance(this.p.drop)) {
        this.dropped += 1;
        continue;
      }
      let arrive = t + this.delay() + c * this.r.float(0, this.p.dtn ? 6 * HOUR : 2 * MIN);
      if (this.down(from, to, t) || this.down(from, to, arrive)) {
        if (!this.p.dtn) {
          this.dropped += 1;
          continue;
        }
        // Held in custody at a relay node, forwarded when the hop returns.
        const back = this.upAgain(from, to, Math.max(t, arrive));
        arrive = this.upAgain(from, to, back) + this.delay();
      }
      this.clock.at(arrive, async () => {
        if (this.off.get(to) === Infinity || (this.off.has(to) && this.clock.t < this.off.get(to))) {
          this.dropped += 1;
          return;
        }
        this.delivered += 1;
        await deliver();
      }, `${from}->${to} ${what}`);
    }
  }
}

/**
 * Short names for keys and chains in a printed history.
 */
export function short(text) {
  return typeof text === "string" ? text.slice(0, 6) : String(text);
}

export async function chainId(chain) {
  return Custody.hash(chain[0]);
}

export async function linkHashes(chain) {
  const out = [];
  for (const link of chain) out.push(await Custody.hash(link));
  return out;
}

/**
 * Whether chain b starts with every link of chain a.
 */
export async function extendsChain(b, a) {
  if (!Array.isArray(a) || !Array.isArray(b) || b.length < a.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i]) && (await Custody.hash(a[i])) !== (await Custody.hash(b[i]))) return false;
  }
  return true;
}
