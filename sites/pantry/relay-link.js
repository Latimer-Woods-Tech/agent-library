// The page's link to the relay (relay/relay.js): how a kitchen tablet, a shelter phone and a
// driver phone that have never met see the same runs. The relay only stores and forwards
// signed records; this page checks every record it reads again (custody.js), so a relay that
// lies can withhold a record but never change one.
//
// A room is one demo or one town. The page joins the room named in its link (?room=...) and
// keeps it for next time; "Open a room" makes a new one to share. With no room, or with the
// relay down, the page works on this browser alone and says so.
//
// Opening a room also gets one seat per site: a one-time token in that site's join link
// (&seat=...). A site's first device key in the room must bring it, so a stranger who
// knows the room can't sign for the kitchen before the kitchen does. That first write also
// leaves the hash of this site's recovery code: written down, it lets a new phone take the
// site over when this one is lost. A write the relay didn't get waits here (the outbox) and
// goes when the relay answers again.
//
// Shared byte for byte by every food-rescue site. No DOM code.
import { Custody } from "./custody.js";

// --- RELAY LINK RULES ------------------------------------------------------------------
const RULES = {
  base: "https://relay.agentlibrary.example",
  room_key: "rescue-room:v1",
  seats_key: "rescue-room-seats:v2",
  recovery_key: "rescue-recovery:v2",
  // The new code a takeover sends, until the relay says it's done: sent again if the answer
  // was lost, so the code the relay keeps is one this phone knows.
  pending_key: "rescue-recovery-pending:v2",
  outbox_key: "rescue-outbox:v2",
  previous_key: "rescue-room-previous:v1",
  // Seats, codes and waiting records are kept per room, for this many rooms.
  rooms_kept: 8,
  // Records that wait on a phone for one room while the relay doesn't answer, at most.
  outbox_max: 50,
  // Recovery codes: 12 of these (60 bits), shown as XXXX-XXXX-XXXX. No I, O, 0 or 1.
  code_letters: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789",
  timeout_ms: 8000,
  // The donors whose tickets a run may start from. A run is shown only when its ticket checks
  // against the key the donor publishes in its agent-manifest.json ("slips").
  donors: ["https://kitchen.agentlibrary.example", "https://bakery.agentlibrary.example"],
  // What a ticket signs, in this order, after the protocol line (slips.js, Slips.payload).
  ticket_protocol: "agentlibrary-slip/v1",
  ticket_fields: ["slip_id", "item_id", "issuer_origin", "terms_version", "terms_hash", "issued_at", "due_at"],
};
// --- END RELAY LINK RULES --------------------------------------------------------------

/**
 * Reads and writes the relay's room for this page.
 */
export class RelayLink {
  static RULES = RULES;

  /**
   * The fetch to use, replaceable in tests.
   */
  static fetch = (...args) => globalThis.fetch(...args);

  /**
   * The last thing the relay said about this page: "shared" (in a room, relay answering),
   * "alone" (no room) or "offline" (in a room, relay not answering).
   */
  static status = "alone";

  static stored = null;

  /**
   * This page's room: the one in the link, else the one kept from last time, else null.
   * A room in the link is kept.
   *
   * :return: The room id, or null.
   */
  static room() {
    if (RelayLink.stored !== null) {
      return RelayLink.stored || null;
    }
    let room = null;
    try {
      room = new URLSearchParams(globalThis.location?.search ?? "").get("room");
    } catch {
      room = null;
    }
    if (room && /^[a-z0-9]{8,32}$/.test(room)) {
      RelayLink.keep(room);
      RelayLink.takeSeat(room);
      return room;
    }
    RelayLink.takeSeat(null);
    try {
      room = globalThis.localStorage?.getItem(RULES.room_key) ?? null;
    } catch {
      room = null;
    }
    RelayLink.stored = room && /^[a-z0-9]{8,32}$/.test(room) ? room : "";
    return RelayLink.stored || null;
  }

