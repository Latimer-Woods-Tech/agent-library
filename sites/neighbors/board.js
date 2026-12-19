// The neighbourhood board: posts, offers and steps between neighbours, on the exchange
// protocol (exchange.js). Everything a page or an assistant does goes through here, and every
// step is checked by the protocol's own rules before it is sent: Board.moves() builds each step
// this phone could sign and keeps the ones Exchange.verify() accepts, so no rule is copied here.
//
// In a room, the relay holds the room's records and this phone checks every one it reads again,
// so a relay that lies can withhold a record but never change one. A write the relay didn't get
// waits here (the outbox) and goes when the relay answers. With no room, the board works on this
// browser alone.
//
// A post's own words never go in the record: it carries only their hash, and its fixed fields
// ("Pet care: walk, 1 pet, 2 days") hold no name, address or price. In a room, the words travel
// beside it sealed with the room key (Exchange.words), which is in the room link after the #, so
// the relay never sees it: neighbours with the link read the words, the relay can't.
//
// No DOM code.
import { Custody } from "./custody.js";
import { Exchange } from "./exchange.js";
import { RelayLink } from "./relay-link.js";

// --- BOARD RULES -----------------------------------------------------------------------
const RULES = {
  chains_key: "neighbors-chains:v1",
  texts_key: "neighbors-texts:v1",
  outbox_key: "neighbors-outbox:v1",
  room_keys_key: "neighbors-room-keys:v1",
  outbox_max: 50,
  text_max: 280,
  // A post stays open for 1 to 30 days (the protocol's limit).
  days: [1, 30],
  // Fields a page may leave out: the rest of a profile's list must be given.
  optional: ["spot", "minutes", "text_hash", "item_id"],
  // How often a step is tried again on the newer record when another phone got there first.
  retries: 3,
};
// Plain words for each kind of exchange and each step, from the poster's side.
const WORDS = {
  profiles: {
    help: "Ask for a hand",
    lend: "Lend something",
    ride: "Offer or ask for a ride (costs shared, never a fare)",
    pet_care: "Pet care (unpaid)",
    shifts: "Shifts: one post, many slots",
    sale: "For sale or free",
    ring: "Swap ring",
  },
  events: {
    accepted: "Pick this neighbour",
    taken: "Claim it",
    took: "Take this slot",
    released: "Give this slot back",
    done: "Mark it done",
    confirmed: "Confirm it happened",
    handed_over: "Got it: handed over",
    returned: "Got it back",
    met: "We met",
    completed: "Mark completed",
    withdrawn: "Withdraw the post",
    backed_out: "Back out",
    joined: "Join the ring",
    rated: "Rate it",
  },
  fields: {
    task: "What kind of help",
    item: "What kind of thing",
    days: "For how many days",
    purpose: "What for",
    seats: "Seats",
    cost_share: "Share the costs",
    care: "What care",
    pets: "How many pets",
    slots: "How many slots",
    free: "Free (not for sale)",
    reason: "Why",
    condition: "How it came back",
    minutes: "Minutes it took",
    stars: "Stars (1 to 5)",
    slot: "Slot",
    leg: "Hand-off",
    taker_key: "Neighbour",
  },
};
// --- END BOARD RULES -------------------------------------------------------------------

const encoder = new TextEncoder();
const refuse = (code, reason, extra = {}) => ({ ok: false, code: code, reason: reason, ...extra });

/**
 * The board: read, post, offer and step, checked by the exchange protocol.
 */
export class Board {
  static RULES = RULES;
  static WORDS = WORDS;

  // This phone's device key store. A page sets it at start (IndexedDB in a browser).
  static keyStore = Custody.memoryKeyStore();

  // What this phone keeps when storage is blocked: {storage key: value}.
  static held = {};

  /**
   * This phone's public key.
   */
  static async me() {
    return (await Custody.deviceKey(Board.keyStore)).public_x;
  }

