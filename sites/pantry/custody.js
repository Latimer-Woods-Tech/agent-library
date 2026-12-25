// Chain of custody: the record that travels with a lot from the kitchen's door to a
// receiver's, with no server. Link 0 is the donor's signed ticket (slip v1, unchanged).
// Each later link names the hash of the link before it, says what happened, and is signed
// with the Ed25519 key of the device that did it. The chain is the message: it can travel by
// agent call, QR code or paste, through untrusted hands, because any edit, reordering or
// dropped link breaks a hash or a signature.
//
// What it proves: the links after the ticket came in this order from the devices named, and
// nothing was changed. The driver's links all come from the device that holds the run: the one that
// accepted it, or the one it was handed on to (handed_on, took_over).
// What it doesn't prove: which organization owns a device key. A real deployment would list
// staff device keys in each organization's agent-manifest.json, as the donor's ticket key is
// listed now. The donor's own door can check its own device's links, which is what makes an
// offer exclusive.
//
// The temperature rule is this demo's rule, not food-safety advice.
//
// Shared byte for byte by every food-rescue site. No DOM code: device keys come from a key
// store the page gives (IndexedDB in a browser, memory in tests).

// --- CUSTODY RULES ---------------------------------------------------------------------
const RULES = {
  version: 1,
  // The events, who signs each, and which events may come right before it.
  events: {
    offered: { by: "donor", after: ["ticket"] },
    accepted: { by: "driver", after: ["ticket", "offered", "released"] },
    picked_up: { by: "driver", after: ["accepted"] },
    checkpoint: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short", "took_over"] },
    rerouted: { by: "driver", after: ["accepted", "picked_up", "checkpoint", "rerouted", "short", "took_over"] },
    received: { by: "destination", after: ["picked_up", "checkpoint", "rerouted", "short", "took_over"] },
    refused: { by: "destination", after: ["picked_up", "checkpoint", "rerouted", "short", "took_over"] },
    // Loss. The donor withdraws a lot that no longer exists before it leaves the door; the
    // driver records a lot lost on the way, or part of it ("short", with the portions left).
    withdrawn: { by: "donor", after: ["ticket", "offered", "accepted", "released"] },
    lost: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short", "took_over"] },
    short: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short", "took_over"] },
    // Changing hands. Before the pickup, the driver gives the run back ("released") and anyone
    // may accept it again. On the way, the driver hands the lot on to one other phone, naming
    // its device key ("handed_on", data.to_key), and only that phone can take it over; from
    // "took_over" on, the driver's links come from the new phone. Until then the first driver
    // still holds the lot, and may name another phone instead.
    released: { by: "driver", after: ["accepted"] },
    handed_on: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short", "took_over", "handed_on"] },
    took_over: { by: "driver", after: ["handed_on"] },
    // What a lot is worth to the couriers who carry it: the donor's offer may carry
    // value: {credits}, a whole number in the co-op's own unit (not money; the record never
    // converts it). A phone handing a lot on may name share: the per-mille of what is still to
    // be earned that it keeps; the phone taking over signs after it, so both agreed. Who
    // earns what is credit.js's to count; the chain only carries the numbers.
    // After the end: the receiver found something wrong once the lot was inside (opened it
    // that night). It doesn't undo the run; the kitchen sees it on the run's record.
    problem: { by: "destination", after: ["received"] },
  },
  final: ["received", "refused", "withdrawn", "lost"],
  // Events that may follow a final one, once each, without changing how the run ended.
  after_final: ["problem"],
  problem_hours: 24,
  problem_reasons: ["wrong_contents", "spoiled", "fewer_portions", "packaging_damaged", "other"],
  // A bag code: what the donor writes on the bag, which the receiver types at its door.
  bag_letters: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789",
  bag_length: 4,
  max_links: 40,
  // A donor splitting one lot between sites offers each share as its own part.
  max_parts: 20,
  max_credits: 10000,
  share_scale: 1000,
  // Events a run may still end on: once the ticket's due_at passes, a run not ended this way has
  // lapsed. Its food is past safe, and a pickup the door refused has nothing true left to sign.
  ended: ["received", "refused", "withdrawn", "lost", "problem"],
  // How far a link's time may run ahead of the checker's clock.
  max_skew_ms: 5 * 60000,
  // The demo's temperature rule, in degrees Celsius.
  chilled_max_c: 5,
  hot_min_c: 57,
};
// --- END CUSTODY RULES -----------------------------------------------------------------

