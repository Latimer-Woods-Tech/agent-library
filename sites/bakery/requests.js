// Standing requests: the callback between a receiver and a donor, with no server. A receiver
// (the shelter or the fridge) leaves a request card with the donor through the donor's
// action bridge: what it takes, how many portions, how much safe time it needs and until
// when. The donor's page and agent see which lots fit each card. When the donor offers one,
// it claims the lot and pins the signed ticket to the card, with a custody chain whose first
// link the donor's own device signs ("offered", to that receiver). Only an offered chain gets
// food at the donor's door (custody.js doorCheck), so a ticket copied from the published slips
// gets nothing. The receiver collects the offer the next time it asks. The bridge stamps each card with the caller's exact origin, so a card
// can't be left in another receiver's name. Cards hold building facts only, never names.
//
// Cards and offers live in the donor's own storage, beside its tickets (library.js). This
// module has no DOM code, and the kitchen and the bakery share it byte for byte.
import { Custody } from "./custody.js";
import { Library } from "./library.js";
import { Stock } from "./stock.js";

// --- REQUEST RULES ---------------------------------------------------------------------
const RULES = {
  takes: ["hot", "cold", "shelf-stable"],
  // A card may need every lot to carry these tags, and avoid lots that contain these.
  diets: ["vegetarian", "vegan"],
  avoids: ["milk", "eggs", "wheat", "soy", "peanuts", "tree_nuts", "fish", "shellfish", "sesame", "celery", "mustard", "pork"],
  max_cards: 5,
  max_portions: 500,
  max_hours_ahead: 24,
};
// --- END REQUEST RULES -----------------------------------------------------------------

/**
 * Keeps the standing request cards receivers leave with this donor, and the offers on them.
 */
export class Requests {
  static RULES = RULES;

  static KEY = "rescue-requests:v1";

  // Whether this donor writes a code on each bag (custody.js bagCode), set on its page.
  static BAG_KEY = "rescue-bag-codes:v1";

  static bagCodes() {
    try {
      return Library.store().getItem(Requests.BAG_KEY) === "on";
    } catch {
      return false;
    }
  }

  static setBagCodes(on) {
    try {
      Library.store().setItem(Requests.BAG_KEY, on ? "on" : "off");
    } catch {
      // Storage blocked: the setting lasts until the page closes.
    }
  }

  /**
   * Where the donor's device key lives: IndexedDB in a browser, memory elsewhere.
   */
  static keyStore = globalThis.indexedDB ? Custody.browserKeyStore("donor") : Custody.memoryKeyStore();

  /**
   * Read the cards still open. A card past its until time is deleted, not just hidden, so a
   * receiver's needs aren't kept longer than it asked.
   *
   * :return: The cards, oldest first.
   */
  static active() {
    let saved = [];
    try {
      saved = JSON.parse(Library.store().getItem(Requests.KEY) || "[]");
    } catch {
      saved = [];
    }
    const nowMs = Library.now();
    const all = Array.isArray(saved) ? saved : [];
    const open = all.filter((card) => Date.parse(card?.until) > nowMs);
    if (open.length !== all.length) {
      Requests.save(open);
    }
    return open;
  }

  /**
   * Save the cards.
   *
   * :param cards: The cards to keep.
   */
  static save(cards) {
    try {
      Library.store().setItem(Requests.KEY, JSON.stringify(cards));
    } catch {
      // Storage full or blocked: the cards last until the page closes.
    }
  }

