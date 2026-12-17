// Registers this shelf's operations with the agent runtime. Every shelf runs this same file.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// The lending rules stay in library.js (through the page object); this file only wraps them.
import { App } from "./script.js";
import { Library } from "./library.js";

/**
 * Describes this shelf's operations as actions the agents can call.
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
    actions.register(SiteActions.renewAction());
    actions.register(SiteActions.returnAction());
    actions.register(SiteActions.openAction());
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
      description: "slip_id from a loan in website_get_catalog's your_loans, copied exactly.",
    };
  }

  /**
   * Describe the read of the catalog and this browser's loans.
   *
   * :return: The action definition.
   */
  static catalogAction() {
    return {
      name: "get_catalog",
      description: `Read ${Library.CATALOG.shelf}'s catalog: each item's id, title, summary, tags and whether it is reference only, plus your_loans (this browser's loans with slip_id, due_at and signature), where the catalog came from, terms_version and terms_hash. Changes nothing. Call it before answering about items or loans.`,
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
   * Return the catalog from the page object.
   *
   * :return: The catalog.
   */
  static readCatalog() {
    return App.page.getCatalog();
  }

  /**
   * Describe the read of the loan terms.
   *
   * :return: The action definition.
   */
  static termsAction() {
    return {
      name: "get_loan_terms",
      description: "Read the loan terms: loan length, how many loans at a time, renewals, billing (none) and privacy, with terms_version and terms_hash. Changes nothing.",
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
   * Return the loan terms from the page object.
   *
   * :return: The terms.
   */
  static readTerms() {
    return App.page.getTerms();
  }

  /**
   * Describe the checkout, the shelf's one change the visitor must confirm.
   *
   * :return: The action definition.
   */
  static checkoutAction() {
    return {
      name: "checkout",
      description: "Borrow one item for free until its due time. The browser asks the visitor to confirm. Returns ok true with the signed slip (slip_id, item_id, due_at, issuer_origin, key_id, signature), or ok false with a code (reference_only, already_on_loan, loan_limit, slip_unavailable) and a reason. A refusal is the real answer: report it. Never needs a name or email.",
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
            description: "The item's id from website_get_catalog.",
          },
        },
      },
      execute: SiteActions.checkout,
    };
  }

  /**
   * Borrow through the page's own function, the one its Borrow buttons use.
   *
   * :param args: The validated, visitor-confirmed item_id.
   * :return: A promise of the slip or the refusal.
   */
  static checkout(args) {
    return App.page.checkout(args);
  }

  /**
   * Describe the renewal.
   *
   * :return: The action definition.
   */
  static renewAction() {
    return {
      name: "renew_loan",
      description: "Renew one loan with a fresh slip. Call it only when the visitor asks. Renewal opens in the last 30 minutes before due_at, once per loan. Returns the new slip or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id"],
        properties: {
          slip_id: SiteActions.slipIdSchema(),
        },
      },
      execute: SiteActions.renew,
    };
  }

  /**
   * Renew through the page's own function.
   *
   * :param args: The validated slip_id.
   * :return: A promise of the new slip or the refusal.
   */
  static renew(args) {
    return App.page.renew(args);
  }

  /**
   * Describe the early return.
   *
   * :return: The action definition.
   */
  static returnAction() {
    return {
      name: "return_item",
      description: "Return one loan early. Call it only when the visitor asks. The visitor can borrow it again later. Returns ok true or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id"],
        properties: {
          slip_id: SiteActions.slipIdSchema(),
        },
      },
      execute: SiteActions.returnItem,
    };
  }

  /**
   * Return through the page's own function.
   *
   * :param args: The validated slip_id.
   * :return: The return or the refusal.
   */
  static returnItem(args) {
    return App.page.returnItem(args);
  }

  /**
   * Describe opening a borrowed item.
   *
   * :return: The action definition.
   */
  static openAction() {
    return {
      name: "open_item",
      description: "Open a borrowed item with its slip: give slip_id and the whole signature, copied exactly. Returns the item's preview, or ok false (loan_ended, bad_signature, terms_changed) with a reason. Changes nothing but the item shown on the page.",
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
            description: "The slip's whole signature, unchanged.",
          },
        },
      },
      execute: SiteActions.openItem,
    };
  }

  /**
   * Open through the page's own function.
   *
   * :param args: The validated slip_id and signature.
   * :return: A promise of the preview or the refusal.
   */
  static openItem(args) {
    return App.page.openItem(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
