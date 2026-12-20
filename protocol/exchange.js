// Exchanges between neighbours: the same signed chain as a food run (custody.js), for any kind
// of help. Link 0 is the post, signed by the poster's device. Each later link names the hash of
// the link before it, says what happened, and is signed by the device of the person who did it.
// A profile says, for one kind of exchange, which steps there are, who signs each, which end
// it, how long an acceptance may sit with no next step before it lapses, and which fields a
// post or a step may carry. Every field is from a fixed list or a number: a record can't carry
// a name, a phone number, an address or a price. The app keeps its own words (a post's text) and
// puts only their hash in the record, so the record proves the words weren't changed later.
//
// Every chain is a chain of many parties. A chain holds strands: one for a two-person exchange,
// one per slot for shifts (a meal train: many takers on one post), one per hand-off for a ring
// (a swap among several people that happens for everyone or for no one). Each strand has its own
// state and its own taker. Each step says which strand it moves and which role signs it:
//   poster   the device that signed link 0;
//   taker    the strand's taker: named by the poster's "accepted", or the signer of "taken" or
//            "took" (the first to claim holds it);
//   either   the poster or the strand's taker;
//   member   any key named in a ring's hand-offs;
//   receiver the key a ring hand-off goes to.
// Offers are separate signed notes, not links, so many neighbours can offer without racing.
//
// Time bank: a "done" step may carry minutes. Minutes count only once the other side signs
// "confirmed", so hours come from exchanges both people signed and can't be bought or moved.
//
// Sealed words: a room's members share a 32-byte room key (in the room link, after the #, so the
// relay never sees it). A post's own words travel beside the chain in a "words" note, signed by
// the poster and sealed with AES-256-GCM in the envelope staging.ijustus.com uses for its drops
// ({v: 1, alg: "A256GCM", kdf: "none", iv, ct}, with "ijustus-env-v1:<label>" as the additional
// data). A reader opens it and checks it against the post's text_hash, so the relay can neither
// read the words nor swap them. Anyone with the room link can read them: it is a neighbourhood's
// notice board, not a private message.
//
// Members and private messages: each phone also has a P-256 key-agreement key, and puts a
// "member" card in the room ({member, key, at, sig}: that key, signed by its device key). A
// post's poster and a taker can then write to each other in "talk" notes, sealed with a key
// only their two phones can work out (ECDH, then HKDF on the post's hash): the relay checks that
// both are in the exchange, and can read neither the messages nor who said what in them.
//
// A new room key: the room's steward (the device that opened it, named in the room link as s=)
// makes a new key and seals it to each member card it keeps, in a "room key" note for the next
// epoch. A member left out can't read words sealed from then on; words already read stay read.
// Words notes say which epoch's key sealed them.
//
// What it proves: these steps happened in this order, signed by these two devices, unchanged.
// What it doesn't prove: who owns a device key. The app that issues membership vouches for that.
//
// No DOM code. Needs WebCrypto Ed25519, ECDH P-256, HKDF and AES-GCM.
import { Custody } from "../sites/kitchen/custody.js";

// A record's id: the SHA-256 of its first link, in hex.
const CHAIN_ID = /^[0-9a-f]{64}$/;