  /**
   * Leave or replace the caller's card. A receiver has one card per donor.
   *
   * :param args: takes, portions, min_minutes_left, until, and optionally diet (tags every lot
   *     must carry), avoid (what no lot may contain), no_traces (true: nor lots that may carry
   *     traces of it, from a kitchen that handles it) and receiver_key (the receiver's device
   *     key, signed into each offer so only that device can sign how a run ended).
   * :param from: The caller's exact origin, from the bridge, never from the arguments.
   * :return: {ok: true, card} or {ok: false, code, reason}.
   */
  static leave(args, from) {
    const takes = Array.isArray(args?.takes) ? [...new Set(args.takes)] : [];
    const diet = Array.isArray(args?.diet) ? [...new Set(args.diet)] : [];
    const avoid = Array.isArray(args?.avoid) ? [...new Set(args.avoid)] : [];
    const noTraces = args?.no_traces ?? false;
    const portions = args?.portions;
    const minutes = args?.min_minutes_left ?? 0;
    const untilMs = Date.parse(args?.until);
    const receiverKey = args?.receiver_key;
    const nowMs = Library.now();
    if (typeof from !== "string" || !/^https?:\/\/[^/]+$/.test(from)) {
      return { ok: false, code: "no_caller", reason: `${Library.CATALOG.shelf} takes a standing request only from a receiver's own site.` };
    }
    if (!takes.length || takes.some((t) => !RULES.takes.includes(t))) {
      return { ok: false, code: "bad_request", reason: `takes must list some of: ${RULES.takes.join(", ")}.` };
    }
    if ((args?.diet !== undefined && !Array.isArray(args.diet)) || diet.some((d) => !RULES.diets.includes(d)) || (args?.avoid !== undefined && !Array.isArray(args.avoid)) || avoid.some((a) => !RULES.avoids.includes(a)) || typeof noTraces !== "boolean") {
      return { ok: false, code: "bad_request", reason: `diet may list: ${RULES.diets.join(", ")}. avoid may list: ${RULES.avoids.join(", ")}. no_traces is true or false. Anything else, ask the kitchen by phone: this card can't promise it.` };
    }
    if (!Number.isInteger(portions) || portions < 1 || portions > RULES.max_portions || !Number.isInteger(minutes) || minutes < 0) {
      return { ok: false, code: "bad_request", reason: `portions must be 1 to ${RULES.max_portions}, and min_minutes_left a whole number of minutes.` };
    }
    if (!(untilMs > nowMs && untilMs <= nowMs + RULES.max_hours_ahead * 3600000)) {
      return { ok: false, code: "bad_request", reason: `until must be a time in the next ${RULES.max_hours_ahead} hours.` };
    }
    if (receiverKey !== undefined && !Custody.isKey(receiverKey)) {
      return { ok: false, code: "bad_request", reason: "receiver_key is your site's receiver key, exactly as your own page gives it." };
    }
    const others = Requests.active().filter((card) => card.from !== from);
    if (others.length >= RULES.max_cards) {
      return { ok: false, code: "requests_full", reason: `${Library.CATALOG.shelf} already holds ${RULES.max_cards} standing requests. Try again after one ends.` };
    }
    const card = { from: from, takes: takes, diet: diet, avoid: avoid, ...(noTraces ? { no_traces: true } : {}), portions: portions, min_minutes_left: minutes, until: new Date(untilMs).toISOString(), ...(receiverKey ? { receiver_key: receiverKey } : {}), left_at: new Date(nowMs).toISOString(), offers: [] };
    Requests.save([...others, card]);
    return { ok: true, card: card, note: `${Library.CATALOG.shelf} will see which lots fit until ${card.until}. Ask again for offers.` };
  }

