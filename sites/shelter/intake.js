// Intake for a receiving site in the food-rescue demo: the Harbor Lane Shelter and the Eastside
// Community Fridge run this same file with their own intake-config.js. No DOM code here, so
// the page, the agent actions and the tests share it.
//
// The shelter takes nothing on trust. A partner kitchen releases a surplus lot as a pickup
// ticket, signed with the kitchen's own key; the shelter checks the signature against the
// key the kitchen publishes in its agent-manifest.json, then applies its own rules before it
// expects the delivery. The ticket names no one, so the shelter never needs the driver's name.
//
// At the shelter's own door the driver shows the custody record. The shelter checks every
// link, that the run is coming here, the ticket's own signature, the safe-until time and the
// demo's temperature rule, then signs "received" or "refused" with its own device key.
import { Custody } from "./custody.js";
import { CONFIG } from "./intake-config.js";
import { Slips } from "./slips.js";

/**
 * A receiving site's partner kitchens, its intake rules, and the deliveries it expects tonight.
 */
export class Intake {
  // This site's own settings (intake-config.js): its name, partner kitchens, rules and needs.
  static NAME = CONFIG.name;

  static KITCHENS = CONFIG.kitchens;

  static RULES = CONFIG.rules;

  static NEEDS = CONFIG.needs;

  // Where expected deliveries live: this tab's sessionStorage, so they go when the tab closes.
  static KEY = CONFIG.storage_key;

  static storage = null;

  // Why a receiver may refuse a delivery. Fixed words, so no name or story is signed.
  static REFUSE_REASONS = ["too_warm", "too_cold", "past_safe_until", "wrong_contents", "damaged", "no_room", "not_expected", "other"];

  // This site's own origin: deliveries must be on their way here. Tests set it.
  static origin = globalThis.location?.origin ?? null;

  // This site's own device key, which signs what arrives at its door.
  static keyStore = globalThis.indexedDB ? Custody.browserKeyStore("receiver") : Custody.memoryKeyStore();

  /**
   * This site's receiver key: the public half of the key this browser signs received and
   * refused with. It goes on each standing request, so the donor signs it into the offer.
   *
   * :return: A promise of the key (base64url), or null when this browser can't sign.
   */
  static async receiverKey() {
    try {
      return (await Custody.deviceKey(Intake.keyStore)).public_x;
    } catch {
      return null;
    }
  }

  /**
   * The clock, replaceable in tests.
   *
   * :return: Milliseconds since the epoch.
   */
  static now() {
    return Date.now();
  }

  /**
   * Return the storage the expected deliveries live in: the given one, this tab's
   * sessionStorage, or memory when the browser blocks storage.
   *
   * :return: An object with getItem and setItem.
   */
  static store() {
    if (!Intake.storage) {
      try {
        const session = globalThis.sessionStorage;
        session.getItem(Intake.KEY);
        Intake.storage = session;
      } catch {
        Intake.storage = null;
      }
      if (!Intake.storage) {
        const values = new Map();
        Intake.storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
      }
    }
    return Intake.storage;
  }

  /**
   * The expected deliveries whose food is still safe, soonest first. A lot past its
   * safe-until time is dropped: it can no longer be served.
   *
   * :return: A list of {kitchen, label, ticket, checked_at}.
   */
  static expected() {
    let kept = [];
    try {
      kept = JSON.parse(Intake.store().getItem(Intake.KEY) || "[]");
    } catch {
      kept = [];
    }
    const nowMs = Intake.now();
    return (Array.isArray(kept) ? kept : [])
      .filter((k) => Date.parse(k?.ticket?.due_at) > nowMs)
      .sort((a, b) => Date.parse(a.ticket.due_at) - Date.parse(b.ticket.due_at));
  }

  /**
   * Read a kitchen's published ticket key and current terms from its public
   * agent-manifest.json (no ticket data in the request). Tests replace this.
   *
   * :param kitchen: An entry of KITCHENS.
   * :return: A promise of the manifest's "slips" block, or null when it cannot be read.
   */
  static async loadSlipMeta(kitchen) {
    try {
      const response = await fetch(new URL("agent-manifest.json", kitchen.site), { credentials: "omit", cache: "no-store" });
      return response.ok ? ((await response.json()).slips ?? null) : null;
    } catch {
      return null;
    }
  }

