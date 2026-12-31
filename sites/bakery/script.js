// Page script for the rescue kitchen. It exports App so that site-actions.js and site.js
// share one page object. The page's buttons and the agent actions call the same methods, so
// the release rules live in library.js (the same file the library shelves run) and nowhere
// else. A pickup ticket is a library slip whose due time is the lot's safe-until time.
import { Custody } from "./custody.js";
import { Library } from "./library.js";
import { RelayLink } from "./relay-link.js";
import { Requests } from "./requests.js";
import { RoomBar } from "./room-bar.js";
import { Stock } from "./stock.js";

/**
 * The page object: reads the lots and terms, claims a lot, releases a ticket and shows a
 * ticket's pickup card. The tickets are kept by library.js in the kitchen's own storage.
 */
class ShelfPage {
  constructor() {
    this.version = 0;
    this.opened = null;
    this.doorCode = null;
  }

  /**
   * Show a new one-time code at the door. The driver's phone signs it into its pickup link.
   * Each code works for one handover. Only the person at the door uses this, never an agent.
   *
   * :return: The code.
   */
  newDoorCode() {
    this.doorCode = Custody.challenge();
    return this.doorCode;
  }

  /**
   * The door: hand over a lot on the custody chain a driver shows, or say why not.
   * Checks the ticket against this kitchen's key and window, then the chain (custody.js
   * doorCheck): this kitchen's own offer, the accepting phone's signature over the code now
   * showing, and no earlier collection. A handover is recorded, and the code is used up.
   *
   * :param text: The chain as JSON text, as pasted or scanned.
   * :param vouched: The person at the door knows the receiver, for a ticket this kitchen
   *     didn't offer (a receiver claimed it for itself).
   * :return: A promise of {ok: true, title, destination, bag} or {ok: false, code, reason}:
   *     bag is the code to write on the bag, when the offer has one.
   */
  async door(text, vouched = false) {
    let chain = null;
    if (!String(text).trim() && RelayLink.room() && this.doorCode) {
      // In a room the driver's phone has already sent its pickup over this door's code.
      const runs = await RelayLink.runs(globalThis.location?.origin ?? Library.CATALOG.origin);
      chain = runs.find((run) => run.state === "picked_up" && run.chain.at(-1).data?.challenge === this.doorCode)?.chain ?? null;
      if (!chain) {
        return { ok: false, code: "no_pickup", reason: "No phone in this room has signed this door's code yet. Ask the driver to type it, then check again." };
      }
    } else {
      try {
        chain = JSON.parse(text);
      } catch {
        return { ok: false, code: "bad_chain", reason: "That isn't a custody chain. Paste the whole record from the driver's phone." };
      }
    }
    if (Array.isArray(chain) && RelayLink.room()) {
      // A run that lapsed and went to another phone: the room's record, not the pasted one, holds.
      const held = await RelayLink.pull(chain[0]);
      const shown = await Custody.verify(chain);
      if (held.ok && shown.ok && held.verified.driver_key && held.verified.driver_key !== shown.driver_key) {
        return { ok: false, code: "not_holder", reason: "Another phone holds this run in the room now. Don't hand over to this one." };
      }
    }
    const ticket = Array.isArray(chain) ? chain[0] : null;
    const opened = await Library.openItem({ slip_id: ticket?.slip_id, signature: ticket?.signature });
    if (!opened.ok) {
      return opened;
    }
    if (!this.doorCode) {
      return { ok: false, code: "wrong_challenge", reason: "Show a pickup code first. The driver's phone signs it." };
    }
    const collected = ShelfPage.collected();
    const result = await Custody.doorCheck(chain, {
      donorKey: (await Custody.deviceKey(Requests.keyStore)).public_x,
      challenge: this.doorCode,
      collected: { has: async (key) => collected.includes(key) },
      withdrawn: { has: async (key) => Stock.availability(key.split("@")[0])?.code === "gone" },
      vouched: vouched,
    });
    if (result.ok) {
      this.doorCode = null;
      try {
        Library.store().setItem(ShelfPage.COLLECTED_KEY, JSON.stringify([...collected, result.lot_key]));
      } catch {
        // Storage blocked: the record lasts until the page closes, as the tickets do.
      }
      Stock.collect(result.item_id);
      return { ok: true, title: opened.title, item_id: result.item_id, destination: result.destination, bag: (await Custody.verify(chain)).bag };
    }
    return result;
  }

  static COLLECTED_KEY = "rescue-collected:v1";

