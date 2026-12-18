// The actions the kitchen shares with other agent sites, through its action bridge. When
// another site's assistant (the shelter's) calls the kitchen's network, the bridge loads this
// module on the kitchen's origin. Only the names in the manifest's "actions.agentTools" that
// an agent also lists reach a partner's agents.
//
// Shared reads (a hidden frame): the lots without anyone's tickets, the ticket terms, and
// show_pickup, which checks a ticket against the signed table and needs no storage.
// Shared write (the kitchen's own window, see borrow-window.js): claim_lot. The person
// confirms there, and the ticket is kept in the kitchen's own storage, as on its page.
import { Library } from "../library.js";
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
  }

  /**
   * Describe the shared read of tonight's lots.
   *
   * :return: The action definition.
   */
  static catalogAction() {
    return {
      name: "get_lots",
      description: `Read ${Library.CATALOG.shelf}'s surplus lots for tonight: each lot's id, title, summary, tags, hold_minutes (how long it stays safe from the start of its ticket's 30-minute slot) and whether it is not released (reference_only, with the reason), terms_version and terms_hash. Changes nothing.`,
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
      description: "Read the pickup ticket terms: the 30-minute ticket slot, how many tickets at a time, that tickets cannot be renewed or extended, that any driver holding a ticket can collect (bearer), billing (none) and privacy, with terms_version and terms_hash. Changes nothing.",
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
      description: "Show a pickup ticket's card: give slip_id and the whole signature, copied exactly. Returns the lot's pickup card (portions, packing, how to keep it, the label text, where to pick up) and its safe-until time, or ok false (loan_ended = past safe until, bad_signature, terms_changed) with a reason. Changes nothing.",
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
