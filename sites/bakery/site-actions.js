// Registers the rescue kitchen's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// The release rules stay in library.js (through the page object); this file only wraps them.
// A pickup ticket is a library slip: its due_at is the lot's end time.
import { App } from "./script.js";
import { Library } from "./library.js";
import { Requests } from "./requests.js";

/**
 * Describes the kitchen's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.catalogAction());
    actions.register(SiteActions.termsAction());
    actions.register(SiteActions.checkoutAction());
    actions.register(SiteActions.returnAction());
    actions.register(SiteActions.openAction());
    actions.register(SiteActions.requestsAction());
    actions.register(SiteActions.offerAction());
  }

  /**
   * Describe the read of the standing requests receivers left here.
   *
   * :return: The action definition.
   */
  static requestsAction() {
    return {
      name: "get_requests",
      description: "Read the standing requests receivers left with this site: each card's site (from), the kinds of food it takes, portions, min_minutes_left and until, the lots that fit it now (fits) and the tickets already offered on it. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readRequests,
    };
  }

  /**
   * Return the cards from the page object.
   *
   * :return: The cards with fits and offers.
   */
  static readRequests() {
    return App.page.getRequests();
  }

  /**
   * Describe offering a lot on a standing request: the donor's side of the callback.
   *
   * :return: The action definition.
   */
  static offerAction() {
    return {
      name: "offer_lot",
      description: "Offer one lot on a standing request: claims it and pins the signed pickup ticket to that receiver's card, where its site collects it when it next asks. The browser asks the person to confirm. Use a from and an item_id from website_get_requests's fits. Returns ok true with the offered ticket, or ok false with a code (no_request, does_not_fit, lot_taken, loan_limit, slot_unavailable) and a reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["from", "item_id"],
        properties: {
          from: { type: "string", minLength: 8, maxLength: 200, description: "The card's from origin, copied exactly." },
          item_id: { type: "string", enum: Library.itemIds() },
          slot: { type: "integer", minimum: 0, maximum: Math.max(...Library.itemIds().map(Library.slotsAhead)) },
        },
      },
      execute: SiteActions.offerLot,
    };
  }

  /**
   * Offer through the page's own function, the one its Offer buttons use.
   *
   * :param args: The validated, confirmed from and item_id.
   * :return: A promise of the offer or the refusal.
   */
  static offerLot(args) {
    return App.page.offer(args);
  }

  /**
   * The schema of a slip id.
   *
   * :return: The JSON schema.
   */
  static slipIdSchema() {
    return {
      type: "string",
      minLength: 10,
      maxLength: 40,
      description: "slip_id from a ticket in website_get_lots's your_loans, copied exactly.",
    };
  }

  /**
   * Describe the read of tonight's lots and this browser's pickup tickets.
   *
   * :return: The action definition.
   */
  static catalogAction() {
    return {
      name: "get_lots",
      description: `Read ${Library.CATALOG.shelf}'s surplus lots for tonight: each lot's id, title, summary, tags, hold_minutes (how long the lot lasts, by the demo's own rule, from the start of its ticket's 30-minute slot), part_of for a half of a lot, pickup_slots for a lot held for later slots, whether it is not released (reference_only, with the reason), and not_now {code: gone, not_ready (with ready_at) or not_this_round, reason} for a lot that can't be taken right now, plus your_loans (this browser's pickup tickets with slip_id, due_at = the lot's end time, and signature), terms_version and terms_hash. Changes nothing. Call it before answering about lots or tickets.`,
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readCatalog,
    };
  }

  /**
   * Return the lots from the page object.
   *
   * :return: The catalog.
   */
  static readCatalog() {
    return App.page.getCatalog();
  }

  /**
   * Describe the read of the ticket terms.
   *
   * :return: The action definition.
   */
  static termsAction() {
    return {
      name: "get_ticket_terms",
      description: "Read the pickup ticket terms: the 30-minute ticket slot, how many tickets at a time, that tickets cannot be renewed or extended, that only the phone that accepted the run can collect, by signing a one-time code at the door (the ticket alone gets nothing), billing (none) and privacy, with terms_version and terms_hash. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readTerms,
    };
  }

  /**
   * Return the ticket terms from the page object.
   *
   * :return: The terms.
   */
  static readTerms() {
    return App.page.getTerms();
  }

  /**
   * Describe the claim, the kitchen's one change the person must confirm.
   *
   * :return: The action definition.
   */
  static checkoutAction() {
    return {
      name: "claim_lot",
      description: "Claim one surplus lot for pickup, free. The browser asks the person to confirm. Returns ok true with the signed pickup ticket (slip_id, item_id, due_at = the lot's end time, issuer_origin, key_id, signature) and its reference (issuer_origin and slip_id): a receiving site needs only the reference and fetches the signed ticket from this site itself, so never copy the signature to one. Or ok false with a code (reference_only = not released, gone = the lot no longer exists, not_ready = not yet (the reason says when), not_this_round, already_on_loan, lot_taken = you hold the whole lot or a half of it, loan_limit, slot_unavailable, slip_unavailable) and a reason. Pass slot for a later pickup slot from the lot's pickup_slots. A refusal is the real answer: report it. The end time is fixed per lot and cannot be moved. Never needs a name or email.",
      // "irreversible" makes the runtime open a confirmation dialog before execute runs.
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["item_id"],
        properties: {
          item_id: {
            type: "string",
            enum: Library.itemIds(),
            description: "The lot's id from website_get_lots. A lot with part_of is a half of that lot.",
          },
          slot: {
            type: "integer",
            minimum: 0,
            maximum: Math.max(...Library.itemIds().map(Library.slotsAhead)),
            description: "Optional. 0 (the default) for the current 30-minute slot, or a later slot listed in the lot's pickup_slots.",
          },
        },
      },
      execute: SiteActions.claimLot,
    };
  }

  /**
   * Claim through the page's own function, the one its Claim buttons use.
   *
   * :param args: The validated, confirmed item_id.
   * :return: A promise of the ticket with its reference, or the refusal.
   */
  static async claimLot(args) {
    const result = await App.page.checkout(args);
    // A receiving site takes the reference and fetches the signed ticket from this site's
    // published table, so the chat never has to copy the signature across sites.
    return result.ok ? { ...result, reference: { issuer_origin: result.slip.issuer_origin, slip_id: result.slip.slip_id } } : result;
  }

  /**
   * Describe releasing a ticket early.
   *
   * :return: The action definition.
   */
  static returnAction() {
    return {
      name: "release_ticket",
      description: "Release one pickup ticket early, so the lot can go to someone else. Call it only when the visitor asks, such as when no driver can go. Tickets cannot be renewed or extended; there is no tool for that. Returns ok true or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id"],
        properties: {
          slip_id: SiteActions.slipIdSchema(),
        },
      },
      execute: SiteActions.releaseTicket,
    };
  }

  /**
   * Release through the page's own function.
   *
   * :param args: The validated slip_id.
   * :return: The release or the refusal.
   */
  static releaseTicket(args) {
    return App.page.returnItem(args);
  }

  /**
   * Describe showing a ticket's pickup card.
   *
   * :return: The action definition.
   */
  static openAction() {
    return {
      name: "show_pickup",
      description: "Show a pickup ticket's card: give slip_id and the whole signature, copied exactly. The door uses this to check a driver's ticket. Returns the lot's pickup card (portions, packing, how to keep it, the label text, where to pick up) and its end time, or ok false (loan_ended = past its end time, bad_signature, terms_changed) with a reason. Changes nothing but the card shown on the page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id", "signature"],
        properties: {
          slip_id: SiteActions.slipIdSchema(),
          signature: {
            type: "string",
            minLength: 128,
            maxLength: 128,
            description: "The ticket's whole signature, unchanged.",
          },
        },
      },
      execute: SiteActions.showPickup,
    };
  }

  /**
   * Show the card through the page's own function.
   *
   * :param args: The validated slip_id and signature.
   * :return: A promise of the pickup card or the refusal.
   */
  static showPickup(args) {
    return App.page.openItem(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
