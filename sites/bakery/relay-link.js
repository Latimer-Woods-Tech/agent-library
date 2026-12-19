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
// knows the room can't sign for the kitchen before the kitchen does.
//
// Shared byte for byte by every food-rescue site. No DOM code.
import { Custody } from "./custody.js";

// --- RELAY LINK RULES ------------------------------------------------------------------
const RULES = {
  base: "https://relay.agentlibrary.example",
  room_key: "rescue-room:v1",
  seats_key: "rescue-room-seats:v1",
  timeout_ms: 8000,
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
    if (!seat || !/^[A-Za-z0-9_-]{16,64}$/.test(seat)) {
      return;
    }
    RelayLink.keepSeats(room, { ...RelayLink.seats(room), [globalThis.location.origin]: seat });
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
    let kept = RelayLink.heldSeats;
    try {
      const stored = globalThis.localStorage?.getItem(RULES.seats_key);
      kept = stored ? JSON.parse(stored) : kept;
    } catch {
      // Storage blocked or garbled: the seats this page held, if any.
    }
    return kept?.room === room && kept.seats && typeof kept.seats === "object" ? kept.seats : {};
  }

  static heldSeats = null;

  static keepSeats(room, seats) {
    RelayLink.heldSeats = { room: room, seats: seats };
    try {
      globalThis.localStorage?.setItem(RULES.seats_key, JSON.stringify(RelayLink.heldSeats));
    } catch {
      // Storage blocked: the seats last until the page closes.
    }
  }

  /**
   * This site's seat in this page's room, or undefined.
   */
  static seat() {
    const room = RelayLink.room();
    return room ? RelayLink.seats(room)[globalThis.location?.origin] : undefined;
  }

  /**
   * Keep a room for this page, or forget it (null).
   */
  static keep(room) {
    RelayLink.stored = room ?? "";
    try {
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
   * :return: A promise of {ok: true, room, expires_at} or {ok: false, reason}.
   */
  static async open(sites = []) {
    const here = globalThis.location?.origin;
    const answer = await RelayLink.call("POST", "/v1/rooms", { sites: [...new Set([here, ...sites].filter(Boolean))] });
    if (answer.ok) {
      RelayLink.keep(answer.id);
      RelayLink.keepSeats(answer.id, answer.seats ?? {});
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
  static async inRoom(method, path, body) {
    const room = RelayLink.room();
    if (!room) {
      RelayLink.status = "alone";
      return { ok: false, code: "no_room", reason: "This page isn't in a room, so it works on this browser alone." };
    }
    const answer = await RelayLink.call(method, `/v1/rooms/${room}${path}`, body);
    if (answer.code === "no_room") {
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
    return RelayLink.inRoom("PUT", `/chains/${await Custody.hash(chain[0])}`, { chain: chain, seat: RelayLink.seat() });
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
    const verified = await Custody.verify(run.chain);
    if (!verified.ok || (run.id && run.id !== (await Custody.hash(run.chain[0])))) {
      return { ok: false, code: "bad_record", reason: "The relay sent a record that doesn't verify. Ignored." };
    }
    return { ok: true, id: run.id, chain: run.chain, state: verified.state, lapsed: run.lapsed === true, verified: verified };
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
    const room = RelayLink.room();
    if (!room) {
      return { ok: false, code: "no_room", reason: "This page isn't in a room." };
    }
    const full = { ...body, room: room, at: new Date(Custody.now()).toISOString() };
    const key = await Custody.deviceKey(keyStore);
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, new TextEncoder().encode(Custody.canonical(full)));
    return RelayLink.inRoom("PUT", `/${kind}`, { body: full, key: key.public_x, sig: Custody.toBase64Url(signature), seat: RelayLink.seat() });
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
  static line() {
    const kept = `The relay at ${new URL(RULES.base).host} keeps the room's signed records (lots, times, request cards and device keys, never names) and deletes them when the room ends after 7 days.`;
    if (RelayLink.status === "shared") {
      return `Room ${RelayLink.room()}: kitchen, shelter and driver phones in this room see the same runs. ${kept}`;
    }
    if (RelayLink.status === "offline") {
      return `Room ${RelayLink.room()}: the relay isn't answering, so this page works on this browser alone for now.`;
    }
    return `No room: this page works on this browser alone. Open a room to share runs with other phones. ${kept}`;
  }
}