  /**
   * The kinds of exchange a page or an assistant may post. A ring names its members' device
   * keys, so it is posted from a page that has them, not from a form.
   */
  static kinds() {
    return Object.keys(Exchange.PROFILES).filter((profile) => profile !== "ring");
  }

  /**
   * One kind's post fields: name, rule and whether it must be given.
   *
   * :param profile: A kind from kinds().
   * :return: A list of {name, label, rule, required}, without text_hash and item_id.
   */
  static postFields(profile) {
    const rules = Exchange.PROFILES[profile]?.post ?? {};
    return Object.entries(rules)
      .filter(([name]) => !["text_hash", "item_id", "legs"].includes(name))
      .map(([name, rule]) => ({ name: name, label: WORDS.fields[name] ?? name, rule: rule, required: !RULES.optional.includes(name) }));
  }

  /**
   * The JSON Schema of one kind's post fields, for a form or an assistant's tool.
   */
  static postSchema(profile) {
    const properties = {};
    const required = [];
    for (const field of Board.postFields(profile)) {
      properties[field.name] = Board.schemaOf(field.rule, field.label);
      if (field.required) {
        required.push(field.name);
      }
    }
    return { type: "object", properties: properties, required: required, additionalProperties: false };
  }

  static schemaOf(rule, label) {
    if (rule.one) {
      return { type: "string", enum: rule.one, description: label };
    }
    if (rule.int) {
      return { type: "integer", minimum: rule.int[0], maximum: rule.int[1], description: label };
    }
    if (rule.bool) {
      return { type: "boolean", description: label };
    }
    return { type: "string", description: label };
  }

  /**
   * Plain words for a post from its fields: "Pet care (unpaid): walk, 1 pet, 2 days".
   */
  static describe(post) {
    const words = (WORDS.profiles[post?.profile] ?? post?.profile ?? "A post").replace(/ \(.*\)$/, "").replace(/:.*$/, "");
    const parts = [];
    for (const [name, value] of Object.entries(post?.fields ?? {})) {
      if (["text_hash", "item_id", "legs"].includes(name)) {
        continue;
      }
      if (typeof value === "boolean") {
        if (value) {
          parts.push(name === "free" ? "free" : name === "cost_share" ? "costs shared" : name);
        }
      } else if (Number.isInteger(value)) {
        const unit = { days: "day", pets: "pet", seats: "seat", slots: "slot" }[name] ?? name;
        parts.push(`${value} ${unit}${value === 1 ? "" : "s"}`);
      } else {
        parts.push(String(value).replaceAll("_", " "));
      }
    }
    if (post?.profile === "ring") {
      parts.push(`${post.fields.legs.length} hand-offs`);
    }
    return parts.length ? `${words}: ${parts.join(", ")}` : words;
  }

  /**
   * The SHA-256 of a post's own words, as hex: what the record carries instead of them.
   */
  static async textHash(text) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Check a post before it is signed: a known kind, every field on its list and given, the
   * words short, the days in range.
   *
   * :return: {ok: true} or a refusal {ok: false, code, reason}.
   */
  static checkPost(profile, fields, text = "", days = 7) {
    if (!Board.kinds().includes(profile)) {
      return refuse("bad_kind", `Post one of: ${Board.kinds().join(", ")}.`);
    }
    if (!Number.isInteger(days) || days < RULES.days[0] || days > RULES.days[1]) {
      return refuse("bad_days", `A post stays open ${RULES.days[0]} to ${RULES.days[1]} days.`);
    }
    if (typeof text !== "string" || text.length > RULES.text_max) {
      return refuse("bad_text", `A post's words are at most ${RULES.text_max} characters, and stay on this phone.`);
    }
    for (const field of Board.postFields(profile)) {
      if (field.required && !(field.name in (fields ?? {}))) {
        return refuse("missing_field", `A ${profile} post needs "${field.name}" (${field.label}).`);
      }
    }
    const misfit = Exchange.misfit(fields, Exchange.PROFILES[profile].post);
    if (misfit) {
      return refuse("bad_field", `"${misfit}" isn't one the ${profile} list allows.`);
    }
    return { ok: true };
  }