  /**
   * The seat in this page's link, kept for this site, then taken out of the address bar so
   * a copied page address doesn't carry it.
   */
  static takeSeat(room) {
    let seat = null;
    try {
      seat = new URLSearchParams(globalThis.location?.search ?? "").get("seat");
    } catch {
      seat = null;
    }
    if (seat === null) {
      return;
    }
    if (room && /^[A-Za-z0-9_-]{16,64}$/.test(seat)) {
      RelayLink.keepSeats(room, { ...RelayLink.seats(room), [globalThis.location.origin]: seat });
    }
    // Out of the address bar either way, kept or not.
    try {
      const url = new URL(globalThis.location.href);
      url.searchParams.delete("seat");
      globalThis.history?.replaceState(null, "", url);
    } catch {
      // No history here: the seat stays in the address bar.
    }
  }

  /**
   * The seat tokens this page holds for a room, by origin.
   */
  static seats(room) {
    const seats = RelayLink.inRooms(RULES.seats_key)[room];
    return seats && typeof seats === "object" ? seats : {};
  }

  // What this page keeps when storage is blocked: {storage key: {room: value}}.
  static held = {};

  /**
   * One kind of thing this phone keeps per room (seats, codes, waiting records), by room, so
   * a link to another room doesn't lose this one's.
   */
  static inRooms(key) {
    const kept = RelayLink.load(key) ?? RelayLink.held[key];
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  }

  static keepInRoom(key, room, value) {
    const rooms = { ...RelayLink.inRooms(key) };
    delete rooms[room];
    if (value !== null) {
      rooms[room] = value;
    }
    const kept = Object.fromEntries(Object.entries(rooms).slice(-RULES.rooms_kept));
    RelayLink.held[key] = kept;
    return RelayLink.save(key, kept);
  }

  /**
   * Read and write one JSON value in this browser's storage; null when storage is blocked.
   */
  static load(key) {
    try {
      return JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
    } catch {
      return null;
    }
  }

  static save(key, value) {
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * This site's recovery code for this room, made the first time it's asked for while this
   * page holds the site's seat, or kept from then. Null when there is none.
   *
   * :return: The code as typed, XXXX-XXXX-XXXX, or null.
   */
  static recoveryCode(room = RelayLink.room()) {
    const origin = globalThis.location?.origin;
    const kept = RelayLink.inRooms(RULES.recovery_key)[room];
    if (kept?.origin === origin) {
      return kept.code;
    }
    if (!room || !RelayLink.seat(room)) {
      return null;
    }
    return RelayLink.keepRecovery(room, RelayLink.newCode());
  }

  static keepRecovery(room, code) {
    RelayLink.keepInRoom(RULES.recovery_key, room, { origin: globalThis.location?.origin, code: code });
    return code;
  }

  static newCode() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const plain = Array.from(bytes, (b) => RULES.code_letters[b % 32]).join("");
    return `${plain.slice(0, 4)}-${plain.slice(4, 8)}-${plain.slice(8)}`;
  }

  /**
   * The hash the relay keeps of a seat or a recovery code (relay.js Relay.seatHash, with the
   * code as Relay.plainCode reads it).
   */
  static async hashOf(text) {
    return Custody.toBase64Url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
  }

  static plainCode(code) {
    return String(code).toUpperCase().replace(/[\s-]/g, "");
  }

  /**
   * What a write carries besides its record: this site's seat, while it has one, and the
   * hash of its recovery code for the relay to keep when the seat binds.
   */
  static async extras(room = RelayLink.room()) {
    const seat = RelayLink.seat(room);
    if (!seat) {
      return {};
    }
    const code = RelayLink.recoveryCode(room);
    return { seat: seat, recovery_hash: await RelayLink.hashOf(RelayLink.plainCode(code)) };
  }

  static keepSeats(room, seats) {
    RelayLink.keepInRoom(RULES.seats_key, room, seats);
  }

  /**
   * This site's seat in this page's room, or undefined.
   */
  static seat(room = RelayLink.room()) {
    return room ? RelayLink.seats(room)[globalThis.location?.origin] : undefined;
  }

  /**
   * Keep a room for this page, or forget it (null).
   */
  static keep(room) {
    RelayLink.stored = room ?? "";
    try {
      // Another room: keep where this phone was, so the bar can offer the way back.
      const before = globalThis.localStorage?.getItem(RULES.room_key);
      if (room && before && before !== room) {
        RelayLink.save(RULES.previous_key, before);
      }
      if (room) {
        globalThis.localStorage?.setItem(RULES.room_key, room);
      } else {
        globalThis.localStorage?.removeItem(RULES.room_key);
      }
    } catch {
      // Storage blocked: the room lasts until the page closes.
    }
    RelayLink.status = room ? RelayLink.status : "alone";
  }