// Signs Ed25519 where this browser's WebCrypto can't (see ed25519.js).
import "./ed25519.js";

const encoder = new TextEncoder();

/**
 * Builds, signs and checks custody chains.
 */
export class Custody {
  static RULES = RULES;

  /**
   * The clock, replaceable in tests.
   *
   * :return: Milliseconds since the epoch.
   */
  static now() {
    return Date.now();
  }

  /**
   * Serialize a value with object keys sorted, so equal links always hash equally.
   *
   * :param value: Any JSON value.
   * :return: The canonical JSON text.
   */
  static canonical(value) {
    if (Array.isArray(value)) {
      return `[${value.map(Custody.canonical).join(",")}]`;
    }
    if (value && typeof value === "object") {
      // As JSON reads it back: a key with no value isn't there, so it isn't hashed either.
      const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${Custody.canonical(value[k])}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
  }

  /**
   * A link's time: only UTC written as toISOString writes it (seconds, optional
   * milliseconds, "Z"), so every verifier reads the same instant whatever its engine or zone.
   *
   * :param text: The time as written.
   * :return: Milliseconds since the epoch, or NaN.
   */
  static time(text) {
    if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(text)) {
      return NaN;
    }
    const ms = Date.parse(text);
    // No February 30th or 24:00: the date must be the one written.
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === text.slice(0, 19) ? ms : NaN;
  }

