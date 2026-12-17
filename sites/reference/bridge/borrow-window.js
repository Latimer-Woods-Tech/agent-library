// The write this shelf shares with other agent sites: borrowing one item.
// bridge-actions.js registers it.
//
// A partner's write runs in a window on this shelf that the visitor sees, not in the
// partner's page. This module shows there what will be lent, until when, and the terms,
// with the shelf's stylesheet. It asks for no details at all: a loan needs no name or
// email. The loan is kept in this shelf's own storage, the same place its page keeps it,
// and the calling assistant gets back only the signed slip.
import { Library } from "../library.js";

/**
 * Shares the checkout, made in one call, with the rules the shelf page's own button uses.
 */
export class BorrowWindow {
  /**
   * The sites allowed to borrow through this window, as exact origins with the port.
   * Never "*". PLACEHOLDER: scripts/build-deployment.mjs swaps in the deployed desk origin.
   */
  static CALLERS = [
    "https://desk.agentlibrary.example",
  ];

  /**
   * The confirm button's label, which says what it does.
   */
  static CONFIRM_LABEL = "Borrow it";

  /**
   * Describe the shared write.
   *
   * :return: The action definition.
   */
  static definition() {
    return {
      name: "borrow_item",
      description: "Borrow one item for free until its due time, in one call. Call website_get_catalog first and use its ids. A window opens on this shelf, where the visitor checks the loan and confirms; it asks for no name or email. It returns only once the visitor has confirmed or cancelled there. Returns the signed slip (slip_id, item_id, due_at, issuer_origin, key_id, signature) to copy exactly, or ok false with the shelf's reason, such as reference_only or the visitor cancelling.",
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
            description: "The item's id from website_get_catalog.",
          },
        },
      },
      execute: BorrowWindow.start,
    };
  }

  /**
   * Check the request with the shelf's rules, then ask the visitor in this window.
   *
   * :param args: The validated request.
   * :param context: The bridge's call details, with the calling site's origin.
   * :return: A refusal now, or a promise of the slip or the visitor's cancel.
   */
  static start(args, context) {
    // A request the shelf would refuse gets no window content, only the shelf's reason.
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
   * Show what will be lent, with Borrow and Cancel, and wait for the visitor.
   *
   * :param state: The request, the shelf's check, the caller and whether it is done.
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
      BorrowWindow.element("h1", `Borrow ${state.check.item.title}?`),
      BorrowWindow.element("p", `The assistant on ${state.caller} asked to borrow this for you. Nothing is charged, and no name or email is needed. When you confirm, its chat gets the signed loan slip.`),
    );
    const card = BorrowWindow.element("section", "", "panel");
    card.setAttribute("aria-label", "What you are confirming");
    for (const line of [
      `Item: ${state.check.item.title}`,
      `Due back: ${state.check.due_at}. The loan returns itself then.`,
      `Limit: ${Library.TERMS.max_loans} loans at a time; ${Library.TERMS.max_renewals} renewal near the due time.`,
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
   * Lend the item with the same call the shelf page's Borrow button makes.
   *
   * :param state: The window's state, with the request and the resolver.
   * :param box: The window's content, replaced once the item is lent.
   * :param message: The line that shows the shelf's refusal.
   * :return: A promise that settles when the window shows the result.
   */
  static async confirm(state, box, message) {
    if (state.done) {
      return;
    }
    state.done = true;
    const result = await Library.checkout(state.request);
    if (!result.ok) {
      // The rules can change while the window waits, such as a loan made in another tab.
      message.textContent = result.reason;
      message.hidden = false;
      state.resolve(result);
      return;
    }
    const done = BorrowWindow.element("section", "", "confirmation");
    done.append(
      BorrowWindow.element("h2", "Borrowed"),
      BorrowWindow.element("p", `${result.title} is yours until ${result.slip.due_at}. Slip ${result.slip.slip_id}.`),
      BorrowWindow.element("p", `This window closes now. The chat on ${state.caller} has the slip too.`),
    );
    box.replaceChildren(done);
    state.resolve({ ...result, note: "Borrowed. The visitor confirmed in the shelf's window, which has now closed. Copy the slip exactly." });
  }

  /**
   * End the action without a loan, after the visitor clicks Cancel.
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
      BorrowWindow.element("p", `Nothing was lent. This window closes now, and the chat on ${state.caller} carries on.`),
    );
    box.replaceChildren(notice);
    state.resolve({
      ok: false,
      code: "cancelled",
      reason: "The visitor cancelled in the shelf's window. Nothing was lent.",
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