// --- EXCHANGE PROFILES -----------------------------------------------------------------
// "need": the step or post isn't whole without it.
const STARS = { stars: { int: [1, 5], need: true } };
const RATED = { by: "either", after: "closed", data: STARS };
const MINUTES = { minutes: { int: [15, 720] } };
const BACKED_OUT = { reason: { one: ["cant_make_it", "not_safe", "other"] } };
const PROFILES = {
  // Someone asks for a hand; a neighbour offers; the asker picks one.
  help: {
    accept_by: "poster",
    lapse_minutes: 24 * 60,
    post: { task: { one: ["groceries", "errand", "yard", "moving", "tech", "company", "other"] }, text_hash: { hash: true } },
    events: {
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true, need: true } } },
      done: { by: "taker", after: ["accepted"], data: MINUTES },
      confirmed: { by: "poster", after: ["done"], data: {} },
      withdrawn: { by: "poster", after: ["post", "accepted"], data: { reason: { one: ["not_needed", "found_help", "no_show", "other"] } } },
      backed_out: { by: "taker", after: ["accepted"], data: { reason: { one: ["cant_make_it", "not_safe", "other"] } } },
      rated: RATED,
    },
    closed: ["confirmed", "withdrawn", "backed_out"],
  },
  // Borrow or lend: the item goes out and comes back, each hand confirming what it got.
  lend: {
    accept_by: "poster",
    lapse_minutes: 24 * 60,
    // item_id: the hash of the owner's item record (Exchange.item), so every loan of one thing
    // adds to that thing's care log.
    post: { item: { one: ["tool", "kitchen", "outdoor", "kids", "books", "other"] }, days: { int: [1, 30] }, text_hash: { hash: true }, item_id: { hash: true } },
    events: {
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true, need: true }, spot: { id: true } } },
      handed_over: { by: "taker", after: ["accepted"], data: {} },
      returned: { by: "poster", after: ["handed_over"], data: { condition: { one: ["as_lent", "worn", "damaged", "not_returned"] } } },
      withdrawn: { by: "poster", after: ["post", "accepted"], data: { reason: { one: ["not_needed", "lent_elsewhere", "no_show", "other"] } } },
      backed_out: { by: "taker", after: ["accepted"], data: { reason: { one: ["cant_make_it", "not_safe", "other"] } } },
      rated: RATED,
    },
    closed: ["returned", "withdrawn", "backed_out"],
  },
  // A ride, sharing costs only: there is no field for a fare.
  ride: {
    accept_by: "poster",
    lapse_minutes: 60,
    post: { purpose: { one: ["medical", "groceries", "work", "school", "errand", "other"] }, seats: { int: [1, 6] }, cost_share: { bool: true }, text_hash: { hash: true } },
    events: {
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true, need: true }, spot: { id: true } } },
      met: { by: "taker", after: ["accepted"], data: {} },
      completed: { by: "poster", after: ["met"], data: {} },
      confirmed: { by: "taker", after: ["completed"], data: {} },
      withdrawn: { by: "poster", after: ["post", "accepted"], data: { reason: { one: ["not_needed", "found_ride", "no_show", "other"] } } },
      backed_out: { by: "taker", after: ["accepted", "met"], data: { reason: { one: ["cant_make_it", "not_safe", "other"] } } },
      rated: RATED,
    },
    closed: ["confirmed", "withdrawn", "backed_out"],
  },
  // Pet care, unpaid: a walk, a feed, a visit, a night.
  pet_care: {
    accept_by: "poster",
    lapse_minutes: 12 * 60,
    post: { care: { one: ["walk", "feed", "visit", "overnight", "other"] }, pets: { int: [1, 6] }, days: { int: [1, 14] }, text_hash: { hash: true } },
    events: {
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true, need: true }, spot: { id: true } } },
      done: { by: "taker", after: ["accepted"], data: MINUTES },
      confirmed: { by: "poster", after: ["done"], data: {} },
      withdrawn: { by: "poster", after: ["post", "accepted"], data: { reason: { one: ["not_needed", "found_help", "no_show", "other"] } } },
      backed_out: { by: "taker", after: ["accepted"], data: BACKED_OUT },
      rated: RATED,
    },
    closed: ["confirmed", "withdrawn", "backed_out"],
  },
  // Shifts: one post, many slots (a meal train, a volunteer rota, a lot too big for one car).
  // Each slot is its own strand: the first to take it holds it, and a slot taken but not done
  // within the lapse time may be taken again.
  shifts: {
    strands: "slots",
    lapse_minutes: 12 * 60,
    post: { task: { one: ["meal", "groceries", "ride", "visit", "pet_care", "chore", "food_run"] }, slots: { int: [1, 30] }, text_hash: { hash: true } },
    events: {
      took: { by: "taker", after: ["post", "released"], data: { slot: { int: [1, 30] } } },
      released: { by: "taker", after: ["took"], data: { slot: { int: [1, 30] }, ...BACKED_OUT } },
      done: { by: "taker", after: ["took"], data: { slot: { int: [1, 30] }, ...MINUTES } },
      confirmed: { by: "poster", after: ["done"], data: { slot: { int: [1, 30] } } },
      rated: { ...RATED, data: { slot: { int: [1, 30] }, ...STARS } },
      withdrawn: { by: "poster", after: ["post"], whole: true, data: { reason: { one: ["not_needed", "found_help", "other"] } } },
    },
    closed: ["confirmed", "withdrawn"],
  },
  // A ring: several people each hand one thing to the next. Nothing moves until every member
  // has joined; any member may pull out before that, and then it is off for everyone.
  ring: {
    strands: "legs",
    lapse_minutes: 48 * 60,
    post: { legs: { legs: 8, need: true }, text_hash: { hash: true } },
    events: {
      joined: { by: "member", after: ["post"], whole: true, data: {} },
      handed_over: { by: "receiver", after: ["set"], data: { leg: { int: [0, 7] } } },
      withdrawn: { by: "member", after: ["post"], whole: true, data: BACKED_OUT },
    },
    closed: ["handed_over", "withdrawn"],
  },
  // For sale or free: the first neighbour to claim it holds it.
  sale: {
    accept_by: "taker",
    lapse_minutes: 24 * 60,
    post: { item: { one: ["furniture", "clothes", "kids", "kitchen", "tools", "food", "other"] }, free: { bool: true }, text_hash: { hash: true } },
    events: {
      taken: { by: "taker", after: ["post"], data: {} },
      met: { by: "poster", after: ["taken"], data: { spot: { id: true } } },
      completed: { by: "poster", after: ["met"], data: {} },
      confirmed: { by: "taker", after: ["completed"], data: {} },
      withdrawn: { by: "poster", after: ["post", "taken"], data: { reason: { one: ["sold_elsewhere", "not_available", "no_show", "other"] } } },
      backed_out: { by: "taker", after: ["taken"], data: BACKED_OUT },
      rated: RATED,
    },
    closed: ["confirmed", "withdrawn", "backed_out"],
  },
};
const ITEMS = ["tool", "kitchen", "outdoor", "kids", "books", "clothes", "furniture", "food", "other"];
const RULES = {
  version: 1,
  max_links: 80,
  max_skew_ms: 5 * 60000,
  // How long a post may stay open, at most.
  max_open_days: 30,
  // How long a step that waits on one side (done, met, completed) waits before it lapses.
  settle_days: 14,
};
// --- END EXCHANGE PROFILES -------------------------------------------------------------

const encoder = new TextEncoder();
const fail = (code, at, reason) => ({ ok: false, code: code, at: at, reason: reason });

/**
 * Builds, signs and checks exchange chains.
 */
export class Exchange {
  static PROFILES = PROFILES;
  static RULES = RULES;