  /**
   * When the ticket must be collected from the kitchen: its signed issued_at plus the lease
   * the kitchen publishes, never after safe-until. Worked out here, not taken from the ticket.
   *
   * :param ticket: The ticket.
   * :param meta: The kitchen's "slips" block.
   * :return: The ISO time, or null when the kitchen publishes no lease.
   */
  static pickupBy(ticket, meta) {
    const lease = Number(meta?.lease_minutes);
    const issued = Date.parse(ticket?.issued_at);
    if (!(lease > 0) || Number.isNaN(issued)) {
      return null;
    }
    return new Date(Math.min(issued + lease * 60000, Date.parse(ticket.due_at))).toISOString();
  }

  /**
   * Check a ticket against the kitchen it names, without keeping it. The page's "driver at
   * the door" box uses this, so anyone can test a ticket, or a forged one, against the
   * kitchen's published key.
   *
   * :param ticket: The ticket fields plus signature.
   * :return: A promise of {ok, state, detail, kitchen, verdict}; kitchen is null for an
   *     unknown issuer.
   */
  static async checkTicket(ticket) {
    const kitchen = Intake.KITCHENS.find((k) => k.origin === ticket?.issuer_origin) ?? null;
    if (!kitchen) {
      return { ok: false, state: "unknown_issuer", detail: `${ticket?.issuer_origin} is not a partner kitchen of ${Intake.NAME}.`, kitchen: null };
    }
    const meta = await Intake.loadSlipMeta(kitchen);
    const verdict = await Slips.verify(ticket, meta, { nowMs: Intake.now(), expectedOrigin: kitchen.origin });
    const detail = verdict.state === "loan_ended" ? `The food passed its safe-until time at ${ticket.due_at}. Do not serve it.` : verdict.detail;
    return { ok: verdict.state === "verified", state: verdict.state === "loan_ended" ? "past_safe_time" : verdict.state, detail, kitchen, verdict, pickup_by: Intake.pickupBy(ticket, meta) };
  }

  /**
   * Check a ticket, apply the shelter's intake rules, and expect the delivery when both
   * pass. A ticket that fails either is refused with its reason and never shown as expected.
   *
   * :param ticket: The ticket fields plus signature, exactly as the kitchen returned them.
   * :return: A promise of {ok: true, state, kitchen, ticket, minutes_left} or
   *     {ok: false, code, reason}.
   */
  static async expectDelivery(ticket) {
    const check = await Intake.checkTicket(ticket);
    if (!check.ok) {
      return { ok: false, code: check.state, reason: check.detail };
    }
    const { kitchen, verdict } = check;
    const minutesLeft = Math.floor((Date.parse(ticket.due_at) - Intake.now()) / 60000);
    if (minutesLeft < Intake.RULES.min_minutes_left) {
      return { ok: false, code: "too_close_to_safe_time", reason: `The ticket verifies, but the food is safe for only ${minutesLeft} more minutes. ${Intake.NAME} needs at least ${Intake.RULES.min_minutes_left} to serve it. Release the ticket on the kitchen's page so someone else can take it.` };
    }
    const others = Intake.expected().filter((k) => k.ticket.slip_id !== ticket.slip_id && !(k.kitchen === kitchen.id && k.ticket.item_id === ticket.item_id));
    if (others.length >= Intake.RULES.max_expected) {
      return { ok: false, code: "intake_full", reason: `${Intake.NAME} already expects ${Intake.RULES.max_expected} lots tonight, as many as it can store. Release this ticket on the kitchen's page so someone else can take it.` };
    }
    const fields = { signature: ticket.signature, key_id: ticket.key_id };
    for (const key of Slips.FIELDS) {
      fields[key] = ticket[key];
    }
    others.push({ kitchen: kitchen.id, label: kitchen.label, ticket: fields, pickup_by: check.pickup_by, checked_at: new Date(Intake.now()).toISOString() });
    Intake.store().setItem(Intake.KEY, JSON.stringify(others));
    return {
      ok: true,
      state: verdict.state,
      detail: verdict.detail,
      kitchen: kitchen.label,
      ticket: fields,
      minutes_left: minutesLeft,
      pickup_by: check.pickup_by,
      pickup_link: kitchen.site,
      note: "Give this ticket to the driver page. The kitchen hands the lot only to the phone that accepted the run, once.",
    };
  }