  /**
   * Open a new room and join it, with a seat for this site and each of the others.
   *
   * :param sites: The other sites' origins.
   * :param steward: This device's key, when it alone may make the room's new room keys.
   * :return: A promise of {ok: true, room, expires_at} or {ok: false, reason}.
   */
  static async open(sites = [], steward = null) {
    const here = globalThis.location?.origin;
    const answer = await RelayLink.call("POST", "/v1/rooms", { sites: [...new Set([here, ...sites].filter(Boolean))], ...(steward ? { steward: steward } : {}) });
    if (answer.ok) {
      RelayLink.keep(answer.id);
      RelayLink.keepSeats(answer.id, RelayLink.goodSeats(answer.seats));
      RelayLink.status = "shared";
      return { ok: true, room: answer.id, expires_at: answer.expires_at };
    }
    return answer;
  }

  /**
   * A link that joins this room, for a page on another site. It carries that site's seat when
   * this page opened the room: send it to that site's one device only.
   *
   * :param origin: The other site's origin.
   * :return: The link, or the origin alone when there is no room.
   */
  static joinLink(origin) {
    const room = RelayLink.room();
    if (!room) {
      return `${origin}/`;
    }
    const seat = RelayLink.seats(room)[origin];
    return seat ? `${origin}/?room=${room}&seat=${seat}` : `${origin}/?room=${room}`;
  }