  /**
   * Sign a new post.
   *
   * :param profile: A key of PROFILES.
   * :param fields: The post's fields, as the profile lists them.
   * :param until: When the post closes, ISO time.
   * :param key: The poster's device key.
   * :return: A promise of the chain: [post].
   */
  static async post(profile, fields, until, key) {
    const body = { v: RULES.version, profile: profile, at: new Date(Custody.now()).toISOString(), until: until, fields: fields, key: key.public_x };
    return [await Exchange.signed(body, key)];
  }

  /**
   * An item record: a thing the owner lends again and again. Each loan's post names its hash
   * as item_id, and careLog() reads the loans back as the item's care log.
   *
   * :param item: The lend profile's item kind.
   * :param textHash: The hash of the owner's description, kept on the owner's phone.
   * :param key: The owner's device key.
   * :return: A promise of the signed record.
   */
  static async item(item, textHash, key) {
    return Exchange.signed({ v: RULES.version, item: item, text_hash: textHash, at: new Date(Custody.now()).toISOString(), key: key.public_x }, key);
  }

  /**
   * An item's care log from its loans: how often it went out and how it came back, by month.
   * Only loans that verify, were posted by the item's owner and name this item count. Each
   * hand-over is signed by the borrower and each return by the owner.
   *
   * :param record: The item record.
   * :param chains: Loan chains (others are skipped).
   * :param options: nowMs.
   * :return: A promise of {ok: true, item, since, loans, out, returned: {condition: count},
   *     last, months: {YYYY-MM: loans}} or {ok: false, code, reason}. A care tag prints these
   *     counts and months: no borrower, no dates.
   */
  static async careLog(record, chains, options = {}) {
    if (!record || record.v !== RULES.version || !PROFILES.lend.post.item.one.includes(record.item) || !Custody.isKey(record.key) || !(await Exchange.signatureOk(record))) {
      return { ok: false, code: "bad_item", reason: "That isn't an item record signed by its owner." };
    }
    const id = await Custody.hash(record);
    const returned = Object.fromEntries(PROFILES.lend.events.returned.data.condition.one.map((condition) => [condition, 0]));
    const months = {};
    const seen = new Set();
    let loans = 0;
    let out = 0;
    let last = null;
    for (const chain of chains) {
      const loanId = await Custody.hash(chain[0]);
      if (seen.has(loanId)) {
        continue;
      }
      seen.add(loanId);
      const verified = await Exchange.verify(chain, options);
      if (!verified.ok || verified.profile !== "lend" || chain[0].fields.item_id !== id || verified.poster_key !== record.key) {
        continue;
      }
      const handed = chain.find((link) => link.event === "handed_over");
      if (!handed) {
        continue;
      }
      loans += 1;
      const month = handed.at.slice(0, 7);
      months[month] = (months[month] ?? 0) + 1;
      last = !last || month > last ? month : last;
      const back = chain.find((link) => link.event === "returned");
      if (back) {
        returned[back.data.condition] += 1;
      } else {
        out += 1;
      }
    }
    return { ok: true, item: record.item, since: record.at.slice(0, 7), loans: loans, out: out, returned: returned, last: last, months: months };
  }

  /**
   * Add one signed step.
   *
   * :param chain: The chain so far.
   * :param event: A step of the post's profile.
   * :param data: The step's fields, as the profile lists them.
   * :param key: The signing device's key.
   * :return: A promise of the longer chain. The chain given is not changed.
   */
  static async append(chain, event, data, key) {
    if (!Object.hasOwn(PROFILES[chain[0]?.profile]?.events ?? {}, event)) {
      throw new Error(`"${event}" isn't a step of a ${chain[0]?.profile} exchange.`);
    }
    const body = { v: RULES.version, prev: await Custody.hash(chain[chain.length - 1]), event: event, at: new Date(Custody.now()).toISOString(), data: data ?? {}, key: key.public_x };
    return [...chain, await Exchange.signed(body, key)];
  }

