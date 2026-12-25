// The actions the kitchen shares with other agent sites, through its action bridge. When
// another site's assistant (the shelter's) calls the kitchen's network, the bridge loads this
// module on the kitchen's origin. Only the names in the manifest's "actions.agentTools" that
// an agent also lists reach a partner's agents.
//
// Shared reads (a hidden frame): the lots without anyone's tickets, the ticket terms, and
// show_pickup, which checks a ticket against the signed table and needs no storage.
// Shared write (the kitchen's own window, see borrow-window.js): claim_lot. The person
// confirms there, and the ticket is kept in the kitchen's own storage, as on its page.
// Standing requests (requests.js) also run in the kitchen's own window, never the hidden
// frame, because a hidden frame's storage is not the kitchen's: leave_request, after the
// person approves the card, and get_offers, which reads the caller's own card.
import { Library } from "../library.js";
import { Requests } from "../requests.js";
import { BorrowWindow } from "./borrow-window.js";

/**
 * Shares the kitchen's reads, and its one write, with the shelter.
 */
class BridgeActions {
  /**
   * The sites allowed to call these, as exact origins with the port.
   * PLACEHOLDER: scripts/build-deployment.mjs swaps in the deployed shelter origin.
   */
  static CALLERS = BorrowWindow.CALLERS;

  /**
   * Register the shared actions.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(BridgeActions.catalogAction());
    actions.register(BridgeActions.termsAction());
    actions.register(BridgeActions.openAction());
    actions.register(BorrowWindow.definition());
    actions.register(BridgeActions.leaveRequestAction());
    actions.register(BridgeActions.offersAction());
  }

  /**
   * Describe leaving a standing request card: the receiver's side of the callback.
   *
   * :return: The action definition.
   */
  static leaveRequestAction() {
    return {
      name: "leave_request",
      description: `Leave a standing request with ${Library.CATALOG.shelf}, replacing your earlier one: the kinds of food you take, any diet every lot must meet and anything it must not contain, portions, the fewest minutes a lot must have left before its end time, and until when. The person approves it in a window on ${Library.CATALOG.shelf}'s site. The card names your site, never a person. The kitchen sees which lots fit and may offer one; ask get_offers later. Returns ok true with the card, or ok false with a reason.`,
      effect: "write",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["takes", "portions", "until"],
        properties: {
          takes: { type: "array", minItems: 1, maxItems: Requests.RULES.takes.length, items: { type: "string", enum: Requests.RULES.takes } },
          diet: { type: "array", maxItems: Requests.RULES.diets.length, items: { type: "string", enum: Requests.RULES.diets }, description: "Tags every lot must carry. Leave out when the visitor named no diet." },
          receiver_key: { type: "string", minLength: 43, maxLength: 43, description: "Your site's receiver key, exactly as your own page gives it. Each offer carries it, so only your site's device can sign that the food arrived." },
          avoid: { type: "array", maxItems: Requests.RULES.avoids.length, items: { type: "string", enum: Requests.RULES.avoids }, description: "What no lot may contain. Include every allergy the visitor names; never drop one. A lot that may carry traces still fits, marked may_contain, unless no_traces is true." },
          no_traces: { type: "boolean", description: "True to leave out lots that may carry traces of what avoid lists, as well. Set it when the visitor says the allergy is severe or asks for no traces; if unsure, ask them." },
          portions: { type: "integer", minimum: 1, maximum: Requests.RULES.max_portions },
          min_minutes_left: { type: "integer", minimum: 0, maximum: 1440, description: "The fewest minutes a lot must have left before its end time when offered." },
          until: { type: "string", minLength: 20, maxLength: 30, description: `ISO time the request ends, within ${Requests.RULES.max_hours_ahead} hours.` },
        },
      },
      execute: BridgeActions.leaveRequest,
    };
  }

  /**
   * Leave the card in the calling site's name, taken from the bridge, not the arguments.
   *
   * :param args: The validated card fields.
   * :param context: The bridge's call details, with the calling site's origin.
   * :return: The card or the refusal.
   */
  static leaveRequest(args, context) {
    return Requests.leave(args, context?.callerOrigin);
  }

  /**
   * Describe reading the offers on the caller's own card.
   *
   * :return: The action definition.
   */
  static offersAction() {
    return {
      name: "get_offers",
      description: `Read your standing request with ${Library.CATALOG.shelf} and the lots it has offered on it: each offer is a signed pickup ticket (slip_id, item_id, issued_at, due_at, pickup_by, issuer_origin, key_id, signature) to check and expect like a claimed one. Opens briefly in ${Library.CATALOG.shelf}'s own window. Changes nothing.`,
      effect: "read",
      availability: "top-level",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: BridgeActions.offers,
    };
  }

  /**
   * Return the caller's own card and offers.
   *
   * :param args: None.
   * :param context: The bridge's call details, with the calling site's origin.
   * :return: The card and its offers.
   */
  static offers(args, context) {
    return Requests.offersFor(context?.callerOrigin);
  }

  /**
   * Describe the shared read of tonight's lots.
   *
   * :return: The action definition.
   */
  static catalogAction() {
    return {
      name: "get_lots",
      description: `Read ${Library.CATALOG.shelf}'s surplus lots for tonight: each lot's id, title, summary, tags, hold_minutes (how long the lot lasts, by the demo's own rule, from the start of its ticket's 30-minute slot), part_of for a half of a lot, pickup_slots for a lot held for later slots, and whether it is not released (reference_only, with the reason), terms_version and terms_hash. Changes nothing.`,
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: BridgeActions.catalog,
    };
  }

  /**
   * Return the lots without tickets: they belong to one browser, and this hidden frame
   * cannot see them anyway.
   *
   * :return: The lots.
   */
  static catalog() {
    const { your_loans, ...rest } = Library.publicCatalog();
    return rest;
  }

  /**
   * Describe the shared terms read.
   *
   * :return: The action definition.
   */
  static termsAction() {
    return {
      name: "get_ticket_terms",
      description: "Read the pickup ticket terms: the 30-minute ticket slot, how many tickets at a time, that tickets cannot be renewed or extended, that only the phone that accepted the run can collect, by signing a one-time code at the door (the ticket alone gets nothing), billing (none) and privacy, with terms_version and terms_hash. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: Library.loanTerms,
    };
  }

  /**
   * Describe the shared ticket check that shows a lot's pickup card.
   *
   * :return: The action definition.
   */
  static openAction() {
    return {
      name: "show_pickup",
      description: "Show a pickup ticket's card: give slip_id and the whole signature, copied exactly. Returns the lot's pickup card (portions, packing, how to keep it, the label text, where to pick up) and its end time, or ok false (loan_ended = past its end time, bad_signature, terms_changed) with a reason. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id", "signature"],
        properties: {
          slip_id: { type: "string", minLength: 10, maxLength: 40 },
          signature: { type: "string", minLength: 128, maxLength: 128 },
        },
      },
      execute: Library.openItem,
    };
  }
}

// The bridge calls the module's registerActions export.
export const registerActions = BridgeActions.registerActions;
