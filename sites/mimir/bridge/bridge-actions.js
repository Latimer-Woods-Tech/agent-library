// The actions this shelf shares with other agent sites, through its action bridge. Every
// shelf runs this same file. When another site's assistant calls this shelf's network, the
// bridge loads this module on this shelf's origin. Only the names in the manifest's
// "actions.agentTools" that an agent also lists reach a partner's agents.
//
// Shared reads (a hidden frame): the catalog without anyone's loans, the loan terms, and
// open_item, which checks a slip against the signed table and needs no storage.
// Shared write (this shelf's own window, see borrow-window.js): borrow_item. The visitor
// confirms there, and the loan is kept in this shelf's own storage, as on its page.
import { Library } from "../library.js";
import { BorrowWindow } from "./borrow-window.js";

/**
 * Shares this shelf's reads, and its one write, with the Agent Library desk.
 */
class BridgeActions {
  /**
   * The sites allowed to call these, as exact origins with the port.
   * PLACEHOLDER: scripts/build-deployment.mjs swaps in the deployed desk origin.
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
   * Describe the shared catalog read.
   *
   * :return: The action definition.
   */
  static catalogAction() {
    return {
      name: "get_catalog",
      description: `Read ${Library.CATALOG.shelf}'s catalog: each item's id, title, summary, tags and whether it is reference only, where the catalog came from, terms_version and terms_hash. Changes nothing.`,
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
   * Return the catalog without loans: they belong to one visitor, and this hidden frame
   * cannot see them anyway.
   *
   * :return: The catalog.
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
      name: "get_loan_terms",
      description: "Read the loan terms: loan length, how many loans at a time, renewals, billing (none) and privacy, with terms_version and terms_hash. Changes nothing.",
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
   * Describe the shared slip check that opens an item.
   *
   * :return: The action definition.
   */
  static openAction() {
    return {
      name: "open_item",
      description: "Open a borrowed item with its slip: give slip_id and the whole signature, copied exactly. Returns the item's preview, or ok false (loan_ended, bad_signature, terms_changed) with a reason. Changes nothing.",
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
