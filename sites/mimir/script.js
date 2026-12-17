// Page script for one shelf of the Agent Library. Every shelf runs this same file; only
// catalog.js differs. It exports App so that site-actions.js and site.js share one page
// object. The page's buttons and the agent actions call the same methods, so the lending
// rules live in library.js and nowhere else.
import { Library } from "./library.js";

/**
 * The page object: reads the catalog and terms, lends, renews, returns and opens items.
 * The loans themselves are kept by library.js in this shelf's own storage.
 */
class ShelfPage {
  constructor() {
    this.version = 0;
    this.opened = null;
  }

  /**
   * Return the catalog, with this browser's loans and the item opened last.
   *
   * :return: Plain JSON data.
   */
  getCatalog() {
    return {
      ...Library.publicCatalog(),
      opened_item: this.opened ? { item_id: this.opened.item_id, title: this.opened.title } : null,
      version: this.version,
    };
  }

  /**
   * Return the loan terms.
   *
   * :return: The terms with version and hash.
   */
  getTerms() {
    return Library.loanTerms();
  }

  /**
   * Check a checkout the way checkout would, without lending or showing anything, so a
   * confirmation dialog can show a refusal before it opens.
   *
   * :param args: item_id.
   * :return: {ok: true, ...} or the refusal.
   */
  checkCheckout(args) {
    return Library.checkCheckout(args);
  }

  /**
   * Borrow an item and show the loan.
   *
   * :param args: item_id.
   * :return: A promise of the slip, or the refusal.
   */
  async checkout(args) {
    const result = await Library.checkout(args);
    this.changed(result, `Borrowed ${result.title ?? ""} until ${result.slip?.due_at ?? ""}.`);
    return result;
  }

  /**
   * Renew a loan near its due time.
   *
   * :param args: slip_id.
   * :return: A promise of the new slip, or the refusal.
   */
  async renew(args) {
    const result = await Library.renew(args);
    this.changed(result, `Renewed until ${result.slip?.due_at ?? ""}.`);
    return result;
  }

  /**
   * Return a loan early.
   *
   * :param args: slip_id.
   * :return: The return, or the refusal.
   */
  returnItem(args) {
    const result = Library.returnItem(args);
    if (result.ok && this.opened?.slip_id === args.slip_id) {
      this.opened = null;
    }
    this.changed(result, "Returned.");
    return result;
  }

  /**
   * Open a borrowed item with its slip and show its preview.
   *
   * :param args: slip_id and signature.
   * :return: A promise of the preview, or the refusal.
   */
  async openItem(args) {
    const result = await Library.openItem(args);
    if (result.ok) {
      this.opened = { ...result, slip_id: args.slip_id };
    }
    App.showOpened(result);
    return result;
  }

  /**
   * Count a change, redraw the loans and say what happened.
   *
   * :param result: The library's answer.
   * :param done: What to say when it worked.
   */
  changed(result, done) {
    if (result.ok) {
      this.version += 1;
    }
    App.showLoans();
    App.say(result.ok ? done : result.reason, !result.ok);
  }
}

/**
 * Binds the page's buttons to the page object.
 */
export class App {
  static page = new ShelfPage();

  /**
   * Fill the page from the catalog and terms, and start the loan countdowns.
   */
  static start() {
    const catalog = Library.CATALOG;
    const terms = Library.TERMS;
    App.set("shelf-name", catalog.shelf);
    App.set("shelf-notice", catalog.reference_notice);
    App.set("terms-period", `${terms.loan_minutes_from_window_start - terms.slip_window_minutes} to ${terms.loan_minutes_from_window_start} minutes (due ${terms.loan_minutes_from_window_start} minutes after the ${terms.slip_window_minutes}-minute slot it starts in)`);
    App.set("terms-limit", `${terms.max_loans} at a time`);
    App.set("terms-renew", `${terms.max_renewals}, in the last ${terms.renew_within_minutes} minutes`);
    App.set("terms-billing", terms.billing);
    App.set("terms-privacy", terms.privacy);
    App.set("terms-version", terms.terms_version);
    App.set("terms-hash", Library.termsHash());
    App.showCatalog();
    App.showLoans();
    setInterval(App.showLoans, 30000);
  }

