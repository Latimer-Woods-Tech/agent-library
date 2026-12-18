// Exchanges between neighbours: the same signed chain as a food run (custody.js), for any kind
// of help. Link 0 is the post, signed by the poster's device. Each later link names the hash of
// the link before it, says what happened, and is signed by the device of the person who did it.
// A profile says, for one kind of exchange, which steps there are, who signs each, which end
// it, how long an acceptance may sit with no next step before it lapses, and which fields a
// post or a step may carry. Every field is from a fixed list or a number: a record can't carry
// a name, a phone number, an address or a price. The app keeps its own words (a post's text) and
// puts only their hash in the record, so the record proves the words weren't changed later.
//
// Roles: the poster signed link 0. The taker is the one other person in the exchange: named by
// the poster's "accepted" (profiles where the poster picks among offers) or the signer of
// "taken" (profiles where the first to claim holds it). Offers are separate signed notes, not
// links, so many neighbours can offer without racing for the chain.
//
// What it proves: these steps happened in this order, signed by these two devices, unchanged.
// What it doesn't prove: who owns a device key. The app that issues membership vouches for that.
//
// No DOM code. Needs WebCrypto Ed25519.
import { Custody } from "../sites/kitchen/custody.js";

// --- EXCHANGE PROFILES -----------------------------------------------------------------
const STARS = { stars: { int: [1, 5] } };
const RATED = { by: "either", after: "closed", data: STARS };
const PROFILES = {
  // Someone asks for a hand; a neighbour offers; the asker picks one.
  help: {
    accept_by: "poster",
    lapse_minutes: 24 * 60,
    post: { task: { one: ["groceries", "errand", "yard", "moving", "tech", "company", "other"] }, text_hash: { hash: true } },
    events: {
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true } } },
      done: { by: "taker", after: ["accepted"], data: {} },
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
    post: { item: { one: ["tool", "kitchen", "outdoor", "kids", "books", "other"] }, days: { int: [1, 30] }, text_hash: { hash: true } },
    events: {
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true }, spot: { id: true } } },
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
      accepted: { by: "poster", after: ["post"], data: { taker_key: { key: true }, spot: { id: true } } },
      met: { by: "taker", after: ["accepted"], data: {} },
      completed: { by: "poster", after: ["met"], data: {} },
      confirmed: { by: "taker", after: ["completed"], data: {} },
      withdrawn: { by: "poster", after: ["post", "accepted"], data: { reason: { one: ["not_needed", "found_ride", "no_show", "other"] } } },
      backed_out: { by: "taker", after: ["accepted", "met"], data: { reason: { one: ["cant_make_it", "not_safe", "other"] } } },
      rated: RATED,
    },
    closed: ["confirmed", "withdrawn", "backed_out"],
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
      backed_out: { by: "taker", after: ["taken"], data: { reason: { one: ["cant_make_it", "not_safe", "other"] } } },
      rated: RATED,
    },
    closed: ["confirmed", "withdrawn", "backed_out"],
  },
};
const RULES = {
  version: 1,
  max_links: 20,
  max_skew_ms: 5 * 60000,
  // How long a post may stay open, at most.
  max_open_days: 30,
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
      const rule = rules[name];
      const fits = rule && (
        (rule.one && rule.one.includes(value)) ||
        (rule.int && Number.isInteger(value) && value >= rule.int[0] && value <= rule.int[1]) ||
        (rule.bool && typeof value === "boolean") ||
        (rule.hash && typeof value === "string" && /^[0-9a-f]{64}$/.test(value)) ||
        (rule.key && Custody.isKey(value)) ||
        (rule.id && typeof value === "string" && /^[a-z0-9-]{1,40}$/.test(value)));
      if (!fits) {
        return name;
      }
    }
    return null;
  }

  /**
   * Check a whole chain: the post, hashes, signatures, order, times, who signed, and fields.
   *
   * :param chain: The post, then steps.
   * :param options: nowMs (the checker's clock).
   * :return: A promise of {ok: true, profile, state, poster_key, taker_key, ratings, last_at,
   *     closed, open} or {ok: false, code, at, reason}.
   */
  static async verify(chain, options = {}) {
    const nowMs = options.nowMs ?? Custody.now();
    if (!Array.isArray(chain) || !chain.length || chain.length > RULES.max_links) {
      return fail("bad_chain", 0, `An exchange is a post and at most ${RULES.max_links - 1} steps.`);
    }
    const post = chain[0];
    const profile = PROFILES[post?.profile];
    if (!profile || post.v !== RULES.version || !Custody.isKey(post.key) || "prev" in post) {
      return fail("bad_post", 0, "The first record isn't a post of a known kind.");
    }
    const field = Exchange.misfit(post.fields, profile.post);
    if (field) {
      return fail("bad_field", 0, `The post's "${field}" isn't one the ${post.profile} list allows.`);
    }
    const openFor = Date.parse(post.until) - Date.parse(post.at);
    if (!(openFor > 0 && openFor <= RULES.max_open_days * 86400000) || Date.parse(post.at) > nowMs + RULES.max_skew_ms) {
      return fail("bad_time", 0, `A post is open for more than nothing and at most ${RULES.max_open_days} days.`);
    }
    if (!(await Exchange.signatureOk(post))) {
      return fail("bad_signature", 0, "The post's signature doesn't match its key.");
    }
    let state = "post";
    let takerKey = null;
    let lastAt = Date.parse(post.at);
    const ratings = {};
    for (let i = 1; i < chain.length; i += 1) {
      const link = chain[i];
      const rule = profile.events[link?.event];
      if (!rule || link.v !== RULES.version) {
        return fail("bad_step", i, `Step ${i} isn't a step of a ${post.profile} exchange.`);
      }
      if (link.prev !== (await Custody.hash(chain[i - 1]))) {
        return fail("broken_chain", i, `Step ${i} doesn't follow the one before it.`);
      }
      if (!(await Exchange.signatureOk(link))) {
        return fail("bad_signature", i, `Step ${i}'s signature doesn't match its key.`);
      }
      const at = Date.parse(link.at);
      if (!(at >= lastAt) || at > nowMs + RULES.max_skew_ms) {
        return fail("bad_time", i, `Step ${i}'s time is out of order.`);
      }
      const field = Exchange.misfit(link.data, rule.data);
      if (field) {
        return fail("bad_field", i, `Step ${i}'s "${field}" isn't one the ${post.profile} list allows.`);
      }
      const closed = profile.closed.includes(state);
      if (rule.after === "closed" ? !closed : closed || !rule.after.includes(state)) {
        return fail("out_of_order", i, `"${link.event}" can't come after "${state}".`);
      }
      if (link.event === "accepted") {
        if (link.data.taker_key === post.key) {
          return fail("self_accept", i, "The poster can't accept their own post.");
        }
        takerKey = link.data.taker_key;
      }
      if (link.event === "taken") {
        if (link.key === post.key) {
          return fail("self_accept", i, "The poster can't take their own post.");
        }
        takerKey = link.key;
      }
      const roleKey = { poster: post.key, taker: takerKey }[rule.by];
      if (rule.by === "either" ? ![post.key, takerKey].includes(link.key) || !takerKey : link.key !== roleKey) {
        return fail("wrong_signer", i, `"${link.event}" must be signed by the ${rule.by === "either" ? "poster or the taker" : rule.by}.`);
      }
      if (link.event === "rated") {
        if (ratings[link.key] !== undefined) {
          return fail("rated_twice", i, "Each side rates an exchange once.");
        }
        ratings[link.key] = link.data.stars;
      }
      // A rating leaves the state as it was.
      state = link.event === "rated" ? state : link.event;
      lastAt = at;
    }
    return {
      ok: true,
      profile: post.profile,
      state: state,
      poster_key: post.key,
      taker_key: takerKey,
      ratings: ratings,
      last_at: new Date(lastAt).toISOString(),
      closed: profile.closed.includes(state),
      open: state === "post" && Date.parse(post.until) > nowMs,
    };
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
    return nowMs - Date.parse(last.at) > profile.lapse_minutes * 60000 ? chain.length - 2 : -1;
  }

  static async signatureOk(link) {
    return Custody.signatureOk(link);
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