  /**
   * Sign a post and send it.
   *
   * :param profile: A kind from kinds().
   * :param fields: Its fields, as postFields() lists them.
   * :param text: Its own words, kept on this phone; the record carries their hash, and in a room
   *   they go sealed with the room key. May be empty.
   * :param days: How many days it stays open.
   * :return: A promise of {ok: true, id, exchange} or a refusal.
   */
  static async post(profile, fields, text = "", days = 7) {
    const check = Board.checkPost(profile, fields, text, days);
    if (!check.ok) {
      return check;
    }
    const all = { ...fields };
    if (text) {
      all.text_hash = await Board.textHash(text);
      Board.keepText(all.text_hash, text);
    }
    const until = new Date(Custody.now() + days * 86400000).toISOString();
    const chain = await Exchange.post(profile, all, until, await Custody.deviceKey(Board.keyStore));
    const id = await Custody.hash(chain[0]);
    const words = text && Board.roomKey() ? await Exchange.words(chain[0], text, Board.roomKey(), await Custody.deviceKey(Board.keyStore)) : null;
    const sent = await Board.send(id, chain, words);
    return sent.ok ? { ok: true, id: id, queued: sent.queued === true, exchange: await Board.view(id, chain) } : sent;
  }

  /**
   * The board: every exchange in the room (or on this phone, with no room), each checked here.
   *
   * :param options: {mine: true} for only those this phone is in.
   * :return: A promise of a list of views (see view()), open posts first, newest first.
   */
  static async list(options = {}) {
    await Board.flush();
    const me = await Board.me();
    let chains = [];
    if (RelayLink.room()) {
      const answer = await RelayLink.inRoom("GET", `/exchanges${options.mine ? `?key=${encodeURIComponent(me)}` : ""}`);
      chains = answer.ok ? answer.exchanges.map((e) => e.chain) : [];
      // What waits in the outbox is newer than what the relay has.
      for (const item of Board.outbox()) {
        chains = [...chains.filter((chain) => chain[0]?.sig !== item.chain[0]?.sig), item.chain];
      }
    } else {
      chains = Object.values(Board.local());
    }
    const views = [];
    for (const chain of chains) {
      const id = await Custody.hash(chain[0]);
      Board.seen.set(id, chain);
      const view = await Board.view(id, chain);
      if (view.ok && (!options.mine || view.role)) {
        views.push(view);
      }
    }
    return views.sort((a, b) => Number(b.open) - Number(a.open) || b.posted_at.localeCompare(a.posted_at));
  }

  // The records the last list() read, by id.
  static seen = new Map();

  /**
   * One exchange, read again from the room.
   *
   * :return: A promise of its view, or a refusal.
   */
  static async get(id) {
    const chain = await Board.chainOf(id);
    return chain ? Board.view(id, chain) : refuse("no_exchange", "There's no such post on this board.");
  }

  static async chainOf(id) {
    const waiting = Board.outbox().find((item) => item.id === id);
    if (RelayLink.room()) {
      const answer = await RelayLink.inRoom("GET", `/exchanges/${id}`);
      if (answer.ok && (!waiting || waiting.chain.length <= answer.chain.length)) {
        return answer.chain;
      }
      return waiting?.chain ?? null;
    }
    return Board.local()[id] ?? null;
  }