  /**
   * Sign an offer on a post: a note, not a link, so many neighbours can offer.
   *
   * :param post: The post (link 0).
   * :param key: The offering neighbour's device key.
   * :return: A promise of {body, key, sig}.
   */
  static async offer(post, key) {
    const body = { offer: await Custody.hash(post), at: new Date(Custody.now()).toISOString() };
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(Custody.canonical(body)));
    return { body: body, key: key.public_x, sig: Custody.toBase64Url(signature) };
  }

  static async signed(body, key) {
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(Custody.canonical(body)));
    return { ...body, sig: Custody.toBase64Url(signature) };
  }

  /**
   * Check fields against a profile's list: only listed fields, each of its listed type.
   *
   * :return: null when they fit, else the first field that doesn't.
   */
  static misfit(fields, rules) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      return "(not an object)";
    }
    for (const [name, value] of Object.entries(fields)) {
      const rule = Object.hasOwn(rules, name) ? rules[name] : null;
      const fits = rule && (
        (rule.one && rule.one.includes(value)) ||
        (rule.int && Number.isInteger(value) && value >= rule.int[0] && value <= rule.int[1]) ||
        (rule.bool && typeof value === "boolean") ||
        (rule.hash && typeof value === "string" && /^[0-9a-f]{64}$/.test(value)) ||
        (rule.key && Custody.isKey(value)) ||
        (rule.id && typeof value === "string" && /^[a-z0-9-]{1,40}$/.test(value)) ||
        (rule.legs && Exchange.legsOk(value, rule.legs)));
      if (!fits) {
        return name;
      }
    }
    return Object.keys(rules).find((name) => rules[name].need && fields[name] === undefined) ?? null;
  }

  /**
   * Whether a ring's hand-offs are sound: 2 to max legs, each {from, to, item} between two
   * different keys, and no hand-off listed twice.
   */
  static legsOk(legs, max) {
    if (!Array.isArray(legs) || legs.length < 2 || legs.length > max) {
      return false;
    }
    const seen = new Set();
    for (const leg of legs) {
      if (!leg || Object.keys(leg).sort().join() !== "from,item,to" || !Custody.isKey(leg.from) || !Custody.isKey(leg.to) || leg.from === leg.to || !ITEMS.includes(leg.item) || seen.has(`${leg.from}>${leg.to}`)) {
        return false;
      }
      seen.add(`${leg.from}>${leg.to}`);
    }
    return true;
  }

  /**
   * Check a whole chain: the post, hashes, signatures, order, times, who signed, and fields.
   *
   * :param chain: The post, then steps.
   * :param options: nowMs (the checker's clock).
   * :return: A promise of {ok: true, profile, state, poster_key, taker_key, ratings, strands,
   *     minutes, last_at, closed, open} or {ok: false, code, at, reason}. state, taker_key and
   *     ratings are the main strand's (a two-person exchange has only that one). strands holds
   *     every strand's {state, taker, ratings}; minutes lists {from, to, minutes} per
   *     confirmed "done".
   */
  static async verify(chain, options = {}) {
    const nowMs = options.nowMs ?? Custody.now();
    if (!Array.isArray(chain) || !chain.length || chain.length > RULES.max_links) {
      return fail("bad_chain", 0, `An exchange is a post and at most ${RULES.max_links - 1} steps.`);
    }
    const post = chain[0];
    const profile = typeof post?.profile === "string" && Object.hasOwn(PROFILES, post.profile) ? PROFILES[post.profile] : null;
    if (!profile || post.v !== RULES.version || !Custody.isKey(post.key) || "prev" in post) {
      return fail("bad_post", 0, "The first record isn't a post of a known kind.");
    }
    const field = Exchange.misfit(post.fields, profile.post);
    if (field) {
      return fail("bad_field", 0, `The post's "${field}" isn't one the ${post.profile} list allows.`);
    }
    const postAt = Custody.time(post.at);
    const openFor = Custody.time(post.until) - postAt;
    if (!(openFor > 0 && openFor <= RULES.max_open_days * 86400000) || postAt > nowMs + RULES.max_skew_ms) {
      return fail("bad_time", 0, `A post is open for more than nothing and at most ${RULES.max_open_days} days.`);
    }
    if (!(await Exchange.signatureOk(post))) {
      return fail("bad_signature", 0, "The post's signature doesn't match its key.");
    }
    // The strands, by name: "main" for a two-person exchange and for whole-post steps.
    const strands = { main: { state: "post", taker: null, at: null, ratings: {}, minutes: 0 } };
    const legs = profile.strands === "legs" ? post.fields.legs : [];
    const members = new Set(legs.flatMap((leg) => [leg.from, leg.to]));
    const joined = new Set();
    if (profile.strands === "slots") {
      if (!Number.isInteger(post.fields.slots)) {
        return fail("bad_field", 0, "A shifts post says how many slots it has.");
      }
      for (let n = 1; n <= post.fields.slots; n += 1) strands[`slot:${n}`] = { state: "post", taker: null, at: null, ratings: {}, minutes: 0 };
    }
    legs.forEach((leg, n) => {
      strands[`leg:${n}`] = { state: "post", taker: leg.to, at: null, ratings: {}, minutes: 0 };
    });
    const minutes = [];
    let lastAt = postAt;
    for (let i = 1; i < chain.length; i += 1) {
      const link = chain[i];
      const rule = typeof link?.event === "string" && Object.hasOwn(profile.events, link.event) ? profile.events[link.event] : null;
      if (!rule || link.v !== RULES.version) {
        return fail("bad_step", i, `Step ${i} isn't a step of a ${post.profile} exchange.`);
      }
      if (link.prev !== (await Custody.hash(chain[i - 1]))) {
        return fail("broken_chain", i, `Step ${i} doesn't follow the one before it.`);
      }
      if (!(await Exchange.signatureOk(link))) {
        return fail("bad_signature", i, `Step ${i}'s signature doesn't match its key.`);
      }
      const at = Custody.time(link.at);
      // As in a food run: up to max_skew behind the step before, signed on another clock.
      if (!(at >= lastAt - RULES.max_skew_ms) || at > nowMs + RULES.max_skew_ms) {
        return fail("bad_time", i, `Step ${i}'s time is out of order.`);
      }
      const field = Exchange.misfit(link.data, rule.data);
      if (field) {
        return fail("bad_field", i, `Step ${i}'s "${field}" isn't one the ${post.profile} list allows.`);
      }
      const name = rule.whole ? "main" : "slot" in link.data ? `slot:${link.data.slot}` : "leg" in link.data ? `leg:${link.data.leg}` : profile.strands ? null : "main";
      const strand = strands[name];
      if (!strand) {
        return fail("bad_field", i, `Step ${i} names a slot or hand-off this post doesn't have.`);
      }
      if (strands.main.state === "withdrawn" && link.event !== "rated") {
        return fail("out_of_order", i, "This post was withdrawn: nothing more can happen on it.");
      }
      // A ring is set once every member has joined.
      const state = profile.strands === "legs" && name !== "main" && joined.size === members.size ? (strand.state === "post" ? "set" : strand.state) : strand.state;
      const closed = profile.closed.includes(state);
      // A slot taken but not done within the lapse time may be taken again.
      const retake = link.event === "took" && state === "took" && at - strand.at > profile.lapse_minutes * 60000;
      if (rule.after === "closed" ? !closed : !retake && (closed || !rule.after.includes(state))) {
        return fail("out_of_order", i, `"${link.event}" can't come after "${state}".`);
      }
      if (link.event === "withdrawn" && profile.strands === "legs" && joined.size === members.size) {
        return fail("out_of_order", i, "Everyone has joined: the ring is set.");
      }
      if (link.event === "accepted") {
        if (link.data.taker_key === post.key) {
          return fail("self_accept", i, "The poster can't accept their own post.");
        }
        strand.taker = link.data.taker_key;
      }
      if (link.event === "taken" || link.event === "took") {
        if (link.key === post.key) {
          return fail("self_accept", i, "The poster can't take their own post.");
        }
        strand.taker = link.key;
      }
      const signers = { poster: [post.key], taker: [strand.taker], either: [post.key, strand.taker], member: [...members], receiver: [strand.taker] }[rule.by];
      if (!signers.includes(link.key) || (rule.by === "either" && !strand.taker)) {
        return fail("wrong_signer", i, `"${link.event}" must be signed by the ${rule.by === "either" ? "poster or the taker" : rule.by}.`);
      }
      if (link.event === "joined") {
        if (joined.has(link.key)) {
          return fail("joined_twice", i, "Each member joins a ring once.");
        }
        if (postAt + profile.lapse_minutes * 60000 < at) {
          return fail("lapsed", i, "This ring lapsed before everyone joined.");
        }
        joined.add(link.key);
        lastAt = Math.max(lastAt, at);
        continue;
      }
      if (link.event === "rated") {
        if (strand.ratings[link.key] !== undefined) {
          return fail("rated_twice", i, "Each side rates an exchange once.");
        }
        strand.ratings[link.key] = link.data.stars;
      } else {
        if (link.event === "done") {
          strand.minutes = link.data.minutes ?? 0;
        }
        if (link.event === "confirmed" && strand.minutes) {
          minutes.push({ from: strand.taker, to: post.key, minutes: strand.minutes });
        }
        if (link.event === "released") {
          strand.taker = null;
        }
        strand.state = link.event;
        strand.at = at;
      }
      lastAt = Math.max(lastAt, at);
    }
    const main = strands.main;
    const shown = Object.fromEntries(Object.entries(strands).map(([key, strand]) => [key, { state: strand.state, taker: strand.taker, ratings: strand.ratings }]));
    const lapsedRing = profile.strands === "legs" && joined.size < members.size && postAt + profile.lapse_minutes * 60000 < nowMs;
    const state = lapsedRing ? "lapsed" : main.state;
    const others = Object.entries(strands).filter(([key]) => key !== "main");
    const allClosed = others.length > 0 && others.every(([, strand]) => profile.closed.includes(strand.state));
    // A step the other side never answered lapses: the record stops waiting and nothing is
    // credited. A late answer still verifies, and then counts.
    const stalled = (strand) => ["done", "met", "completed"].includes(strand.state) && nowMs - strand.at > RULES.settle_days * 86400000;
    return {
      ok: true,
      id: await Custody.hash(post),
      profile: post.profile,
      state: profile.strands === "legs" && joined.size === members.size ? (allClosed ? "done" : "set") : state,
      poster_key: post.key,
      taker_key: main.taker,
      ratings: main.ratings,
      strands: shown,
      minutes: minutes,
      members: [...members],
      joined: [...joined],
      last_at: new Date(lastAt).toISOString(),
      closed: lapsedRing || profile.closed.includes(main.state) || allClosed || stalled(main),
      lapsed: lapsedRing || Object.values(strands).some(stalled),
      open: state === "post" && Custody.time(post.until) > nowMs && !allClosed,
    };
  }

  /**
   * Everyone in an exchange: the poster, every strand's taker and every ring member. A chain
   * that doesn't verify is listed under its poster only.
   */
  static keysIn(post, verified) {
    const takers = verified.ok ? [...Object.values(verified.strands).map((strand) => strand.taker), ...verified.members] : [];
    return [...new Set([post?.key, ...takers].filter(Boolean))];
  }

  /**
   * Hours given and received per key, from chains that verify: only "done" steps the other side
   * confirmed count. Hours can't be moved: there is no step that gives them to anyone else.
   * Copies of one exchange count once: a copy and its extension, or two forks, give the minutes
   * of the one with the most confirmed.
   *
   * :param verified: Results of verify().
   * :return: {key: {given, received}} in minutes.
   */
  static timebank(verified) {
    const out = {};
    const best = new Map();
    for (const result of verified.filter((r) => r.ok)) {
      const held = best.get(result.id);
      if (!held || result.minutes.length > held.minutes.length) {
        best.set(result.id, result);
      }
    }
    for (const result of best.values()) {
      for (const { from, to, minutes } of result.minutes) {
        out[from] = { given: (out[from]?.given ?? 0) + minutes, received: out[from]?.received ?? 0 };
        out[to] = { given: out[to]?.given ?? 0, received: (out[to]?.received ?? 0) + minutes };
      }
    }
    return out;
  }

  /**
   * Whether an acceptance has sat with no next step past the profile's lapse time.
   *
   * :param chain: A chain that verifies.
   * :param nowMs: The clock.
   * :return: The index of the step before the acceptance, when it has lapsed; else -1.
   */
  static lapsedAt(chain, nowMs = Custody.now()) {
    const profile = PROFILES[chain[0]?.profile];
    const last = chain[chain.length - 1];
    if (!profile || !["accepted", "taken"].includes(last?.event)) {
      return -1;
    }
    return nowMs - Custody.time(last.at) > profile.lapse_minutes * 60000 ? chain.length - 2 : -1;
  }

  // Links whose signature checked out, by their whole canonical text (signature included), so a
  // chain read again (each list, each move tried) checks only its new links. Oldest dropped first.
  static checked = new Map();
  static CHECKED_MAX = 5000;

  static async signatureOk(link) {
    let text;
    try {
      text = Custody.canonical(link);
    } catch {
      return false;
    }
    if (Exchange.checked.has(text)) {
      return true;
    }
    const ok = await Custody.signatureOk(link);
    if (ok) {
      Exchange.checked.set(text, true);
      if (Exchange.checked.size > Exchange.CHECKED_MAX) {
        Exchange.checked.delete(Exchange.checked.keys().next().value);
      }
    }
    return ok;
  }

  static WORDS_LABEL = "ijustus-words-v1";
  static TALK_LABEL = "ijustus-talk-v1";
  static ROOM_KEY_LABEL = "ijustus-roomkey-v1";
  // The most epochs a room may have (new keys), and the most members one note seals to.
  static MAX_EPOCH = 100;
  static MAX_MEMBERS = 300;

  /**
   * Seal bytes with a 32-byte key: the staging envelope, kdf "none".
   *
   * :param key: The raw key, 32 bytes.
   * :param bytes: What to seal.
   * :param label: What it is, bound in as additional data, so an envelope can't be reused as another kind.
   * :return: A promise of {v: 1, alg: "A256GCM", kdf: "none", iv, ct}.
   */
  static async seal(key, bytes, label) {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const aes = await globalThis.crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const ct = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: encoder.encode(`ijustus-env-v1:${label}`) }, aes, bytes);
    return { v: 1, alg: "A256GCM", kdf: "none", iv: Custody.toBase64Url(iv), ct: Custody.toBase64Url(ct) };
  }

  /**
   * Open an envelope from seal().
   *
   * :return: A promise of the bytes, or null when the key, the label or the envelope is wrong.
   */
  static async unseal(key, envelope, label) {
    try {
      if (envelope?.v !== 1 || envelope.alg !== "A256GCM" || envelope.kdf !== "none") {
        return null;
      }
      const aes = await globalThis.crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
      const iv = Custody.fromBase64Url(envelope.iv);
      if (iv.length !== 12) {
        return null;
      }
      return new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: iv, additionalData: encoder.encode(`ijustus-env-v1:${label}`) }, aes, Custody.fromBase64Url(envelope.ct)));
    } catch {
      return null;
    }
  }

  /**
   * A post's own words, sealed with the room key and signed by the poster.
   *
   * :param post: Link 0 of the chain, whose fields carry text_hash.
   * :param text: The words.
   * :param roomKey: The room key, 32 bytes.
   * :param key: The poster's device key.
   * :param epoch: Which of the room's keys this is: 0 for the link's first, then one per new key.
   * :return: A promise of the note {words, key, at, epoch, env, sig}.
   */
  static async words(post, text, roomKey, key, epoch = 0) {
    const env = await Exchange.seal(roomKey, encoder.encode(text), `${Exchange.WORDS_LABEL}:${epoch}`);
    return Exchange.signed({ words: await Custody.hash(post), key: key.public_x, at: new Date(Custody.now()).toISOString(), epoch: epoch, env: env }, key);
  }

  /**
   * Check a words note's shape and signature: on this post, by its poster. Needs no room key,
   * so the relay checks it too.
   */
  static async wordsOk(note, post) {
    try {
      return note.key === post.key && note.words === (await Custody.hash(post)) && typeof note.env?.ct === "string"
        && Exchange.epochOk(note.epoch) && Object.keys(note).sort().join() === "at,env,epoch,key,sig,words" && (await Custody.signatureOk(note));
    } catch {
      return false;
    }
  }

  /**
   * Open a words note with the room key and check it against the post's text_hash.
   *
   * :param roomKey: The key for the note's epoch.
   * :return: A promise of the words, or null when they can't be opened or aren't the post's.
   */
  static async openWords(note, post, roomKey) {
    if (!roomKey || !post.fields?.text_hash || !(await Exchange.wordsOk(note, post))) {
      return null;
    }
    const bytes = await Exchange.unseal(roomKey, note.env, `${Exchange.WORDS_LABEL}:${note.epoch}`);
    if (!bytes) {
      return null;
    }
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
    return hex === post.fields.text_hash ? new TextDecoder().decode(bytes) : null;
  }

  static epochOk(epoch) {
    return Number.isInteger(epoch) && epoch >= 0 && epoch <= Exchange.MAX_EPOCH;
  }

  /**
   * A new key-agreement key for a phone: P-256 ECDH, its private half not extractable.
   *
   * :return: A promise of {privateKey, publicKey, public_x}, public_x the raw public key in base64url.
   */
  static async newMemberKey() {
    const pair = await globalThis.crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const raw = await globalThis.crypto.subtle.exportKey("raw", pair.publicKey);
    return { privateKey: pair.privateKey, publicKey: pair.publicKey, public_x: Custody.toBase64Url(raw) };
  }

  /**
   * A phone's member card: its key-agreement key, signed by its device key.
   *
   * :return: A promise of {member, key, at, sig}.
   */
  static async member(memberKey, key) {
    return Exchange.signed({ member: memberKey.public_x, key: key.public_x, at: new Date(Custody.now()).toISOString() }, key);
  }

  static async memberOk(card) {
    try {
      return /^[A-Za-z0-9_-]{87}$/.test(card.member) && Custody.isKey(card.key) && Object.keys(card).sort().join() === "at,key,member,sig"
        && (await Custody.signatureOk(card));
    } catch {
      return false;
    }
  }

  /**
   * The 32-byte key two phones share: ECDH between one's private key and the other's card,
   * then HKDF on a salt naming what it's for. Both sides get the same key.
   */
  static async pairKey(memberKey, theirMember, salt, info) {
    const theirs = await globalThis.crypto.subtle.importKey("raw", Custody.fromBase64Url(theirMember), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const shared = await globalThis.crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, memberKey.privateKey, 256);
    const hkdf = await globalThis.crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await globalThis.crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: encoder.encode(salt), info: encoder.encode(info) }, hkdf, 256));
  }

  /**
   * A private message on an exchange, from one side to the other, sealed with their pair key.
   *
   * :param post: Link 0 of the chain.
   * :param to: The other side's member card.
   * :param text: The message.
   * :param memberKey: This phone's key-agreement key.
   * :param key: This phone's device key.
   * :return: A promise of the note {talk, key, to, at, env, sig}.
   */
  static async talk(post, to, text, memberKey, key) {
    const id = await Custody.hash(post);
    const pair = await Exchange.pairKey(memberKey, to.member, id, Exchange.TALK_LABEL);
    const env = await Exchange.seal(pair, encoder.encode(text), `${Exchange.TALK_LABEL}:${key.public_x}>${to.key}`);
    return Exchange.signed({ talk: id, key: key.public_x, to: to.key, at: new Date(Custody.now()).toISOString(), env: env }, key);
  }

  /**
   * Check a talk note's shape and signature, and that it is between the poster and someone in
   * the exchange (a taker or a ring member). Needs no key to open it, so the relay checks it too.
   *
   * :param keys: The keys in the exchange, from keysIn().
   */
  static async talkOk(note, post, keys) {
    try {
      return note.talk === (await Custody.hash(post)) && note.key !== note.to && keys.includes(note.key) && keys.includes(note.to)
        && (note.key === post.key || note.to === post.key) && typeof note.env?.ct === "string"
        && Object.keys(note).sort().join() === "at,env,key,sig,talk,to" && (await Custody.signatureOk(note));
    } catch {
      return false;
    }
  }

  /**
   * Open a talk note, sent by this phone or to it.
   *
   * :param other: The other side's member card.
   * :return: A promise of the text, or null.
   */
  static async openTalk(note, post, memberKey, other) {
    if (other?.key !== note.key && other?.key !== note.to) {
      return null;
    }
    try {
      const pair = await Exchange.pairKey(memberKey, other.member, note.talk, Exchange.TALK_LABEL);
      const bytes = await Exchange.unseal(pair, note.env, `${Exchange.TALK_LABEL}:${note.key}>${note.to}`);
      return bytes && note.talk === (await Custody.hash(post)) ? new TextDecoder().decode(bytes) : null;
    } catch {
      return null;
    }
  }

  /**
   * A new room key for the next epoch, sealed to each member card given, signed by the steward.
   *
   * :param room: The room's id.
   * :param epoch: The new epoch: one more than the last.
   * :param roomKey: The new key, 32 bytes.
   * :param cards: The member cards to give it to (checked with memberOk).
   * :param memberKey: The steward's key-agreement key.
   * :param key: The steward's device key.
   * :return: A promise of the note {room, epoch, key, member, at, sealed: {device key: envelope}, sig}.
   */
  static async roomKey(room, epoch, roomKey, cards, memberKey, key) {
    const sealed = {};
    for (const card of cards) {
      const pair = await Exchange.pairKey(memberKey, card.member, `${room}:${epoch}`, Exchange.ROOM_KEY_LABEL);
      sealed[card.key] = await Exchange.seal(pair, roomKey, `${Exchange.ROOM_KEY_LABEL}:${room}:${epoch}:${card.key}`);
    }
    return Exchange.signed({ room: room, epoch: epoch, key: key.public_x, member: memberKey.public_x, at: new Date(Custody.now()).toISOString(), sealed: sealed }, key);
  }

  static async roomKeyOk(note, room) {
    try {
      const entries = Object.entries(note.sealed ?? {});
      return note.room === room && Exchange.epochOk(note.epoch) && note.epoch >= 1 && /^[A-Za-z0-9_-]{87}$/.test(note.member)
        && entries.length <= Exchange.MAX_MEMBERS && entries.every(([who, env]) => Custody.isKey(who) && typeof env?.ct === "string")
        && Object.keys(note).sort().join() === "at,epoch,key,member,room,sealed,sig" && (await Custody.signatureOk(note));
    } catch {
      return false;
    }
  }

  /**
   * Open this phone's copy of a new room key.
   *
   * :param me: This phone's device key's public_x.
   * :return: A promise of the 32-byte key, or null when it wasn't sealed to this phone.
   */
  static async openRoomKey(note, room, me, memberKey) {
    if (!(await Exchange.roomKeyOk(note, room)) || !note.sealed[me]) {
      return null;
    }
    try {
      const pair = await Exchange.pairKey(memberKey, note.member, `${room}:${note.epoch}`, Exchange.ROOM_KEY_LABEL);
      const bytes = await Exchange.unseal(pair, note.sealed[me], `${Exchange.ROOM_KEY_LABEL}:${room}:${note.epoch}:${me}`);
      return bytes?.length === 32 ? bytes : null;
    } catch {
      return null;
    }
  }

  static REPORT_LABEL = "ijustus-report-v1";
  static REPORT_REASONS = ["unsafe", "scam", "abuse", "spam", "other"];
  static REPORT_NOTE_MAX = 280;

  /**
   * A report for the room's steward. Inside, signed by the reporter: the post, a reason and a
   * note, and for a message, the signed message with the one key that opens that conversation,
   * so the steward can check it is what the sender sent. Outside, the relay sees only a one-off
   * key, a time and the sealed part: not who reported, nor what.
   *
   * :param post: Link 0 of the chain reported.
   * :param reason: One of REPORT_REASONS.
   * :param note: The reporter's words, at most REPORT_NOTE_MAX characters; may be empty.
   * :param steward: The steward's member card (its key checked against the room link).
   * :param key: The reporter's device key.
   * :param message: {talk, pair} for a message: the talk note, and the 32-byte key of that conversation.
   * :return: A promise of the note {member, at, env}.
   */
  static async report(post, reason, note, steward, key, message = null) {
    const at = new Date(Custody.now()).toISOString();
    const inner = { report: await Custody.hash(post), reason: reason, note: note, key: key.public_x, at: at };
    if (message) {
      Object.assign(inner, { talk: message.talk, pair: Custody.toBase64Url(message.pair) });
    }
    const signed = await Exchange.signed(inner, key);
    const once = await Exchange.newMemberKey();
    const pair = await Exchange.pairKey(once, steward.member, at, Exchange.REPORT_LABEL);
    return { member: once.public_x, at: at, env: await Exchange.seal(pair, encoder.encode(JSON.stringify(signed)), `${Exchange.REPORT_LABEL}:${steward.key}`) };
  }

  /**
   * Check a report's outside: the shape only, since nothing in it says who sent it.
   */
  static reportOk(note) {
    return /^[A-Za-z0-9_-]{87}$/.test(note?.member ?? "") && typeof note.env?.ct === "string" && typeof note.at === "string"
      && Object.keys(note).sort().join() === "at,env,member";
  }

  /**
   * Open a report on the steward's phone and check what's inside.
   *
   * :param memberKey: The steward's key-agreement key.
   * :param stewardKey: The steward's device key's public_x.
   * :return: A promise of {post, reason, note, by, at, message: {talk, from, to, text} or null},
   *     or null when it isn't a report this steward can open and check. The caller still checks
   *     that the message's two sides are in the exchange (talkOk).
   */
  static async openReport(note, memberKey, stewardKey) {
    try {
      if (!Exchange.reportOk(note)) {
        return null;
      }
      const pair = await Exchange.pairKey(memberKey, note.member, note.at, Exchange.REPORT_LABEL);
      const bytes = await Exchange.unseal(pair, note.env, `${Exchange.REPORT_LABEL}:${stewardKey}`);
      const inner = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
      const fields = inner?.talk ? "at,key,note,pair,reason,report,sig,talk" : "at,key,note,reason,report,sig";
      if (!inner || Object.keys(inner).sort().join() !== fields || inner.at !== note.at || !CHAIN_ID.test(inner.report)
        || !Exchange.REPORT_REASONS.includes(inner.reason) || typeof inner.note !== "string" || inner.note.length > Exchange.REPORT_NOTE_MAX
        || !Custody.isKey(inner.key) || !(await Custody.signatureOk(inner))) {
        return null;
      }
      let message = null;
      if (inner.talk) {
        const talk = inner.talk;
        // Only a side of the conversation can report it, and the words must be what the sender signed.
        if (talk.talk !== inner.report || (talk.key !== inner.key && talk.to !== inner.key) || !(await Custody.signatureOk(talk))) {
          return null;
        }
        const text = await Exchange.unseal(Custody.fromBase64Url(inner.pair), talk.env, `${Exchange.TALK_LABEL}:${talk.key}>${talk.to}`);
        if (!text) {
          return null;
        }
        message = { talk: talk, from: talk.key, to: talk.to, text: new TextDecoder().decode(text) };
      }
      return { post: inner.report, reason: inner.reason, note: inner.note, by: inner.key, at: inner.at, message: message };
    } catch {
      return null;
    }
  }

  /**
   * The steward's note hiding a post from the board.
   *
   * :return: A promise of {hide, key, at, sig}.
   */
  static async hide(postId, key) {
    return Exchange.signed({ hide: postId, key: key.public_x, at: new Date(Custody.now()).toISOString() }, key);
  }

  static async hideOk(note) {
    try {
      return CHAIN_ID.test(note.hide) && Custody.isKey(note.key) && Object.keys(note).sort().join() === "at,hide,key,sig"
        && (await Custody.signatureOk(note));
    } catch {
      return false;
    }
  }

  /**
   * Check an offer note: signed by its key, on this post, and not by the poster.
   */
  static async offerOk(note, post) {
    try {
      if (note.key === post.key || note.body.offer !== (await Custody.hash(post))) {
        return false;
      }
      const key = await globalThis.crypto.subtle.importKey("raw", Custody.fromBase64Url(note.key), { name: "Ed25519" }, false, ["verify"]);
      return await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, Custody.fromBase64Url(note.sig), encoder.encode(Custody.canonical(note.body)));
    } catch {
      return false;
    }
  }
}
