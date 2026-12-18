// The lending rules of one shelf in the Agent Library. Every shelf runs this same file
// (tests/run-all.sh checks the copies are identical); only catalog.js differs per shelf.
// This module has no DOM code, so the page, the agent actions and the bridge window can
// all import it. The terms below are public: they are exactly what the page shows.
//
// A loan is a signed slip (see docs/SLIPS.md). Slips are signed ahead of time, one per
// item and 30-minute window, because a static site cannot hold a secret key. The loans
// this browser holds live in this shelf's own storage, on this shelf's origin: no name,
// email or patron id is ever asked for or sent anywhere.
import { CATALOG } from "./catalog.js";

// --- LOAN TERMS (the defaults; a shelf's catalog.js may override them) --------------------
const DEFAULT_TERMS = {
  terms_version: "2026-12-17.1",
  // A slip is issued for a 30-minute window and is due 90 minutes after that window
  // starts, so a loan lasts between 60 and 90 minutes.
  slip_window_minutes: 30,
  loan_minutes_from_window_start: 90,
  // One renewal, only in the last 30 minutes before the due time.
  max_renewals: 1,
  renew_within_minutes: 30,
  max_loans: 3,
  billing: "None. Loans are free and nothing is ever charged.",
  returns: "A loan returns itself at its due time. You can also return it early.",
  privacy: "No name, email or account. Loans are kept only in this browser, on this shelf's own site.",
};
// --- END LOAN TERMS ------------------------------------------------------------------

// A site that lends under other terms or words (the rescue kitchen releases food, and a
// ticket cannot be renewed) sets CATALOG.terms and CATALOG.words. An item may set its own
// hold_minutes. The terms hash covers the catalog, so all of this is signed for.
const TERMS = { ...DEFAULT_TERMS, ...(CATALOG.terms ?? {}) };
const WORDS = { loan: "loan", loans: "loans", borrow: "Borrow", ended: "it returned itself at its due time", ...(CATALOG.words ?? {}) };

/**
 * Lends a shelf's items as time-limited, signed slips, and keeps this browser's loans.
 */
export class Library {
  static CATALOG = CATALOG;

  static TERMS = TERMS;

  /**
   * The SHA-256 hash of the catalog and terms over a canonical JSON form, computed once
   * when this module loads, so checks that must be synchronous can use it.
   */
  static HASH = "";

  /**
   * Where the loans are kept, as an object with getItem and setItem. Tests replace it.
   */
  static storage = null;

  static LEDGER_KEY = "agent-library-loans:v1";

  /**
   * Whether an item can be taken right now, beyond what the signed catalog says. A shelf
   * lends every item; a site that tracks what is on hand tonight (the rescue kitchens: a lot
   * that is gone, or not ready yet) replaces this.
   *
   * :param itemId: An item id.
   * :return: null, or {code, reason} saying why not now.
   */
  static availability = () => null;

  /**
   * The clock, replaceable in tests so slips are the same on any day.
   *
   * :return: Milliseconds since the epoch.
   */
  static now() {
    return Date.now();
  }

  /**
   * Return the hash of the exact catalog and terms this shelf lends under.
   *
   * :return: The lowercase hex digest.
   */
  static termsHash() {
    return Library.HASH;
  }

  /**
   * How long a slip for an item lasts, counted from the start of its window.
   *
   * :param itemId: An item id.
   * :return: Minutes.
   */
  static holdMinutes(itemId) {
    return CATALOG.items[itemId]?.hold_minutes ?? TERMS.loan_minutes_from_window_start;
  }

  /**
   * How many later windows an item can be claimed for, besides the current one. Only a
   * site whose catalog sets an item's slots_ahead has any (the rescue kitchens hold some
   * lots for a later pickup slot); library items are lent from the current window only.
   *
   * :param itemId: An item id.
   * :return: A count, 0 when only the current window is offered.
   */
  static slotsAhead(itemId) {
    return CATALOG.items[itemId]?.slots_ahead ?? 0;
  }