  /**
   * What one exchange is, for a page or an assistant: checked here, in plain words, with this
   * phone's role in it and the steps it may sign next.
   *
   * :return: A promise of {ok: true, id, profile, kind, summary, text, state, open, closed,
   *     lapsed, role, posted_at, until, strands, minutes, moves} or a refusal for a record
   *     that doesn't verify.
   */
  static async view(id, chain) {
    const verified = await Exchange.verify(chain);
    if (!verified.ok || (await Custody.hash(chain[0])) !== id) {
      return refuse("bad_record", "A record that doesn't verify. Ignored.");
    }
    const me = await Board.me();
    const role = verified.poster_key === me ? "poster" : Exchange.keysIn(chain[0], verified).includes(me) ? "taker" : null;
    const strands = Object.fromEntries(Object.entries(verified.strands).map(([name, strand]) => [name, {
      state: strand.state,
      taker: strand.taker === me ? "you" : strand.taker ? "a neighbour" : null,
    }]));
    const text = await Board.wordsOf(id, chain[0]);
    return {
      ok: true,
      id: id,
      profile: chain[0].profile,
      kind: WORDS.profiles[chain[0].profile] ?? chain[0].profile,
      summary: Board.describe(chain[0]),
      // The post's own words: on the phone that wrote them, and on phones holding the room key.
      text: text,
      // Words this phone couldn't open: no room key, or none sent yet.
      sealed: Boolean(chain[0].fields.text_hash) && text === null && Board.unopened.has(id),
      state: verified.state,
      open: verified.open,
      closed: verified.closed,
      lapsed: Exchange.lapsedAt(chain) !== -1,
      role: role,
      posted_at: chain[0].at,
      until: chain[0].until,
      strands: chain[0].profile === "shifts" || chain[0].profile === "ring" ? strands : undefined,
      minutes: verified.minutes.filter((m) => m.from === me || m.to === me).map((m) => ({ minutes: m.minutes, you: m.from === me ? "gave" : "got" })),
      moves: await Board.moves(chain),
    };
  }

  /**
   * A post's own words: kept here if this phone wrote or already opened them, else read from
   * the room and opened with the room key. Null when there are none or they can't be opened.
   */
  static async wordsOf(id, post) {
    const hash = post.fields?.text_hash;
    if (!hash) {
      return null;
    }
    const kept = Board.texts()[hash];
    if (kept || !RelayLink.room() || Board.unopened.has(id)) {
      return kept ?? null;
    }
    const answer = await RelayLink.inRoom("GET", `/words?post=${id}`);
    if (answer.code === "offline") {
      return null;
    }
    const text = answer.ok && Board.roomKey() ? await Exchange.openWords(answer.note, post, Board.roomKey()) : null;
    if (text === null) {
      // No note yet, no room key, or a note that isn't the post's: not asked again this visit.
      Board.unopened.add(id);
      return null;
    }
    Board.keepText(hash, text);
    return text;
  }

  // Posts whose words this visit couldn't open, by id.
  static unopened = new Set();

  /**
   * This room's key, 32 bytes, or null. A room link carries it after the # as k=; this phone
   * keeps it per room, so it stays once the address bar drops it.
   */
  static roomKey() {
    const room = RelayLink.room();
    if (!room) {
      return null;
    }
    const keys = Board.load(RULES.room_keys_key) ?? {};
    const given = new URLSearchParams(String(globalThis.location?.hash ?? "").slice(1)).get("k");
    if (given && /^[A-Za-z0-9_-]{43}$/.test(given) && keys[room] !== given) {
      keys[room] = given;
      Board.save(RULES.room_keys_key, keys);
    }
    return keys[room] ? Custody.fromBase64Url(keys[room]) : null;
  }

  /**
   * A new key for a room this phone just opened.
   *
   * :return: The key as base64url, for the room link's #k=.
   */
  static newRoomKey(room) {
    const key = Custody.toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    Board.save(RULES.room_keys_key, { ...(Board.load(RULES.room_keys_key) ?? {}), [room]: key });
    return key;
  }

  /**
   * The # part of this room's link: the room key, or "" when this phone has none.
   */
  static linkKey() {
    const key = Board.roomKey();
    return key ? `#k=${Custody.toBase64Url(key)}` : "";
  }

