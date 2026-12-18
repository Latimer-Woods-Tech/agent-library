// Page script for the Agent Library desk. It exports App so that site-actions.js and
// site.js share one page object. The rules live in desk_logic.js.
import { DeskRules } from "./desk_logic.js";

/**
 * The page object: reads the desk and keeps checked slips.
 */
class DeskPage {
  constructor() {
    this.version = 0;
  }

  /**
   * Return the shelves with their links, and the slips kept in this tab.
   *
   * :return: Plain JSON data.
   */
  getState() {
    return {
      ok: true,
      shelves: DeskRules.SHELVES.map((s) => ({ id: s.id, label: s.label, about: s.about, link: s.site })),
      loans: DeskRules.loans().map((k) => ({ shelf: k.label, item_id: k.slip.item_id, slip_id: k.slip.slip_id, due_at: k.slip.due_at, link: DeskRules.SHELVES.find((s) => s.id === k.shelf)?.site })),
      version: this.version,
    };
  }

  /**
   * Check a slip and keep it when it verifies.
   *
   * :param slip: The slip fields and signature.
   * :return: A promise of the kept loan, or the refusal.
   */
  async recordLoan(slip) {
    const result = await DeskRules.recordLoan(slip);
    if (result.ok) {
      this.version += 1;
    }
    App.showLoans();
    App.say(result.ok ? `Kept a verified slip from ${result.shelf}, due ${result.slip.due_at}.` : `Slip not kept: ${result.reason}`, !result.ok);
    return result;
  }
}

/**
 * Draws the shelves and the kept slips.
 */
export class App {
  static page = new DeskPage();

  /**
   * Fill the page and start the countdowns.
   */
  static start() {
    const list = document.getElementById("shelf-list");
    list.replaceChildren();
    for (const shelf of DeskRules.SHELVES) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = shelf.site;
      link.textContent = shelf.label;
      const about = document.createElement("span");
      about.textContent = ` ${shelf.about}`;
      li.append(link, about);
      list.append(li);
    }
    App.showLoans();
    setInterval(App.showLoans, 30000);
    document.getElementById("check-form")?.addEventListener("submit", App.onCheck);
  }

  /**
   * Check a pasted slip against its shelf's published key, without keeping it.
   *
   * :param event: The form's submit event.
   * :return: A promise that settles when the verdict is shown.
   */
  static async onCheck(event) {
    event.preventDefault();
    const box = document.getElementById("check-result");
    let slip;
    try {
      slip = JSON.parse(document.getElementById("check-slip").value);
    } catch {
      App.show(box, "That is not JSON. Paste the whole slip, braces included.", true);
      return;
    }
    const check = await DeskRules.checkSlip(slip);
    const where = check.shelf ? ` Key from ${new URL("agent-manifest.json", check.shelf.site).href}.` : "";
    App.show(box, `${check.state}: ${check.detail}${where}`, !check.ok);
  }

  /**
   * Show a message in a status box.
   *
   * :param box: The element.
   * :param text: The message.
   * :param bad: Whether it is a refusal.
   */
  static show(box, text, bad) {
    box.hidden = false;
    box.className = bad ? "bad" : "";
    box.textContent = text;
  }

  /**
   * List the kept slips with the time left.
   */
  static showLoans() {
    const list = document.getElementById("desk-loans");
    if (!list) {
      return;
    }
    list.replaceChildren();
    const loans = DeskRules.loans();
    if (!loans.length) {
      const li = document.createElement("li");
      li.textContent = "No slips yet. Ask the assistant to borrow something.";
      list.append(li);
    }
    for (const kept of loans) {
      const li = document.createElement("li");
      const minutes = Math.max(0, Math.ceil((Date.parse(kept.slip.due_at) - DeskRules.now()) / 60000));
      li.textContent = `${kept.label}: ${kept.slip.item_id}, due ${kept.slip.due_at} (${minutes} min left). Slip ${kept.slip.slip_id}, signature verified.`;
      list.append(li);
    }
  }

  /**
   * Say what the last action did.
   *
   * :param text: The message.
   * :param bad: Whether it is a refusal.
   */
  static say(text, bad) {
    const box = document.getElementById("desk-status");
    if (box) {
      App.show(box, text, bad);
    }
  }
}

if (typeof window !== "undefined") {
  App.start();
}
