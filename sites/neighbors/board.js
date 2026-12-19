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
  room_keys_key: "neighbors-room-keys:v2",
  // The longest private message, in characters.
  max_talk: 500,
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
   * What in a post's words looks like a way to find or reach someone, or null. Contact details
   * wait for the private message after a pick, so the whole room never sees them. This only
   * catches the plain cases; the confirm box still shows the words before they're sent.
   */
  static contactIn(text) {
    if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text)) {
      return "an email address";
    }
    if (/(?:\d[\s().-]*){7,}/.test(text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " "))) {
      return "a phone number";
    }
    // A number, a capitalised name, a kind of street: "12 Juniper Row", not "2 hours either way".
    if (/\b\d{1,5}[A-Za-z]?\s+(?:[A-Z][A-Za-z'-]*\s+){1,3}(?:[Ss]treet|St|[Aa]venue|Ave|[Rr]oad|Rd|[Ll]ane|Ln|[Dd]rive|Dr|[Ww]ay|[Cc]ourt|Ct|[Rr]ow|[Pp]lace|Pl|[Bb]oulevard|Blvd|[Tt]errace|[Cc]lose)\b/.test(text)) {
      return "a street address";
    }
    return null;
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
      return refuse("bad_text", `A post's words are at most ${RULES.text_max} characters. They go sealed to the room.`);
    }
    const contact = Board.contactIn(text);
    if (contact) {
      return refuse("contact_in_words", `The post's words look like they hold ${contact}. Everyone in the room reads them, so leave it out: once you pick someone, send it in a private message only your two phones can read.`);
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
    const words = text && Board.roomKey() ? await Exchange.words(chain[0], text, Board.roomKey(), await Custody.deviceKey(Board.keyStore), Board.roomEpoch()) : null;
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
    await Board.join();
    await Board.flush();
    await Board.syncKeys();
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
    const hidden = RelayLink.room() ? await Board.hidden() : new Set();
    for (const chain of chains) {
      const id = await Custody.hash(chain[0]);
      Board.seen.set(id, chain);
      const view = await Board.view(id, chain);
      // A post the steward hid leaves the board; the phones in it still see it, marked.
      if (view.ok && (!options.mine || view.role) && (!hidden.has(id) || view.role)) {
        views.push(hidden.has(id) ? { ...view, hidden: true } : view);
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
    const talkWith = RelayLink.room() ? Board.talkKeys(chain[0], verified, me) : [];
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
      // Whom this phone may write to privately on it (see talk()), by short name.
      talk_with: talkWith.map((key) => ({ key: key, label: Board.neighbour(key) })),
    };
  }

  /**
   * A post's own words: kept here if this phone wrote or already opened them, else read from
   * the room and opened with the room key of the note's epoch. Null when there are none or
   * they can't be opened.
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
    if (answer.ok && !Board.roomKey(answer.note?.epoch)) {
      // Sealed with a room key newer than this phone's: see whether the steward sent it one.
      await Board.syncKeys();
    }
    const text = answer.ok ? await Exchange.openWords(answer.note, post, Board.roomKey(answer.note?.epoch)) : null;
    if (text === null) {
      // No note yet, no room key for it, or a note that isn't the post's: not asked again
      // until this phone gets a new room key.
      Board.unopened.add(id);
      return null;
    }
    Board.keepText(hash, text);
    return text;
  }

  // Posts whose words this phone couldn't open since its last new room key, by id.
  static unopened = new Set();

  /**
   * What this phone holds for its room: {steward, epochs: {epoch: key as base64url}}. A room
   * link carries the latest key after the # as k=, with its epoch (e=) and the steward's device
   * key (s=); this phone keeps them per room, so they stay once the address bar drops them.
   */
  static roomHeld() {
    const room = RelayLink.room();
    if (!room) {
      return null;
    }
    const all = Board.load(RULES.room_keys_key) ?? {};
    const held = all[room] ?? { steward: null, epochs: {} };
    const given = new URLSearchParams(String(globalThis.location?.hash ?? "").slice(1));
    const key = given.get("k");
    const epoch = Number(given.get("e") ?? 0);
    if (key && /^[A-Za-z0-9_-]{43}$/.test(key) && Exchange.epochOk(epoch) && held.epochs[epoch] !== key) {
      held.epochs[epoch] = key;
      const steward = given.get("s");
      if (!held.steward && Custody.isKey(steward)) {
        held.steward = steward;
      }
      Board.save(RULES.room_keys_key, { ...all, [room]: held });
    }
    return held;
  }

  /**
   * One of this room's keys, 32 bytes, or null.
   *
   * :param epoch: Which; the latest this phone holds when left out.
   */
  static roomKey(epoch) {
    const held = Board.roomHeld();
    const at = epoch ?? Board.roomEpoch();
    return held && at !== null && held.epochs[at] ? Custody.fromBase64Url(held.epochs[at]) : null;
  }

  /**
   * The latest epoch this phone holds a key for, or null.
   */
  static roomEpoch() {
    const epochs = Object.keys(Board.roomHeld()?.epochs ?? {}).map(Number);
    return epochs.length ? Math.max(...epochs) : null;
  }

  static keepRoomKey(room, epoch, key, steward) {
    const all = Board.load(RULES.room_keys_key) ?? {};
    const held = all[room] ?? { steward: steward, epochs: {} };
    held.epochs[epoch] = Custody.toBase64Url(key);
    Board.save(RULES.room_keys_key, { ...all, [room]: held });
    Board.unopened.clear();
  }

  /**
   * A new key for a room this phone just opened: epoch 0, with this phone as its steward.
   *
   * :return: A promise of the # part of the room link.
   */
  static async newRoomKey(room) {
    Board.keepRoomKey(room, 0, globalThis.crypto.getRandomValues(new Uint8Array(32)), await Board.me());
    return Board.linkKeyFor(room);
  }

  /**
   * The # part of this room's link: the latest room key, its epoch and the steward, or "" when
   * this phone has no key.
   */
  static linkKey() {
    return RelayLink.room() ? Board.linkKeyFor(RelayLink.room()) : "";
  }

  static linkKeyFor(room) {
    const held = (Board.load(RULES.room_keys_key) ?? {})[room];
    const epochs = Object.keys(held?.epochs ?? {}).map(Number);
    if (!epochs.length) {
      return "";
    }
    const epoch = Math.max(...epochs);
    return `#k=${held.epochs[epoch]}${epoch ? `&e=${epoch}` : ""}${held.steward ? `&s=${held.steward}` : ""}`;
  }

  /**
   * Whether this phone is its room's steward: the one that may make a new room key.
   */
  static async steward() {
    const held = Board.roomHeld();
    return Boolean(held?.steward) && held.steward === (await Board.me());
  }

  // This phone's key-agreement key store (P-256), beside its device key. A page sets it at start.
  static memberStore = Custody.memoryKeyStore();

  static async memberKey() {
    const saved = await Board.memberStore.get();
    if (saved?.privateKey && saved?.public_x) {
      return saved;
    }
    const key = await Exchange.newMemberKey();
    await Board.memberStore.put(key);
    return key;
  }

  // Rooms this visit has put its member card in.
  static joined = new Set();

  /**
   * Put this phone's member card in its room, once a visit: before its first read, post or
   * offer there, so the others can write to it and seal new room keys to it.
   */
  static async join() {
    const room = RelayLink.room();
    if (!room) {
      return;
    }
    if (!Board.joined.has(room)) {
      const card = await Exchange.member(await Board.memberKey(), await Custody.deviceKey(Board.keyStore));
      if ((await RelayLink.inRoom("PUT", "/members", card)).ok) {
        Board.joined.add(room);
      }
    }
  }

  /**
   * Open each new room key from the steward (named in the room link) sealed to this phone.
   */
  static async syncKeys() {
    const room = RelayLink.room();
    const held = Board.roomHeld();
    if (!room || !held?.steward) {
      return;
    }
    const answer = await RelayLink.inRoom("GET", "/room-keys");
    const me = await Board.me();
    for (const note of answer.ok ? answer.keys : []) {
      if (note.key !== held.steward || held.epochs[note.epoch]) {
        continue;
      }
      const key = await Exchange.openRoomKey(note, room, me, await Board.memberKey());
      if (key) {
        Board.keepRoomKey(room, note.epoch, key, held.steward);
        held.epochs[note.epoch] = Custody.toBase64Url(key);
      }
    }
  }

  /**
   * The room's member cards, each checked here: {key: card}.
   */
  static async members() {
    if (!RelayLink.room()) {
      return {};
    }
    const answer = await RelayLink.inRoom("GET", "/members");
    const out = {};
    for (const card of answer.ok ? answer.members : []) {
      if (await Exchange.memberOk(card)) {
        out[card.key] = card;
      }
    }
    return out;
  }

  /**
   * The room's members for the steward's page: each phone's short name, and whether it is this one.
   *
   * :return: A promise of a list of {key, label, you}.
   */
  static async memberList() {
    const me = await Board.me();
    return Object.keys(await Board.members()).map((key) => ({ key: key, label: Board.neighbour(key), you: key === me }));
  }

  static neighbour(key) {
    return `neighbour ${key.slice(0, 8)}`;
  }

  /**
   * A new room key, sealed to every member card except the ones left out. Only the steward.
   * Words posted from now on are sealed with it, so a phone left out can't read them; the share
   * link carries the new key from now on.
   *
   * :param leave: Device keys to leave out.
   * :return: A promise of {ok: true, epoch, members} or a refusal.
   */
  static async rotate(leave = []) {
    const room = RelayLink.room();
    if (!room) {
      return refuse("no_room", "Only a shared room has a room key.");
    }
    if (!(await Board.steward())) {
      return refuse("not_steward", "Only the phone that opened the room can make a new room key.");
    }
    await Board.syncKeys();
    const me = await Board.me();
    const cards = Object.values(await Board.members()).filter((card) => !leave.includes(card.key) || card.key === me);
    const epoch = (await RelayLink.inRoom("GET", "/room-keys")).keys?.length + 1;
    if (!epoch) {
      return refuse("offline", "The relay isn't answering. Try again in a moment.");
    }
    const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const note = await Exchange.roomKey(room, epoch, key, cards, await Board.memberKey(), await Custody.deviceKey(Board.keyStore));
    const answer = await RelayLink.inRoom("PUT", "/room-keys", note);
    if (!answer.ok) {
      return answer;
    }
    Board.keepRoomKey(room, epoch, key, me);
    return { ok: true, epoch: epoch, members: cards.length };
  }

  /**
   * Who this phone may write to privately on an exchange: the poster writes to each taker (or
   * ring member), a taker to the poster.
   */
  static talkKeys(post, verified, me) {
    const keys = Exchange.keysIn(post, verified);
    if (!keys.includes(me)) {
      return [];
    }
    return me === post.key ? keys.filter((key) => key !== me) : [post.key];
  }

  /**
   * The private messages on an exchange that this phone is in, opened: one thread per other side.
   *
   * :return: A promise of a list of {key, label, messages: [{you, text, at}]}.
   */
  static async talk(id) {
    const chain = await Board.chainOf(id);
    if (!chain || !RelayLink.room()) {
      return [];
    }
    const me = await Board.me();
    const keys = Board.talkKeys(chain[0], await Exchange.verify(chain), me);
    if (!keys.length) {
      return [];
    }
    const [answer, cards, memberKey] = [await RelayLink.inRoom("GET", `/talk?post=${id}`), await Board.members(), await Board.memberKey()];
    const all = Exchange.keysIn(chain[0], await Exchange.verify(chain));
    const threads = keys.map((key) => ({ key: key, label: Board.neighbour(key), messages: [] }));
    for (const note of answer.ok ? answer.talk : []) {
      const other = note.key === me ? note.to : note.to === me ? note.key : null;
      const thread = threads.find((t) => t.key === other);
      if (!thread || !(await Exchange.talkOk(note, chain[0], all))) {
        continue;
      }
      const text = await Exchange.openTalk(note, chain[0], memberKey, cards[other]);
      if (text !== null) {
        thread.messages.push({ you: note.key === me, text: text, at: note.at });
      }
    }
    return threads;
  }

  /**
   * Write privately to the other side of an exchange: sealed so only their phone and this one
   * can read it.
   *
   * :param to: Their device key, from talk().
   * :return: A promise of {ok: true} or a refusal.
   */
  static async say(id, to, text) {
    const words = String(text ?? "").trim();
    if (!words || words.length > RULES.max_talk) {
      return refuse("bad_text", `A message is 1 to ${RULES.max_talk} characters.`);
    }
    const chain = await Board.chainOf(id);
    if (!chain || !RelayLink.room()) {
      return refuse("no_exchange", "There's no such exchange in this room.");
    }
    const me = await Board.me();
    if (!Board.talkKeys(chain[0], await Exchange.verify(chain), me).includes(to)) {
      return refuse("not_in_it", "Messages are between a post's poster and the neighbour they picked.");
    }
    const card = (await Board.members())[to];
    if (!card) {
      return refuse("no_card", "That neighbour's phone hasn't come back to the room since. Try again later.");
    }
    const note = await Exchange.talk(chain[0], card, words, await Board.memberKey(), await Custody.deviceKey(Board.keyStore));
    const answer = await RelayLink.inRoom("PUT", `/talk?post=${id}`, note);
    return answer.ok ? { ok: true } : answer.code === "offline" ? refuse("offline", "The relay isn't answering. Your message wasn't sent; try again.") : answer;
  }

  /**
   * Report a post, or a message on it, to the room's steward. The report is sealed to the
   * steward's phone: the relay and the rest of the room can't see who reported, or what. A
   * message report carries that message and the key of that one conversation, so the steward
   * can check the words are what the sender sent.
   *
   * :param reason: One of Exchange.REPORT_REASONS.
   * :param note: What to tell the steward, at most Exchange.REPORT_NOTE_MAX characters.
   * :param about: For a message, the other side's device key (from talk()): their latest message
   *     to this phone is the one reported.
   * :return: A promise of {ok: true} or a refusal.
   */
  static async report(id, reason, note = "", about = null) {
    const steward = Board.roomHeld()?.steward;
    if (!steward) {
      return refuse("no_room", "Reports go to the room's steward, so they need a shared room.");
    }
    const me = await Board.me();
    if (steward === me) {
      return refuse("steward_self", "You're this room's steward: you can hide a post yourself.");
    }
    if (!Exchange.REPORT_REASONS.includes(reason)) {
      return refuse("bad_reason", `A report's reason is one of: ${Exchange.REPORT_REASONS.join(", ")}.`);
    }
    const words = String(note ?? "").trim();
    if (words.length > Exchange.REPORT_NOTE_MAX) {
      return refuse("bad_text", `A report's note is at most ${Exchange.REPORT_NOTE_MAX} characters.`);
    }
    const chain = await Board.chainOf(id);
    if (!chain) {
      return refuse("no_exchange", "There's no such post on this board.");
    }
    const cards = await Board.members();
    if (!cards[steward]) {
      return refuse("no_steward_card", "The steward's phone hasn't come back to the room yet. Try again later.");
    }
    const key = await Custody.deviceKey(Board.keyStore);
    let message = null;
    if (about) {
      const verified = await Exchange.verify(chain);
      if (!Board.talkKeys(chain[0], verified, me).includes(about) || !cards[about]) {
        return refuse("not_in_it", "You can report a message someone sent you on an exchange you're in.");
      }
      const answer = await RelayLink.inRoom("GET", `/talk?post=${id}`);
      const all = Exchange.keysIn(chain[0], verified);
      let talk = null;
      for (const n of answer.ok ? answer.talk : []) {
        if (n.key === about && n.to === me && (await Exchange.talkOk(n, chain[0], all))) {
          talk = n;
        }
      }
      if (!talk) {
        return refuse("no_message", "There's no message from them to report yet.");
      }
      message = { talk: talk, pair: await Exchange.pairKey(await Board.memberKey(), cards[about].member, id, Exchange.TALK_LABEL) };
    }
    const sealed = await Exchange.report(chain[0], reason, words, cards[steward], key, message);
    const answer = await RelayLink.inRoom("PUT", "/reports", sealed);
    return answer.ok ? { ok: true } : answer.code === "offline" ? refuse("offline", "The relay isn't answering. Your report wasn't sent; try again.") : answer;
  }

  /**
   * The reports sealed to this phone, opened and checked. Only the steward.
   *
   * :return: A promise of a list of {post, summary, reason, note, by, at, message: {from, text} or
   *     null, hidden}, oldest first, or a refusal.
   */
  static async reports() {
    if (!(await Board.steward())) {
      return refuse("not_steward", "Only the room's steward reads reports.");
    }
    const [answer, memberKey, me, hidden] = [await RelayLink.inRoom("GET", "/reports"), await Board.memberKey(), await Board.me(), await Board.hidden()];
    const out = [];
    for (const note of answer.ok ? answer.reports : []) {
      const opened = await Exchange.openReport(note, memberKey, me);
      // The board just read most posts: use those, so a long list of reports isn't a long list of reads.
      const chain = opened && (Board.seen.get(opened.post) ?? (await Board.chainOf(opened.post)));
      if (!chain || (await Custody.hash(chain[0])) !== opened.post) {
        continue;
      }
      const verified = await Exchange.verify(chain);
      if (opened.message && !(await Exchange.talkOk(opened.message.talk, chain[0], Exchange.keysIn(chain[0], verified)))) {
        continue;
      }
      const view = await Board.view(opened.post, chain);
      out.push({
        post: opened.post, summary: view.ok ? view.summary : "a post", reason: opened.reason, note: opened.note,
        by: Board.neighbour(opened.by), at: opened.at, hidden: hidden.has(opened.post),
        message: opened.message ? { from: Board.neighbour(opened.message.from), text: opened.message.text } : null,
      });
    }
    return out;
  }

  /**
   * Hide a post from the room's board. Only the steward; every phone checks the note's signer
   * against the steward in its room link.
   *
   * :return: A promise of {ok: true} or a refusal.
   */
  static async hide(id) {
    if (!(await Board.steward())) {
      return refuse("not_steward", "Only the room's steward hides a post.");
    }
    const note = await Exchange.hide(id, await Custody.deviceKey(Board.keyStore));
    const answer = await RelayLink.inRoom("PUT", "/hidden", note);
    return answer.ok ? { ok: true } : answer;
  }

  /**
   * The ids of the posts the steward hid, each note checked here.
   */
  static async hidden() {
    const steward = Board.roomHeld()?.steward;
    if (!steward) {
      return new Set();
    }
    const answer = await RelayLink.inRoom("GET", "/hidden");
    const out = new Set();
    for (const note of answer.ok ? answer.hidden : []) {
      if (note.key === steward && (await Exchange.hideOk(note))) {
        out.add(note.hide);
      }
    }
    return out;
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
    await Board.join();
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
    await Board.join();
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