  /**
   * The steps this phone may sign next on an exchange, each tried against the protocol: a step
   * is listed only when the record it would make verifies. An offer is listed when the post
   * takes offers and this phone isn't its poster.
   *
   * :param chain: A chain that verifies.
   * :return: A promise of a list of {event, label, slot?, leg?, taker_key?, needs}, where needs
   *     lists the fields the person still chooses, as {name, label, rule, required}.
   */
  static async moves(chain) {
    const key = await Custody.deviceKey(Board.keyStore);
    const base = Board.base(chain);
    const profile = Exchange.PROFILES[chain[0].profile];
    const verified = await Exchange.verify(base);
    const out = [];
    if (profile.accept_by === "poster" && verified.open && chain[0].key !== key.public_x) {
      out.push({ event: "offer", label: "Offer to help", needs: [] });
    }
    for (const [event, rule] of Object.entries(profile.events)) {
      for (const fixed of await Board.candidates(chain, base, event, rule)) {
        const data = { ...fixed };
        for (const [name, fieldRule] of Object.entries(rule.data)) {
          if (!(name in data) && !RULES.optional.includes(name)) {
            data[name] = Board.sample(fieldRule);
          }
        }
        const tried = await Exchange.verify(await Exchange.append(base, event, data, key));
        if (tried.ok) {
          const needs = Object.entries(rule.data)
            .filter(([name]) => !(name in fixed) && name !== "spot")
            .map(([name, fieldRule]) => ({ name: name, label: WORDS.fields[name] ?? name, rule: fieldRule, required: !RULES.optional.includes(name) }));
          out.push({ event: event, label: WORDS.events[event] ?? event, ...fixed, needs: needs });
        }
      }
    }
    return out;
  }

  /**
   * The record a new step goes on: the whole chain, or, when an acceptance has lapsed, the
   * chain up to the step before it (the relay takes a new step there).
   */
  static base(chain) {
    const lapsed = Exchange.lapsedAt(chain);
    return lapsed === -1 ? chain : chain.slice(0, lapsed + 1);
  }

  /**
   * The fields a step must name before the person chooses the rest: a slot, a hand-off, or the
   * neighbour an acceptance picks (one of the post's offers).
   */
  static async candidates(chain, base, event, rule) {
    const fields = rule.data ?? {};
    if ("taker_key" in fields) {
      // Only the poster picks, so only the poster's phone reads the offers.
      if (chain[0].key !== (await Board.me())) {
        return [];
      }
      return (await Board.offers(await Custody.hash(chain[0]), chain[0])).map((offer) => ({ taker_key: offer.key }));
    }
    if ("slot" in fields) {
      return Array.from({ length: chain[0].fields.slots ?? 0 }, (_, n) => ({ slot: n + 1 }));
    }
    if ("leg" in fields) {
      return (chain[0].fields.legs ?? []).map((_, n) => ({ leg: n }));
    }
    return [{}];
  }

  /**
   * A value that fits a field's rule, to try a step before the person picks the real one.
   */
  static sample(rule) {
    if (rule.one) {
      return rule.one[0];
    }
    if (rule.int) {
      return rule.int[0];
    }
    if (rule.bool) {
      return false;
    }
    return undefined;
  }

  /**
   * Sign one step and send it. The step must be one moves() lists now; when another phone moved
   * the record on first, it is tried again on the newer record (a shift slot someone else took
   * leaves the others free).
   *
   * :param id: The exchange's id.
   * :param event: A step's event, or "offer".
   * :param data: The step's fields: slot, leg or taker_key as moves() gave, and the ones it
   *     says are needed.
   * :return: A promise of {ok: true, exchange} or a refusal {ok: false, code, reason}.
   */
  static async act(id, event, data = {}) {
    if (event === "offer") {
      return Board.offer(id);
    }
    for (let attempt = 0; attempt <= RULES.retries; attempt += 1) {
      const chain = await Board.chainOf(id);
      if (!chain) {
        return refuse("no_exchange", "There's no such post on this board.");
      }
      const check = await Board.checkStep(chain, event, data);
      if (!check.ok) {
        return check;
      }
      const next = await Exchange.append(Board.base(chain), event, check.data, await Custody.deviceKey(Board.keyStore));
      const sent = await Board.send(id, next);
      if (sent.ok) {
        return { ok: true, queued: sent.queued === true, exchange: await Board.view(id, next) };
      }
      if (sent.code !== "conflict") {
        return sent;
      }
    }
    return refuse("busy", "Other neighbours kept changing this post. Look at it again and try once more.");
  }

