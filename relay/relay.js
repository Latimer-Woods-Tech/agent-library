// The relay: carries signed food-rescue records between phones that have never met. It
// stores and forwards; it can't forge. Every record is signed by the device that made it, and
// every site checks every record again itself (custody.js), so the relay is never trusted for
// what a record says, only for keeping it and for one ordering fact: the first phone to
// accept a run holds it.
//
// Records live in rooms. A room is one demo or one town: a random id, shared by QR code or
// link, gone after ROOM_DAYS. Whoever opens a room names the sites in it and gets one seat
// per site, a one-time token for that site's join link. The first device key to sign for a
// site's origin must bring its seat, and is then bound to that site (the kitchen tablet, the
// shelter's phone); only that key signs for that site in that room. That first write can
// also leave the hash of a recovery code: a new phone with the code takes the site over, and
// the room says so. A site that's in can make new seats for the sites that aren't yet.
//
// Neighbour exchanges (lend, ride, help, sale: protocol/exchange.js) use the same rule: append
// only, first acceptance holds, a lapsed one can be replaced. Their keys are people's, not
// sites', so they aren't bound to an origin; offers on a post are notes beside the chain.
//
// What is kept: custody chains, standing request cards and the donor's gone/collected marks.
// No names, phone numbers or locations: the same fixed lists the sites use. Cards die at
// their until time; chains and marks die with the room.
//
// No DOM code and no platform code: the store is given (memory in tests and the local
// server, a Durable Object in the Worker). Node 22 and Workers run it the same way.
import { Custody } from "../sites/kitchen/custody.js";
import { Slips } from "../sites/shelter/slips.js";
import { Exchange } from "../protocol/exchange.js";

// --- RELAY RULES -----------------------------------------------------------------------
const RULES = {
  // A room lives room_days past its last write, and never more than max_room_days.
  room_days: 7,
  max_room_days: 90,
  // A run accepted but not picked up in this time lapses: the lot can be offered again.
  lapse_minutes: 30,
  max_body_bytes: 64 * 1024,
  max_chains: 200,
  // Offers kept per lot key, part and donor key, across rooms, so a donor's second offer of a
  // lot can be shown: the first offer, and the first other one. Kept per donor key, so offers
  // other keys sign (anyone may sign an offer of a public ticket) can't push a donor's out.
  max_lot_offers: 2,
  // Chains whose verdict the relay remembers (see describe), across rooms.
  max_described: 4096,
  // How far ahead of the relay's clock an acceptance may be stamped when that stamp opens a
  // wave of the offer (offered.data.waves, minutes) that the relay's clock hasn't reached.
  wave_ahead_ms: 30000,
  max_cards: 50,
  max_marks: 500,
  // How far a signed card or mark's time may be from the relay's clock.
  max_skew_ms: 5 * 60000,
  marks: ["gone", "collected"],
  // Neighbour exchanges (protocol/exchange.js), and offers on each post.
  max_exchanges: 500,
  max_offers: 50,
  // A post's sealed words (see Exchange.words): one note per post, at most this many bytes.
  max_words_bytes: 4096,
  // Member cards (one per phone), private messages per exchange, and new room keys per room.
  max_members: 300,
  max_talk: 200,
  max_talk_bytes: 4096,
  max_room_keys: 100,
  // Reports sealed to the steward (see Exchange.report), and the posts the steward hid. A report
  // names nobody, so anyone can send one: they are kept outside the room's bytes (so they can't
  // fill it) and capped here, at most max_reports x max_report_bytes (480 KB) a room.
  max_reports: 40,
  max_report_bytes: 12 * 1024,
  max_hidden: 500,
  // The whole relay: rooms open at once, and the bytes one room may hold.
  max_open_rooms: 300,
  max_seats: 12,
  max_recovery_misses: 10,
  // Ten wrong codes lock a site's recovery for this long; then ten more tries.
  recovery_lock_minutes: 15,
  // Takeovers a room keeps a note of, per site: past that the oldest note goes.
  max_handovers: 20,
  // Takeover and new-links requests one room takes per route in max_skew_ms * 2. Only a
  // request that would be done counts, so a stranger's refused ones don't.
  max_nonces: 200,
  max_room_bytes: 2 * 1024 * 1024,
};
// --- END RELAY RULES -------------------------------------------------------------------

const encoder = new TextEncoder();
const ROOM = /^[a-z0-9]{8,32}$/;
const CHAIN_ID = /^[0-9a-f]{64}$/;
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/;
// A SHA-256 hash, base64url: what the relay keeps of seats and recovery codes.
const HASH = /^[A-Za-z0-9_-]{43}$/;

/**
 * The relay's request handler, over a store the platform gives.
 */
export class Relay {
  static RULES = RULES;

  /**
   * @param store {get(key), put(key, value), delete(key), list(prefix)}: async, values plain JSON.
   * @param options issuers: {origin: the site's published "slips" block}, the donors whose
   *     tickets this relay carries; now: the clock in milliseconds, replaceable in tests.
   */
  constructor(store, options = {}) {
    this.store = store;
    // One request at a time, whoever hosts the relay: two phones writing the same run at once
    // would otherwise both read the record held and both win.
    this.turn = Promise.resolve();
    this.issuers = options.issuers ?? {};
    this.now = options.now ?? (() => Date.now());
    // How long a signed record may take to reach this relay: 0 on one planet's internet. A
    // relay behind a slow link (a ship, a station, a phone in a drawer for a week) sets more,
    // and takes records signed that long ago. Nonces are kept as long, so none replays.
    this.maxTransitMs = Math.max(0, Number(options.max_transit_ms) || 0);
    // What describe found for the chains this relay stored, so a read doesn't check every link
    // of every run again (a full room is 200 runs of 41 links).
    this.described = new Map();
  }

  /**
   * Whether a record signed at atMs may arrive now: no more than max_skew ahead of this
   * clock, and no more than the transit time plus max_skew behind it.
   */
  fresh(atMs) {
    const now = this.now();
    return atMs <= now + RULES.max_skew_ms && atMs >= now - this.maxTransitMs - RULES.max_skew_ms;
  }

  /**
   * Answer one request.
   *
   * @param method "GET", "PUT", "POST" or "OPTIONS".
   * @param path The path, with any query string.
   * @param text The body as text, or "".
   * @return A promise of {status, body}: body is plain JSON.
   */
  handle(method, path, text = "") {
    const turn = this.turn.then(() => this.answer(method, path, text));
    this.turn = turn.catch(() => null);
    return turn;
  }

