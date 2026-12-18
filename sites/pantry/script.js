// Page script for the Harbor Lane Shelter. It exports App so that site-actions.js and
// site.js share one page object. The rules live in intake.js.
import { Intake } from "./intake.js";

/**
 * The page object: reads the intake and expects deliveries.
 */
class ShelterPage {
  constructor() {
    this.version = 0;
  }

  /**
   * Return the partner kitchens with their links, the intake rules and tonight's
   * expected deliveries.
   *
   * :return: Plain JSON data.
   */
  getState() {
    const nowMs = Intake.now();
    return {
      ok: true,
      kitchens: Intake.KITCHENS.map((k) => ({ id: k.id, label: k.label, about: k.about, link: k.site })),
      rules: Intake.RULES,
      needs: Intake.NEEDS,
      expected: Intake.expected().map((k) => ({ kitchen: k.label, item_id: k.ticket.item_id, slip_id: k.ticket.slip_id, due_at: k.ticket.due_at, pickup_by: k.pickup_by ?? null, minutes_left: Math.floor((Date.parse(k.ticket.due_at) - nowMs) / 60000), link: Intake.KITCHENS.find((x) => x.id === k.kitchen)?.site })),
      version: this.version,
    };
  }

  /**
   * Check a ticket and expect the delivery when it passes.
   *
   * :param ticket: The ticket fields and signature.
   * :return: A promise of the expected delivery, or the refusal.
   */
  async expectDelivery(ticket) {
    const result = await Intake.expectDelivery(ticket);
    if (result.ok) {
      this.version += 1;
    }
    App.showExpected();
    App.say(result.ok ? `Expecting ${result.ticket.item_id} from ${result.kitchen}, safe until ${result.ticket.due_at}.` : `Not expected: ${result.reason}`, !result.ok);
    return result;
  }
}

/**
 * Draws the kitchens, the rules and the expected deliveries.
 */
export class App {
  static page = new ShelterPage();

  /**
   * Fill the page and start the countdowns.
   */
  static start() {
    const list = document.getElementById("kitchen-list");
    list.replaceChildren();
    for (const kitchen of Intake.KITCHENS) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = kitchen.site;
      link.textContent = kitchen.label;
      const about = document.createElement("span");
      about.textContent = ` ${kitchen.about}`;
      li.append(link, about);
      list.append(li);
    }
    App.set("rule-minutes", `At least ${Intake.RULES.min_minutes_left} minutes of safe time left when the ticket is checked`);
    App.set("rule-room", `${Intake.RULES.max_expected} lots at a time`);
    App.set("need-portions", `About ${Intake.NEEDS.portions_tonight} tonight`);
    App.set("need-equipment", Intake.NEEDS.equipment);
    App.set("need-takes", Intake.NEEDS.takes.join(", "));
    App.set("need-serving", Intake.NEEDS.serving);
    App.showExpected();
    setInterval(App.showExpected, 30000);
    document.getElementById("check-form")?.addEventListener("submit", App.onCheck);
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
   * Check a pasted ticket against its kitchen's published key, without keeping it.
   *
   * :param event: The form's submit event.
   * :return: A promise that settles when the verdict is shown.
   */
  static async onCheck(event) {
    event.preventDefault();
    const box = document.getElementById("check-result");
    let ticket;
    try {
      ticket = JSON.parse(document.getElementById("check-ticket").value);
    } catch {
      App.show(box, "That is not JSON. Paste the whole ticket, braces included.", true);
      return;
    }
    const check = await Intake.checkTicket(ticket);
    const where = check.kitchen ? ` Key from ${new URL("agent-manifest.json", check.kitchen.site).href}.` : "";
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
   * List the expected deliveries with the safe time left.
   */
  static showExpected() {
    const list = document.getElementById("expected-list");
    if (!list) {
      return;
    }
    list.replaceChildren();
    const expected = Intake.expected();
    if (!expected.length) {
      const li = document.createElement("li");
      li.textContent = "No deliveries expected yet. Ask the assistant what the kitchens have.";
      list.append(li);
    }
    for (const kept of expected) {
      const li = document.createElement("li");
      const minutes = Math.max(0, Math.floor((Date.parse(kept.ticket.due_at) - Intake.now()) / 60000));
      const from = Date.parse(kept.ticket.issued_at) > Intake.now() ? ` Pickup slot from ${kept.ticket.issued_at}.` : "";
      const collect = kept.pickup_by ? ` Collect by ${kept.pickup_by}${Date.parse(kept.pickup_by) <= Intake.now() ? " (passed: unless a driver has it, the lot went back to the kitchen)" : ""}.` : "";
      li.textContent = `${kept.label}: ${kept.ticket.item_id}, safe until ${kept.ticket.due_at} (${minutes} min left).${from}${collect} Ticket ${kept.ticket.slip_id}, signature verified.`;
      // The whole ticket, to hand to whichever driver takes the run. It names no one.
      const fold = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Ticket for the driver";
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(kept.ticket);
      fold.append(summary, pre);
      li.append(fold);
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
    const box = document.getElementById("intake-status");
    if (box) {
      App.show(box, text, bad);
    }
  }
}

if (typeof window !== "undefined") {
  App.start();
}