  /**
   * The lots that fit a card now: released, on hand, of a kind it takes, carrying every diet
   * tag it needs, containing nothing it avoids, and safe for long enough. A lot that may
   * carry traces of what the card avoids (the donor handles it) fits only if the card didn't
   * ask for no_traces, with may_contain saying so: the receiver decides. A lot whose catalog
   * entry has no contains list never fits a card that avoids anything.
   *
   * :param card: A card.
   * :return: A list of {item_id, title, portions, part_of, due_at, may_contain}.
   */
  static fits(card) {
    const nowMs = Library.now();
    const fits = [];
    for (const id of Library.itemIds()) {
      const item = Library.CATALOG.items[id];
      if (item.reference_only || Library.availability(id) || !item.tags?.some((tag) => card.takes.includes(tag))) {
        continue;
      }
      const avoid = card.avoid ?? [];
      if ((card.diet ?? []).some((d) => !item.tags.includes(d)) || (avoid.length && (!Array.isArray(item.contains) || item.contains.some((c) => avoid.includes(c))))) {
        continue;
      }
      const dueAt = Library.slots(id)[0].due_at;
      if ((Date.parse(dueAt) - nowMs) / 60000 < card.min_minutes_left) {
        continue;
      }
      const traces = (Library.TERMS.handles ?? []).filter((a) => avoid.includes(a));
      if (traces.length && card.no_traces) {
        continue;
      }
      fits.push({ item_id: id, title: item.title, portions: item.preview?.portions ?? null, ...(item.part_of ? { part_of: item.part_of } : {}), due_at: dueAt, ...(traces.length ? { may_contain: traces } : {}) });
    }
    return fits;
  }

  /**
   * Every open card with the lots that fit it, for the donor's own page and agent.
   *
   * :return: {ok: true, requests}.
   */
  static list() {
    return { ok: true, shelf: Library.CATALOG.shelf, requests: Requests.active().map((card) => ({ ...card, offers: Requests.live(card), fits: Requests.fits(card) })) };
  }

  /**
   * A card's offers whose tickets can still be collected.
   *
   * :param card: A card.
   * :return: The offers.
   */
  static live(card) {
    const nowMs = Library.now();
    return (card.offers ?? []).filter((ticket) => Date.parse(ticket.due_at) > nowMs && !(Date.parse(ticket.pickup_by) <= nowMs));
  }

  /**
   * Check an offer the way offer() would, without claiming anything.
   *
   * :param args: from (the card's origin), item_id and slot.
   * :return: {ok: true, card, check} or the refusal.
   */
  static checkOffer(args) {
    const card = Requests.active().find((c) => c.from === args?.from);
    if (!card) {
      return { ok: false, code: "no_request", reason: `No open standing request from ${args?.from}.` };
    }
    if (!Requests.fits(card).some((fit) => fit.item_id === args.item_id)) {
      const needs = [card.diet?.length ? `only ${card.diet.join(" and ")}` : "", card.avoid?.length ? `nothing containing ${card.avoid.join(", ")}${card.no_traces ? " nor traces of it" : ""}` : ""].filter(Boolean).join(", ");
      return { ok: false, code: "does_not_fit", reason: `That lot doesn't fit the request from ${card.from}: it takes ${card.takes.join(", ")}${needs ? ` (${needs})` : ""} with at least ${card.min_minutes_left} minutes of safe time left.` };
    }
    const check = Library.checkCheckout({ item_id: args.item_id, slot: args.slot ?? 0 });
    return check.ok ? { ok: true, card: card, check: check } : check;
  }

  /**
   * Offer a lot on a card: claim it and pin the signed ticket to the card.
   *
   * :param args: from, item_id and slot.
   * :return: A promise of {ok: true, offer, custody} or the refusal.
   */
  static async offer(args) {
    const check = Requests.checkOffer(args);
    if (!check.ok) {
      return check;
    }
    const claimed = await Library.checkout({ item_id: args.item_id, slot: args.slot ?? 0 });
    if (!claimed.ok) {
      return claimed;
    }
    // A browser that can't sign (no Ed25519) still offers the ticket, without a chain.
    let chain = null;
    try {
      // The kind and portions go in the signed offer, so the receiver can apply the
      // temperature rule and count what arrives without asking the donor's site. A bag code,
      // when this donor writes them, lets the receiver's door tell this lot's bag from another.
      const offered = Library.CATALOG.items[claimed.slip.item_id];
      const kind = (offered?.tags ?? []).filter((tag) => RULES.takes.includes(tag));
      const portions = offered?.preview?.portions;
      chain = await Custody.append([claimed.slip], "offered", { to: args.from, ...(check.card.receiver_key ? { to_key: check.card.receiver_key } : {}), kind: kind, ...(Number.isInteger(portions) ? { portions: portions } : {}), ...(Requests.bagCodes() ? { bag: Custody.bagCode() } : {}) }, await Custody.deviceKey(Requests.keyStore));
    } catch {
      chain = null;
    }
    const cards = Requests.active();
    const card = cards.find((c) => c.from === args.from);
    card.offers.push(claimed.slip);
    if (chain) {
      card.custody = { ...(card.custody ?? {}), [claimed.slip.slip_id]: chain };
    }
    Requests.save(cards);
    return { ok: true, shelf: Library.CATALOG.shelf, to: args.from, offer: claimed.slip, custody: chain, note: "The receiver gets this ticket and its custody chain the next time it asks for offers. It checks the ticket against its own rules. The driver shows the chain at the door." };
  }

