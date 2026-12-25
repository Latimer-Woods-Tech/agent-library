// The write the kitchen shares with other agent sites: claiming one surplus lot.
// bridge-actions.js registers it.
//
// A partner's claim runs in a window on the kitchen's own site that the person sees, not in
// the partner's page. This module shows there which lot is released, until when it is safe,
// and the terms, with the kitchen's stylesheet. It asks for no details at all: a ticket
// needs no name or email. The ticket is kept in the kitchen's own storage, the same place
// its page keeps it, and the calling assistant gets back only the signed pickup ticket.
import { Library } from "../library.js";

/**
 * Shares the claim, made in one call, with the rules the kitchen page's own button uses.
 */
export class BorrowWindow {
  /**
   * The sites allowed to claim through this window, as exact origins with the port: the
   * shelter and the community fridge. Never "*". PLACEHOLDER: scripts/build-deployment.mjs
   * swaps in the deployed origins.
   */
  static CALLERS = [
    "https://shelter.agentlibrary.example",
    "https://pantry.agentlibrary.example",
  ];

  /**
   * The confirm button's label, which says what it does.
   */
  static CONFIRM_LABEL = "Claim the lot";

  /**
   * Describe the shared write.
   *
   * :return: The action definition.
   */
  static definition() {
    return {
      name: "claim_lot",
      description: `Claim one surplus lot for pickup, free, in one call. Call website_get_lots first and use its ids. A window opens on ${Library.CATALOG.shelf}'s own site, where the person checks the lot and its safe-until time and confirms; it asks for no name or email. It returns only once they have confirmed or cancelled there. Returns the ticket's reference (issuer_origin and slip_id) with item_id, due_at = safe until and pickup_by; the receiving site fetches the signed ticket from this site itself, so pass on only the reference. Or ok false with the kitchen's reason, such as reference_only (not released), slot_unavailable or the person cancelling. For a later pickup, pass a slot from the lot's pickup_slots; to take half a lot, claim the item whose part_of names it. The safe-until time is fixed per lot; a ticket cannot be extended.`,
      effect: "irreversible",
      availability: "bridge",
      callerOrigins: BorrowWindow.CALLERS,
      // The window below shows the loan and asks the visitor to confirm or cancel, so the
      // bridge's generic dialog of the raw arguments is not needed.
      confirmsInWindow: true,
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
      execute: BorrowWindow.start,
    };
  }

  /**
   * Check the request with the kitchen's rules, then ask the person in this window.
   *
   * :param args: The validated request.
   * :param context: The bridge's call details, with the calling site's origin.
   * :return: A refusal now, or a promise of the slip or the visitor's cancel.
   */
  static start(args, context) {
    // A request the kitchen would refuse gets no window content, only the kitchen's reason.
    const check = Library.checkCheckout(args);
    if (!check.ok) {
      return check;
    }
    const state = {
      request: args,
      check: check,
      caller: BorrowWindow.hostOf(context?.callerOrigin),
      done: false,
    };
    return new Promise(BorrowWindow.show.bind(null, state));
  }

  /**
   * Show what will be released, with Claim and Cancel, and wait for the person.
   *
   * :param state: The request, the kitchen's check, the caller and whether it is done.
   * :param resolve: Resolves the action with its result.
   */
  static show(state, resolve) {
    state.resolve = resolve;
    document.title = Library.CATALOG.shelf;
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = new URL("../styles.css", import.meta.url).href;
    document.head.append(sheet);
    const header = document.createElement("header");
    header.className = "top";
    header.append(BorrowWindow.element("span", Library.CATALOG.shelf, "brand"));
    const box = BorrowWindow.element("main", "");
    const intro = BorrowWindow.element("section", "", "intro");
    intro.append(
      BorrowWindow.element("h1", `Claim ${state.check.item.title}?`),
      BorrowWindow.element("p", `The assistant on ${state.caller} asked ${Library.CATALOG.shelf} to release this lot for pickup. Nothing is charged, and no name or email is needed. When you confirm, its chat gets the signed pickup ticket.`),
    );
    const card = BorrowWindow.element("section", "", "panel");
    card.setAttribute("aria-label", "What you are confirming");
    for (const line of [
      `Lot: ${state.check.item.title}`,
      `Safe until: ${state.check.due_at}. The ticket ends then and cannot be extended.`,
      ...(state.check.slot ? [`Pickup slot: from ${state.check.starts_at}. The ticket can't be used before then.`] : []),
      ...(state.check.pickup_by ? [`Collect by: ${state.check.pickup_by}, or the ticket goes back to ${Library.CATALOG.shelf}.`] : []),
      Library.TERMS.bearer,
      `Limit: ${Library.TERMS.max_loans} tickets at a time.`,
      Library.CATALOG.reference_notice,
    ]) {
      card.append(BorrowWindow.element("p", line));
    }
    const message = BorrowWindow.element("p", "", "field-error");
    message.setAttribute("role", "alert");
    message.hidden = true;
    const confirmButton = BorrowWindow.element("button", BorrowWindow.CONFIRM_LABEL);
    confirmButton.type = "button";
    const cancelButton = BorrowWindow.element("button", "Cancel", "secondary");
    cancelButton.type = "button";
    const actions = BorrowWindow.element("div", "", "actions");
    actions.append(confirmButton, cancelButton);
    confirmButton.addEventListener("click", BorrowWindow.confirm.bind(null, state, box, message));
    cancelButton.addEventListener("click", BorrowWindow.cancel.bind(null, state, box));
    box.append(intro, card, message, actions);
    document.body.append(header, box);
    intro.firstChild.tabIndex = -1;
    intro.firstChild.focus();
  }

