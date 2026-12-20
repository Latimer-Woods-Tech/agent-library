// The city's engine room: a seeded random source, device keys made from the seed, a
// discrete-event clock and the network profiles. No protocol rules live here: the city calls
// the real custody.js, exchange.js, slips.js and relay.js for every record and every check.
//
// Copied in spirit from protocol/tests/sim/core.mjs (the survival simulator), so a city and a
// simulated history replay the same way: the same seed gives the same keys, the same events
// in the same order, and so the same signatures.
//
// No DOM code: the page and the node tests run it the same way.
import { Custody } from "./custody.js";
import { Ed25519 } from "./ed25519.js";
import * as noble from "./noble-ed25519.js";

export const MIN = 60000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/**
 * mulberry32: a small seeded generator, the same numbers on every machine.
 *
 * :param seed: A 32-bit number.
 * :return: {next, float(lo, hi), int(lo, hi), chance(p), pick(list)}.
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
 *
 * :param parts: Anything with a string form.
 * :return: The seed.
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

/**
 * Bytes from a seed, for codes that would be random on a real device (a door's one-time
 * code), so a replayed city shows the same codes.
 *
 * :param r: A generator from rng().
 * :param n: How many bytes.
 * :return: A Uint8Array.
 */
export function seededBytes(r, n) {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) bytes[i] = Math.floor(r.next() * 256);
  return bytes;
}

const PKCS8_ED25519 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

/**
 * A device key made from a seed, in the shape Custody.newDeviceKey returns. Where this
 * browser signs Ed25519 itself the private half is imported and not extractable; where it
 * can't (ed25519.js), the vendored noble code makes the same key from the same 32 bytes, so
 * a city replays with the same keys in every browser.
 *
 * :param seed: A 32-bit seed.
 * :return: A promise of {privateKey, publicKey, public_x}.
 */
export async function seededKey(seed) {
  const secret = seededBytes(rng(mix("key", seed)), 32);
  const subtle = globalThis.crypto.subtle;
  try {
    const bytes = new Uint8Array(PKCS8_ED25519.length + 32);
    bytes.set(PKCS8_ED25519);
    bytes.set(secret, PKCS8_ED25519.length);
    const exportable = await subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, true, ["sign"]);
    const jwk = await subtle.exportKey("jwk", exportable);
    const privateKey = await subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, false, ["sign"]);
    const publicKey = await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, true, ["verify"]);
    return { privateKey, publicKey, public_x: jwk.x };
  } catch {
    // The fallback can't import a private key: make the fallback's own key shape from the
    // same secret bytes.
    const pub = await noble.getPublicKeyAsync(secret);
    return { privateKey: Ed25519.key("private", pub, secret, ["sign"]), publicKey: Ed25519.key("public", pub, null, ["verify"]), public_x: Custody.toBase64Url(pub) };
  }
}

/**
 * A discrete-event clock: events run in time order, one at a time, each awaited before the
 * next, so the party acting can set its own clock into the shared Custody.now first.
 */
export class Clock {
  constructor(start) {
    this.t = start;
    this.seq = 0;
    this.heap = [];
  }