  async answer(method, path, text) {
    const fail = (status, code, reason, extra = {}) => ({ status: status, body: { ok: false, code: code, reason: reason, ...extra } });
    if (encoder.encode(text).length > RULES.max_body_bytes) {
      return fail(413, "too_big", `A record is at most ${RULES.max_body_bytes} bytes.`);
    }
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return fail(400, "bad_json", "The body is not JSON.");
      }
    }
    const url = new URL(path, "http://relay.invalid");
    const parts = url.pathname.split("/").filter(Boolean);
    if (method === "GET" && (url.pathname === "/health" || url.pathname === "/v1/health")) {
      return { status: 200, body: { ok: true } };
    }
    if (parts[0] !== "v1") {
      return fail(404, "not_found", "This relay answers /v1/ only.");
    }
    if (parts[1] === "rooms" && parts.length === 2 && method === "POST") {
      return this.openRoom(body);
    }
    if (parts[1] !== "rooms" || !ROOM.test(parts[2] ?? "")) {
      return fail(404, "not_found", "No such room path.");
    }
    const room = await this.room(parts[2]);
    if (!room) {
      return fail(404, "no_room", "This room doesn't exist or has ended. Open a new one.");
    }
    const what = parts.slice(3);
    const site = url.searchParams.get("site");
    if (method === "GET" && what.length === 0) {
      const keys = await this.keys(room.id);
      const invited = (await this.store.get(`${room.id}/invited`))?.sites ?? [];
      const handovers = (await this.store.list(`${room.id}/handover/`)).map((h) => ({ origin: h.origin, at: h.at }));
      return { status: 200, body: { ok: true, room: room.id, expires_at: room.expires_at, keys: keys, waiting: invited.filter((site) => !keys[site]), handovers: handovers, lapse_minutes: RULES.lapse_minutes } };
    }
    if (what[0] === "chains" && what.length === 1 && method === "GET") {
      return { status: 200, body: { ok: true, chains: await this.chainsFor(room.id, site) } };
    }
    if (what[0] === "chains" && what.length === 2 && CHAIN_ID.test(what[1])) {
      if (method === "GET") {
        const chain = await this.store.get(`${room.id}/chain/${what[1]}`);
        return chain ? { status: 200, body: { ok: true, ...(await this.describe(chain, room.id)), chain: chain } } : fail(404, "no_chain", "This room holds no such run.");
      }
      if (method === "PUT") {
        return this.putChain(room.id, what[1], body?.chain, body);
      }
    }
    if (what[0] === "exchanges" && what.length === 1 && method === "GET") {
      return { status: 200, body: { ok: true, exchanges: await this.exchangesFor(room.id, url.searchParams.get("key")) } };
    }
    if (what[0] === "exchanges" && what.length === 2 && CHAIN_ID.test(what[1])) {
      if (method === "GET") {
        const chain = await this.store.get(`${room.id}/exchange/${what[1]}`);
        return chain ? { status: 200, body: { ok: true, ...(await this.describeExchange(chain)), chain: chain } } : fail(404, "no_exchange", "This room holds no such exchange.");
      }
      if (method === "PUT") {
        return this.putExchange(room.id, what[1], body?.chain);
      }
    }
    if (what[0] === "offers" && what.length === 1 && CHAIN_ID.test(url.searchParams.get("post") ?? "")) {
      const post = url.searchParams.get("post");
      if (method === "GET") {
        return { status: 200, body: { ok: true, offers: await this.store.list(`${room.id}/offer/${post}|`) } };
      }
      if (method === "PUT") {
        return this.putOffer(room.id, post, body);
      }
    }
    if (what[0] === "words" && what.length === 1 && CHAIN_ID.test(url.searchParams.get("post") ?? "")) {
      const post = url.searchParams.get("post");
      if (method === "GET") {
        const note = await this.store.get(`${room.id}/words/${post}`);
        return note ? { status: 200, body: { ok: true, note: note } } : fail(404, "no_words", "This post has no sealed words here.");
      }
      if (method === "PUT") {
        return this.putWords(room.id, post, body);
      }
    }
    if (what[0] === "members" && what.length === 1) {
      if (method === "GET") {
        return { status: 200, body: { ok: true, members: await this.store.list(`${room.id}/member|`) } };
      }
      if (method === "PUT") {
        return this.putMember(room.id, body);
      }
    }
    if (what[0] === "talk" && what.length === 1 && CHAIN_ID.test(url.searchParams.get("post") ?? "")) {
      const post = url.searchParams.get("post");
      if (method === "GET") {
        const notes = await this.store.list(`${room.id}/talk/${post}|`);
        return { status: 200, body: { ok: true, talk: notes.sort((a, b) => a.at.localeCompare(b.at)) } };
      }
      if (method === "PUT") {
        return this.putTalk(room.id, post, body);
      }
    }
    if (what[0] === "room-keys" && what.length === 1) {
      if (method === "GET") {
        const notes = await this.store.list(`${room.id}/roomkey|`);
        return { status: 200, body: { ok: true, keys: notes.sort((a, b) => a.epoch - b.epoch) } };
      }
      if (method === "PUT") {
        return this.putRoomKey(room.id, body);
      }
    }
    if (what[0] === "reports" && what.length === 1) {
      if (method === "GET") {
        const notes = await this.store.list(`${room.id}/report|`);
        return { status: 200, body: { ok: true, reports: notes.sort((a, b) => a.at.localeCompare(b.at)) } };
      }
      if (method === "PUT") {
        return this.putReport(room.id, body);
      }
    }
    if (what[0] === "hidden" && what.length === 1) {
      if (method === "GET") {
        return { status: 200, body: { ok: true, hidden: await this.store.list(`${room.id}/hide|`) } };
      }
      if (method === "PUT") {
        return this.putHide(room.id, body);
      }
    }
    if (what[0] === "recover" && what.length === 1 && method === "POST") {
      return this.recover(room.id, body);
    }
    if (what[0] === "seats" && what.length === 1 && method === "POST") {
      return this.reissue(room.id, body);
    }
    if (what[0] === "cards" && what.length === 1) {
      if (method === "GET") {
        return { status: 200, body: { ok: true, cards: await this.cardsFor(room.id, site) } };
      }
      if (method === "PUT") {
        return this.putSigned(room.id, "card", body);
      }
    }
    if (what[0] === "marks" && what.length === 1) {
      if (method === "GET") {
        return { status: 200, body: { ok: true, marks: (await this.store.list(`${room.id}/mark/`)).filter((m) => !site || m.body.site === site) } };
      }
      if (method === "PUT") {
        return this.putSigned(room.id, "mark", body);
      }
    }
    return fail(405, "bad_method", `${method} isn't allowed here.`);
  }

  /**
   * Write a record into a room, keeping count of the room's bytes.
   *
   * :return: A promise of null when written, or a 413 answer when the room would be over
   *     max_room_bytes.
   */
  async keep(roomId, key, value) {
    const room = await this.store.get(`room/${roomId}`);
    const held = await this.store.get(key);
    const bytes = (room.bytes ?? 0) + encoder.encode(JSON.stringify(value)).length - (held ? encoder.encode(JSON.stringify(held)).length : 0);
    if (bytes > RULES.max_room_bytes) {
      return { status: 413, body: { ok: false, code: "room_full", reason: "This room holds as much as it can." } };
    }
    await this.store.put(key, value);
    // A room in use stays open: room_days from this write, up to max_room_days after it opened.
    const last = Date.parse(room.opened_at) + RULES.max_room_days * 86400000;
    const expires = Math.max(Date.parse(room.expires_at), Math.min(this.now() + RULES.room_days * 86400000, last));
    await this.store.put(`room/${roomId}`, { ...room, bytes: bytes, expires_at: new Date(expires).toISOString() });
    return null;
  }

  /**
   * Delete a value kept in a room, and give its bytes back.
   */
  async drop(roomId, key, held) {
    const room = await this.store.get(`room/${roomId}`);
    await this.store.delete(key);
    await this.store.put(`room/${roomId}`, { ...room, bytes: Math.max(0, (room.bytes ?? 0) - encoder.encode(JSON.stringify(held)).length) });
  }

  /**
   * Whether a request card holds only the fields a shelter's form sends: lists of ids and
   * whole numbers. There is nowhere to put a name, a phone number or a note.
   */
  static cardOk(card) {
    const ids = (list) => Array.isArray(list) && list.length <= 20 && list.every((value) => typeof value === "string" && /^[a-z0-9_-]{1,40}$/.test(value));
    const whole = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
    const fields = { takes: ids, diet: ids, avoid: ids, no_traces: (value) => value === true, portions: (value) => whole(value, 10000), min_minutes_left: (value) => whole(value, 1440) };
    return !!card && typeof card === "object" && !Array.isArray(card) && Object.entries(card).every(([name, value]) => Object.hasOwn(fields, name) && fields[name](value));
  }

  /**
   * Open a new room with a random id, and a seat for each site invited to it.
   *
   * A seat is a one-time token: a site's first device key in the room must bring it, so a key
   * nobody invited can't take a kitchen's place by signing for it first. Only the opener gets
   * the tokens, to hand out in each site's join link; the relay keeps their hashes.
   *
   * @param body: {sites: [origin, ...], steward?: device key}, or nothing for a room nobody
   *     signs in yet. A steward named here is the only one who may make a new room key, so
   *     nobody else can claim the room by sending one first.
   */
  async openRoom(body) {
    const sites = body?.sites ?? [];
    if (body?.steward !== undefined && !Custody.isKey(body.steward)) {
      return { status: 400, body: { ok: false, code: "bad_steward", reason: "A steward is a device's public key." } };
    }
    if (!Array.isArray(sites) || sites.length > RULES.max_seats || !sites.every((site) => typeof site === "string" && ORIGIN.test(site))) {
      return { status: 400, body: { ok: false, code: "bad_sites", reason: `Send {sites: [origin, ...]}, at most ${RULES.max_seats} origins like https://shelter.example.` } };
    }
    const open = (await this.store.list("room/")).filter((room) => Date.parse(room.expires_at) > this.now());
    if (open.length >= RULES.max_open_rooms) {
      return { status: 429, body: { ok: false, code: "relay_busy", reason: "The relay holds as many rooms as it can; try again later." } };
    }
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(10));
    const id = Array.from(bytes, (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
    const room = { id: id, opened_at: new Date(this.now()).toISOString(), expires_at: new Date(this.now() + RULES.room_days * 86400000).toISOString(), bytes: 0 };
    await this.store.put(`room/${id}`, room);
    const seats = await this.seat(id, [...new Set(sites)]);
    await this.keep(id, `${id}/invited`, { sites: Object.keys(seats) });
    if (body?.steward) {
      await this.keep(id, `${id}/steward`, { key: body.steward });
    }
    return { status: 201, body: { ok: true, ...room, seats: seats } };
  }

  /**
   * Make a fresh seat for each site, replacing any seat it had: an old link stops working.
   *
   * :return: A promise of {origin: token}.
   */
  async seat(roomId, sites) {
    const seats = {};
    for (const site of sites) {
      seats[site] = Custody.toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(18)));
      await this.keep(roomId, `${roomId}/seat/${site}`, { origin: site, hash: await Relay.seatHash(seats[site]) });
    }
    return seats;
  }

  /**
   * The room, or null when it doesn't exist or has ended.
   */
  async room(id) {
    const room = await this.store.get(`room/${id}`);
    return room && Date.parse(room.expires_at) > this.now() ? room : null;
  }

  /**
   * The device keys bound to sites in this room, by origin.
   */
  async keys(roomId) {
    const keys = {};
    for (const bound of await this.store.list(`${roomId}/key/`)) {
      keys[bound.origin] = bound.key;
    }
    return keys;
  }

  /**
   * Check that a key may sign for a site in this room. The first key binds, and only with the
   * site's seat token; the seat is then used up. That write may leave recovery_hash, the
   * hash of a code the site keeps for taking the site over from a lost phone.
   *
   * @param extra: The write's {seat, recovery_hash}.
   * @return A promise of null when it may, else a failure.
   */
  async bind(roomId, origin, key, extra) {
    const seat = extra?.seat;
    if (typeof origin !== "string" || !ORIGIN.test(origin)) {
      return { status: 400, body: { ok: false, code: "bad_site", reason: "A site is an origin like https://shelter.example." } };
    }
    const bound = await this.store.get(`${roomId}/key/${origin}`);
    if (!bound) {
      const invited = await this.store.get(`${roomId}/seat/${origin}`);
      if (!invited || typeof seat !== "string" || (await Relay.seatHash(seat)) !== invited.hash) {
        return { status: 403, body: { ok: false, code: "no_seat", reason: `This device wasn't invited to sign for ${origin} in this room. Open that site from the room's link for it, or open a new room there.` } };
      }
      // The code's hash first: a site isn't bound without the code that can move it.
      if (HASH.test(extra?.recovery_hash ?? "")) {
        const noRoom = await this.keep(roomId, `${roomId}/recover/${origin}`, { origin: origin, hash: extra.recovery_hash, misses: 0 });
        if (noRoom) {
          return noRoom;
        }
      }
      const full = await this.keep(roomId, `${roomId}/key/${origin}`, { origin: origin, key: key, at: new Date(this.now()).toISOString() });
      if (full) {
        return full;
      }
      // Used up once the key is bound. The Worker answers one request at a time, so two writes
      // with the same seat can't both get here.
      await this.drop(roomId, `${roomId}/seat/${origin}`, invited);
      return null;
    }
    if (bound.key !== key) {
      return { status: 403, body: { ok: false, code: "wrong_device", reason: `Another device already signs for ${origin} in this room.` } };
    }
    return null;
  }

  /**
   * State, lapse and the sites a chain touches: for listing and for the reply to a write.
   *
   * A chain read from the room's store (roomId given) passed Custody.verify when it was
   * written, and its last link names the hash of the one before it, back to the ticket. So
   * the verdict is kept under the room, the length and the last link's key and signature, and
   * a read of a run that hasn't moved checks nothing again. Lapse and double offers change
   * with time and with other rooms, so they are worked out every time.
   *
   * :param chain: A chain.
   * :param roomId: The room whose store it was read from, or null for a chain sent in.
   */
  async describe(chain, roomId = null) {
    const last = chain.at(-1);
    const memo = roomId !== null && chain.length > 1 ? `${roomId} ${chain.length} ${last?.key} ${last?.sig}` : null;
    let seen = memo === null ? undefined : this.described.get(memo);
    if (seen === undefined) {
      const verified = await Custody.verify(chain);
      const sites = [chain[0]?.issuer_origin, verified.offered_to, verified.destination].filter(Boolean);
      seen = { id: await Custody.hash(chain[0]), state: verified.ok ? verified.state : "bad", item_id: chain[0]?.item_id ?? null, sites: [...new Set(sites)] };
      if (memo !== null && verified.ok) {
        this.described.set(memo, seen);
        while (this.described.size > RULES.max_described) {
          this.described.delete(this.described.keys().next().value);
        }
      }
    }
    return { ...seen, sites: [...seen.sites], lapsed: this.lapsedAt(chain) !== -1, double_offer: await this.doubleOffer(chain, seen.state) };
  }

  /**
   * Where a run's offer is kept: its lot key, part and donor key. Only that donor's offers of
   * that part can prove a double offer (Custody.doubleOffer), so only they share a place.
   */
  static lotPlace(chain) {
    return `lot/${Custody.lotKey(chain[0])}/${chain[1].data?.part ?? 1}/${chain[1].key}`;
  }

  /**
   * Keep a run's offer (its ticket and offered link) under its lot key, in no room, until a day
   * after the ticket's due_at. A donor who offers the lot again, here or in another room, is
   * then shown to both receivers with the two signed offers, which they can check themselves.
   */
  async noteOffer(chain) {
    if (chain[1]?.event !== "offered" || !(await Custody.verify(chain.slice(0, 2))).ok) {
      return;
    }
    const key = Relay.lotPlace(chain);
    const held = await this.lotOffers(key);
    const hash = await Custody.hash(chain[1]);
    for (const other of held.offers) {
      if ((await Custody.hash(other[1])) === hash) {
        return;
      }
    }
    if (held.offers.length < RULES.max_lot_offers) {
      await this.store.put(key, { until: Date.parse(chain[0].due_at) + 86400000, offers: [...held.offers, chain.slice(0, 2)] });
    }
  }

  async lotOffers(key) {
    const held = await this.store.get(key);
    if (held && !(held.until > this.now())) {
      await this.store.delete(key);
      return { offers: [] };
    }
    return held ?? { offers: [] };
  }

  /**
   * Proof that this run's donor offered its lot twice (Custody.doubleOffer), with the other
   * offer, or null. Only the run's ticket and offer are checked again, with its state from
   * describe (a withdrawn run offers nothing), so a read doesn't check whole runs twice.
   *
   * :param chain: A chain.
   * :param state: Its state, as describe found it.
   */
  async doubleOffer(chain, state) {
    if (chain[1]?.event !== "offered" || state === "withdrawn" || !Custody.isKey(chain[1].key)) {
      return null;
    }
    const mine = await Custody.hash(chain[1]);
    for (const other of (await this.lotOffers(Relay.lotPlace(chain))).offers) {
      if ((await Custody.hash(other[1])) === mine) {
        continue;
      }
      const proof = await Custody.doubleOffer(chain.slice(0, 2), other);
      if (proof) {
        return { ...proof, other: other };
      }
    }
    return null;
  }

  /**
   * An offer in waves opens to nearer districts first, and the door reads the acceptance's own
   * time (Witness.turnCheck). A phone's clock may run 5 minutes fast (Custody's max_skew), so a
   * driver could stamp an acceptance 5 minutes ahead and be in a wave not yet open. The relay
   * is the first to see the acceptance, so it refuses one whose stamp is in a wave its own clock
   * (plus wave_ahead_ms) hasn't reached. A phone whose clock is fast but not across a wave
   * opening is taken as before; one that is can send it again once the wave opens.
   *
   * :param chain: The chain sent.
   * :param from: The first link that is new.
   * :return: A failure, or null.
   */
  earlyTurn(chain, from) {
    const offered = chain[1]?.event === "offered" ? chain[1] : null;
    const waves = offered?.data?.waves;
    if (!Array.isArray(waves) || !waves.every((w) => Number.isFinite(w))) {
      return null;
    }
    const offeredMs = Date.parse(offered.at);
    const seen = this.now() + RULES.wave_ahead_ms;
    for (let i = Math.max(2, from); i < chain.length; i += 1) {
      const at = Date.parse(chain[i].at);
      const opens = waves.map((w) => offeredMs + w * 60000).filter((open) => open <= at && open > seen).sort((a, b) => a - b).at(-1);
      if (chain[i].event === "accepted" && opens !== undefined) {
        return { status: 425, body: { ok: false, code: "too_early", reason: `This acceptance is stamped ${new Date(at).toISOString()}, in a wave of the offer that opens at ${new Date(opens).toISOString()}, and it isn't that time yet. Check this phone's clock.`, opens_at: new Date(opens).toISOString() } };
      }
    }
    return null;
  }

  /**
   * Where a run's acceptance lapsed: the index of its last "accepted" link (a run given back is
   * accepted again with a new one) when that was more than lapse_minutes ago and the run was
   * never picked up or ended, else -1.
   */
  lapsedAt(chain) {
    const accepted = chain.findLastIndex((link) => link.event === "accepted");
    if (accepted === -1 || chain.some((link) => link.event === "picked_up" || Custody.RULES.final.includes(link.event))) {
      return -1;
    }
    return Date.parse(chain[accepted].at) + RULES.lapse_minutes * 60000 < this.now() ? accepted : -1;
  }

  /**
   * The chains that touch a site (as donor, receiver or destination), or all of them.
   */
  async chainsFor(roomId, site) {
    const out = [];
    for (const chain of await this.store.list(`${roomId}/chain/`)) {
      const seen = await this.describe(chain, roomId);
      if (!site || seen.sites.includes(site)) {
        out.push({ ...seen, chain: chain });
      }
    }
    return out;
  }

  /**
   * Store a longer version of a chain. The new chain must start with the one held (append
   * only), so two phones accepting the same run can't both win: the second gets 409 and the
   * chain that won. A lapsed acceptance may be replaced from the link before it.
   */
  async putChain(roomId, id, chain, extra) {
    const fail = (status, code, reason, extra = {}) => ({ status: status, body: { ok: false, code: code, reason: reason, ...extra } });
    if (!Array.isArray(chain) || chain.length < 1) {
      return fail(400, "bad_chain", "Send {chain: [ticket, links...]}.");
    }
    if ((await Custody.hash(chain[0])) !== id) {
      return fail(400, "wrong_id", "A run's id is the hash of its ticket.");
    }
    const ticket = chain[0];
    const meta = Object.hasOwn(this.issuers, ticket.issuer_origin) ? this.issuers[ticket.issuer_origin] : undefined;
    if (!meta) {
      return fail(403, "unknown_issuer", `This relay carries tickets from its listed kitchens only, not ${ticket.issuer_origin}.`);
    }
    const held = await this.store.get(`${roomId}/chain/${id}`);
    if (!held) {
      const slip = await Slips.verify(ticket, meta, { nowMs: this.now(), expectedOrigin: ticket.issuer_origin });
      if (slip.state !== "verified") {
        return fail(400, "bad_ticket", slip.detail);
      }
      if ((await this.store.list(`${roomId}/chain/`)).length >= RULES.max_chains) {
        return fail(429, "room_full", `A room holds at most ${RULES.max_chains} runs.`);
      }
    }
    const verified = await Custody.verify(chain);
    if (!verified.ok) {
      return fail(400, verified.code, verified.reason);
    }
    let keep = 0;
    if (held) {
      const lapsed = this.lapsedAt(held);
      const prefix = lapsed !== -1 && !(await this.extends(chain, held)) ? held.slice(0, lapsed) : held;
      if (!(await this.extends(chain, prefix))) {
        return fail(409, "conflict", "This run moved on without this phone: here is the record that holds.", { chain: held });
      }
      keep = prefix.length;
    }
    const early = this.earlyTurn(chain, Math.max(1, keep));
    if (early) {
      return early;
    }
    for (let i = Math.max(1, keep); i < chain.length; i += 1) {
      const link = chain[i];
      const rule = Custody.RULES.events[link.event];
      const origin = rule.by === "donor" ? ticket.issuer_origin : rule.by === "destination" ? link.data.site : null;
      const refused = origin ? await this.bind(roomId, origin, link.key, extra) : null;
      if (refused) {
        return refused;
      }
    }
    const full = await this.keep(roomId, `${roomId}/chain/${id}`, chain);
    if (full) {
      return full;
    }
    await this.noteOffer(chain);
    return { status: held ? 200 : 201, body: { ok: true, ...(await this.describe(chain, roomId)) } };
  }

  /**
   * State, lapse and the two keys of an exchange.
   */
  async describeExchange(chain) {
    const verified = await Exchange.verify(chain, { nowMs: this.now() });
    return { id: await Custody.hash(chain[0]), profile: chain[0]?.profile ?? null, state: verified.ok ? verified.state : "bad", open: verified.ok && verified.open, keys: Exchange.keysIn(chain[0], verified), lapsed: Exchange.lapsedAt(chain, this.now()) !== -1 };
  }

  /**
   * The exchanges a key is in, or all of them.
   */
  async exchangesFor(roomId, key) {
    const out = [];
    for (const chain of await this.store.list(`${roomId}/exchange/`)) {
      const seen = await this.describeExchange(chain);
      if (!key || seen.keys.includes(key)) {
        out.push({ ...seen, chain: chain });
      }
    }
    return out;
  }

  /**
   * Store a longer version of an exchange, by the same rule as a run: append only, and a
   * lapsed acceptance may be replaced from the step before it.
   */
  async putExchange(roomId, id, chain) {
    const fail = (status, code, reason, extra = {}) => ({ status: status, body: { ok: false, code: code, reason: reason, ...extra } });
    if (!Array.isArray(chain) || chain.length < 1) {
      return fail(400, "bad_chain", "Send {chain: [post, steps...]}.");
    }
    if ((await Custody.hash(chain[0])) !== id) {
      return fail(400, "wrong_id", "An exchange's id is the hash of its post.");
    }
    const verified = await Exchange.verify(chain, { nowMs: this.now() });
    if (!verified.ok) {
      return fail(400, verified.code, verified.reason);
    }
    const held = await this.store.get(`${roomId}/exchange/${id}`);
    if (!held && (await this.store.list(`${roomId}/exchange/`)).length >= RULES.max_exchanges) {
      return fail(429, "room_full", `A room holds at most ${RULES.max_exchanges} exchanges.`);
    }
    if (held) {
      const lapsed = Exchange.lapsedAt(held, this.now());
      const prefix = lapsed !== -1 && !(await this.extends(chain, held)) ? held.slice(0, lapsed + 1) : held;
      if (!(await this.extends(chain, prefix))) {
        return fail(409, "conflict", "This exchange moved on without this phone: here is the record that holds.", { chain: held });
      }
    }
    const full = await this.keep(roomId, `${roomId}/exchange/${id}`, chain);
    if (full) {
      return full;
    }
    return { status: held ? 200 : 201, body: { ok: true, ...(await this.describeExchange(chain)) } };
  }

  /**
   * Store a post's sealed words: signed by its poster, one note per post (a newer one replaces
   * it). The relay can't open them; readers check them against the post's text_hash.
   */
  async putWords(roomId, postId, note) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const chain = await this.store.get(`${roomId}/exchange/${postId}`);
    if (!chain) {
      return fail(404, "no_exchange", "This room holds no such post.");
    }
    if (!chain[0].fields?.text_hash || !(await Exchange.wordsOk(note, chain[0])) || encoder.encode(JSON.stringify(note)).length > RULES.max_words_bytes) {
      return fail(400, "bad_words", `Words are {words, key, at, epoch, env, sig}, signed by the post's poster, on a post with text_hash, at most ${RULES.max_words_bytes} bytes.`);
    }
    if (!this.fresh(Date.parse(note.at))) {
      return fail(400, "bad_time", "A note's time is the time it was signed.");
    }
    const held = await this.store.get(`${roomId}/words/${postId}`);
    if (held && Date.parse(held.at) > Date.parse(note.at)) {
      return fail(409, "stale", "This post has newer words here.");
    }
    const full = await this.keep(roomId, `${roomId}/words/${postId}`, note);
    if (full) {
      return full;
    }
    return { status: 201, body: { ok: true } };
  }

  /**
   * Store an offer on a post the room holds: one per neighbour per post, never the poster's.
   */
  async putOffer(roomId, postId, note) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const chain = await this.store.get(`${roomId}/exchange/${postId}`);
    if (!chain) {
      return fail(404, "no_exchange", "This room holds no such post.");
    }
    if (!note?.body || !Custody.isKey(note.key) || !(await Exchange.offerOk(note, chain[0]))) {
      return fail(400, "bad_offer", "An offer is {body, key, sig}, signed on this post by someone other than its poster.");
    }
    if (!this.fresh(Date.parse(note.body.at))) {
      return fail(400, "bad_time", "An offer's time is the time it was signed.");
    }
    if (!(await Exchange.verify(chain, { nowMs: this.now() })).open) {
      return fail(409, "closed", "This post isn't taking offers.");
    }
    const key = `${roomId}/offer/${postId}|${note.key}`;
    if (!(await this.store.get(key)) && (await this.store.list(`${roomId}/offer/${postId}|`)).length >= RULES.max_offers) {
      return fail(429, "full", `A post takes at most ${RULES.max_offers} offers.`);
    }
    const full = await this.keep(roomId, key, note);
    if (full) {
      return full;
    }
    return { status: 201, body: { ok: true } };
  }

  /**
   * Store a phone's member card: its key-agreement key, signed by its device key. A newer card
   * from the same device replaces it.
   */
  async putMember(roomId, card) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    if (!(await Exchange.memberOk(card))) {
      return fail(400, "bad_member", "A member card is {member, key, at, sig}: a P-256 key signed by the device key.");
    }
    if (!this.fresh(Date.parse(card.at))) {
      return fail(400, "bad_time", "A card's time is the time it was signed.");
    }
    const key = `${roomId}/member|${card.key}`;
    const held = await this.store.get(key);
    if (held && Date.parse(held.at) > Date.parse(card.at)) {
      return fail(409, "stale", "This device has a newer card here.");
    }
    if (!held) {
      const cards = await this.store.list(`${roomId}/member|`);
      if (cards.length >= RULES.max_members) {
        // A full room makes way for the new card by dropping the oldest card whose key has signed
        // nothing here: cards from keys made only to fill the list go first, never a neighbour's.
        const idle = await this.idleMember(roomId, cards);
        if (!idle) {
          return fail(429, "full", `A room takes at most ${RULES.max_members} members.`);
        }
        await this.drop(roomId, `${roomId}/member|${idle.key}`, idle);
      }
    }
    const full = await this.keep(roomId, key, card);
    return full ?? { status: 201, body: { ok: true } };
  }

  /**
   * The oldest member card whose device key has signed no exchange link and no offer in the
   * room, or null.
   */
  async idleMember(roomId, cards) {
    const signed = new Set();
    for (const chain of await this.store.list(`${roomId}/exchange/`)) {
      for (const link of chain) {
        signed.add(link.key);
      }
    }
    for (const offer of await this.store.list(`${roomId}/offer/`)) {
      signed.add(offer.key);
    }
    return cards.filter((card) => !signed.has(card.key)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0] ?? null;
  }

  /**
   * Store a private message on an exchange: between its poster and someone in it, sealed so
   * the relay can't read it.
   */
  async putTalk(roomId, postId, note) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const chain = await this.store.get(`${roomId}/exchange/${postId}`);
    if (!chain) {
      return fail(404, "no_exchange", "This room holds no such post.");
    }
    const keys = Exchange.keysIn(chain[0], await Exchange.verify(chain, { nowMs: this.now() }));
    if (!(await Exchange.talkOk(note, chain[0], keys)) || encoder.encode(JSON.stringify(note)).length > RULES.max_talk_bytes) {
      return fail(400, "bad_talk", `A message is {talk, key, to, at, env, sig}, between the poster and someone in the exchange, at most ${RULES.max_talk_bytes} bytes.`);
    }
    if (!this.fresh(Date.parse(note.at))) {
      return fail(400, "bad_time", "A message's time is the time it was signed.");
    }
    if ((await this.store.list(`${roomId}/talk/${postId}|`)).length >= RULES.max_talk) {
      return fail(429, "full", `An exchange takes at most ${RULES.max_talk} messages.`);
    }
    const full = await this.keep(roomId, `${roomId}/talk/${postId}|${note.at}|${note.sig.slice(0, 22)}`, note);
    return full ?? { status: 201, body: { ok: true } };
  }

  /**
   * Store a new room key, sealed to the members the steward chose. The steward is the one
   * named when the room opened; a room opened without one takes no room keys. Each one is the next epoch. (Phones also check the
   * signer against the steward in their room link: the relay isn't trusted for that.)
   */
  async putRoomKey(roomId, note) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    if (!(await Exchange.roomKeyOk(note, roomId))) {
      return fail(400, "bad_room_key", "A room key note is {room, epoch, key, member, at, sealed, sig}, for this room.");
    }
    if (!this.fresh(Date.parse(note.at))) {
      return fail(400, "bad_time", "A note's time is the time it was signed.");
    }
    const held = (await this.store.list(`${roomId}/roomkey|`)).sort((a, b) => a.epoch - b.epoch);
    const steward = await this.stewardOf(roomId);
    if (!steward || steward !== note.key) {
      return fail(403, "not_steward", "Only the steward named when the room opened makes a new room key.");
    }
    if (note.epoch !== held.length + 1 || held.length >= RULES.max_room_keys) {
      return fail(409, "wrong_epoch", `The next room key is epoch ${held.length + 1}.`);
    }
    const full = await this.keep(roomId, `${roomId}/roomkey|${String(note.epoch).padStart(4, "0")}`, note);
    return full ?? { status: 201, body: { ok: true } };
  }

  /**
   * Keep a report for the steward. It is sealed and names nobody, so the relay checks only its
   * shape, its size and its time, and keeps it outside the room's bytes: a stranger's reports
   * can fill the report list, never the room, and don't keep the room open.
   */
  async putReport(roomId, note) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    if (!Exchange.reportOk(note) || encoder.encode(JSON.stringify(note)).length > RULES.max_report_bytes) {
      return fail(400, "bad_report", `A report is {member, at, env}, at most ${RULES.max_report_bytes} bytes.`);
    }
    if (!this.fresh(Date.parse(note.at))) {
      return fail(400, "bad_time", "A report's time is the time it was sealed.");
    }
    if ((await this.store.list(`${roomId}/report|`)).length >= RULES.max_reports) {
      return fail(429, "full", `A room takes at most ${RULES.max_reports} reports.`);
    }
    await this.store.put(`${roomId}/report|${note.at}|${note.member.slice(0, 22)}`, note);
    return { status: 201, body: { ok: true } };
  }

  /**
   * The room's steward: the one named when it opened, or null. (Taking the first room key's
   * signer let anyone holding the room id become its steward first.)
   */
  async stewardOf(roomId) {
    return (await this.store.get(`${roomId}/steward`))?.key ?? null;
  }

  /**
   * Keep the steward's note hiding a post. Only the steward (phones check that too).
   */
  async putHide(roomId, note) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    if (!(await Exchange.hideOk(note))) {
      return fail(400, "bad_hide", "A hide note is {hide, key, at, sig}.");
    }
    if (!this.fresh(Date.parse(note.at))) {
      return fail(400, "bad_time", "A note's time is the time it was signed.");
    }
    const steward = await this.stewardOf(roomId);
    if (!steward || steward !== note.key) {
      return fail(403, "not_steward", "Only the room's steward hides a post.");
    }
    if ((await this.store.list(`${roomId}/hide|`)).length >= RULES.max_hidden) {
      return fail(429, "full", `A room hides at most ${RULES.max_hidden} posts.`);
    }
    const full = await this.keep(roomId, `${roomId}/hide|${note.hide}`, note);
    return full ?? { status: 201, body: { ok: true } };
  }

  /**
   * Whether a chain starts with every link of another.
   */
  async extends(chain, prefix) {
    if (chain.length < prefix.length) {
      return false;
    }
    for (let i = 0; i < prefix.length; i += 1) {
      if ((await Custody.hash(chain[i])) !== (await Custody.hash(prefix[i]))) {
        return false;
      }
    }
    return true;
  }

  /**
   * Store a signed card or mark: {body, key, sig}, signed over body by the site's device.
   *
   * A card: body {room, from (the receiver's origin), to (the donor's origin), at, card (the
   * fields Requests.leave takes), until}. One per receiver per donor; it dies at until.
   * A mark: body {room, site (the donor's origin), at, lot_key, mark ("gone" or "collected"),
   * reason}. The donor's own device signs it.
   */
  async putSigned(roomId, kind, envelope) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const body = envelope?.body;
    if (!body || typeof body !== "object" || !Custody.isKey(envelope.key) || typeof envelope.sig !== "string") {
      return fail(400, "bad_record", "Send {body, key, sig}: the body signed with the site's device key.");
    }
    if (!(await Relay.signedOk(envelope))) {
      return fail(400, "bad_signature", "The signature doesn't match the body and key.");
    }
    if (body.room !== roomId) {
      return fail(400, "wrong_room", "This record was signed for another room.");
    }
    const at = Date.parse(body.at);
    if (!this.fresh(at)) {
      return fail(400, "bad_time", "A record's time is the time it was signed.");
    }
    let key;
    let origin;
    let limit;
    if (kind === "card") {
      if (!ORIGIN.test(body.to ?? "") || !(Date.parse(body.until) > this.now()) || !Relay.cardOk(body.card)) {
        return fail(400, "bad_card", "A card names the donor (to), its fields (card) and an until time still ahead.");
      }
      origin = body.from;
      key = `${roomId}/card/${encodeURIComponent(body.to)}|${encodeURIComponent(body.from)}`;
      limit = RULES.max_cards;
    } else {
      if (!RULES.marks.includes(body.mark) || typeof body.lot_key !== "string" || body.lot_key.length > 120) {
        return fail(400, "bad_mark", `A mark names a lot_key and one of: ${RULES.marks.join(", ")}.`);
      }
      origin = body.site;
      key = `${roomId}/mark/${encodeURIComponent(body.site)}|${encodeURIComponent(body.lot_key)}|${body.mark}`;
      limit = RULES.max_marks;
    }
    const refused = await this.bind(roomId, origin, envelope.key, envelope);
    if (refused) {
      return refused;
    }
    const held = await this.store.get(key);
    if (!held && (await this.store.list(`${roomId}/${kind}/`)).length >= limit) {
      return fail(429, "room_full", `A room holds at most ${limit} of these.`);
    }
    if (held && Date.parse(held.body.at) > at) {
      return fail(409, "stale", "A newer record from this site is already held.");
    }
    const full = await this.keep(roomId, key, { body: body, key: envelope.key, sig: envelope.sig });
    if (full) {
      return full;
    }
    return { status: held ? 200 : 201, body: { ok: true } };
  }

  /**
   * The cards left with a donor that are still open. A card past until is deleted.
   */
  async cardsFor(roomId, site) {
    const out = [];
    for (const card of await this.store.list(`${roomId}/card/`)) {
      if (!(Date.parse(card.body.until) > this.now())) {
        await this.store.delete(`${roomId}/card/${encodeURIComponent(card.body.to)}|${encodeURIComponent(card.body.from)}`);
      } else if (!site || card.body.to === site) {
        out.push(card);
      }
    }
    return out;
  }

  /**
   * Check a signed request to the room: {body: {op, nonce, room, site, at, ...}, key, sig}.
   * The op names the route, so a body signed for one can't be sent to another. A nonce the
   * room already spent is refused here; the route spends it (spend) once the request is
   * one it will do, so a stranger's refused requests leave nothing in the room.
   *
   * @return A promise of null when it's good, else a failure.
   */
  async signedRequest(roomId, envelope, op) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const body = envelope?.body;
    if (!body || typeof body !== "object" || !Custody.isKey(envelope.key) || typeof envelope.sig !== "string" || !ORIGIN.test(body.site ?? "")) {
      return fail(400, "bad_record", "Send {body: {room, site, at, ...}, key, sig}, signed with this phone's device key.");
    }
    if (!(await Relay.signedOk(envelope))) {
      return fail(400, "bad_signature", "The signature doesn't match the body and key.");
    }
    if (body.room !== roomId) {
      return fail(400, "wrong_room", "This record was signed for another room.");
    }
    if (!this.fresh(Date.parse(body.at))) {
      return fail(400, "bad_time", "A record's time is the time it was signed. Check this phone's clock.");
    }
    if (body.op !== op || typeof body.nonce !== "string" || !/^[A-Za-z0-9_-]{16,43}$/.test(body.nonce)) {
      return fail(400, "bad_record", `Sign {op: "${op}", nonce} with the request.`);
    }
    if ((await this.nonces(roomId, op))[body.nonce]) {
      return fail(409, "replayed", "This request was already sent.");
    }
    return null;
  }

  /**
   * The nonces a room spent on one route that are still in their time window.
   */
  async nonces(roomId, op) {
    const now = this.now();
    const held = (await this.store.get(`${roomId}/nonces/${op}`))?.nonces ?? {};
    return Object.fromEntries(Object.entries(held).filter(([, until]) => until > now));
  }

  /**
   * Spend a request's nonce, just before the route does it. Kept outside the room's bytes,
   * at most max_nonces per route: a room asked more often than that waits a few minutes.
   *
   * @return A promise of null, or a failure.
   */
  async spend(roomId, op, nonce) {
    const nonces = await this.nonces(roomId, op);
    if (Object.keys(nonces).length >= RULES.max_nonces) {
      return { status: 429, body: { ok: false, code: "busy", reason: "This room took many of these requests just now. Try again in ten minutes." } };
    }
    nonces[nonce] = this.now() + 2 * RULES.max_skew_ms + this.maxTransitMs;
    await this.store.put(`${roomId}/nonces/${op}`, { nonces: nonces });
    return null;
  }

  /**
   * A new phone takes a site over from a lost one, with the site's recovery code. The new key
   * signs the request and leaves the hash of a new code; the old code stops working. The room
   * keeps a handover note that every page shows. Runs the old phone signed stay as they are:
   * custody.js still wants the old key for their later donor or receiver links.
   *
   * @param envelope: {body: {room, site, at, recovery_hash}, key, sig, code}.
   */
  async recover(roomId, envelope) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const refused = await this.signedRequest(roomId, envelope, "recover");
    if (refused) {
      return refused;
    }
    const site = envelope.body.site;
    if (!HASH.test(envelope.body.recovery_hash ?? "")) {
      return fail(400, "bad_record", "Leave the hash of this phone's new recovery code.");
    }
    const kept = await this.store.get(`${roomId}/recover/${site}`);
    if (!kept) {
      return fail(404, "no_recovery", `Nobody signs for ${site} in this room with a recovery code. Open a new room instead.`);
    }
    // The answer to this phone's own takeover was lost: it's done, say so again.
    const bound = await this.store.get(`${roomId}/key/${site}`);
    if (bound?.key === envelope.key && kept.hash === envelope.body.recovery_hash) {
      return { status: 200, body: { ok: true, site: site, at: bound.at } };
    }
    // Wrong codes lock for a while, not for good, and the right code works even then: anyone
    // in the room can send wrong ones, and 12 characters are too many to guess.
    const lockedUntil = Date.parse(kept.locked_until ?? "");
    const locked = lockedUntil > this.now();
    const misses = Number.isFinite(lockedUntil) && !locked ? 0 : kept.misses;
    if (typeof envelope.code !== "string" || (await Relay.seatHash(Relay.plainCode(envelope.code))) !== kept.hash) {
      if (locked) {
        return fail(429, "recovery_locked", `Too many wrong codes for ${site} in this room. Try again after ${kept.locked_until}.`);
      }
      const missed = misses + 1;
      const lock = missed >= RULES.max_recovery_misses ? { locked_until: new Date(this.now() + RULES.recovery_lock_minutes * 60000).toISOString() } : {};
      await this.keep(roomId, `${roomId}/recover/${site}`, { origin: site, hash: kept.hash, misses: missed, ...lock });
      return fail(403, "wrong_code", `That isn't the recovery code for ${site} in this room.`);
    }
    const spent = await this.spend(roomId, "recover", envelope.body.nonce);
    if (spent) {
      return spent;
    }
    const notes = (await this.store.list(`${roomId}/handover/${encodeURIComponent(site)}|`)).sort((a, b) => a.at.localeCompare(b.at));
    for (const old of notes.slice(0, Math.max(0, notes.length - RULES.max_handovers + 1))) {
      await this.drop(roomId, `${roomId}/handover/${encodeURIComponent(site)}|${old.at}`, old);
    }
    // The note, then the new code, then the key: binding the new key commits the takeover. A
    // room too full for any of them takes none of them, and the old phone still signs.
    const at = new Date(this.now()).toISOString();
    const note = { key: `${roomId}/handover/${encodeURIComponent(site)}|${at}`, value: { origin: site, at: at } };
    const fresh = { origin: site, hash: envelope.body.recovery_hash, misses: 0 };
    const full = (await this.keep(roomId, note.key, note.value))
      ?? (await this.keep(roomId, `${roomId}/recover/${site}`, fresh))
      ?? (await this.keep(roomId, `${roomId}/key/${site}`, { origin: site, key: envelope.key, at: at }));
    if (full) {
      if (await this.store.get(note.key)) {
        await this.drop(roomId, note.key, note.value);
      }
      if ((await this.store.get(`${roomId}/recover/${site}`))?.hash === fresh.hash) {
        await this.keep(roomId, `${roomId}/recover/${site}`, kept);
      }
      return full;
    }
    return { status: 200, body: { ok: true, site: site, at: at } };
  }

  /**
   * A site that's in the room makes new seats for invited sites that aren't in yet: for a
   * link that was lost, or sent to the wrong phone. Their old links stop working.
   *
   * @param envelope: {body: {room, site, at, sites}, key, sig}, signed by the site's bound key.
   */
  async reissue(roomId, envelope) {
    const fail = (status, code, reason) => ({ status: status, body: { ok: false, code: code, reason: reason } });
    const refused = await this.signedRequest(roomId, envelope, "seats");
    if (refused) {
      return refused;
    }
    const bound = await this.store.get(`${roomId}/key/${envelope.body.site}`);
    if (!bound || bound.key !== envelope.key) {
      return fail(403, "wrong_device", "Only a phone that signs for a site in this room makes new links.");
    }
    const keys = await this.keys(roomId);
    const invited = (await this.store.get(`${roomId}/invited`))?.sites ?? [];
    const asked = Array.isArray(envelope.body.sites) ? envelope.body.sites : [];
    if (!asked.length || asked.some((site) => !invited.includes(site) || keys[site])) {
      return fail(400, "bad_sites", "Ask for sites this room invited that aren't in yet.");
    }
    const spent = await this.spend(roomId, "seats", envelope.body.nonce);
    if (spent) {
      return spent;
    }
    return { status: 200, body: { ok: true, seats: await this.seat(roomId, [...new Set(asked)]) } };
  }

  /**
   * A recovery code as typed: upper case, without spaces or dashes.
   */
  static plainCode(code) {
    return String(code).toUpperCase().replace(/[\s-]/g, "");
  }

  /**
   * The hash the relay keeps of a seat token or a recovery code.
   */
  static async seatHash(seat) {
    return Custody.toBase64Url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(seat))));
  }

  static async sign(body, deviceKey) {
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, deviceKey.privateKey, encoder.encode(Custody.canonical(body)));
    return { body: body, key: deviceKey.public_x, sig: Custody.toBase64Url(signature) };
  }

  /**
   * Check a signed card or mark.
   */
  static async signedOk(envelope) {
    try {
      if (!Custody.isKey(envelope.key) || !Custody.isSignature(envelope.sig)) {
        return false;
      }
      const key = await globalThis.crypto.subtle.importKey("raw", Custody.fromBase64Url(envelope.key), { name: "Ed25519" }, false, ["verify"]);
      return await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, Custody.fromBase64Url(envelope.sig), encoder.encode(Custody.canonical(envelope.body)));
    } catch {
      return false;
    }
  }
}

/**
 * A store kept in memory: for tests and the local server.
 */
export class MemoryRelayStore {
  constructor() {
    this.values = new Map();
  }

  async get(key) {
    return this.values.has(key) ? structuredClone(this.values.get(key)) : null;
  }

  async put(key, value) {
    this.values.set(key, structuredClone(value));
  }

  async delete(key) {
    this.values.delete(key);
  }

  async list(prefix) {
    return [...this.values.entries()].filter(([key]) => key.startsWith(prefix)).map(([, value]) => structuredClone(value));
  }
}