  /**
   * One request to the relay. Never throws: a relay that doesn't answer is "offline".
   *
   * :return: A promise of the relay's JSON body (ok true or false), or {ok: false, code:
   *     "offline", reason}.
   */
  static async call(method, path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RULES.timeout_ms);
    try {
      const response = await RelayLink.fetch(`${RULES.base}${path}`, {
        method: method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const answer = await response.json();
      RelayLink.status = "shared";
      RelayLink.clock(response.headers?.get?.("date"));
      return answer && typeof answer === "object" ? answer : { ok: false, code: "bad_answer", reason: "The relay sent something that isn't a record." };
    } catch {
      RelayLink.status = "offline";
      return { ok: false, code: "offline", reason: "The relay didn't answer. This page works on this browser alone until it does." };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A request inside this page's room.
   */
  static async inRoom(method, path, body, room = RelayLink.room()) {
    if (!room) {
      RelayLink.status = "alone";
      return { ok: false, code: "no_room", reason: "This page isn't in a room, so it works on this browser alone." };
    }
    const answer = await RelayLink.call(method, `/v1/rooms/${room}${path}`, body);
    if (answer.code === "no_room" && room === RelayLink.room()) {
      RelayLink.keep(null);
    }
    return answer;
  }

  /**
   * Send a run's record. The relay keeps it only if it extends the one held; when another phone
   * got there first, the answer is {ok: false, code: "conflict", chain} with the record that holds.
   *
   * :param chain: The ticket, then links.
   * :return: A promise of the relay's answer.
   */
  static async push(chain) {
    const room = RelayLink.room();
    const id = await Custody.hash(chain[0]);
    const answer = await RelayLink.inRoom("PUT", `/chains/${id}`, { chain: chain, ...(await RelayLink.extras(room)) }, room);
    if (answer.code === "offline") {
      RelayLink.queue({ kind: "chain", id: id, chain: chain }, room);
      return { ...answer, queued: true, reason: "The relay didn't answer. This record waits on this phone and goes to the room when the relay answers." };
    }
    RelayLink.unqueue((item) => item.kind === "chain" && item.id === id && item.chain.length <= chain.length, room);
    return answer;
  }

  /**
   * The writes waiting on this phone for this room's relay.
   *
   * :return: A list of {kind: "chain", id, chain} or {kind: "cards" | "marks", body}.
   */
  static outbox(room = RelayLink.room()) {
    const items = RelayLink.inRooms(RULES.outbox_key)[room];
    return Array.isArray(items) ? items : [];
  }

  // What the room turned down when the outbox sent it: [{what, reason}], for the page to say.
  // The last few only.
  static refused = [];

  static refuse(what, reason) {
    RelayLink.refused = [...RelayLink.refused, { what: what, reason: reason }].slice(-3);
  }

  // Per room, false when this browser wouldn't store its outbox: what waits is lost if the
  // page closes.
  static outboxStored = {};

  static keepOutbox(items, room = RelayLink.room()) {
    RelayLink.outboxStored[room] = RelayLink.keepInRoom(RULES.outbox_key, room, items.length ? items : null);
  }

  /**
   * Put a write in the outbox. A longer record of the same run replaces a shorter one. A
   * card or mark replaces the one it would overwrite at the relay. At most outbox_max wait:
   * past that the oldest is dropped, and the bar says so.
   */
  static queue(item, room = RelayLink.room()) {
    const slot = (one) => one.kind === "chain" ? `chain ${one.id}` : one.kind === "cards" ? `card ${one.body.from} ${one.body.to}` : `mark ${one.body.site} ${one.body.lot_key} ${one.body.mark}`;
    const waiting = RelayLink.outbox(room);
    if (item.kind === "chain" && waiting.some((other) => slot(other) === slot(item) && other.chain.length > item.chain.length)) {
      return;
    }
    const items = [...waiting.filter((other) => slot(other) !== slot(item)), item];
    for (const dropped of items.splice(0, Math.max(0, items.length - RULES.outbox_max))) {
      RelayLink.refuse(RelayLink.what(dropped), "too many records waited on this phone, so the oldest was dropped");
    }
    RelayLink.keepOutbox(items, room);
  }

  static unqueue(drop, room = RelayLink.room()) {
    const items = RelayLink.outbox(room);
    const left = items.filter((item) => !drop(item));
    if (left.length !== items.length) {
      RelayLink.keepOutbox(left, room);
    }
  }

  static what(item) {
    return item.kind === "chain" ? `the record of ${item.chain[0]?.item_id ?? "a run"}` : item.kind === "cards" ? "a request card" : "a mark";
  }

  static flushing = false;

  /**
   * Send what waits in the outbox, oldest first, stopping when the relay doesn't answer. A
   * write the room refuses (another phone moved the run on, a card that ran out) leaves the
   * outbox and is said in RelayLink.refused. Cards and marks are signed again when sent,
   * with this site's key (RelayLink.keyStore), since a signature carries its time.
   *
   * :return: A promise of the number still waiting.
   */
  static async flush() {
    // One room for the whole flush: if the page moves to another room meanwhile, the rest
    // waits for this one.
    const room = RelayLink.room();
    if (RelayLink.flushing || !room) {
      return RelayLink.outbox(room).length;
    }
    RelayLink.flushing = true;
    try {
      for (const item of RelayLink.outbox(room)) {
        if (RelayLink.room() !== room) {
          break;
        }
        if (item.kind !== "chain" && !RelayLink.keyStore) {
          continue;
        }
        const answer = item.kind === "chain"
          ? await RelayLink.inRoom("PUT", `/chains/${item.id}`, { chain: item.chain, ...(await RelayLink.extras(room)) }, room)
          : await RelayLink.sendSigned(item.kind, item.body, RelayLink.keyStore, room);
        if (answer.code === "offline") {
          break;
        }
        RelayLink.unqueue((other) => Custody.canonical(other) === Custody.canonical(item), room);
        if (!answer.ok) {
          RelayLink.refuse(RelayLink.what(item), answer.code === "conflict" ? "another phone moved that run on first" : answer.reason);
        }
      }
    } finally {
      RelayLink.flushing = false;
    }
    return RelayLink.outbox(room).length;
  }

  /**
   * Send everything waiting whenever this browser says it's back online.
   */
  static listen() {
    globalThis.addEventListener?.("online", () => RelayLink.flush());
  }

  /**
   * The relay's record of one run, checked here.
   *
   * :param ticket: The run's ticket (link 0).
   * :return: A promise of {ok: true, chain, state, lapsed} or the refusal.
   */
  static async pull(ticket) {
    const answer = await RelayLink.inRoom("GET", `/chains/${await Custody.hash(ticket)}`);
    return answer.ok ? RelayLink.checked(answer) : answer;
  }

  /**
   * The runs that touch a site, or every run in the room, each checked here. A record that
   * doesn't verify is dropped.
   *
   * :param site: An origin, or null for all.
   * :return: A promise of a list of {id, chain, state, lapsed}.
   */
  static async runs(site) {
    await RelayLink.flush();
    const answer = await RelayLink.inRoom("GET", `/chains${site ? `?site=${encodeURIComponent(site)}` : ""}`);
    const out = [];
    for (const run of answer.ok ? answer.chains : []) {
      const checked = await RelayLink.checked(run);
      if (checked.ok) {
        out.push(checked);
      }
    }
    return out;
  }

  /**
   * Check a record the relay sent: its links, and that its id is its ticket's hash.
   */
  static async checked(run) {
    const verified = await Custody.verify(run?.chain);
    if (!verified.ok || (run.id && run.id !== (await Custody.hash(run.chain[0])))) {
      return { ok: false, code: "bad_record", reason: "The relay sent a record that doesn't verify. Ignored." };
    }
    // Custody.verify doesn't check link 0: without this, a relay could show a run made up
    // from an unsigned ticket offered under any key (a phantom run).
    if (!(await RelayLink.ticketOk(run.chain[0]))) {
      return { ok: false, code: "bad_ticket", reason: "The relay sent a run whose ticket no partner donor signed. Ignored." };
    }
    // The relay's word that the donor offered this lot elsewhere too, checked here from the
    // two signed offers: a relay can't make it up, only pass it on.
    const twice = run.double_offer?.other ? await Custody.doubleOffer(run.chain, run.double_offer.other) : null;
    return { ok: true, id: run.id, chain: run.chain, state: verified.state, lapsed: run.lapsed === true, double_offer: twice, verified: verified };
  }

  // Each donor's published ticket key, read once per page: origin -> a promise of its
  // "slips" block, or of null. A test may set one ahead of time.
  static issuers = new Map();

  /**
   * A partner donor's published ticket key, from its own agent-manifest.json.
   *
   * :param origin: One of RULES.donors.
   * :return: A promise of the manifest's "slips" block, or null when it can't be read.
   */
  static issuer(origin) {
    if (!RelayLink.issuers.has(origin)) {
      const read = (async () => {
        try {
          const response = await RelayLink.fetch(new URL("/agent-manifest.json", origin).href, { method: "GET", credentials: "omit", cache: "no-store" });
          const slips = response.ok === false ? null : (await response.json())?.slips;
          return slips?.issuer_origin === origin && slips.public_key_jwk ? slips : null;
        } catch {
          return null;
        }
      })();
      RelayLink.issuers.set(origin, read);
      // A manifest that didn't come is read again next time.
      read.then((meta) => meta || RelayLink.issuers.delete(origin));
    }
    return RelayLink.issuers.get(origin);
  }

  /**
   * Whether a ticket is one a partner donor signed: every signed field there, an issuer in
   * RULES.donors, and its signature good for the key that donor publishes. Its window and
   * terms are the doors' business; a run past them is still a real record.
   *
   * :param ticket: Link 0 of a chain.
   * :return: A promise of true or false.
   */
  static async ticketOk(ticket) {
    if (!ticket || RULES.ticket_fields.some((key) => ticket[key] === undefined || ticket[key] === null || ticket[key] === "")) {
      return false;
    }
    if (!RULES.donors.includes(ticket.issuer_origin) || typeof ticket.signature !== "string" || !/^([0-9a-f]{2}){64}$/.test(ticket.signature)) {
      return false;
    }
    const meta = await RelayLink.issuer(ticket.issuer_origin);
    if (!meta) {
      return false;
    }
    const ordered = Object.fromEntries(RULES.ticket_fields.map((key) => [key, ticket[key]]));
    const payload = new TextEncoder().encode(`${RULES.ticket_protocol}\n${JSON.stringify(ordered)}`);
    const signature = Uint8Array.from(ticket.signature.match(/../g), (pair) => parseInt(pair, 16));
    try {
      const key = await globalThis.crypto.subtle.importKey("jwk", meta.public_key_jwk, { name: "Ed25519" }, false, ["verify"]);
      return await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, signature, payload);
    } catch {
      return false;
    }
  }

  /**
   * Sign and send a standing request card, or a donor's mark, with this site's device key.
   *
   * :param kind: "cards" or "marks".
   * :param body: The card or mark, without room and at (added here).
   * :param keyStore: Where this site's device key lives.
   * :return: A promise of the relay's answer.
   */
  static async putSigned(kind, body, keyStore) {
    RelayLink.keyStore = keyStore;
    const room = RelayLink.room();
    const answer = await RelayLink.sendSigned(kind, body, keyStore, room);
    if (answer.code === "offline") {
      RelayLink.queue({ kind: kind, body: body }, room);
      return { ...answer, queued: true, reason: "the relay didn't answer; it waits on this phone and goes when the relay answers" };
    }
    return answer;
  }

  // This site's device key store, for signing what the outbox sends. Pages set it at start.
  static keyStore = null;

  /**
   * Sign a body for this room, now, with the site's device key.
   *
   * :return: A promise of {body, key, sig}, or null when the page isn't in a room.
   */
  static async signFor(body, keyStore, room = RelayLink.room()) {
    if (!room) {
      return null;
    }
    const full = { ...body, room: room, at: new Date(Custody.now()).toISOString() };
    const key = await Custody.deviceKey(keyStore);
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, new TextEncoder().encode(Custody.canonical(full)));
    return { body: full, key: key.public_x, sig: Custody.toBase64Url(signature) };
  }

  static async sendSigned(kind, body, keyStore, room = RelayLink.room()) {
    const signed = await RelayLink.signFor(body, keyStore, room);
    if (!signed) {
      return { ok: false, code: "no_room", reason: "This page isn't in a room." };
    }
    return RelayLink.inRoom("PUT", `/${kind}`, { ...signed, ...(await RelayLink.extras(room)) }, room);
  }

  /**
   * Who is in this room: the sites signed in, the invited ones not yet in, and when a site
   * changed phones.
   *
   * :return: A promise of {ok, keys, waiting, handovers} or the failure.
   */
  static async who() {
    const answer = await RelayLink.inRoom("GET", "");
    return answer.ok ? { ok: true, keys: answer.keys ?? {}, waiting: answer.waiting ?? [], handovers: answer.handovers ?? [] } : answer;
  }

  /**
   * This phone takes this site over from a lost one, with the site's recovery code. This
   * phone then has a new code of its own; the old one stops working.
   *
   * :param code: The old phone's code, as written down.
   * :param keyStore: This site's device key store.
   * :return: A promise of {ok: true, code} (the new code) or the refusal.
   */
  static async takeOver(code, keyStore) {
    const room = RelayLink.room();
    if (!/^[A-HJ-NP-Z2-9]{12}$/.test(RelayLink.plainCode(code ?? ""))) {
      return { ok: false, code: "bad_code", reason: "A recovery code is 12 letters and digits, like ABCD-EFGH-JK23." };
    }
    const origin = globalThis.location?.origin;
    const pending = RelayLink.inRooms(RULES.pending_key)[room];
    const fresh = pending?.origin === origin ? pending.code : RelayLink.newCode();
    RelayLink.keepInRoom(RULES.pending_key, room, { origin: origin, code: fresh });
    const signed = await RelayLink.signFor({ op: "recover", nonce: RelayLink.nonce(), site: globalThis.location?.origin, recovery_hash: await RelayLink.hashOf(RelayLink.plainCode(fresh)) }, keyStore, room);
    if (!signed) {
      return { ok: false, code: "no_room", reason: "This page isn't in a room." };
    }
    const answer = await RelayLink.inRoom("POST", "/recover", { ...signed, code: String(code) }, room);
    if (answer.ok) {
      RelayLink.keepRecovery(room, fresh);
      RelayLink.keepInRoom(RULES.pending_key, room, null);
      return { ok: true, code: fresh };
    }
    return answer;
  }

  /**
   * New links for invited sites that aren't in the room yet, made by this site's phone. Their
   * old links stop working.
   *
   * :param sites: Their origins.
   * :param keyStore: This site's device key store.
   * :return: A promise of {ok: true, seats} or the refusal.
   */
  static async reissue(sites, keyStore) {
    const room = RelayLink.room();
    const signed = await RelayLink.signFor({ op: "seats", nonce: RelayLink.nonce(), site: globalThis.location?.origin, sites: sites }, keyStore, room);
    if (!signed) {
      return { ok: false, code: "no_room", reason: "This page isn't in a room." };
    }
    const answer = await RelayLink.inRoom("POST", "/seats", signed, room);
    if (answer.ok) {
      RelayLink.keepSeats(room, { ...RelayLink.seats(room), ...RelayLink.goodSeats(answer.seats) });
    }
    return answer;
  }

  /**
   * A one-time value for a signed request, so the relay can refuse a copy of it.
   */
  static nonce() {
    return Custody.toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(18)));
  }

  /**
   * Only seat tokens of the shape a link carries, for known origins: a relay that sends
   * anything else gets no say in the links this page draws.
   */
  static goodSeats(seats) {
    return Object.fromEntries(Object.entries(seats && typeof seats === "object" ? seats : {}).filter(([origin, seat]) => /^https?:\/\/[^/]+$/.test(origin) && /^[A-Za-z0-9_-]{16,64}$/.test(String(seat))));
  }

  /**
   * The signed cards or marks for a site, each signature checked here.
   *
   * :param kind: "cards" or "marks".
   * :param site: The site's origin.
   * :return: A promise of a list of {body, key, sig}.
   */
  static async signed(kind, site) {
    const answer = await RelayLink.inRoom("GET", `/${kind}?site=${encodeURIComponent(site)}`);
    const out = [];
    for (const record of answer.ok ? answer[kind] : []) {
      if (await RelayLink.signedOk(record)) {
        out.push(record);
      }
    }
    return out;
  }

  static async signedOk(record) {
    try {
      if (!Custody.isKey(record.key) || !Custody.isSignature(record.sig)) {
        return false;
      }
      const key = await globalThis.crypto.subtle.importKey("raw", Custody.fromBase64Url(record.key), { name: "Ed25519" }, false, ["verify"]);
      return await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, Custody.fromBase64Url(record.sig), new TextEncoder().encode(Custody.canonical(record.body)));
    } catch {
      return false;
    }
  }

  /**
   * The device keys bound to sites in this room, by origin.
   *
   * :return: A promise of {origin: key}, or {} when offline or alone.
   */
  static async keys() {
    const answer = await RelayLink.inRoom("GET", "");
    return answer.ok ? answer.keys : {};
  }

  /**
   * A line for the page: where its records go.
   */
  // How far the relay's clock is ahead of this phone's, in ms, from its last answer.
  static skew = 0;

  static clock(date) {
    const at = Date.parse(date ?? "");
    if (Number.isFinite(at)) {
      RelayLink.skew = at - Custody.now();
    }
  }

  /**
   * What to say when this phone's clock is more than a minute off the relay's: the relay
   * refuses records signed at a time it doesn't believe.
   */
  static clockLine() {
    const minutes = Math.round(Math.abs(RelayLink.skew) / 60000);
    return Math.abs(RelayLink.skew) > 60000 ? ` This phone's clock is ${minutes} min ${RelayLink.skew > 0 ? "behind" : "ahead of"} the relay's: set it to the network time, or the room may refuse what it signs.` : "";
  }

  /**
   * The room this phone was in before it opened a link to this one, or null.
   */
  static previous() {
    const room = RelayLink.room();
    const before = RelayLink.load(RULES.previous_key);
    return typeof before === "string" && /^[a-z0-9]{8,32}$/.test(before) && before !== room ? before : null;
  }

  static line() {
    const waiting = RelayLink.outbox().length;
    const queued = waiting ? ` ${waiting} ${waiting === 1 ? "record waits" : "records wait"} on this phone and go to the room when the relay answers.${RelayLink.outboxStored[RelayLink.room()] !== false ? "" : " This browser won't store them, so keep this page open until they go."}` : "";
    const refused = RelayLink.refused.map((r) => ` The room didn't take ${r.what}: ${r.reason}.`).join("");
    return RelayLink.roomLine() + RelayLink.clockLine() + queued + refused;
  }

  static roomLine() {
    const kept = "The room's server keeps its signed records (lots, times, request cards and device keys, never names) and deletes them 7 days after the room's last record, or 90 days after it opened.";
    if (RelayLink.status === "shared") {
      return `Room ${RelayLink.room()}: kitchen, shelter and driver phones in this room see the same runs. ${kept}`;
    }
    if (RelayLink.status === "offline") {
      return `Room ${RelayLink.room()}: the relay isn't answering, so this page works on this browser alone for now.`;
    }
    return `No room: this page works on this browser alone. Open a room to share runs with other phones. ${kept}`;
  }
}

RelayLink.listen();
