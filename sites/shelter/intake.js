// Intake rules for the Harbor Lane Shelter (a fictional shelter in the food-rescue demo).
// No DOM code here, so the page, the agent actions and the tests share it.
//
// The shelter takes nothing on trust. A partner kitchen releases a surplus lot as a pickup
// ticket, signed with the kitchen's own key; the shelter checks the signature against the
// key the kitchen publishes in its agent-manifest.json, then applies its own rules before it
// expects the delivery. The ticket is a bearer ticket: whichever volunteer driver carries it
// can make the run, so the shelter never needs the driver's name.
import { Slips } from "./slips.js";

/**
 * The shelter's partner kitchens, its intake rules, and the deliveries it expects tonight.
 */
export class Intake {
  /**
   * Kitchens that may send food here. The origins are placeholders until deploy:
   * scripts/build-deployment.mjs swaps them for the real hosts.
   */
  static KITCHENS = [
    { id: "kitchen", label: "Juniper Row Kitchen", about: "A restaurant that releases tonight's surplus lots.", site: "https://kitchen.agentlibrary.example/", origin: "https://kitchen.agentlibrary.example", network: "https://kitchen.agentlibrary.example/kitchen_rescue" },
  ];

  // --- INTAKE RULES (the shelter's own; the page shows them) ----------------------------
  static RULES = {
    // Food must stay safe long enough to serve after it arrives.
    min_minutes_left: 30,
    // The walk-in fridge and the hot cabinet hold this many lots at once.
    max_expected: 3,
    note: "The shelter expects a lot only when its ticket verifies, the food stays safe at least 30 minutes after the check, and there is room for it.",
  };
  // --- END INTAKE RULES -----------------------------------------------------------------

  // Where expected deliveries live: this tab's sessionStorage, so they go when the tab closes.
  static KEY = "rescue-shelter-intake:v1";

  static storage = null;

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
      return { ok: false, state: "unknown_issuer", detail: `${ticket?.issuer_origin} is not a partner kitchen of this shelter.`, kitchen: null };
    }
    const meta = await Intake.loadSlipMeta(kitchen);
    const verdict = await Slips.verify(ticket, meta, { nowMs: Intake.now(), expectedOrigin: kitchen.origin });
    const detail = verdict.state === "loan_ended" ? `The food passed its safe-until time at ${ticket.due_at}. Do not serve it.` : verdict.detail;
    return { ok: verdict.state === "verified", state: verdict.state === "loan_ended" ? "past_safe_time" : verdict.state, detail, kitchen, verdict };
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
      return { ok: false, code: "too_close_to_safe_time", reason: `The ticket verifies, but the food is safe for only ${minutesLeft} more minutes. The shelter needs at least ${Intake.RULES.min_minutes_left} to serve it. Release the ticket on the kitchen's page so another shelter can take it.` };
    }
    const others = Intake.expected().filter((k) => k.ticket.slip_id !== ticket.slip_id && !(k.kitchen === kitchen.id && k.ticket.item_id === ticket.item_id));
    if (others.length >= Intake.RULES.max_expected) {
      return { ok: false, code: "intake_full", reason: `The shelter already expects ${Intake.RULES.max_expected} lots tonight, as many as it can store. Release this ticket on the kitchen's page so another shelter can take it.` };
    }
    const fields = { signature: ticket.signature, key_id: ticket.key_id };
    for (const key of Slips.FIELDS) {
      fields[key] = ticket[key];
    }
    others.push({ kitchen: kitchen.id, label: kitchen.label, ticket: fields, checked_at: new Date(Intake.now()).toISOString() });
    Intake.store().setItem(Intake.KEY, JSON.stringify(others));
    return {
      ok: true,
      state: verdict.state,
      detail: verdict.detail,
      kitchen: kitchen.label,
      ticket: fields,
      minutes_left: minutesLeft,
      pickup_link: kitchen.site,
      note: "Any volunteer driver can carry this ticket. The kitchen hands the lot to whoever shows it.",
    };
  }
}