  /**
   * The lots this door has handed over.
   *
   * :return: A list of lot keys (custody.js lotKey).
   */
  static collected() {
    try {
      const saved = JSON.parse(Library.store().getItem(ShelfPage.COLLECTED_KEY) || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }

  /**
   * Return the lots, with this browser's tickets and the pickup card shown last.
   *
   * :return: Plain JSON data.
   */
  getCatalog() {
    return {
      ...Library.publicCatalog(),
      shown_pickup: this.opened ? { item_id: this.opened.item_id, title: this.opened.title } : null,
      version: this.version,
    };
  }

  /**
   * Return the ticket terms.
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
   * Claim a lot and show the ticket.
   *
   * :param args: item_id.
   * :return: A promise of the ticket, or the refusal.
   */
  async checkout(args) {
    const result = await Library.checkout(args);
    this.changed(result, `Claimed ${result.title ?? ""}. The lot ends ${result.slip?.due_at ?? ""}.`);
    return result;
  }

  /**
   * Return the standing requests receivers left here, with the lots that fit each.
   *
   * :return: Plain JSON data.
   */
  getRequests() {
    return Requests.list();
  }

  /**
   * Check an offer the way offer would, for the confirmation dialog.
   *
   * :param args: from, item_id and slot.
   * :return: {ok: true, ...} or the refusal.
   */
  checkOffer(args) {
    return Requests.checkOffer(args);
  }

  /**
   * Offer a lot on a standing request and show the ticket.
   *
   * :param args: from, item_id and slot.
   * :return: A promise of the offer, or the refusal.
   */
  async offer(args) {
    const result = await Requests.offer(args);
    if (result.ok && result.custody) {
      const sent = await RelayLink.push(result.custody);
      result.shared = sent.ok;
      result.queued = Boolean(sent.queued);
    }
    this.changed(result, `Offered ${Library.CATALOG.items[args.item_id]?.title ?? ""} to ${args.from}. ${result.queued ? "The relay didn't answer: the offer waits on this tablet and goes to the room when it does." : "Its site collects the ticket when it next asks."}`);
    return result;
  }

  /**
   * A lot no longer exists: withdraw it and its offers. Only the person at the kitchen does
   * this, from the page; the agent can't say food is gone.
   *
   * :param itemId: The lot.
   * :param reason: One of Stock.RULES.gone_reasons.
   * :return: A promise of the withdrawal, or the refusal.
   */
  async withdraw(itemId, reason) {
    const result = await Requests.withdraw(itemId, reason);
    for (const card of result.ok ? Requests.active() : []) {
      for (const gone of (card.withdrawn ?? []).filter((w) => w.custody && result.withdrawn.some((x) => x.slip_id === w.slip_id))) {
        await RelayLink.push(gone.custody);
      }
    }
    const others = (result.replacements ?? []).filter((r) => r.fits.length).map((r) => `${r.to} could take ${r.fits.map((f) => f.title).join(" or ")} instead`);
    this.changed(result, `Marked ${Library.CATALOG.items[itemId]?.title ?? ""} gone. ${result.withdrawn?.length ? `Withdrew ${result.withdrawn.length} offer(s); the receiver sees it when it next asks.` : "It wasn't offered to anyone."}${others.length ? ` ${others.join("; ")}.` : ""}`);
    App.showCatalog();
    return result;
  }

  /**
   * Release a ticket early, so the lot can go to someone else.
   *
   * :param args: slip_id.
   * :return: The release, or the refusal.
   */
  returnItem(args) {
    const result = Library.returnItem(args);
    if (result.ok && this.opened?.slip_id === args.slip_id) {
      this.opened = null;
    }
    this.changed(result, "Released. The lot can go to someone else.");
    return result;
  }

  /**
   * Check a ticket and show its lot's pickup card.
   *
   * :param args: slip_id and signature.
   * :return: A promise of the card, or the refusal.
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
   * Count a change, redraw the tickets and say what happened.
   *
   * :param result: The library's answer.
   * :param done: What to say when it worked.
   */
  changed(result, done) {
    if (result.ok) {
      this.version += 1;
    }
    App.showLoans();
    App.showRequests();
    App.say(result.ok ? done : result.reason, !result.ok);
  }
}

/**
 * Binds the page's buttons to the page object.
 */
export class App {
  static page = new ShelfPage();

  /**
   * Fill the page from the lots and terms, and start the ticket countdowns.
   */
  static start() {
    const catalog = Library.CATALOG;
    const terms = Library.TERMS;
    App.set("shelf-name", catalog.shelf);
    App.set("shelf-notice", catalog.reference_notice);
    App.set("terms-period", `Set per lot: a ticket ends at the lot's time after the start of the ${terms.slip_window_minutes}-minute slot it is claimed in. Each lot below says how long.`);
    App.set("terms-limit", `${terms.max_loans} at a time`);
    // The signed terms keep their old wording (changing it would change every signed ticket), so
    // the page shows the same rule in its own words: a lot has an end time, the demo's own rule,
    // and the page never calls food safe.
    App.set("terms-renew", "A ticket can't be extended. It ends at the lot's end time, and no signature exists for a later one.");
    App.set("terms-bearer", terms.bearer);
    App.set("terms-billing", terms.billing);
    App.set("terms-privacy", terms.privacy);
    App.set("terms-version", terms.terms_version);
    App.set("terms-hash", Library.termsHash());
    App.showCatalog();
    App.showLoans();
    App.showRequests();
    App.startDoor();
    RoomBar.start(() => App.sync(), Requests.keyStore);
    App.sync();
    setInterval(App.sync, 15000);
    setInterval(App.showLoans, 30000);
    setInterval(App.showRequests, 30000);
    // New lots turn up during the round.
    setInterval(App.showCatalog, 60000);
  }

  /**
   * Wire the door box: a button for a new pickup code, and a check of the chain pasted in.
   */
  static startDoor() {
    const codeButton = document.getElementById("door-code-button");
    const checkButton = document.getElementById("door-check-button");
    const vouchButton = document.getElementById("door-vouch-button");
    const bags = document.getElementById("bag-codes");
    if (bags) {
      bags.checked = Requests.bagCodes();
      bags.addEventListener("change", () => Requests.setBagCodes(bags.checked));
    }
    codeButton?.addEventListener("click", () => {
      App.set("door-code", App.page.newDoorCode());
      App.set("door-result", "");
    });
    const check = async (vouched) => {
      const result = await App.page.door(document.getElementById("door-chain")?.value ?? "", vouched);
      App.set("door-code", App.page.doorCode ?? "No code showing. Show a new one for the next driver.");
      App.set("door-result", result.ok ? `Hand over ${result.title}.${result.bag ? ` Write ${result.bag} on the bag.` : ""} It goes to ${result.destination}.` : `Don't hand over: ${result.reason}`);
      document.getElementById("door-result")?.classList.toggle("bad", !result.ok);
      if (vouchButton) {
        vouchButton.hidden = result.code !== "not_offered";
      }
    };
    checkButton?.addEventListener("click", () => check(false));
    vouchButton?.addEventListener("click", () => check(true));
  }

  /**
   * Take the standing request cards receivers in this room left for this kitchen. Each card
   * is signed by the receiver's own device; its key becomes the receiver key in every offer,
   * so only that device can sign how a run ended. A card already taken isn't taken again.
   *
   * :return: A promise that settles when the requests are redrawn.
   */
  static async sync() {
    const here = globalThis.location?.origin;
    let taken = [];
    try {
      taken = JSON.parse(Library.store().getItem(App.TAKEN_KEY) || "[]");
    } catch {
      taken = [];
    }
    for (const record of here ? await RelayLink.signed("cards", here) : []) {
      if (taken.includes(record.sig) || record.body.to !== here) {
        continue;
      }
      const left = Requests.leave({ ...record.body.card, until: record.body.until, receiver_key: record.key }, record.body.from);
      if (left.ok) {
        taken = [...taken, record.sig].slice(-50);
      }
    }
    try {
      Library.store().setItem(App.TAKEN_KEY, JSON.stringify(taken));
    } catch {
      // Storage blocked: a card may be taken again, which only resets its offers list.
    }
    RoomBar.draw();
    App.showRequests();
    await App.showEnded(here);
  }

  /**
   * List the runs from this donor that have ended in the room, as the receivers signed them.
   *
   * :param here: This donor's origin.
   * :return: A promise that settles when the list is drawn.
   */
  static async showEnded(here) {
    const list = document.getElementById("ended-list");
    if (!list) {
      return;
    }
    const ended = here && RelayLink.room() ? (await RelayLink.runs(here)).filter((run) => run.chain[0].issuer_origin === here && Custody.RULES.final.includes(run.state)) : [];
    list.replaceChildren();
    for (const run of ended) {
      const v = run.verified;
      const sent = v.portions_left ?? v.portions;
      const counted = v.received_portions;
      const li = document.createElement("li");
      li.textContent = `${run.chain[0].item_id}: ${run.state.replaceAll("_", " ")}${v.destination ? ` at ${v.destination}` : ""}${v.ended?.reason ? ` (${String(v.ended.reason).replaceAll("_", " ")})` : ""}${counted ? `, ${counted}${sent ? ` of ${sent}` : ""} portions counted` : ""}.${v.problem ? ` Problem found after: ${v.problem.reason.replaceAll("_", " ")}.` : ""}`;
      list.append(li);
    }
    if (!ended.length) {
      const li = document.createElement("li");
      li.textContent = RelayLink.room() ? "No run has ended in this room yet." : "Not in a room: the driver's record shows how a run ended.";
      list.append(li);
    }
  }

  static TAKEN_KEY = "rescue-relay-cards:v1";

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
   * List the lots, each with its safe time and a Claim button, or why it is not released.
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
        note.textContent = `Not released: ${item.reference_reason}`;
        li.append(note);
      } else if (Library.availability(id)) {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = Library.availability(id).reason;
        li.append(note);
      } else {
        const safe = document.createElement("p");
        safe.className = "note";
        safe.textContent = `Ends ${Library.holdMinutes(id)} minutes after the ticket's ${Library.TERMS.slip_window_minutes}-minute slot starts.`;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `Claim ${item.title}`;
        li.append(safe);
        button.addEventListener("click", App.onBorrow.bind(null, id));
        li.append(button);
        // The kitchen's own word that a lot no longer exists, on its own line under Claim, so
        // the reason reads with "Mark gone", never as part of the claim.
        const row = document.createElement("p");
        row.className = "gone-row";
        const label = document.createElement("label");
        label.textContent = "Gone because ";
        const reason = document.createElement("select");
        reason.setAttribute("aria-label", `Gone because: why ${item.title} is gone`);
        for (const word of Stock.RULES.gone_reasons) {
          reason.append(new Option(word.replace("_", " "), word));
        }
        label.append(reason);
        const gone = document.createElement("button");
        gone.type = "button";
        gone.textContent = `Mark ${item.title} gone`;
        gone.addEventListener("click", () => App.page.withdraw(id, reason.value));
        row.append(label, " ", gone);
        li.append(row);
      }
      list.append(li);
    }
  }

  /**
   * List this browser's tickets with the time left and their buttons.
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
      line.textContent = `${Library.CATALOG.items[loan.item_id]?.title}: ends ${loan.due_at} (${minutes} min left). Ticket ${loan.slip_id}.`;
      li.append(line);
      for (const [label, handler] of [["Show pickup", App.onOpen], ["Release", App.onReturn]]) {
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
   * List the standing requests, each with an Offer button for every lot that fits.
   */
  static showRequests() {
    const list = document.getElementById("request-list");
    if (!list) {
      return;
    }
    list.replaceChildren();
    const { requests } = Requests.list();
    if (!requests.length) {
      const li = document.createElement("li");
      li.textContent = "No standing requests. A shelter's or fridge's assistant can leave one.";
      list.append(li);
    }
    for (const card of requests) {
      const li = document.createElement("li");
      const line = document.createElement("p");
      line.textContent = `${card.from} takes ${card.takes.join(", ")}${card.diet?.length ? `, only ${card.diet.join(" and ")}` : ""}${card.avoid?.length ? `, nothing containing ${card.avoid.join(", ").replace(/_/g, " ")}${card.no_traces ? " nor traces of it" : ""}` : ""}: about ${card.portions} portions, at least ${card.min_minutes_left} minutes left before the lot ends, until ${card.until}. Offered: ${card.offers.map((t) => t.item_id).join(", ") || "nothing yet"}.${card.withdrawn?.length ? ` Withdrawn (gone): ${card.withdrawn.map((w) => w.item_id).join(", ")}.` : ""}`;
      li.append(line);
      for (const fit of card.fits) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `Offer ${fit.title}${fit.may_contain ? ` (may contain traces of ${fit.may_contain.join(", ").replace(/_/g, " ")})` : ""}`;
        button.addEventListener("click", App.onOffer.bind(null, card.from, fit.item_id));
        li.append(button);
      }
      list.append(li);
    }
  }

  /**
   * Offer a lot from the page's own button.
   *
   * :param from: The card's site.
   * :param itemId: The lot.
   * :return: A promise that settles when the offer is shown.
   */
  static async onOffer(from, itemId) {
    await App.page.offer({ from: from, item_id: itemId });
  }

  /**
   * Claim from the page's own button.
   *
   * :param itemId: The lot.
   * :return: A promise that settles when the ticket is shown.
   */
  static async onBorrow(itemId) {
    await App.page.checkout({ item_id: itemId });
  }

  /**
   * Show a ticket's pickup card from its button.
   *
   * :param loan: The ticket.
   * :return: A promise that settles when the card is shown.
   */
  static async onOpen(loan) {
    await App.page.openItem({ slip_id: loan.slip_id, signature: loan.signature });
  }

  /**
   * Release a ticket from its button.
   *
   * :param loan: The ticket.
   */
  static onReturn(loan) {
    App.page.returnItem({ slip_id: loan.slip_id });
  }

  /**
   * Show a ticket's pickup card, or why the ticket was refused.
   *
   * :param result: The library's answer.
   */
  static showOpened(result) {
    const box = document.getElementById("opened-item");
    if (!box) {
      return;
    }
    box.hidden = false;
    box.textContent = result.ok ? `${result.title} (ends ${new Date(result.due_at).toISOString().slice(11, 16)} UTC)\n${JSON.stringify(result.preview, null, 2)}` : result.reason;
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