  /**
   * Check a step before it is signed: listed in moves() for this record, with each needed field
   * given and on its list.
   *
   * :return: {ok: true, move, data} or a refusal.
   */
  static async checkStep(chain, event, data = {}) {
    const moves = await Board.moves(chain);
    const pinned = ["slot", "leg", "taker_key"].filter((name) => name in data);
    const move = moves.find((m) => m.event === event && pinned.every((name) => m[name] === data[name]) && ["slot", "leg", "taker_key"].every((name) => !(name in m) || m[name] === data[name]));
    if (!move) {
      const same = moves.filter((m) => m.event === event);
      if (same.some((m) => "slot" in m)) {
        return refuse("pick_slot", `Name a slot for "${event}": ${same.map((m) => m.slot).join(", ")} ${same.length === 1 ? "is" : "are"} open to you.`);
      }
      if (same.some((m) => "taker_key" in m)) {
        return refuse("pick_neighbour", `Name the neighbour for "${event}" as one of this post's offers: ${same.map((m) => m.taker_key).join(", ")}.`);
      }
      if (same.some((m) => "leg" in m)) {
        return refuse("pick_leg", `Name a hand-off for "${event}": ${same.map((m) => m.leg).join(", ")}.`);
      }
      const open = [...new Set(moves.map((m) => m.event))];
      return refuse("not_now", open.length ? `"${event}" isn't a step you can take on this post now. You can: ${open.join(", ")}.` : `"${event}" isn't a step you can take on this post now, and there's nothing for you to do on it.`);
    }
    const out = {};
    for (const name of ["slot", "leg", "taker_key"]) {
      if (name in move) {
        out[name] = move[name];
      }
    }
    for (const need of move.needs) {
      if (need.name in data) {
        out[need.name] = data[need.name];
      } else if (need.required) {
        return refuse("missing_field", `"${event}" needs "${need.name}" (${need.label}).`);
      }
    }
    const rule = Exchange.PROFILES[chain[0].profile].events[event];
    const misfit = Exchange.misfit(out, rule.data);
    if (misfit) {
      return refuse("bad_field", `"${misfit}" isn't one this step allows.`);
    }
    return { ok: true, move: move, data: out };
  }

  /**
   * Offer to help on a post: a signed note beside it, so many neighbours can offer.
   */
  static async offer(id) {
    const chain = await Board.chainOf(id);
    if (!chain) {
      return refuse("no_exchange", "There's no such post on this board.");
    }
    if (!RelayLink.room()) {
      return refuse("no_room", "Offers come from other phones: open a room and share it with your neighbours first.");
    }
    const note = await Exchange.offer(chain[0], await Custody.deviceKey(Board.keyStore));
    const answer = await RelayLink.inRoom("PUT", `/offers?post=${id}`, note);
    return answer.ok ? { ok: true, exchange: await Board.view(id, chain) } : answer;
  }

  /**
   * The offers on a post, each checked here.
   *
   * :return: A promise of a list of {key, at}.
   */
  static async offers(id, post) {
    if (!RelayLink.room()) {
      return [];
    }
    const answer = await RelayLink.inRoom("GET", `/offers?post=${id}`);
    const out = [];
    for (const note of answer.ok ? answer.offers : []) {
      if (await Exchange.offerOk(note, post)) {
        out.push({ key: note.key, at: note.body.at });
      }
    }
    return out;
  }