  /**
   * Check a custody record the driver shows at this site's door, without signing anything.
   *
   * :param chain: The record: the kitchen's ticket, then the signed links.
   * :return: A promise of {ok: true, item_id, kitchen, state, kind, portions, portions_left,
   *     readings, needs_bag, can_receive, refuse_because, warnings} or {ok: false, code, reason}.
   *     needs_bag: the kitchen wrote a code on the bag, which the door types to sign received
   *     (the code itself isn't returned: the person at the door reads it off the bag).
   */
  static async checkArrival(chain) {
    Custody.now = Intake.now;
    const custody = await Custody.verify(chain);
    if (!custody.ok) {
      return { ok: false, code: custody.code, reason: custody.reason };
    }
    if (Custody.RULES.final.includes(custody.state)) {
      return { ok: false, code: "run_ended", reason: `This run already ended: ${custody.state}${custody.ended?.reason ? ` (${custody.ended.reason})` : ""}.` };
    }
    if (custody.destination !== Intake.origin) {
      return { ok: false, code: "wrong_destination", reason: `This run is going to ${custody.destination}, not ${Intake.NAME}.` };
    }
    if (custody.receiver_key && custody.receiver_key !== (await Intake.receiverKey())) {
      return { ok: false, code: "wrong_device", reason: `The offer names another device's receiver key. Sign on the ${Intake.NAME} device that left the standing request.` };
    }
    if (custody.state === "accepted") {
      return { ok: false, code: "not_picked_up", reason: "The record has no pickup at the kitchen's door yet." };
    }
    const ticket = await Intake.checkTicket(chain[0]);
    if (!ticket.ok && ticket.state !== "past_safe_time") {
      return { ok: false, code: ticket.state, reason: ticket.detail };
    }
    // With no offer, the driver alone says this lot was meant for here: the public ticket and
    // the driver's own links are all anyone needs to make that record. Take it only when this
    // site took the ticket itself (the vouched way, at a kitchen door that knows this site).
    if (!custody.offered_to && !Intake.expected().some((k) => k.ticket.slip_id === chain[0].slip_id && k.ticket.signature === chain[0].signature)) {
      return { ok: false, code: "not_offered", reason: `No donor offered this lot to ${Intake.NAME}, and ${Intake.NAME} didn't take its ticket. Ask for the record with the donor's offer in it.` };
    }
    // A reading with no number in it (null, "", a list) would read as 0 °C to the rule, and a
    // chilled lot would pass. It shows nothing about the food, so the lot can only be refused.
    const unreadable = custody.readings.find((r) => typeof r.temp_c !== "number" || !Number.isFinite(r.temp_c));
    const temperature = unreadable ? { ok: false, reason: `The reading at ${unreadable.at} has no temperature in °C, so the record shows nothing about this lot's temperature.` } : custody.kind ? Custody.temperatureOk(custody.kind, custody.readings) : { ok: true };
    const breach = custody.kind?.includes("cold") ? "too_warm" : custody.kind?.includes("hot") ? "too_cold" : "other";
    const refuseBecause = ticket.state === "past_safe_time" ? "past_safe_until" : !temperature.ok ? breach : null;
    const warnings = [];
    if (!temperature.ok) {
      warnings.push(temperature.reason);
    }
    if (!custody.receiver_key) {
      warnings.push("The offer names no receiver key, so another device could also sign for this run.");
    } else if (custody.receiver_named_by === "driver") {
      warnings.push("This site's key was named by the driver on a reroute, not by the kitchen.");
    }
    if (!custody.kind) {
      warnings.push("The kitchen didn't sign what kind of food this is: check the readings by eye.");
    }
    if (!custody.readings.length) {
      warnings.push("No temperature readings on the way.");
    }
    if (custody.readings.some((r) => r.source === "manual")) {
      warnings.push("Readings typed on the driver's phone are manual: the record proves who typed them, not the temperature.");
    }
    return {
      ok: true,
      item_id: chain[0].item_id,
      kitchen: ticket.kitchen.label,
      state: custody.state,
      due_at: chain[0].due_at,
      kind: custody.kind,
      portions: custody.portions,
      portions_left: custody.portions_left,
      readings: custody.readings,
      needs_bag: Boolean(custody.bag),
      can_receive: !refuseBecause,
      refuse_because: refuseBecause,
      warnings: warnings,
    };
  }