  /**
   * The lot an item belongs to: its part_of for a share of a lot (such as a half), else
   * its own id. A whole lot and a share of it can't be held together.
   *
   * :param itemId: An item id.
   * :return: The lot's id.
   */
  static lotOf(itemId) {
    return CATALOG.items[itemId]?.part_of ?? itemId;
  }

  /**
   * The windows an item can be claimed for now: the current one, then each later one it
   * is held for, with when the slip would start, be collected by and end.
   *
   * :param itemId: An item id.
   * :return: A list of {slot, starts_at, pickup_by, due_at}.
   */
  static slots(itemId) {
    const size = TERMS.slip_window_minutes * 60000;
    const first = Library.windowStart(Library.now());
    const slots = [];
    for (let slot = 0; slot <= Library.slotsAhead(itemId); slot += 1) {
      const startMs = first + slot * size;
      const times = { issued_at: new Date(startMs).toISOString(), due_at: new Date(startMs + Library.holdMinutes(itemId) * 60000).toISOString() };
      slots.push({ slot: slot, starts_at: times.issued_at, ...(Library.pickupBy(times) ? { pickup_by: Library.pickupBy(times) } : {}), due_at: times.due_at });
    }
    return slots;
  }

  /**
   * When a slip must be collected by: issued_at plus the terms' lease_minutes, never later
   * than due_at. Only a site whose terms set lease_minutes has one (the rescue kitchens):
   * an uncollected ticket falls back to the issuer, so every lot always has an owner.
   *
   * :param slip: A slip with issued_at and due_at.
   * :return: The ISO time, or null when the terms set no lease.
   */
  static pickupBy(slip) {
    if (!TERMS.lease_minutes) {
      return null;
    }
    const leaseMs = Date.parse(slip.issued_at) + TERMS.lease_minutes * 60000;
    return new Date(Math.min(leaseMs, Date.parse(slip.due_at))).toISOString();
  }

  /**
   * Return the item ids, in catalog order.
   *
   * :return: A list of ids.
   */
  static itemIds() {
    return Object.keys(CATALOG.items);
  }

  /**
   * Serialize a value with object keys sorted, so an equal catalog always hashes equally.
   *
   * :param value: Any JSON value.
   * :return: The canonical JSON text.
   */
  static canonical(value) {
    if (Array.isArray(value)) {
      return `[${value.map(Library.canonical).join(",")}]`;
    }
    if (value && typeof value === "object") {
      const keys = Object.keys(value).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${Library.canonical(value[k])}`).join(",")}}`;
    }
    return JSON.stringify(value);
  }