  /**
   * This phone's hours: minutes given and got, from exchanges both sides signed.
   *
   * :return: A promise of {given, received} in minutes.
   */
  static async hours() {
    const me = await Board.me();
    const verified = [];
    for (const view of await Board.list({ mine: true })) {
      verified.push(await Exchange.verify(Board.seen.get(view.id)));
    }
    return Exchange.timebank(verified)[me] ?? { given: 0, received: 0 };
  }

  // --- Sending, the outbox, and what this phone keeps ---

  /**
   * Send a longer record. Offline, it waits in the outbox; with no room, it is kept here.
   *
   * :return: A promise of {ok: true, queued?} or the relay's refusal (code "conflict" when
   *     another phone moved the record on first).
   */
  static async send(id, chain, words = null) {
    if (!RelayLink.room()) {
      Board.keepLocal(id, chain);
      return { ok: true };
    }
    const answer = await RelayLink.inRoom("PUT", `/exchanges/${id}`, { chain: chain });
    const sealed = answer.ok && words ? await RelayLink.inRoom("PUT", `/words?post=${id}`, words) : null;
    if (answer.code === "offline" || sealed?.code === "offline") {
      Board.queue({ id: id, chain: chain, ...(words ? { words: words } : {}) });
      return { ok: true, queued: true };
    }
    if (answer.ok) {
      Board.unqueue(id);
    }
    return answer;
  }

  static flushing = false;

  /**
   * Send what waits in the outbox, stopping when the relay doesn't answer. A record the room
   * refuses (another phone moved it on) leaves the outbox and is kept in Board.refused.
   */
  static async flush() {
    if (Board.flushing || !RelayLink.room()) {
      return;
    }
    Board.flushing = true;
    try {
      for (const item of Board.outbox()) {
        const answer = await RelayLink.inRoom("PUT", `/exchanges/${item.id}`, { chain: item.chain });
        const sealed = answer.ok && item.words ? await RelayLink.inRoom("PUT", `/words?post=${item.id}`, item.words) : null;
        if (answer.code === "offline" || sealed?.code === "offline") {
          break;
        }
        Board.unqueue(item.id);
        if (!answer.ok) {
          Board.refused = [...Board.refused, { summary: Board.describe(item.chain[0]), reason: answer.code === "conflict" ? "another phone moved it on first" : answer.reason }].slice(-3);
        }
      }
    } finally {
      Board.flushing = false;
    }
  }

  // What the room turned down when the outbox sent it: [{summary, reason}]. The last few only.
  static refused = [];

  static outbox() {
    const all = Board.load(RULES.outbox_key) ?? {};
    const items = all[RelayLink.room()];
    return Array.isArray(items) ? items : [];
  }

  static queue(item) {
    const items = [...Board.outbox().filter((other) => other.id !== item.id), item].slice(-RULES.outbox_max);
    Board.save(RULES.outbox_key, { ...(Board.load(RULES.outbox_key) ?? {}), [RelayLink.room()]: items });
  }

  static unqueue(id) {
    const items = Board.outbox();
    if (items.some((item) => item.id === id)) {
      Board.save(RULES.outbox_key, { ...(Board.load(RULES.outbox_key) ?? {}), [RelayLink.room()]: items.filter((item) => item.id !== id) });
    }
  }

  static local() {
    return Board.load(RULES.chains_key) ?? {};
  }

  static keepLocal(id, chain) {
    Board.save(RULES.chains_key, { ...Board.local(), [id]: chain });
  }

  static texts() {
    return Board.load(RULES.texts_key) ?? {};
  }

  static keepText(hash, text) {
    Board.save(RULES.texts_key, { ...Board.texts(), [hash]: text });
  }

  static load(key) {
    try {
      const text = globalThis.localStorage?.getItem(key);
      if (text) {
        return JSON.parse(text);
      }
    } catch {
      // Storage blocked or spoiled: fall back to what this page holds.
    }
    return Board.held[key] ?? null;
  }

  static save(key, value) {
    Board.held[key] = value;
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(value));
    } catch {
      // Storage blocked: kept until the page closes.
    }
  }
}