  /**
   * Run fn at time t (never in the past).
   *
   * :param t: Milliseconds since the epoch.
   * :param fn: An async function.
   */
  at(t, fn) {
    const item = { t: Math.max(t, this.t), seq: this.seq++, fn };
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

  after(ms, fn) {
    this.at(this.t + ms, fn);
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

  /**
   * Run every event up to a time, then stop the clock there.
   *
   * :param until: Milliseconds since the epoch.
   * :param maxEvents: At most this many events (the page's frame budget).
   * :return: A promise of the events run.
   */
  async run(until, maxEvents = Infinity) {
    let n = 0;
    while (this.heap.length && this.heap[0].t <= until && n < maxEvents) {
      const ev = this.pop();
      this.t = ev.t;
      await ev.fn();
      n += 1;
    }
    if (!this.heap.length || this.heap[0].t > until) {
      this.t = Math.max(this.t, until);
    }
    return n;
  }
}

/**
 * The network profiles, per hop between a phone and the relay: how long a message takes, how
 * often it is lost or doubled, and whether a message held while the hop is down is kept and
 * sent on later (a DTN bundle in custody) or lost (the phone's outbox tries again).
 *
 *   normal  city LTE or Wi-Fi: sub-second to seconds, rare loss.
 *   rural   one bar: seconds to minutes, a third of messages lost.
 *   mars    the relay is on Earth: 3 to 22 minutes one way, bundles held and sent on, now
 *           and then delivered twice.
 */
export const PROFILES = {
  normal: { delay: [50, 2500], drop: 0.01, dup: 0.01, dtn: false, retry: 20000 },
  rural: { delay: [2000, 8 * MIN], drop: 0.35, dup: 0.05, dtn: false, retry: 60000 },
  mars: { delay: [3 * MIN, 22 * MIN], drop: 0, dup: 0.1, dtn: true, retry: 50 * MIN },
};

/**
 * The network between the phones and the relay. Physical hand-offs (the driver at a door)
 * don't use it. A hop is down while the relay is down, while a phone is off, or during a
 * blackout.
 */
export class Net {
  /**
   * :param clock: The Clock.
   * :param r: A generator from rng().
   */
  constructor(clock, r) {
    this.clock = clock;
    this.r = r;
    this.profile = "normal";
    this.relayDown = false;
    this.blackout = null;
    this.off = new Map();
    this.marsLight = r.float(3 * MIN, 22 * MIN);
    this.sent = 0;
    this.delivered = 0;
    this.dropped = 0;
    this.held = 0;
  }

  /**
   * Whether a phone is switched off at a time.
   */
  isOff(party, t = this.clock.t) {
    return this.off.has(party) && t < this.off.get(party);
  }

  down(party, t) {
    return this.relayDown || this.isOff(party, t) || (this.blackout && t >= this.blackout[0] && t < this.blackout[1]);
  }

  // When a hop that is down for a blackout or a phone off comes back. A relay that is down
  // comes back when someone brings it back, so a bundle for it waits for that.
  upAgain(party, t) {
    let end = t;
    if (this.blackout && t >= this.blackout[0] && t < this.blackout[1]) end = Math.max(end, this.blackout[1]);
    if (this.isOff(party, t)) end = Math.max(end, this.off.get(party));
    return end;
  }

  delay() {
    const p = PROFILES[this.profile];
    if (p.dtn) {
      // One light-time (it changes over months, not hours), plus queueing.
      return this.marsLight + this.r.float(0, 60000);
    }
    // Mostly quick, a long tail: the square of a uniform leans low.
    const u = this.r.next();
    return p.delay[0] + u * u * (p.delay[1] - p.delay[0]);
  }

  /**
   * Send one message between a phone and the relay. deliver runs at the far end, or never.
   *
   * :param party: The phone's id (the near end).
   * :param deliver: An async function run when the message arrives.
   */
  send(party, deliver) {
    const p = PROFILES[this.profile];
    this.sent += 1;
    const t = this.clock.t;
    const copies = this.r.chance(p.dup) ? 2 : 1;
    for (let c = 0; c < copies; c += 1) {
      if (this.r.chance(p.drop)) {
        this.dropped += 1;
        continue;
      }
      let arrive = t + this.delay() + c * this.r.float(0, p.dtn ? HOUR : 2 * MIN);
      if (this.down(party, t) || this.down(party, arrive)) {
        if (!p.dtn || this.relayDown) {
          this.dropped += 1;
          continue;
        }
        // Held at a custody node, sent on when the hop returns.
        this.held += 1;
        arrive = this.upAgain(party, Math.max(t, arrive)) + this.delay();
      }
      this.clock.at(arrive, async () => {
        if (this.relayDown || this.isOff(party)) {
          this.dropped += 1;
          return;
        }
        this.delivered += 1;
        await deliver();
      });
    }
  }
}