  /**
   * Sign the end of a run at this site's door: "received", or "refused" with a fixed reason.
   * Food past its safe-until time, or that broke the temperature rule, can only be refused.
   * Received carries what the door counted, and the bag's code when the kitchen wrote one.
   *
   * :param chain: The record the driver showed.
   * :param event: "received" or "refused".
   * :param reason: For "refused", one of REFUSE_REASONS.
   * :param door: For "received": {bag, counted}: the code read off the bag, and the portions
   *     counted (else the record's own count).
   * :return: A promise of {ok: true, event, chain, portions, short_by} or {ok: false, code, reason}.
   */
  static async signArrival(chain, event, reason, door = {}) {
    const arrival = await Intake.checkArrival(chain);
    if (!arrival.ok) {
      return arrival;
    }
    if (event === "received" && !arrival.can_receive) {
      return { ok: false, code: arrival.refuse_because, reason: `This lot can only be refused (${arrival.refuse_because}). ${arrival.warnings.join(" ")}`.trim() };
    }
    if (event === "refused" && !Intake.REFUSE_REASONS.includes(reason)) {
      return { ok: false, code: "bad_reason", reason: `Say why with one of: ${Intake.REFUSE_REASONS.join(", ")}.` };
    }
    if (event !== "received" && event !== "refused") {
      return { ok: false, code: "bad_request", reason: "Sign received or refused." };
    }
    const sent = arrival.portions_left ?? arrival.portions;
    let portions = sent;
    let bag = null;
    if (event === "received") {
      if (arrival.needs_bag) {
        bag = Custody.normalBag(door.bag);
        if (bag !== (await Custody.verify(chain)).bag) {
          return { ok: false, code: "wrong_bag", reason: bag ? "The code on the bag isn't this lot's. Check the other bags, or refuse it as wrong contents." : "Type the code written on the bag first." };
        }
      }
      if (door.counted !== undefined && door.counted !== null && door.counted !== "") {
        portions = Number(door.counted);
        if (!Number.isInteger(portions) || portions < 1 || (sent && portions > sent)) {
          return { ok: false, code: "bad_count", reason: `Count the portions as a whole number from 1${sent ? ` to the ${sent} sent` : ""}. None good: refuse it instead.` };
        }
      }
    }
    const data = event === "received" ? { site: Intake.origin, ...(portions ? { portions: portions } : {}), ...(bag ? { bag: bag } : {}) } : { site: Intake.origin, reason: reason };
    const signed = await Custody.append(chain, event, data, await Custody.deviceKey(Intake.keyStore));
    // The lot is here (or turned away), so it's no longer expected.
    Intake.store().setItem(Intake.KEY, JSON.stringify(Intake.expected().filter((k) => k.ticket.slip_id !== chain[0].slip_id)));
    return { ok: true, event: event, chain: signed, portions: event === "received" ? portions ?? null : null, short_by: event === "received" && sent && portions < sent ? sent - portions : 0 };
  }

  /**
   * Report a problem found after a lot was received (it was opened later that night): one
   * signed note, from the device that signed received, within Custody.RULES.problem_hours.
   * It doesn't undo the run; the kitchen sees it on the run's record.
   *
   * :param chain: The received record.
   * :param reason: One of Custody.RULES.problem_reasons.
   * :return: A promise of {ok: true, chain} or {ok: false, code, reason}.
   */
  static async reportProblem(chain, reason) {
    Custody.now = Intake.now;
    const custody = await Custody.verify(chain);
    if (!custody.ok) {
      return { ok: false, code: custody.code, reason: custody.reason };
    }
    if (custody.state !== "received" || custody.destination !== Intake.origin) {
      return { ok: false, code: "not_received", reason: `Only a run ${Intake.NAME} received can carry a problem report.` };
    }
    if (custody.problem) {
      return { ok: false, code: "already_reported", reason: `This run already has a problem report: ${custody.problem.reason.replaceAll("_", " ")}.` };
    }
    if (!Custody.RULES.problem_reasons.includes(reason)) {
      return { ok: false, code: "bad_reason", reason: `Say what was wrong with one of: ${Custody.RULES.problem_reasons.join(", ")}.` };
    }
    const key = await Custody.deviceKey(Intake.keyStore);
    if (chain.at(-1).key !== key.public_x) {
      return { ok: false, code: "wrong_device", reason: `Report it on the ${Intake.NAME} device that signed received.` };
    }
    if (Intake.now() > Date.parse(chain.at(-1).at) + Custody.RULES.problem_hours * 3600000) {
      return { ok: false, code: "too_late", reason: `A problem is reported within ${Custody.RULES.problem_hours} hours of received.` };
    }
    return { ok: true, chain: await Custody.append(chain, "problem", { site: Intake.origin, reason: reason }, key) };
  }
}
