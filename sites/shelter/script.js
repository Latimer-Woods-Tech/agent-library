// Page script for the Harbor Lane Shelter. It exports App so that site-actions.js and
// site.js share one page object. The rules live in intake.js.
import { Custody } from "./custody.js";
import { Intake } from "./intake.js";
import { RelayLink } from "./relay-link.js";
import { RoomBar } from "./room-bar.js";
import { TicketRef } from "./ticket-ref.js";

// The lists a kitchen's card takes (the kitchens' requests.js RULES). A card off them is
// refused at the kitchen, so the form offers only these.
const CARD = {
  takes: ["hot", "cold", "shelf-stable"],
  diets: ["vegetarian", "vegan"],
  avoids: ["milk", "eggs", "wheat", "soy", "peanuts", "tree_nuts", "fish", "shellfish", "sesame", "celery", "mustard", "pork"],
};

// A refusal reason as the page says it. The code past_safe_until stays as the record's word;
// the page calls it what it is, the lot's end time (the demo's own rule, not food advice).
const said = (code) => (code === "past_safe_until" ? "past the lot's end time" : String(code).replaceAll("_", " "));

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
   * Fetch a ticket by its reference from the kitchen that issued it, then check it and expect
   * the delivery as any ticket is. The assistant passes only the reference, so the signature
   * checked comes from the kitchen's own site, never from the chat.
   *
   * :param reference: {issuer_origin, slip_id}.
   * :return: A promise of the expected delivery, or the refusal.
   */
  async expectReference(reference) {
    const found = await TicketRef.find(reference, Intake.KITCHENS, Intake.loadSlipMeta, Intake.now());
    if (!found.ok) {
      App.say(`Not expected: ${found.reason}`, true);
      return found;
    }
    return this.expectDelivery(found.ticket);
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
    App.say(result.ok ? `Expecting ${result.ticket.item_id} from ${result.kitchen}, ends ${result.ticket.due_at}.` : `Not expected: ${result.reason}`, !result.ok);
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
    App.set("rule-minutes", `At least ${Intake.RULES.min_minutes_left} minutes left before the lot ends when the ticket is checked`);
    App.set("rule-room", `${Intake.RULES.max_expected} lots at a time`);
    App.set("need-portions", `About ${Intake.NEEDS.portions_tonight} tonight`);
    App.set("need-equipment", Intake.NEEDS.equipment);
    App.set("need-takes", Intake.NEEDS.takes.join(", "));
    App.set("need-serving", Intake.NEEDS.serving);
    App.showExpected();
    setInterval(App.showExpected, 30000);
    document.getElementById("check-form")?.addEventListener("submit", App.onCheck);
    const why = document.getElementById("refuse-why");
    for (const reason of Intake.REFUSE_REASONS) {
      const option = document.createElement("option");
      option.value = reason;
      option.textContent = said(reason);
      why?.append(option);
    }
    const problem = document.getElementById("problem-why");
    for (const reason of Custody.RULES.problem_reasons) {
      const option = document.createElement("option");
      option.value = reason;
      option.textContent = said(reason);
      problem?.append(option);
    }
    document.getElementById("arrive-form")?.addEventListener("submit", App.onArrive);
    document.getElementById("receive-button")?.addEventListener("click", () => App.signArrival("received"));
    document.getElementById("refuse-button")?.addEventListener("click", () => App.signArrival("refused"));
    document.getElementById("arrive-copy")?.addEventListener("click", () => navigator.clipboard?.writeText(document.getElementById("arrive-signed").value).catch(() => {}));
    App.startAsk();
    RoomBar.start(() => App.sync(), Intake.keyStore);
    App.sync();
    setInterval(App.sync, 15000);
  }

  /**
   * Draw the request form's ticks: kinds, diets, allergens and kitchens.
   */
  static startAsk() {
    const ticks = (id, values, checked) => {
      const box = document.getElementById(id);
      for (const [value, label] of values) {
        const tick = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = value;
        input.checked = checked.includes(value);
        tick.append(input, ` ${label}`);
        box?.append(tick);
      }
    };
    const plain = (list) => list.map((v) => [v, v.replace(/_/g, " ")]);
    ticks("ask-takes", plain(CARD.takes), Intake.NEEDS.takes);
    ticks("ask-diet", plain(CARD.diets), []);
    ticks("ask-avoid", plain(CARD.avoids), []);
    ticks("ask-kitchens", Intake.KITCHENS.map((k) => [k.origin, k.label]), Intake.KITCHENS.map((k) => k.origin));
    document.getElementById("ask-form")?.addEventListener("submit", App.onAsk);
  }

  /**
   * Leave the request with each ticked kitchen, through the room.
   *
   * :param event: The form's submit event.
   * :return: A promise that settles when the answer is shown.
   */
  static async onAsk(event) {
    event.preventDefault();
    const box = document.getElementById("ask-result");
    const picked = (id) => [...document.querySelectorAll(`#${id} input:checked`)].map((i) => i.value);
    const number = (id) => Number(document.getElementById(id)?.value);
    const card = { takes: picked("ask-takes"), diet: picked("ask-diet"), avoid: picked("ask-avoid"), ...(document.getElementById("ask-no-traces")?.checked ? { no_traces: true } : {}), portions: number("ask-portions"), min_minutes_left: number("ask-minutes") };
    const hours = number("ask-hours");
    const kitchens = picked("ask-kitchens");
    if (!card.takes.length || !kitchens.length || !Number.isInteger(card.portions) || card.portions < 1 || !Number.isInteger(card.min_minutes_left) || card.min_minutes_left < 0 || !(hours > 0 && hours <= 24)) {
      App.show(box, "Tick what you take and at least one kitchen; portions and minutes are whole numbers, and the hours 1 to 24.", true);
      return;
    }
    if (!RelayLink.room()) {
      App.show(box, "This page isn't in a room. Open a room (top of the page), or ask through the assistant.", true);
      return;
    }
    const until = new Date(Intake.now() + hours * 3600000).toISOString();
    const answers = [];
    let refused = false;
    for (const to of kitchens) {
      const sent = await RelayLink.putSigned("cards", { from: Intake.origin, to: to, until: until, card: card }, Intake.keyStore);
      refused ||= !sent.ok && !sent.queued;
      answers.push(`${Intake.KITCHENS.find((k) => k.origin === to)?.label ?? to}: ${sent.ok ? "left" : sent.reason}`);
    }
    App.show(box, `${answers.join(". ")}. It ends at ${until}.`, refused);
  }

  /**
   * Read the runs for this site from the room: expect each new offer (its ticket checked
   * against the kitchen's key, as any ticket is), and list where each run is.
   *
   * :return: A promise that settles when the list is drawn.
   */
  static sync() {
    // One at a time, in the order asked: a sync that read the room before a report was sent
    // can't draw over the one that read it after.
    App.syncing = App.syncing.then(App.draw, App.draw);
    return App.syncing;
  }

  static syncing = Promise.resolve();

  static async draw() {
    const runs = Intake.origin ? await RelayLink.runs(Intake.origin) : [];
    RoomBar.draw();
    const list = document.getElementById("runs-list");
    const expected = new Set(Intake.expected().map((k) => k.ticket.slip_id));
    const lines = [];
    for (const run of runs.filter((r) => (r.verified.destination ?? r.verified.offered_to) === Intake.origin)) {
      let note = "";
      if (run.state === "offered" && !expected.has(run.chain[0].slip_id)) {
        const kept = await Intake.expectDelivery(run.chain[0]);
        note = kept.ok ? " Now expected." : ` Not expected: ${kept.reason}`;
        App.page.version += kept.ok ? 1 : 0;
      }
      lines.push({ run: run, note: note });
    }
    if (!list) {
      return;
    }
    list.replaceChildren();
    if (!lines.length) {
      const li = document.createElement("li");
      li.textContent = RelayLink.room() ? "No runs for us in this room yet." : "Not in a room: offers reach this page through the assistant.";
      list.append(li);
    }
    const steps = { offered: "offered, waiting for a driver", accepted: "a driver is on the way to the kitchen", picked_up: "picked up, on the way", checkpoint: "on the way", rerouted: "rerouted", short: "on the way, short", received: "received", refused: "refused", lost: "lost on the way", withdrawn: "withdrawn by the kitchen" };
    for (const { run, note } of lines) {
      const li = document.createElement("li");
      const counted = run.verified.received_portions;
      const sent = run.verified.portions_left ?? run.verified.portions;
      li.textContent = `${run.chain[0].item_id}${run.verified.portions ? `, ${run.verified.portions} portions` : ""}, ends ${run.chain[0].due_at}: ${run.lapsed ? "the driver never picked it up; open to another driver" : steps[run.state] ?? run.state}${run.verified.ended?.reason ? ` (${said(run.verified.ended.reason)})` : ""}${counted && sent && counted < sent ? `, ${counted} of ${sent} portions counted` : ""}${run.verified.problem ? `. Problem reported: ${said(run.verified.problem.reason)}` : ""}.${run.double_offer ? " The donor's device offered this same lot to another site too; only one gets it. Ask the donor before you count on it." : ""}${note} `;
      if (["picked_up", "checkpoint", "rerouted", "short"].includes(run.state)) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `Check ${run.chain[0].item_id} at the door`;
        button.addEventListener("click", () => {
          document.getElementById("arrive-record").value = JSON.stringify(run.chain);
          document.getElementById("arrive-form")?.requestSubmit();
        });
        li.append(button);
      }
      list.append(li);
    }
    await App.showProblems(lines.map((line) => line.run));
    App.showExpected();
  }

  /**
   * List the runs this device received in the last day with no problem report yet, each
   * with a button to report one.
   *
   * :param runs: The room's runs for this site.
   * :return: A promise that settles when the list is drawn.
   */
  static async showProblems(runs) {
    const list = document.getElementById("problem-list");
    if (!list) {
      return;
    }
    const mine = await Intake.receiverKey();
    const open = runs.filter((run) => run.state === "received" && !run.verified.problem && run.chain.at(-1).key === mine && Intake.now() <= Date.parse(run.chain.at(-1).at) + Custody.RULES.problem_hours * 3600000);
    list.replaceChildren();
    for (const run of open) {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `Report a problem with ${run.chain[0].item_id}`;
      button.addEventListener("click", () => App.reportProblem(run.chain));
      li.append(button);
      list.append(li);
    }
    if (!open.length) {
      const li = document.createElement("li");
      li.textContent = "Nothing received here in the last day.";
      list.append(li);
    }
  }

  /**
   * Sign a problem report on a received run, and send it to the room.
   *
   * :param chain: The received record.
   * :return: A promise that settles when the result is shown.
   */
  static async reportProblem(chain) {
    const box = document.getElementById("problem-result");
    const reason = document.getElementById("problem-why").value;
    if (!reason) {
      App.show(box, "Choose what was wrong first.", true);
      return;
    }
    const done = await Intake.reportProblem(chain, reason);
    if (!done.ok) {
      App.show(box, `Not reported: ${done.reason}`, true);
      return;
    }
    const sent = await RelayLink.push(done.chain);
    // Draw the run with its report first, so the answer never shows beside a button for a second one.
    await App.sync().catch(() => null);
    App.show(box, `Reported: ${said(reason)}. ${sent.ok ? "The kitchen sees it on the run's record." : sent.queued ? "It waits on this phone and goes to the room when the relay answers." : `The room didn't take it: ${sent.reason}`}`, !sent.ok && !sent.queued);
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
   * The record pasted at the door, or null after saying why it isn't one.
   *
   * :return: The chain, or null.
   */
  static arrivalRecord() {
    try {
      const chain = JSON.parse(document.getElementById("arrive-record").value);
      return Array.isArray(chain) ? chain : [chain];
    } catch {
      App.show(document.getElementById("arrive-result"), "That is not JSON. Paste the whole record from the driver's phone.", true);
      return null;
    }
  }

  /**
   * Check a driver's record at the door and say what this site may sign.
   *
   * :param event: The form's submit event.
   * :return: A promise that settles when the verdict is shown.
   */
  static async onArrive(event) {
    event.preventDefault();
    const box = document.getElementById("arrive-result");
    App.enableArrival(false, false);
    const chain = App.arrivalRecord();
    if (!chain) {
      return;
    }
    const seen = await Intake.checkArrival(chain);
    if (!seen.ok) {
      App.show(box, `Not ours to sign: ${seen.reason}`, true);
      return;
    }
    const portions = seen.portions_left ?? seen.portions;
    const readings = seen.readings.length ? ` Readings: ${seen.readings.map((r) => `${r.temp_c} °C (${r.source})`).join(", ")}.` : "";
    const verdict = seen.can_receive ? "You can sign received, or refuse with a reason." : `Refuse only: ${said(seen.refuse_because)}.`;
    App.show(box, `${seen.item_id} from ${seen.kitchen}${portions ? `, ${portions} portions` : ""}, ends ${seen.due_at}.${readings} ${seen.warnings.join(" ")} ${verdict}`, !seen.can_receive);
    if (!seen.can_receive) {
      document.getElementById("refuse-why").value = seen.refuse_because;
    }
    const bagRow = document.getElementById("arrive-bag-row");
    if (bagRow) {
      bagRow.hidden = !seen.needs_bag;
    }
    const bag = document.getElementById("arrive-bag");
    if (bag) {
      bag.value = "";
    }
    const counted = document.getElementById("arrive-counted");
    if (counted) {
      counted.value = portions ? String(portions) : "";
    }
    App.enableArrival(seen.can_receive, true);
  }

  /**
   * Sign received or refused on the pasted record with this site's own key.
   *
   * :param event: "received" or "refused".
   * :return: A promise that settles when the signed record is shown.
   */
  static async signArrival(event) {
    const box = document.getElementById("arrive-result");
    const chain = App.arrivalRecord();
    if (!chain) {
      return;
    }
    const reason = document.getElementById("refuse-why").value;
    if (event === "refused" && !reason) {
      App.show(box, "Choose why you refuse first.", true);
      return;
    }
    const done = await Intake.signArrival(chain, event, reason, { bag: document.getElementById("arrive-bag")?.value, counted: document.getElementById("arrive-counted")?.value });
    if (!done.ok) {
      App.show(box, `Not signed: ${done.reason}`, true);
      return;
    }
    document.getElementById("arrive-signed").value = JSON.stringify(done.chain);
    const sent = await RelayLink.push(done.chain);
    App.enableArrival(false, false);
    App.page.version += 1;
    App.showExpected();
    App.show(box, event === "received" ? `Signed received${done.portions ? `: ${done.portions} portions` : ""}${done.short_by ? `, ${done.short_by} fewer than sent` : ""}. ${sent.ok ? "The kitchen and the driver see it in the room." : sent.queued ? "It waits on this phone and goes to the room when the relay answers; the driver can also copy the signed record now." : "Copy the signed record for the driver."}` : `Signed refused: ${said(reason)}. The run ends here, and the record says why.`, false);
  }

  /**
   * Turn the receive and refuse buttons on or off.
   *
   * :param receive: Whether received may be signed.
   * :param refuse: Whether refused may be signed.
   */
  static enableArrival(receive, refuse) {
    const on = (id, yes) => {
      const button = document.getElementById(id);
      if (button) {
        button.disabled = !yes;
      }
    };
    on("receive-button", receive);
    on("refuse-button", refuse);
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
      li.textContent = `${kept.label}: ${kept.ticket.item_id}, ends ${kept.ticket.due_at} (${minutes} min left).${from}${collect} Ticket ${kept.ticket.slip_id}, signature verified.`;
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
