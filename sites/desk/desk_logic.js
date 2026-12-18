// Rules for the Agent Library desk. No DOM code here, so the page, the agent actions and
// the tests share it. The desk lends nothing itself: each shelf lends its own items in a
// window on its own site. The desk only lists the shelves, and keeps the slips the
// visitor got, after checking each one's Ed25519 signature against the shelf's published
// key. It never holds a name, email or account: a slip names an item and a due time only.
import { Slips } from "./slips.js";

/**
 * The desk's shelves, and the slips it has checked and kept for this browser tab.
 */
export class DeskRules {
  /**
   * Shelves the desk knows about. The origins are placeholders until deploy:
   * scripts/build-deployment.mjs swaps them for the real hosts.
   */
  static SHELVES = [
    { id: "mimir", label: "Mimir shelf", about: "Agent services from Mimir's public catalog.", site: "https://mimir.agentlibrary.example/", origin: "https://mimir.agentlibrary.example", network: "https://mimir.agentlibrary.example/shelf_mimir" },
    { id: "reference", label: "Reference shelf", about: "Small public-domain reference tables.", site: "https://reference.agentlibrary.example/", origin: "https://reference.agentlibrary.example", network: "https://reference.agentlibrary.example/shelf_reference" },
  ];

  // Where kept slips live: this tab's sessionStorage, so they go when the tab closes.
  static KEY = "agent-library-desk:v1";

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
   * Return the storage the kept slips live in: the given one, this tab's sessionStorage,
   * or memory when the browser blocks storage.
   *
   * :return: An object with getItem and setItem.
   */
  static store() {
    if (!DeskRules.storage) {
      try {
        const session = globalThis.sessionStorage;
        session.getItem(DeskRules.KEY);
        DeskRules.storage = session;
      } catch {
        DeskRules.storage = null;
      }
      if (!DeskRules.storage) {
        const values = new Map();
        DeskRules.storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
      }
    }
    return DeskRules.storage;
  }

  /**
   * The kept slips whose loans have not ended, soonest due first. Ended ones are dropped:
   * the shelf has taken the item back by then.
   *
   * :return: A list of {shelf, label, slip, checked_at}.
   */
  static loans() {
    let kept = [];
    try {
      kept = JSON.parse(DeskRules.store().getItem(DeskRules.KEY) || "[]");
    } catch {
      kept = [];
    }
    const nowMs = DeskRules.now();
    return (Array.isArray(kept) ? kept : [])
      .filter((k) => Date.parse(k?.slip?.due_at) > nowMs)
      .sort((a, b) => Date.parse(a.slip.due_at) - Date.parse(b.slip.due_at));
  }

  /**
   * Read a shelf's published slip key and current terms from its public
   * agent-manifest.json (no loan data in the request). Tests replace this.
   *
   * :param shelf: An entry of SHELVES.
   * :return: A promise of the manifest's "slips" block, or null when it cannot be read.
   */
  static async loadSlipMeta(shelf) {
    try {
      const response = await fetch(new URL("agent-manifest.json", shelf.site), { credentials: "omit", cache: "no-store" });
      return response.ok ? ((await response.json()).slips ?? null) : null;
    } catch {
      return null;
    }
  }

  /**
   * Check a slip against the shelf it names, without keeping it. The page's "check a slip
   * yourself" box uses this, so anyone can test a slip, or a forged one, against the
   * shelf's published key.
   *
   * :param slip: The slip fields plus signature.
   * :return: A promise of {ok, state, detail, shelf, verdict}; shelf is null for an
   *     unknown issuer.
   */
  static async checkSlip(slip) {
    const shelf = DeskRules.SHELVES.find((s) => s.origin === slip?.issuer_origin) ?? null;
    if (!shelf) {
      return { ok: false, state: "unknown_issuer", detail: `No shelf on this desk has the origin ${slip?.issuer_origin}. Only slips from this desk's shelves are kept.`, shelf: null };
    }
    const meta = await DeskRules.loadSlipMeta(shelf);
    const verdict = await Slips.verify(slip, meta, { nowMs: DeskRules.now(), expectedOrigin: shelf.origin });
    return { ok: verdict.state === "verified", state: verdict.state, detail: verdict.detail, shelf, verdict };
  }

  /**
   * Check a slip against the shelf it names, and keep it when it verifies. A slip that
   * does not verify is refused with its state and never shown as a loan.
   *
   * :param slip: The slip fields plus signature, exactly as the shelf returned them.
   * :return: A promise of {ok: true, state, shelf, slip, minutes_left} or
   *     {ok: false, code, reason}.
   */
  static async recordLoan(slip) {
    const check = await DeskRules.checkSlip(slip);
    if (!check.ok) {
      return { ok: false, code: check.state, reason: check.detail };
    }
    const { shelf, verdict } = check;
    const fields = { signature: slip.signature, key_id: slip.key_id };
    for (const key of Slips.FIELDS) {
      fields[key] = slip[key];
    }
    const kept = DeskRules.loans().filter((k) => k.slip.slip_id !== fields.slip_id && !(k.shelf === shelf.id && k.slip.item_id === fields.item_id));
    kept.push({ shelf: shelf.id, label: shelf.label, slip: fields, checked_at: new Date(DeskRules.now()).toISOString() });
    DeskRules.store().setItem(DeskRules.KEY, JSON.stringify(kept));
    return {
      ok: true,
      state: verdict.state,
      detail: verdict.detail,
      shelf: shelf.label,
      slip: fields,
      minutes_left: Math.ceil((Date.parse(fields.due_at) - DeskRules.now()) / 60000),
      open_link: shelf.site,
    };
  }
}