  /**
   * Set an element's text, when the page has it.
   *
   * :param id: The element id.
   * :param text: The text.
   */
  static set(id, text) {
    const element = document.getElementById(id);
    if (element) {
      element.textContent = text;
    }
  }

  /**
   * List the catalog, with a Borrow button or the reading-room text for each item.
   */
  static showCatalog() {
    const list = document.getElementById("catalog-list");
    list.replaceChildren();
    for (const [id, item] of Object.entries(Library.CATALOG.items)) {
      const li = document.createElement("li");
      const heading = document.createElement("h3");
      heading.textContent = item.title;
      const summary = document.createElement("p");
      summary.textContent = item.summary;
      li.append(heading, summary);
      if (item.reference_only) {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = `Reference only, not for loan: ${item.reference_reason}`;
        const room = document.createElement("pre");
        room.textContent = JSON.stringify(item.preview, null, 2);
        li.append(note, room);
      } else {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `Borrow ${item.title}`;
        button.addEventListener("click", App.onBorrow.bind(null, id));
        li.append(button);
      }
      list.append(li);
    }
  }

  /**
   * List this browser's loans with the time left and their buttons.
   */
  static showLoans() {
    const list = document.getElementById("loan-list");
    if (!list) {
      return;
    }
    list.replaceChildren();
    const loans = Library.loans();
    App.set("loan-count", `${loans.length} of ${Library.TERMS.max_loans}`);
    for (const loan of loans) {
      const li = document.createElement("li");
      const minutes = Math.max(0, Math.ceil((Date.parse(loan.due_at) - Library.now()) / 60000));
      const line = document.createElement("p");
      line.textContent = `${Library.CATALOG.items[loan.item_id]?.title}: due ${loan.due_at} (${minutes} min left). Slip ${loan.slip_id}.`;
      li.append(line);
      for (const [label, handler] of [["Open", App.onOpen], ["Renew", App.onRenew], ["Return", App.onReturn]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", handler.bind(null, loan));
        li.append(button);
      }
      list.append(li);
    }
  }

  /**
   * Borrow from the page's own button.
   *
   * :param itemId: The item.
   * :return: A promise that settles when the loan is shown.
   */
  static async onBorrow(itemId) {
    await App.page.checkout({ item_id: itemId });
  }

  /**
   * Open a loan from its button.
   *
   * :param loan: The loan.
   * :return: A promise that settles when the item is shown.
   */
  static async onOpen(loan) {
    await App.page.openItem({ slip_id: loan.slip_id, signature: loan.signature });
  }

  /**
   * Renew a loan from its button.
   *
   * :param loan: The loan.
   * :return: A promise that settles when the loan is shown.
   */
  static async onRenew(loan) {
    await App.page.renew({ slip_id: loan.slip_id });
  }

  /**
   * Return a loan from its button.
   *
   * :param loan: The loan.
   */
  static onReturn(loan) {
    App.page.returnItem({ slip_id: loan.slip_id });
  }

  /**
   * Show an opened item, or why it would not open.
   *
   * :param result: The library's answer.
   */
  static showOpened(result) {
    const box = document.getElementById("opened-item");
    if (!box) {
      return;
    }
    box.hidden = false;
    box.textContent = result.ok ? `${result.title} (due ${result.due_at})\n${JSON.stringify(result.preview, null, 2)}` : result.reason;
  }

  /**
   * Say what the last button or action did.
   *
   * :param text: The message.
   * :param bad: Whether it is a refusal.
   */
  static say(text, bad) {
    const box = document.getElementById("shelf-status");
    if (box) {
      box.hidden = false;
      box.className = bad ? "bad" : "";
      box.textContent = text;
    }
  }
}

if (typeof window !== "undefined") {
  App.start();
}
