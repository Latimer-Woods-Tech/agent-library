// Registers the Agent Library desk's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// The rules stay in desk_logic.js (through the page object); this file wraps them.
import { App } from "./script.js";

/**
 * Describes the desk's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.readDeskAction());
    actions.register(SiteActions.recordLoanAction());
  }

  /**
   * Describe the read of the desk.
   *
   * :return: The action definition.
   */
  static readDeskAction() {
    return {
      name: "get_desk",
      description: "Read the shelves on this desk, each with what it lends and the link to its own page, and the verified loan slips kept in this tab (shelf, item_id, slip_id, due_at, link). Changes nothing. Call it before asking a shelf, and when you need a shelf's link.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readDesk,
    };
  }

  /**
   * Return the desk state.
   *
   * :return: The state as plain JSON data.
   */
  static readDesk() {
    return App.page.getState();
  }

  /**
   * Describe the write that checks and keeps a slip.
   *
   * :return: The action definition.
   */
  static recordLoanAction() {
    return {
      name: "record_loan",
      description: "Check a loan slip a shelf returned and keep it on this desk. Call it only when the visitor asks to borrow and a shelf has returned a slip. Copy every field exactly as the shelf returned it. The page verifies the Ed25519 signature against the shelf's published key, the terms hash and the due time. Returns ok true with the kept slip and minutes_left, or ok false with a state (bad_signature, unknown_issuer, terms_changed, loan_ended, key_unavailable, unsigned) and a reason. Never present a refused slip as a loan.",
      // "write" runs immediately: it only keeps a copy of a slip in this tab.
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id", "item_id", "issuer_origin", "terms_version", "terms_hash", "issued_at", "due_at", "key_id", "signature"],
        properties: {
          slip_id: { type: "string", maxLength: 40, description: "slip_id from the shelf." },
          item_id: { type: "string", maxLength: 80, description: "item_id from the shelf." },
          issuer_origin: { type: "string", maxLength: 200, description: "issuer_origin from the shelf." },
          terms_version: { type: "string", maxLength: 40, description: "terms_version from the shelf." },
          terms_hash: { type: "string", maxLength: 64, description: "terms_hash from the shelf." },
          issued_at: { type: "string", maxLength: 40, description: "issued_at from the shelf." },
          due_at: { type: "string", maxLength: 40, description: "due_at from the shelf." },
          key_id: { type: "string", maxLength: 40, description: "key_id from the shelf." },
          signature: { type: "string", maxLength: 128, description: "The whole signature from the shelf, unchanged." },
        },
      },
      execute: SiteActions.recordLoan,
    };
  }

  /**
   * Keep the slip through the page's own function.
   *
   * :param args: The validated slip.
   * :return: A promise of the kept slip, or the refusal.
   */
  static recordLoan(args) {
    return App.page.recordLoan(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