  /**
   * Compute a SHA-256 hex digest with the Web Crypto API (browser and Node 22).
   *
   * :param text: The text to hash.
   * :return: A promise of the hex digest.
   */
  static async sha256(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Return the catalog: every item with whether it can be borrowed, and this browser's
   * loans. Leaves out each item's preview, which only a slip opens.
   *
   * :return: The shelf, its items, the loans and the terms identity.
   */
  static publicCatalog() {
    const loans = Library.loans();
    const held = new Set(loans.map((loan) => loan.item_id));
    const items = [];
    for (const [id, item] of Object.entries(CATALOG.items)) {
      const { preview, ...rest } = item;
      // A reference-only item is read here, in the reading room. Any other item's
      // preview opens only with a slip.
      items.push({
        id: id,
        ...rest,
        ...(item.reference_only ? { reading_room: preview } : {}),
        ...(!item.reference_only && Library.slotsAhead(id) ? { pickup_slots: Library.slots(id) } : {}),
        on_loan_to_you: held.has(id),
        ...(Library.availability(id) ? { not_now: Library.availability(id) } : {}),
      });
    }
    return {
      ok: true,
      shelf: CATALOG.shelf,
      reference_notice: CATALOG.reference_notice,
      source: CATALOG.source,
      items: items,
      your_loans: loans,
      terms_version: TERMS.terms_version,
      terms_hash: Library.termsHash(),
    };
  }

  /**
   * Return the loan terms with their version and hash.
   *
   * :return: The terms.
   */
  static loanTerms() {
    return {
      ok: true,
      shelf: CATALOG.shelf,
      terms: TERMS,
      terms_version: TERMS.terms_version,
      terms_hash: Library.termsHash(),
    };
  }

  /**
   * Start of the slip window that holds a moment, in milliseconds.
   *
   * :param nowMs: The moment.
   * :return: The window start in milliseconds since the epoch.
   */
  static windowStart(nowMs) {
    const size = TERMS.slip_window_minutes * 60000;
    return Math.floor(nowMs / size) * size;
  }

  /**
   * Compute the unsigned slip for an item in a window. Pure: the same inputs give the
   * same output, which is how scripts/gen-demo-keys.mjs can sign it ahead of time.
   *
   * :param itemId: An item id from the catalog.
   * :param windowStartMs: The window start.
   * :return: The slip fields, or null for an item that is not lent.
   */
  static async unsignedSlip(itemId, windowStartMs) {
    const item = CATALOG.items[itemId];
    if (!item || item.reference_only) {
      return null;
    }
    const dueMs = windowStartMs + Library.holdMinutes(itemId) * 60000;
    return {
      slip_id: await Library.slipId(dueMs, itemId),
      item_id: itemId,
      terms_version: TERMS.terms_version,
      terms_hash: Library.termsHash(),
      issued_at: new Date(windowStartMs).toISOString(),
      due_at: new Date(dueMs).toISOString(),
    };
  }

  /**
   * Build a self-checking slip id: s_<due base36>_<terms hash prefix>_<tag>.
   *
   * :param dueMs: The due time in milliseconds.
   * :param itemId: The item.
   * :return: A promise of the id.
   */
  static async slipId(dueMs, itemId) {
    const due = Math.floor(dueMs / 1000).toString(36);
    const hash = Library.termsHash();
    const tag = (await Library.sha256(`${hash}|${due}|${itemId}`)).slice(0, 8);
    return `s_${due}_${hash.slice(0, 6)}_${tag}`;
  }

  /**
   * Read a slip id: its due time and whether it was made under the current terms.
   *
   * :param slipId: The id.
   * :return: {ok: true, due_ms} or {ok: false, code, reason}.
   */
  static parseSlipId(slipId) {
    const match = /^s_([0-9a-z]{1,10})_([0-9a-f]{6})_([0-9a-f]{8})$/.exec(String(slipId ?? ""));
    if (!match) {
      return { ok: false, code: "bad_slip_id", reason: "That is not a slip id from this shelf." };
    }
    if (match[2] !== Library.termsHash().slice(0, 6)) {
      return { ok: false, code: "terms_changed", reason: `This shelf's catalog or terms changed since that slip was issued. ${WORDS.borrow} the item again.` };
    }
    const dueMs = parseInt(match[1], 36) * 1000;
    if (Library.now() >= dueMs) {
      return { ok: false, code: "loan_ended", reason: `That ${WORDS.loan} has ended: ${WORDS.ended}. ${WORDS.borrow} the item again.` };
    }
    return { ok: true, due_ms: dueMs };
  }

  /**
   * Where signed slip shards come from: this shelf's slips/ folder, next to this module.
   * Tests replace it. Returns null when there is no shard for the day.
   *
   * :param day: The UTC day as YYYY-MM-DD.
   * :return: A promise of the shard object, or null.
   */
  static async loadShard(day) {
    try {
      const response = await fetch(new URL(`slips/${day}.json`, import.meta.url));
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  static SHARDS = new Map();

  /**
   * Find the pre-signed signature for an item and window. The shelf holds no private key.
   *
   * :param itemId: The item id.
   * :param windowStartMs: The window start.
   * :return: {signature, issuer_origin, key_id}, or null when none is published.
   */
  static async signature(itemId, windowStartMs) {
    const day = new Date(windowStartMs).toISOString().slice(0, 10);
    if (!Library.SHARDS.has(day)) {
      Library.SHARDS.set(day, Library.loadShard(day));
    }
    const shard = await Library.SHARDS.get(day);
    if (!shard || shard.terms_hash !== Library.termsHash()) {
      return null;
    }
    const size = TERMS.slip_window_minutes * 60000;
    const index = Math.floor((windowStartMs - Date.parse(`${day}T00:00:00Z`)) / size);
    const signature = shard.signatures?.[itemId]?.[index];
    return typeof signature === "string" ? { signature: signature, issuer_origin: shard.issuer_origin, key_id: shard.key_id } : null;
  }

  /**
   * Issue the signed slip for an item in the current window, or a later one it is held for.
   *
   * :param itemId: The item id.
   * :param slot: 0 for the current window, n for the nth window after it.
   * :return: A promise of the slip, or a refusal when no signature is published.
   */
  static async signedSlip(itemId, slot = 0) {
    const windowStartMs = Library.windowStart(Library.now()) + slot * TERMS.slip_window_minutes * 60000;
    const unsigned = await Library.unsignedSlip(itemId, windowStartMs);
    const signed = await Library.signature(itemId, windowStartMs);
    if (!unsigned || !signed) {
      return {
        ok: false,
        code: "slip_unavailable",
        reason: "No signed slip is published for this time window, so this shelf will not lend without one. The demo's slip table has run out: regenerate it with scripts/gen-demo-keys.mjs.",
      };
    }
    return {
      ok: true,
      ...unsigned,
      issuer_origin: signed.issuer_origin,
      key_id: signed.key_id,
      signature: signed.signature,
      ...(Library.pickupBy(unsigned) ? { pickup_by: Library.pickupBy(unsigned) } : {}),
    };
  }

  /**
   * Return the storage the loans are kept in: the given one, this origin's localStorage,
   * or memory when the browser blocks storage.
   *
   * :return: An object with getItem and setItem.
   */
  static store() {
    if (!Library.storage) {
      try {
        const local = globalThis.localStorage;
        local.getItem(Library.LEDGER_KEY);
        Library.storage = local;
      } catch {
        Library.storage = new MemoryStore();
      }
    }
    return Library.storage;
  }

  /**
   * Read this browser's loans, leaving out those past their due time: a loan returns
   * itself.
   *
   * :return: The loans, oldest first.
   */
  static loans() {
    let saved = [];
    try {
      saved = JSON.parse(Library.store().getItem(Library.LEDGER_KEY) || "[]");
    } catch {
      saved = [];
    }
    const nowMs = Library.now();
    return (Array.isArray(saved) ? saved : []).filter((loan) => Date.parse(loan?.due_at) > nowMs && !(Date.parse(loan.pickup_by) <= nowMs) && loan.terms_hash === Library.termsHash());
  }

  /**
   * Save this browser's loans.
   *
   * :param loans: The loans to keep.
   */
  static saveLoans(loans) {
    try {
      Library.store().setItem(Library.LEDGER_KEY, JSON.stringify(loans));
    } catch {
      // Storage full or blocked: the loans last until the page closes.
      Library.storage = new MemoryStore();
      Library.storage.setItem(Library.LEDGER_KEY, JSON.stringify(loans));
    }
  }

  /**
   * Check a checkout the way checkout() would, without lending anything, so a dialog or
   * the bridge window can show the shelf's refusal before it asks the visitor.
   *
   * :param args: item_id, and slot when the item is held for later windows.
   * :return: {ok: true, item, slot, starts_at, due_at} or {ok: false, code, reason}.
   */
  static checkCheckout(args) {
    const id = String(args?.item_id ?? "");
    const item = CATALOG.items[id];
    if (!item) {
      return { ok: false, code: "not_in_catalog", reason: `${CATALOG.shelf} has no item "${id}". Read the catalog for the item ids.` };
    }
    if (item.reference_only) {
      return { ok: false, code: "reference_only", reason: `${item.title} is not for ${WORDS.loan}: ${item.reference_reason}` };
    }
    const away = Library.availability(id);
    if (away) {
      return { ok: false, code: away.code, reason: away.reason };
    }
    const loans = Library.loans();
    const slot = args?.slot ?? 0;
    if (!Number.isInteger(slot) || slot < 0 || slot > Library.slotsAhead(id)) {
      const offered = Library.slots(id).map((s) => `slot ${s.slot} from ${s.starts_at}`).join(", ");
      return { ok: false, code: "slot_unavailable", reason: `${CATALOG.shelf} offers ${item.title} only for ${offered}.` };
    }
    if (loans.some((loan) => loan.item_id === id)) {
      return { ok: false, code: "already_on_loan", reason: `${item.title} is already on ${WORDS.loan} to you. ${TERMS.max_renewals ? "Renew it near its due time, or return it." : "Return it first to take it again."}` };
    }
    const taken = loans.find((loan) => loan.item_id === Library.lotOf(id) || Library.lotOf(loan.item_id) === id);
    if (taken) {
      return { ok: false, code: "lot_taken", reason: `You hold ${CATALOG.items[taken.item_id]?.title ?? taken.item_id}, which overlaps ${item.title}. Release that ${WORDS.loan} first.` };
    }
    if (loans.length >= TERMS.max_loans) {
      return { ok: false, code: "loan_limit", reason: `You already have ${TERMS.max_loans} ${WORDS.loans} from ${CATALOG.shelf}, the most allowed. Return one first.` };
    }
    const { pickup_by: pickupBy, due_at: dueAt, starts_at: startsAt } = Library.slots(id)[slot];
    return { ok: true, item: item, slot: slot, starts_at: startsAt, due_at: dueAt, ...(pickupBy ? { pickup_by: pickupBy } : {}) };
  }

  /**
   * Lend an item: issue its signed slip and keep the loan in this browser.
   *
   * :param args: item_id.
   * :return: A promise of {ok: true, slip, ...} or the refusal. Nothing changes on a refusal.
   */
  static async checkout(args) {
    const check = Library.checkCheckout(args);
    if (!check.ok) {
      return check;
    }
    const slip = await Library.signedSlip(args.item_id, check.slot);
    if (!slip.ok) {
      return slip;
    }
    const { ok, ...fields } = slip;
    const loans = Library.loans();
    loans.push({ ...fields, renewals: 0 });
    Library.saveLoans(loans);
    return {
      ok: true,
      shelf: CATALOG.shelf,
      title: check.item.title,
      slip: fields,
      billing: TERMS.billing,
      note: `Free ${WORDS.loan}. It returns itself at due_at. Open it with open_item and the slip's id and signature.`,
    };
  }

  /**
   * Check a renewal the way renew() would, without changing anything.
   *
   * :param args: slip_id.
   * :return: {ok: true, loan} or {ok: false, code, reason}.
   */
  static checkRenew(args) {
    const parsed = Library.parseSlipId(args?.slip_id);
    if (!parsed.ok) {
      return parsed;
    }
    const loan = Library.loans().find((l) => l.slip_id === args.slip_id);
    if (!loan) {
      return { ok: false, code: "not_your_loan", reason: `This browser holds no ${WORDS.loan} with that slip id on this shelf.` };
    }
    if (TERMS.max_renewals === 0) {
      return { ok: false, code: "no_renewals", reason: TERMS.no_renewal_reason ?? `This shelf does not renew. ${WORDS.borrow} the item again after it returns.` };
    }
    if (loan.renewals >= TERMS.max_renewals) {
      return { ok: false, code: "renewal_limit", reason: `This loan was renewed already. The limit is ${TERMS.max_renewals}. Return it and borrow it again.` };
    }
    const opensMs = parsed.due_ms - TERMS.renew_within_minutes * 60000;
    if (Library.now() < opensMs) {
      return { ok: false, code: "too_early_to_renew", reason: `Renewal opens ${TERMS.renew_within_minutes} minutes before the due time, at ${new Date(opensMs).toISOString()}.` };
    }
    return { ok: true, loan: loan };
  }

  /**
   * Renew a loan: replace its slip with a fresh one from the current window.
   *
   * :param args: slip_id.
   * :return: A promise of the new slip, or the refusal.
   */
  static async renew(args) {
    const check = Library.checkRenew(args);
    if (!check.ok) {
      return check;
    }
    const slip = await Library.signedSlip(check.loan.item_id);
    if (!slip.ok) {
      return slip;
    }
    const { ok, ...fields } = slip;
    const loans = Library.loans().filter((l) => l.slip_id !== args.slip_id);
    loans.push({ ...fields, renewals: check.loan.renewals + 1 });
    Library.saveLoans(loans);
    return { ok: true, shelf: CATALOG.shelf, renewed_from: args.slip_id, slip: fields };
  }

  /**
   * Return a loan early.
   *
   * :param args: slip_id.
   * :return: {ok: true, returned} or the refusal.
   */
  static returnItem(args) {
    const loans = Library.loans();
    const loan = loans.find((l) => l.slip_id === args?.slip_id);
    if (!loan) {
      return { ok: false, code: "not_your_loan", reason: `This browser holds no active ${WORDS.loan} with that slip id on this shelf. It may have returned itself already.` };
    }
    Library.saveLoans(loans.filter((l) => l.slip_id !== loan.slip_id));
    return { ok: true, returned: loan.slip_id, item_id: loan.item_id, note: "Returned. The slip no longer opens the item." };
  }

  /**
   * Open a borrowed item: check the slip against the signed table, then give the preview.
   * Stateless, so a partner's hidden bridge frame can run it too.
   *
   * :param args: slip_id and signature from the slip.
   * :return: A promise of the item's preview, or the refusal.
   */
  static async openItem(args) {
    const parsed = Library.parseSlipId(args?.slip_id);
    if (!parsed.ok) {
      return parsed;
    }
    for (const id of Library.itemIds()) {
      const windowStartMs = parsed.due_ms - Library.holdMinutes(id) * 60000;
      const unsigned = await Library.unsignedSlip(id, windowStartMs);
      if (unsigned?.slip_id !== args.slip_id) {
        continue;
      }
      const signed = await Library.signature(id, windowStartMs);
      if (!signed || signed.signature !== args.signature) {
        return { ok: false, code: "bad_signature", reason: "That signature is not the one this shelf issued for the slip." };
      }
      if (Library.now() < Date.parse(unsigned.issued_at)) {
        return { ok: false, code: "not_yet", reason: `This ${WORDS.loan} is for a later slot. It can be used from ${unsigned.issued_at}.` };
      }
      const pickupBy = Library.pickupBy(unsigned);
      if (pickupBy && Library.now() >= Date.parse(pickupBy)) {
        return { ok: false, code: "not_collected", reason: `Nobody collected this ${WORDS.loan} by ${pickupBy}, so it went back to ${CATALOG.shelf}. ${WORDS.borrow} the item again if it is still listed.` };
      }
      const item = CATALOG.items[id];
      return {
        ok: true,
        shelf: CATALOG.shelf,
        item_id: id,
        title: item.title,
        due_at: unsigned.due_at,
        ...(pickupBy ? { pickup_by: pickupBy } : {}),
        preview: item.preview,
      };
    }
    return { ok: false, code: "bad_slip_id", reason: "That slip id does not match any item on this shelf." };
  }
}

/**
 * Storage kept in memory, for a browser that blocks localStorage and for tests.
 */
export class MemoryStore {
  constructor() {
    this.values = new Map();
  }

  /**
   * Read a value.
   *
   * :param key: The key.
   * :return: The value, or null.
   */
  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  /**
   * Save a value.
   *
   * :param key: The key.
   * :param value: The text.
   */
  setItem(key, value) {
    this.values.set(key, String(value));
  }
}

Library.HASH = await Library.sha256(Library.canonical({ catalog: CATALOG, terms: TERMS }));
