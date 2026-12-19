// Chain of custody: the record that travels with a lot from the kitchen's door to a
// receiver's, with no server. Link 0 is the donor's signed ticket (slip v1, unchanged).
// Each later link names the hash of the link before it, says what happened, and is signed
// with the Ed25519 key of the device that did it. The chain is the message: it can travel by
// agent call, QR code or paste, through untrusted hands, because any edit, reordering or
// dropped link breaks a hash or a signature.
//
// What it proves: the links after the ticket came in this order from the devices named, and
// nothing was changed. The driver's links all come from the device that accepted the run.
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
    accepted: { by: "driver", after: ["ticket", "offered"] },
    picked_up: { by: "driver", after: ["accepted"] },
    checkpoint: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short"] },
    rerouted: { by: "driver", after: ["accepted", "picked_up", "checkpoint", "rerouted", "short"] },
    received: { by: "destination", after: ["picked_up", "checkpoint", "rerouted", "short"] },
    refused: { by: "destination", after: ["picked_up", "checkpoint", "rerouted", "short"] },
    // Loss. The donor withdraws a lot that no longer exists before it leaves the door; the
    // driver records a lot lost on the way, or part of it ("short", with the portions left).
    withdrawn: { by: "donor", after: ["ticket", "offered", "accepted"] },
    lost: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short"] },
    short: { by: "driver", after: ["picked_up", "checkpoint", "rerouted", "short"] },
  },
  final: ["received", "refused", "withdrawn", "lost"],
  max_links: 40,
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
      const keys = Object.keys(value).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${Custody.canonical(value[k])}`).join(",")}}`;
    }
    return JSON.stringify(value);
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
    return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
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

  /**
   * Check one link's signature against the key it names.
   *
   * :param link: A link after the ticket.
   * :return: A promise of true when the signature verifies.
   */
  static async signatureOk(link) {
    try {
      const { sig, ...body } = link;
      const key = await globalThis.crypto.subtle.importKey("raw", Custody.fromBase64Url(body.key), { name: "Ed25519" }, false, ["verify"]);
      return await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, Custody.fromBase64Url(sig), encoder.encode(Custody.canonical(body)));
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
   *     data, else null)} or {ok: false, code, at_link, reason}.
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
    for (let i = 1; i < chain.length; i += 1) {
      const link = chain[i];
      const rule = RULES.events[link?.event];
      if (!rule || link.v !== RULES.version) {
        return fail("bad_link", i, `Link ${i} is not a custody link this site knows.`);
      }
      if (link.prev !== (await Custody.hash(chain[i - 1]))) {
        return fail("broken_chain", i, `Link ${i} doesn't follow link ${i - 1}: something was changed, removed or reordered.`);
      }
      if (!(await Custody.signatureOk(link))) {
        return fail("bad_signature", i, `Link ${i}'s signature doesn't match its contents.`);
      }
      if (RULES.final.includes(previous) || !rule.after.includes(previous)) {
        return fail("bad_order", i, `"${link.event}" can't come after "${previous}".`);
      }
      const at = Date.parse(link.at);
      if (!(at >= lastAt) || at > nowMs + RULES.max_skew_ms) {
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
          destination = typeof link.data?.to === "string" ? link.data.to : offeredTo;
          if (!destination || (offeredTo && destination !== offeredTo)) {
            return fail("bad_link", i, offeredTo ? `This lot was offered to ${offeredTo}; a driver takes it there, or signs a reroute.` : "Accepting a run names the receiver's site.");
          }
        } else if (link.key !== driverKey) {
          return fail("wrong_signer", i, `Link ${i} was signed by a different device from the one that accepted the run.`);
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
          if (!Number.isInteger(left) || left < 1 || (portionsLeft !== null && left >= portionsLeft) || typeof link.data?.reason !== "string") {
            return fail("bad_link", i, "A short delivery says how many portions are left (fewer than before, at least 1) and why.");
          }
          portionsLeft = left;
        }
        if (link.event === "checkpoint" && link.data?.temp_c !== undefined) {
          readings.push({ at: link.at, temp_c: link.data.temp_c, source: link.data.source === "sensor" ? "sensor" : "manual" });
        }
      }
      if (rule.by === "destination") {
        if (link.key === driverKey || link.key === offerKey) {
          return fail("wrong_signer", i, "The receiver signs with its own device, not the driver's or the donor's.");
        }
        if (receiverKey && link.key !== receiverKey) {
          return fail("wrong_signer", i, "Only the receiver's device named in the offer can sign how the run ended.");
        }
        if (link.data?.site !== destination) {
          return fail("wrong_destination", i, `This run is going to ${destination}, not ${link.data?.site}.`);
        }
      }
      previous = link.event;
      lastAt = at;
    }
    return { ok: true, state: previous, destination: destination, driver_key: driverKey, offered_to: offeredTo, kind: Array.isArray(offer?.kind) ? offer.kind : null, portions: Number.isInteger(offer?.portions) ? offer.portions : null, last_at: chain.length > 1 ? chain[chain.length - 1].at : null, readings: readings, portions_left: portionsLeft, receiver_key: receiverKey, receiver_named_by: receiverNamedBy, ended: RULES.final.includes(previous) ? chain[chain.length - 1].data : null };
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
   * reading. A reading can only shorten a lot's life, never extend it.
   *
   * :param tags: The lot's tags from the donor's catalog ("hot", "cold", ...).
   * :param readings: From verify().
   * :return: {ok: true} or {ok: false, code: "temperature_breach", reason}.
   */
  static temperatureOk(tags, readings) {
    for (const reading of readings) {
      const t = Number(reading.temp_c);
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