  /**
   * A lot no longer exists: mark it gone for this round, withdraw every offer of it with a
   * link the donor's device signs, release its tickets, and say what else fits each card the
   * offers were on. The receiver sees the withdrawal the next time it asks for offers; the
   * door refuses the lot even to a driver whose copy of the record doesn't carry it.
   *
   * :param itemId: The lot (a whole lot or a half).
   * :param reason: One of Stock.RULES.gone_reasons.
   * :return: A promise of {ok: true, item_id, reason, withdrawn, replacements} or the refusal.
   */
  static async withdraw(itemId, reason) {
    const gone = Stock.withdraw(itemId, reason);
    if (!gone.ok) {
      return gone;
    }
    const isGone = (id) => Library.availability(id)?.code === "gone";
    let key = null;
    try {
      key = await Custody.deviceKey(Requests.keyStore);
    } catch {
      key = null;
    }
    const withdrawn = [];
    const cards = Requests.active();
    for (const card of cards) {
      for (const ticket of (card.offers ?? []).filter((t) => isGone(t.item_id))) {
        let chain = card.custody?.[ticket.slip_id] ?? null;
        try {
          chain = chain && key ? await Custody.append(chain, "withdrawn", { reason: reason }, key) : chain;
        } catch {
          // A browser that can't sign still withdraws: the door refuses the lot either way.
        }
        card.withdrawn = [...(card.withdrawn ?? []), { item_id: ticket.item_id, slip_id: ticket.slip_id, reason: reason, at: new Date(Library.now()).toISOString(), custody: chain }];
        withdrawn.push({ to: card.from, item_id: ticket.item_id, slip_id: ticket.slip_id });
      }
      card.offers = (card.offers ?? []).filter((t) => !isGone(t.item_id));
    }
    Requests.save(cards);
    for (const loan of Library.loans().filter((l) => isGone(l.item_id))) {
      Library.returnItem({ slip_id: loan.slip_id });
    }
    const replacements = [...new Set(withdrawn.map((w) => w.to))].map((to) => ({ to: to, fits: Requests.fits(cards.find((c) => c.from === to)) }));
    return { ok: true, item_id: itemId, reason: reason, withdrawn: withdrawn, replacements: replacements };
  }

  /**
   * The caller's own card and its offers, for the bridge.
   *
   * :param from: The caller's exact origin, from the bridge.
   * :return: {ok: true, request, offers, custody, withdrawn}: custody[i] is offers[i]'s
   *     chain, or null; withdrawn lists offers of lots that turned out to be gone.
   */
  static offersFor(from) {
    const card = Requests.active().find((c) => c.from === from);
    const offers = card ? Requests.live(card) : [];
    return { ok: true, shelf: Library.CATALOG.shelf, request: card ? { takes: card.takes, diet: card.diet ?? [], avoid: card.avoid ?? [], portions: card.portions, min_minutes_left: card.min_minutes_left, until: card.until } : null, offers: offers, custody: offers.map((ticket) => card.custody?.[ticket.slip_id] ?? null), withdrawn: card?.withdrawn ?? [] };
  }
}