  /**
   * Release the lot with the same call the kitchen page's Claim button makes.
   *
   * :param state: The window's state, with the request and the resolver.
   * :param box: The window's content, replaced once the lot is released.
   * :param message: The line that shows the kitchen's refusal.
   * :return: A promise that settles when the window shows the result.
   */
  static async confirm(state, box, message) {
    if (state.done) {
      return;
    }
    state.done = true;
    const result = await Library.checkout(state.request);
    if (!result.ok) {
      // The rules can change while the window waits, such as a ticket claimed in another tab.
      message.textContent = result.reason;
      message.hidden = false;
      state.resolve(result);
      return;
    }
    const done = BorrowWindow.element("section", "", "confirmation");
    done.append(
      BorrowWindow.element("h2", "Claimed"),
      BorrowWindow.element("p", `${result.title} is released to the holder of ticket ${result.slip.slip_id}, safe until ${result.slip.due_at}.`),
      BorrowWindow.element("p", `This window closes now. The chat on ${state.caller} has the ticket too.`),
    );
    box.replaceChildren(done);
    // The chat gets the ticket's reference, not its signature: the receiving site fetches the
    // signed ticket from this site's published table, so no model copies 128 hex digits.
    const { slip_id, issuer_origin, item_id, issued_at, due_at, pickup_by } = result.slip;
    state.resolve({
      ok: true,
      shelf: result.shelf,
      title: result.title,
      reference: { issuer_origin: issuer_origin, slip_id: slip_id },
      item_id: item_id,
      issued_at: issued_at,
      due_at: due_at,
      ...(pickup_by ? { pickup_by: pickup_by } : {}),
      billing: result.billing,
      note: `Claimed. The person confirmed in ${Library.CATALOG.shelf}'s window, which has now closed. Pass on the reference (issuer_origin and slip_id) exactly; the receiving site fetches the signed ticket itself.`,
    });
  }

  /**
   * End the action without a ticket, after the person clicks Cancel.
   *
   * :param state: The resolver, the caller's host and whether it is done.
   * :param box: The window's content.
   */
  static cancel(state, box) {
    if (state.done) {
      return;
    }
    state.done = true;
    const notice = BorrowWindow.element("section", "", "panel");
    notice.append(
      BorrowWindow.element("h2", "Cancelled"),
      BorrowWindow.element("p", `Nothing was released. This window closes now, and the chat on ${state.caller} carries on.`),
    );
    box.replaceChildren(notice);
    state.resolve({
      ok: false,
      code: "cancelled",
      reason: `The person cancelled in ${Library.CATALOG.shelf}'s window. Nothing was released.`,
    });
  }

  /**
   * Give the host of the calling site, for the window's text.
   *
   * :param origin: The caller's origin from the bridge, if any.
   * :return: The host, or "another site" when the origin is missing or not a URL.
   */
  static hostOf(origin) {
    try {
      return new URL(origin).host;
    } catch {
      return "another site";
    }
  }

  /**
   * Make an element with text and an optional class.
   *
   * :param tag: The tag name.
   * :param text: The text.
   * :param className: The class, or "" for none.
   * :return: The element.
   */
  static element(tag, text, className = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) {
      element.className = className;
    }
    return element;
  }
}