  /**
   * SHA-256 of a link's canonical text, as hex.
   *
   * :param link: A link, or the ticket.
   * :return: A promise of the hex digest.
   */
  static async hash(link) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(Custody.canonical(link)));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Whether a value looks like a device's public key (32 bytes, base64url).
   *
   * :param value: Anything.
   * :return: True or false.
   */
  static isKey(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
      return false;
    }
    // One spelling per key: role checks compare keys as text, so a key that decodes to the
    // same bytes under another spelling would be a second signer with the same key.
    const bytes = Custody.fromBase64Url(value);
    if (Custody.toBase64Url(bytes) !== value) {
      return false;
    }
    // No point of small order, and no encoding of y at or above p. Anyone can sign as such a
    // key: Node's own Ed25519 accepts a trivial signature by the identity point over any message.
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    if (Custody.WEAK_KEYS.has(hex)) {
      return false;
    }
    return !((bytes[31] & 0x7f) === 0x7f && bytes.subarray(1, 31).every((b) => b === 0xff) && bytes[0] >= 0xed);
  }

  // The eight points of order dividing 8, and the two whose x is 0 written with the sign bit set.
  static WEAK_KEYS = new Set([
    "0100000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000080",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0000000000000000000000000000000000000000000000000000000000000080",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  ]);

  /**
   * Whether a value is a signature in its one spelling: 64 bytes, base64url, no padding.
   *
   * :param value: Anything.
   * :return: True or false.
   */
  static isSignature(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{86}$/.test(value) && Custody.toBase64Url(Custody.fromBase64Url(value)) === value;
  }

  static toBase64Url(bytes) {
    let text = "";
    for (const byte of new Uint8Array(bytes)) {
      text += String.fromCharCode(byte);
    }
    return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }

  static fromBase64Url(text) {
    const padded = String(text).replaceAll("-", "+").replaceAll("_", "/");
    return Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) => c.charCodeAt(0));
  }

  /**
   * A new bag code, from letters that can't be read as one another (no I, O, 0 or 1).
   *
   * :return: The code, e.g. "K7Q2".
   */
  static bagCode() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(RULES.bag_length));
    return [...bytes].map((b) => RULES.bag_letters[b % RULES.bag_letters.length]).join("");
  }

  /**
   * A code as typed at a door, in the form the record holds: capitals, no spaces.
   */
  static normalBag(text) {
    return String(text ?? "").toUpperCase().replace(/[\s-]/g, "");
  }

  static isBagCode(value) {
    return typeof value === "string" && value.length === RULES.bag_length && [...value].every((c) => RULES.bag_letters.includes(c));
  }

  /**
   * Make a device key: Ed25519, its private half not extractable.
   *
   * :return: A promise of {privateKey, publicKey, public_x}, public_x being the public
   *     key's base64url bytes as written into links.
   */
  static async newDeviceKey() {
    const pair = await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    const raw = await globalThis.crypto.subtle.exportKey("raw", pair.publicKey);
    return { privateKey: pair.privateKey, publicKey: pair.publicKey, public_x: Custody.toBase64Url(raw) };
  }

  /**
   * This device's key from the page's key store, made on first use.
   *
   * :param store: {get(): Promise<key|null>, put(key): Promise}. In a browser, IndexedDB,
   *     which keeps a non-extractable key without ever exposing its private bytes.
   * :return: A promise of the device key.
   */
  static async deviceKey(store) {
    const saved = await store.get();
    if (saved?.privateKey && saved?.public_x) {
      return saved;
    }
    const key = await Custody.newDeviceKey();
    await store.put(key);
    return key;
  }

  /**
   * A key store that lasts until the page closes (tests, or a browser with no IndexedDB).
   *
   * :return: {get, put}.
   */
  static memoryKeyStore() {
    let saved = null;
    return { get: async () => saved, put: async (key) => { saved = key; } };
  }

  /**
   * This browser's key store for one role ("donor", "driver", "receiver"): IndexedDB, which
   * keeps a non-extractable key across visits. Falls back to memory if IndexedDB is blocked.
   *
   * :param role: The role, so one browser can hold a key for each.
   * :return: {get, put}.
   */
  static browserKeyStore(role) {
    const memory = Custody.memoryKeyStore();
    const open = () => new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open("rescue-custody", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("keys");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const run = async (mode, use) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = use(db.transaction("keys", mode).objectStore("keys"));
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      });
    };
    return {
      get: () => run("readonly", (keys) => keys.get(role)).catch(() => memory.get()),
      put: (key) => run("readwrite", (keys) => keys.put(key, role)).catch(() => memory.put(key)),
    };
  }

  /**
   * Add one signed link to a chain.
   *
   * :param chain: The chain so far: the ticket, then links.
   * :param event: One of RULES.events.
   * :param data: The event's facts, plain JSON: never names, only sites, times and readings.
   * :param key: The signing device's key.
   * :return: A promise of the longer chain. The chain given is not changed.
   */
  static async append(chain, event, data, key) {
    if (!Object.hasOwn(RULES.events, event)) {
      throw new Error(`Unknown custody event "${event}".`);
    }
    const body = {
      v: RULES.version,
      prev: await Custody.hash(chain[chain.length - 1]),
      event: event,
      at: new Date(Custody.now()).toISOString(),
      data: data ?? {},
      key: key.public_x,
    };
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(Custody.canonical(body)));
    return [...chain, { ...body, sig: Custody.toBase64Url(signature) }];
  }

  // Links whose signature checked out, by the hash of the whole link (signature and key
  // included), so a chain read again (each listing, each door, each tick of the city) checks only
  // its new links. Only successes are kept: a changed link has another hash and is checked
  // again, and a link that failed is never remembered as anything. Oldest used dropped first;
  // CHECKED_MAX holds a full room of runs (200 runs of 40 links).
  static checked = new Map();
  static CHECKED_MAX = 8192;

  /**
   * Check one link's signature against the key it names.
   *
   * :param link: A link after the ticket.
   * :param linkHash: Custody.hash(link), when the caller has just worked it out.
   * :return: A promise of true when the signature verifies.
   */
  static async signatureOk(link, linkHash = null) {
    try {
      const { sig, ...body } = link;
      if (!Custody.isKey(body.key) || !Custody.isSignature(sig)) {
        return false;
      }
      const id = linkHash ?? (await Custody.hash(link));
      if (Custody.checked.delete(id)) {
        Custody.checked.set(id, true);
        return true;
      }
      const key = await globalThis.crypto.subtle.importKey("raw", Custody.fromBase64Url(body.key), { name: "Ed25519" }, false, ["verify"]);
      const ok = await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, Custody.fromBase64Url(sig), encoder.encode(Custody.canonical(body)));
      if (ok === true) {
        Custody.checked.set(id, true);
        if (Custody.checked.size > Custody.CHECKED_MAX) {
          Custody.checked.delete(Custody.checked.keys().next().value);
        }
      }
      return ok;
    } catch {
      return false;
    }
  }

  /**
   * Check a whole chain: hashes, signatures, order, times, who signed, and where it's going.
   * The ticket itself (link 0) is checked by the caller against the donor's published key.
   *
   * :param chain: The ticket, then links.
   * :param options: donorKey (the donor's own device key, public_x, when the donor checks
   *     its own offer at its door).
   * :return: A promise of {ok: true, state, destination, driver_key, offered_to, kind and
   *     portions (from the donor's signed offer, else null), last_at, readings, portions_left (after a "short" link, else null),
   *     receiver_key and receiver_named_by ("donor", "driver" or null), ended (the final link's
   *     data, else null), bag (the offer's bag code, else null), received_portions (what the
   *     receiver counted, else null), problem ({reason, at} reported after received, else null)}
   *     or {ok: false, code, at_link, reason}.
   */
  static async verify(chain, options = {}) {
    const fail = (code, index, reason) => ({ ok: false, code: code, at_link: index, reason: reason });
    if (!Array.isArray(chain) || chain.length < 1 || typeof chain[0]?.slip_id !== "string") {
      return fail("bad_chain", 0, "A custody chain starts with the donor's signed ticket.");
    }
    if (chain.length > RULES.max_links) {
      return fail("too_long", RULES.max_links, `A chain holds at most ${RULES.max_links} links.`);
    }
    const nowMs = Custody.now();
    let previous = "ticket";
    // Links may come before the ticket's window opens (a run accepted at 5 for a 7 pm
    // pickup). The door, not the chain, refuses a pickup before the window.
    let lastAt = -Infinity;
    let driverKey = null;
    // Every phone that has held the run, and the one it was last handed on to.
    const drivers = new Set();
    let handedTo = null;
    let offeredTo = null;
    let offerKey = null;
    let offer = null;
    let destination = null;
    // The receiver's device key, when the offer or a reroute names one: only that device
    // can then sign received or refused. The donor names it from the receiver's own card;
    // on a reroute the driver names it, which proves less.
    let receiverKey = null;
    let receiverNamedBy = null;
    const readings = [];
    let portionsLeft = null;
    let ended = null;
    let problem = null;
    let prevHash = chain.length > 1 ? await Custody.hash(chain[0]) : null;
    for (let i = 1; i < chain.length; i += 1) {
      const link = chain[i];
      const rule = typeof link?.event === "string" && Object.hasOwn(RULES.events, link.event) ? RULES.events[link.event] : null;
      if (!rule || link.v !== RULES.version) {
        return fail("bad_link", i, `Link ${i} is not a custody link this site knows.`);
      }
      if (link.prev !== prevHash) {
        return fail("broken_chain", i, `Link ${i} doesn't follow link ${i - 1}: something was changed, removed or reordered.`);
      }
      // This link's hash: the next link's prev, and its name in the signature cache.
      prevHash = await Custody.hash(link).catch(() => null);
      if (prevHash === null || !(await Custody.signatureOk(link, prevHash))) {
        return fail("bad_signature", i, `Link ${i}'s signature doesn't match its contents.`);
      }
      if ((RULES.final.includes(previous) && !RULES.after_final.includes(link.event)) || !rule.after.includes(previous)) {
        return fail("bad_order", i, `"${link.event}" can't come after "${previous}".`);
      }
      if (link.event === "problem" && problem) {
        return fail("bad_order", i, "A run takes one problem report.");
      }
      const at = Custody.time(link.at);
      // Each device signs on its own clock: a link may read up to max_skew earlier than the
      // one before it, which another device signed, and never later than this verifier's now.
      if (!(at >= lastAt - RULES.max_skew_ms) || at > nowMs + RULES.max_skew_ms) {
        return fail("bad_time", i, `Link ${i}'s time ${link.at} runs backwards or into the future.`);
      }
      if (link.event === "offered") {
        if (typeof link.data?.to !== "string") {
          return fail("bad_link", i, "An offer names the receiver's site.");
        }
        if (options.donorKey && link.key !== options.donorKey) {
          return fail("not_our_offer", i, "This offer wasn't signed by this donor's own device.");
        }
        if (link.data.to_key !== undefined && !Custody.isKey(link.data.to_key)) {
          return fail("bad_link", i, "An offer's receiver key is a device key.");
        }
        if (link.data.bag !== undefined && !Custody.isBagCode(link.data.bag)) {
          return fail("bad_link", i, `A bag code is ${RULES.bag_length} of ${RULES.bag_letters}.`);
        }
        if (link.data.part !== undefined && !(Number.isInteger(link.data.part) && link.data.part >= 1 && link.data.part <= RULES.max_parts)) {
          return fail("bad_link", i, `A lot split between sites is offered in parts 1 to ${RULES.max_parts}.`);
        }
        if (link.data.portions !== undefined && !(Number.isInteger(link.data.portions) && link.data.portions >= 1)) {
          return fail("bad_link", i, "An offer counts its portions: a whole number, at least 1.");
        }
        const value = link.data.value;
        if (value !== undefined && !(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).join() === "credits" && Number.isInteger(value.credits) && value.credits >= 0 && value.credits <= RULES.max_credits)) {
          return fail("bad_link", i, `A lot's value is {credits}: a whole number from 0 to ${RULES.max_credits}, in the co-op's own unit.`);
        }
        offeredTo = link.data.to;
        offerKey = link.key;
        receiverKey = link.data.to_key ?? null;
        receiverNamedBy = receiverKey ? "donor" : null;
        offer = link.data;
      }
      if (link.event === "withdrawn") {
        if (typeof link.data?.reason !== "string" || !link.data.reason) {
          return fail("bad_link", i, "A withdrawal says why the lot is gone.");
        }
        if ((offerKey && link.key !== offerKey) || (options.donorKey && link.key !== options.donorKey) || link.key === driverKey) {
          return fail("wrong_signer", i, "Only the donor's device that offered the lot can withdraw it.");
        }
      }
      if (rule.by === "driver") {
        if (link.event === "accepted") {
          if (link.key === offerKey) {
            return fail("wrong_signer", i, "The donor's device can't also accept the run as driver.");
          }
          driverKey = link.key;
          drivers.add(link.key);
          destination = typeof link.data?.to === "string" ? link.data.to : offeredTo;
          if (!destination || (offeredTo && destination !== offeredTo)) {
            return fail("bad_link", i, offeredTo ? `This lot was offered to ${offeredTo}; a driver takes it there, or signs a reroute.` : "Accepting a run names the receiver's site.");
          }
        } else if (link.event === "took_over") {
          if (link.key !== handedTo) {
            return fail("wrong_signer", i, "Only the phone the driver handed the lot on to can take it over.");
          }
          driverKey = link.key;
          drivers.add(link.key);
        } else if (link.key !== driverKey) {
          return fail("wrong_signer", i, `Link ${i} was signed by a different device from the one that holds the run.`);
        }
        if (link.event === "released" && (typeof link.data?.reason !== "string" || !link.data.reason)) {
          return fail("bad_link", i, "Giving a run back says why.");
        }
        if (link.event === "handed_on") {
          const toKey = link.data?.to_key;
          if (!Custody.isKey(toKey) || toKey === driverKey || toKey === offerKey || toKey === receiverKey || (options.donorKey && toKey === options.donorKey) || typeof link.data?.reason !== "string" || !link.data.reason) {
            return fail("bad_link", i, "Handing a lot on names the other phone's device key (not this one's, the donor's or the receiver's) and says why.");
          }
          const share = link.data.share;
          if (share !== undefined && !(Number.isInteger(share) && share >= 0 && share <= RULES.share_scale)) {
            return fail("bad_link", i, `A handoff's share is the per-mille (0 to ${RULES.share_scale}) of the lot's credit the phone handing on keeps.`);
          }
          handedTo = link.data.to_key;
        }
        if (link.event === "rerouted") {
          if (typeof link.data?.to !== "string" || link.data.to === destination) {
            return fail("bad_link", i, "A reroute names a new receiver's site.");
          }
          if (link.data.to_key !== undefined && !Custody.isKey(link.data.to_key)) {
            return fail("bad_link", i, "A reroute's receiver key is a device key.");
          }
          destination = link.data.to;
          receiverKey = link.data.to_key ?? null;
          receiverNamedBy = receiverKey ? "driver" : null;
        }
        if (link.event === "lost" && (typeof link.data?.reason !== "string" || !link.data.reason)) {
          return fail("bad_link", i, "A loss says what happened.");
        }
        if (link.event === "short") {
          const left = link.data?.portions_left;
          if (!Number.isInteger(left) || left < 1 || (portionsLeft !== null && left >= portionsLeft) || typeof link.data?.reason !== "string" || !link.data.reason) {
            return fail("bad_link", i, "A short delivery says how many portions are left (fewer than before, at least 1) and why.");
          }
          portionsLeft = left;
        }
        if (link.event === "checkpoint" && link.data?.temp_c !== undefined) {
          readings.push({ at: link.at, temp_c: link.data.temp_c, source: link.data.source === "sensor" ? "sensor" : "manual" });
        }
      }
      if (rule.by === "destination") {
        if (drivers.has(link.key) || link.key === offerKey) {
          return fail("wrong_signer", i, "The receiver signs with its own device, not a driver's or the donor's.");
        }
        if (receiverKey && link.key !== receiverKey) {
          return fail("wrong_signer", i, "Only the receiver's device named in the offer can sign how the run ended.");
        }
        if (link.data?.site !== destination) {
          return fail("wrong_destination", i, `This run is going to ${destination}, not ${link.data?.site}.`);
        }
        if (link.event === "received") {
          if (offer?.bag && link.data.bag !== offer.bag) {
            return fail("wrong_bag", i, "Received names a different bag code from the kitchen's: it isn't this lot.");
          }
          const sent = portionsLeft ?? (Number.isInteger(offer?.portions) ? offer.portions : null);
          const counted = link.data.portions;
          if (counted !== undefined && (!Number.isInteger(counted) || counted < 1 || (sent !== null && counted > sent))) {
            return fail("bad_link", i, `Received counts at least 1 portion${sent !== null ? `, and no more than the ${sent} sent` : ""}.`);
          }
        }
        if (link.event === "problem") {
          const receivedLink = chain[i - 1];
          if (link.key !== receivedLink.key) {
            return fail("wrong_signer", i, "Only the device that signed received can report a problem.");
          }
          if (at > Custody.time(receivedLink.at) + RULES.problem_hours * 3600000) {
            return fail("too_late", i, `A problem is reported within ${RULES.problem_hours} hours of received.`);
          }
          if (!RULES.problem_reasons.includes(link.data?.reason)) {
            return fail("bad_link", i, `A problem is one of: ${RULES.problem_reasons.join(", ")}.`);
          }
          problem = { reason: link.data.reason, at: link.at };
          lastAt = Math.max(lastAt, at);
          continue;
        }
      }
      if (RULES.final.includes(link.event)) {
        ended = link.data;
      }
      previous = link.event;
      lastAt = Math.max(lastAt, at);
    }
    return { ok: true, state: previous, destination: destination, driver_key: driverKey, offered_to: offeredTo, kind: Array.isArray(offer?.kind) ? offer.kind : null, portions: Number.isInteger(offer?.portions) ? offer.portions : null, last_at: chain.length > 1 ? chain[chain.length - 1].at : null, lapsed: !RULES.ended.includes(previous) && Custody.time(chain[0].due_at) < nowMs, readings: readings, portions_left: portionsLeft, receiver_key: receiverKey, receiver_named_by: receiverNamedBy, ended: ended, bag: offer?.bag ?? null, received_portions: previous === "received" && Number.isInteger(ended?.portions) ? ended.portions : null, problem: problem };
  }

  /**
   * The name a door records a collected lot under: the lot and the day its food is safe until,
   * so tonight's lot is collected once whichever ticket or window it was offered on.
   *
   * :param ticket: The ticket (link 0).
   * :return: "item_id@YYYY-MM-DD".
   */
  static lotKey(ticket) {
    return `${ticket.item_id}@${String(ticket.due_at).slice(0, 10)}`;
  }

  /**
   * Proof that a donor offered one lot twice: two offers its one device key signed, for the
   * same lot key and part, that aren't the same offer. Each receiver holds a valid-looking
   * offer and one of them will meet a door that says "already collected"; with the proof,
   * both can see it before the drive. A run the donor withdrew isn't a second offer: it said
   * the lot was gone.
   *
   * :param a: A chain (or its first two links: the ticket and the offer).
   * :param b: Another.
   * :return: A promise of {lot_key, part, key, offers: [hash, hash]}, or null.
   */
  static async doubleOffer(a, b) {
    const offer = async (chain) => {
      if (!Array.isArray(chain) || chain[1]?.event !== "offered") {
        return null;
      }
      const prefix = await Custody.verify(chain.slice(0, 2));
      const whole = await Custody.verify(chain);
      if (!prefix.ok || (whole.ok && whole.state === "withdrawn")) {
        return null;
      }
      return { lot_key: Custody.lotKey(chain[0]), part: chain[1].data.part ?? 1, key: chain[1].key, hash: await Custody.hash(chain[1]) };
    };
    const [x, y] = [await offer(a), await offer(b)];
    if (!x || !y || x.key !== y.key || x.lot_key !== y.lot_key || x.part !== y.part || x.hash === y.hash) {
      return null;
    }
    return { lot_key: x.lot_key, part: x.part, key: x.key, offers: [x.hash, y.hash].sort() };
  }

  /**
   * What a receiver passes to the peers it knows (another shelter, another driver), so a double
   * offer can be seen where the relay can't reach: the ticket and the donor's offer, the same
   * two links the relay keeps under a lot key, and nothing a later link added (no driver key,
   * no readings). A run the receiver knows was withdrawn isn't passed on: it isn't an offer
   * any more. A peer runs doubleOffer on what it gets against each offer it holds.
   *
   * :param chain: A chain this receiver holds.
   * :return: A promise of [ticket, offered], or null.
   */
  static async offerOf(chain) {
    if (!Array.isArray(chain) || chain[1]?.event !== "offered" || chain.some((link) => link?.event === "withdrawn")) {
      return null;
    }
    const prefix = chain.slice(0, 2);
    return (await Custody.verify(prefix)).ok ? prefix : null;
  }

  /**
   * A one-time code for the door to show the driver. The driver's phone signs it into its
   * "picked_up" link, which a copied chain can't do: the phone's key can't be exported.
   *
   * :return: 16 random bytes as base64url.
   */
  static challenge() {
    return Custody.toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  }

  /**
   * The donor's door: hand over a lot only on a chain the donor offered from its own device,
   * ending in a pickup the accepting driver's phone signed over this door's code, for a lot
   * not already collected. The ticket's own signature and window are checked by the caller
   * (Library.openItem), as at any door.
   *
   * :param chain: The chain the driver shows.
   * :param options: donorKey (this donor's device key, public_x), challenge (the code this
   *     door showed), collected ({has(lot_key)}: the lots this door has handed over),
   *     withdrawn ({has(lot_key)}: the lots this donor has withdrawn, optional),
   *     vouched (true when the person at the door knows the receiver and takes a ticket the
   *     donor didn't offer: still the accepting phone's signature, still once).
   * :return: A promise of {ok: true, item_id, lot_key, destination, driver_key} or {ok: false, code,
   *     reason}.
   */
  static async doorCheck(chain, options) {
    const result = await Custody.verify(chain, { donorKey: options.donorKey });
    if (!result.ok) {
      return result;
    }
    if (result.state === "withdrawn" || (await options.withdrawn?.has(Custody.lotKey(chain[0])))) {
      return { ok: false, code: "withdrawn", reason: `${chain[0].item_id} is gone: this donor withdrew it. Nothing to collect here.` };
    }
    if (!result.offered_to && !options.vouched) {
      return { ok: false, code: "not_offered", reason: "This door hands over only lots this donor offered from its own page." };
    }
    const last = chain[chain.length - 1];
    if (result.state !== "picked_up" || last.data?.challenge !== options.challenge) {
      return { ok: false, code: "wrong_challenge", reason: "The driver's phone must sign the code this door is showing now." };
    }
    if (await options.collected.has(Custody.lotKey(chain[0]))) {
      return { ok: false, code: "already_collected", reason: `${chain[0].item_id} has already been collected.` };
    }
    return { ok: true, item_id: chain[0].item_id, lot_key: Custody.lotKey(chain[0]), destination: result.destination, driver_key: result.driver_key };
  }

  /**
   * The demo's temperature rule: a chilled lot above 5 °C, or a hot lot below 57 °C, at any
   * reading. A reading can only shorten a lot's life, never extend it. A reading that isn't a
   * finite number (null, "", [], false, "4") fails the rule: Number(null) is 0, which would
   * read as chilled.
   *
   * :param tags: The lot's tags from the donor's catalog ("hot", "cold", ...).
   * :param readings: From verify().
   * :return: {ok: true} or {ok: false, code: "temperature_breach", reason}.
   */
  static temperatureOk(tags, readings) {
    for (const reading of readings) {
      const t = typeof reading.temp_c === "number" && Number.isFinite(reading.temp_c) ? reading.temp_c : NaN;
      if (tags?.includes("cold") && !(t <= RULES.chilled_max_c)) {
        return { ok: false, code: "temperature_breach", reason: `A chilled lot read ${reading.temp_c} °C at ${reading.at}, above this demo's ${RULES.chilled_max_c} °C rule.` };
      }
      if (tags?.includes("hot") && !(t >= RULES.hot_min_c)) {
        return { ok: false, code: "temperature_breach", reason: `A hot lot read ${reading.temp_c} °C at ${reading.at}, below this demo's ${RULES.hot_min_c} °C rule.` };
      }
    }
    return { ok: true };
  }
}
