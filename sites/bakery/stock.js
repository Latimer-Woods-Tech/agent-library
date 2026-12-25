// What a donor has on hand right now. The signed catalog lists every lot the donor might
// have; this says which lots are ready, which are still coming and when, and which are gone.
//
// Supply comes in rounds (CATALOG_STOCK.round_minutes: a restaurant's service, a bakery's
// closing). In each round a lot turns up at a random minute in its own range, or not at all
// (its chance). The randomness is seeded by the donor, the lot and the round, so every site
// and every visitor works out the same round with no server: the receiver's page sees the
// same "ready at 21:10" the kitchen does, and a test replays the same night.
//
// A lot that no longer exists (eaten, dropped, spoiled) is withdrawn by the donor: it stays
// gone until the lot turns up again in a later round. A lot handed over at the door is out
// for the round too, so it can't be claimed again once its ticket's pickup time has passed. Gone lots are kept in the donor's own
// storage. Shared byte for byte by the donor sites. No DOM code.
import { CATALOG_STOCK } from "./catalog.js";
import { Library } from "./library.js";

// --- STOCK RULES ------------------------------------------------------------------------
const RULES = {
  // Why a donor may say a lot is gone. Fixed words, so no name or story ends up in a record.
  gone_reasons: ["eaten", "dropped", "spoiled", "given_away", "other"],
};
// --- END STOCK RULES --------------------------------------------------------------------

/**
 * Tonight's stock: rounds of supply, seeded, and the lots the donor has withdrawn.
 */
export class Stock {
  static RULES = RULES;

  static GONE_KEY = "rescue-gone:v1";

  /**
   * Write a time as a person reads it on the page: the hour and minute, in UTC like every
   * time in a record.
   *
   * :param ms: The time.
   * :return: For example "13:46 UTC".
   */
  static clock(ms) {
    return `${new Date(ms).toISOString().slice(11, 16)} UTC`;
  }

  /**
   * The supply plan: round_minutes and, per lot, {from, to, chance}. Tests replace it.
   */
  static plan = CATALOG_STOCK ?? null;

  /**
   * A number in [0, 1) from a text, the same on every machine (FNV-1a, then a mix).
   *
   * :param text: The seed.
   * :return: The number.
   */
  static unit(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    }
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }

  /**
   * The round a time falls in.
   *
   * :param ms: Milliseconds since the epoch.
   * :return: {index, starts_ms, ends_ms}.
   */
  static round(ms = Library.now()) {
    const size = (Stock.plan?.round_minutes ?? 24 * 60) * 60000;
    const index = Math.floor(ms / size);
    return { index: index, starts_ms: index * size, ends_ms: (index + 1) * size };
  }

  /**
   * When a lot turns up in a round, or null when it doesn't this round. A lot with no plan
   * is always there.
   *
   * :param itemId: An item id; a half follows its whole lot.
   * :param index: The round.
   * :return: Milliseconds since the epoch, or null.
   */
  static readyAt(itemId, index = Stock.round().index) {
    const lot = Library.lotOf(itemId);
    const size = (Stock.plan?.round_minutes ?? 24 * 60) * 60000;
    const plan = Stock.plan?.lots?.[lot];
    if (!plan) {
      return index * size;
    }
    const seed = `${Library.CATALOG.shelf}|${lot}|${index}`;
    if (Stock.unit(`${seed}|chance`) >= (plan.chance ?? 1)) {
      return null;
    }
    const minute = plan.from + Math.floor(Stock.unit(`${seed}|minute`) * (plan.to - plan.from + 1));
    return index * size + minute * 60000;
  }

  /**
   * The lots withdrawn this round, by item id.
   *
   * :return: {item_id: {reason, at}}.
   */
  static gone() {
    try {
      const saved = JSON.parse(Library.store().getItem(Stock.GONE_KEY) || "{}");
      return saved?.round === Stock.round().index && saved.lots ? saved.lots : {};
    } catch {
      return {};
    }
  }

  /**
   * Why a lot can't be taken now, for Library.availability: gone, not this round, or not
   * ready yet. A whole lot is gone when either half is, and a half when the whole is.
   *
   * :param itemId: An item id.
   * :return: null, or {code, reason, ready_at?}.
   */
  static availability(itemId) {
    const item = Library.CATALOG.items[itemId];
    const lot = Library.lotOf(itemId);
    const gone = Stock.gone();
    const halfGone = Object.keys(gone).find((id) => id !== lot && Library.lotOf(id) === lot);
    const which = gone[itemId] ? itemId : gone[lot] ? lot : itemId === lot ? halfGone : null;
    if (which && gone[which].reason === "collected") {
      return { code: "collected", reason: `${item.title} was collected tonight. Ask for something else.` };
    }
    if (which) {
      return { code: "gone", reason: `${item.title} is gone (${gone[which].reason}). Ask for something else.` };
    }
    const ready = Stock.readyAt(itemId);
    if (ready === null) {
      return { code: "not_this_round", reason: `${Library.CATALOG.shelf} has no ${item.title} this round. Try again after ${Stock.clock(Stock.round().ends_ms)}.` };
    }
    if (Library.now() < ready) {
      return { code: "not_ready", reason: `${item.title} is expected at about ${Stock.clock(ready)}.`, ready_at: new Date(ready).toISOString() };
    }
    return null;
  }

  /**
   * Mark a lot gone for this round.
   *
   * :param itemId: An item id.
   * :param reason: One of RULES.gone_reasons.
   * :return: {ok: true, item_id, reason} or {ok: false, code, reason}.
   */
  static withdraw(itemId, reason) {
    if (!Library.CATALOG.items[itemId]) {
      return { ok: false, code: "not_in_catalog", reason: `${Library.CATALOG.shelf} has no lot "${itemId}".` };
    }
    if (!RULES.gone_reasons.includes(reason)) {
      return { ok: false, code: "bad_reason", reason: `Say why with one of: ${RULES.gone_reasons.join(", ")}.` };
    }
    if (Stock.availability(itemId)?.code === "collected") {
      return { ok: false, code: "collected", reason: `${Library.CATALOG.items[itemId].title} was already collected tonight.` };
    }
    return Stock.mark(itemId, reason);
  }

  /**
   * Take a lot out for the round because it left at the door. The door calls this after a
   * collection it accepted.
   *
   * :param itemId: The item id collected.
   * :return: {ok: true, item_id, reason: "collected"}.
   */
  static collect(itemId) {
    return Stock.mark(itemId, "collected");
  }

  /**
   * Record a lot as out for this round.
   *
   * :param itemId: An item id in the catalog.
   * :param reason: Why.
   * :return: {ok: true, item_id, reason}.
   */
  static mark(itemId, reason) {
    const lots = { ...Stock.gone(), [itemId]: { reason: reason, at: new Date(Library.now()).toISOString() } };
    try {
      Library.store().setItem(Stock.GONE_KEY, JSON.stringify({ round: Stock.round().index, lots: lots }));
    } catch {
      // Storage blocked: the lot is gone until the page closes.
    }
    return { ok: true, item_id: itemId, reason: reason };
  }
}

Library.availability = Stock.availability;
