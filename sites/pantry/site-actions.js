// Registers the Harbor Lane Shelter's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// The rules stay in intake.js (through the page object); this file wraps them.
import { Intake } from "./intake.js";
import { App } from "./script.js";

/**
 * Describes the shelter's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.readIntakeAction());
    actions.register(SiteActions.expectDeliveryAction());
  }

  /**
   * Describe the read of the shelter's intake.
   *
   * :return: The action definition.
   */
  static readIntakeAction() {
    return {
      name: "get_intake",
      description: "Read the shelter's partner kitchens (each with what it gives and the link to its own page), its intake rules (min_minutes_left, max_expected), tonight's needs (portions, equipment, what it takes, serving time) the deliveries it expects tonight (kitchen, item_id, slip_id, safe until due_at, pickup_by, minutes_left) and receiver_key, to pass exactly in each leave_request. Changes nothing. Call it before asking a kitchen.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readIntake,
    };
  }

  /**
   * Return the intake state.
   *
   * :return: The state as plain JSON data.
   */
  static async readIntake() {
    return { ...App.page.getState(), receiver_key: await Intake.receiverKey() };
  }

  /**
   * Describe the write that checks a pickup ticket and expects the delivery.
   *
   * :return: The action definition.
   */
  static expectDeliveryAction() {
    return {
      name: "expect_delivery",
      description: "Check a pickup ticket a kitchen returned and, when it passes, expect the delivery tonight. Call it only when the visitor asks to claim a lot or check a ticket, after a kitchen returns one. Copy every field exactly as the kitchen returned it. The page verifies the Ed25519 signature against the kitchen's published key, then applies the shelter's rules: at least 30 minutes of safe time left, and room for the lot. Returns ok true with the ticket, minutes_left and pickup_by (collect from the kitchen by then, or the lot goes back), or ok false with a code (bad_signature, unknown_issuer, terms_changed, past_safe_time, key_unavailable, unsigned, too_close_to_safe_time, intake_full) and a reason. Never present a refused ticket as an expected delivery.",
      // "write" runs immediately: it only keeps a copy of a ticket in this tab.
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["slip_id", "item_id", "issuer_origin", "terms_version", "terms_hash", "issued_at", "due_at", "key_id", "signature"],
        properties: {
          slip_id: { type: "string", maxLength: 40, description: "slip_id from the kitchen." },
          item_id: { type: "string", maxLength: 80, description: "item_id from the kitchen." },
          issuer_origin: { type: "string", maxLength: 200, description: "issuer_origin from the kitchen." },
          terms_version: { type: "string", maxLength: 40, description: "terms_version from the kitchen." },
          terms_hash: { type: "string", maxLength: 64, description: "terms_hash from the kitchen." },
          issued_at: { type: "string", maxLength: 40, description: "issued_at from the kitchen." },
          due_at: { type: "string", maxLength: 40, description: "due_at from the kitchen." },
          key_id: { type: "string", maxLength: 40, description: "key_id from the kitchen." },
          signature: { type: "string", maxLength: 128, description: "The whole signature from the kitchen, unchanged." },
          pickup_by: { type: "string", maxLength: 40, description: "pickup_by from the kitchen, if it gave one. The page works it out again from the kitchen's published lease." },
        },
      },
      execute: SiteActions.expectDelivery,
    };
  }

  /**
   * Expect the delivery through the page's own function.
   *
   * :param args: The validated ticket.
   * :return: A promise of the expected delivery, or the refusal.
   */
  static expectDelivery(args) {
    return App.page.expectDelivery(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
