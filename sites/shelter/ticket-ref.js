// Fetches a pickup ticket by its reference: the kitchen's origin and the ticket's slip_id.
// The receiving sites' agents pass only these two short values, never the ticket's nine fields
// and 128-hex signature: a model that copies a signature across sites is slow and drifts.
// The page rebuilds the ticket itself from what the kitchen publishes, so the signature it
// checks comes from the kitchen's own site, not from the chat.
//
// What a kitchen publishes (docs/SLIPS.md): its key and current terms in agent-manifest.json,
// and one signature per lot and 30-minute slot in slips/<UTC day>.json. The slip_id names the
// safe-until time, the terms and a tag of the lot, so the page finds the lot by its tag and the
// slot by trying the slot signatures before safe-until until one verifies. A shard whose
// signatures don't verify is refused: the page never takes a ticket it can't check.
//
// No DOM code here, so the page, the agent actions and the tests share it.
import { Slips } from "./slips.js";

/**
 * Rebuilds a kitchen's signed pickup ticket from its reference.
 */
export class TicketRef {
  // How far before safe-until a slot may start: longer than any lot's hold time.
  static LOOKBACK_MS = 24 * 3600000;

  /**
   * Read one day's signature shard from a kitchen's site, with no cookies and no ticket data
   * in the request. Tests replace this.
   *
   * :param kitchen: An entry of the site's partner kitchens (intake-config.js).
   * :param day: The UTC day as YYYY-MM-DD.
   * :return: A promise of {state: "found", shard}, {state: "missing"} when the kitchen has no
   *     shard for that day, or {state: "unreachable"} when the kitchen can't be read.
   */
  static async loadShard(kitchen, day) {
    try {
      const response = await fetch(new URL(`slips/${day}.json`, kitchen.site), { credentials: "omit", cache: "no-store" });
      if (response.status === 404) {
        return { state: "missing" };
      }
      return response.ok ? { state: "found", shard: await response.json() } : { state: "unreachable" };
    } catch {
      return { state: "unreachable" };
    }
  }

  /**
   * Read a slip_id: s_<safe-until, base36 seconds>_<first 6 of terms_hash>_<8-hex lot tag>.
   *
   * :param slipId: The id.
   * :return: {due36, due_ms, hash6, tag}, or null when it is not a ticket id.
   */
  static parseSlipId(slipId) {
    const match = /^s_([0-9a-z]{1,10})_([0-9a-f]{6})_([0-9a-f]{8})$/.exec(String(slipId ?? ""));
    if (!match) {
      return null;
    }
    return { due36: match[1], due_ms: parseInt(match[1], 36) * 1000, hash6: match[2], tag: match[3] };
  }

  /**
   * Compute a SHA-256 hex digest.
   *
   * :param text: The text.
   * :return: A promise of the lowercase hex digest.
   */
  static async sha256(text) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Slips.hex(new Uint8Array(digest));
  }

  /**
   * Find the lot a slip_id was made for, among the lots a shard signs.
   *
   * :param shard: The kitchen's shard.
   * :param id: The parsed slip_id.
   * :param termsHash: The kitchen's current terms hash.
   * :return: A promise of the lot's id, or null when no lot has that tag.
   */
  static async lotFor(shard, id, termsHash) {
    for (const itemId of Object.keys(shard.signatures ?? {})) {
      if ((await TicketRef.sha256(`${termsHash}|${id.due36}|${itemId}`)).slice(0, 8) === id.tag) {
        return itemId;
      }
    }
    return null;
  }

  /**
   * Rebuild and check the ticket a reference names. Only a kitchen on the site's own list is
   * ever asked; an origin off it is refused before anything is fetched.
   *
   * :param reference: {issuer_origin, slip_id}, as the kitchen's assistant gave them.
   * :param kitchens: The site's partner kitchens, each with origin and site.
   * :param loadMeta: Reads a kitchen's published "slips" block (Intake.loadSlipMeta).
   * :param nowMs: The time now.
   * :return: A promise of {ok: true, kitchen, ticket} with the ticket's fields, key_id and
   *     signature, or {ok: false, code, reason}. code is one of unknown_issuer, bad_slip_id,
   *     key_unavailable, terms_changed, slip_not_found, bad_signature, kitchen_unreachable.
   */
  static async find(reference, kitchens, loadMeta, nowMs) {
    const kitchen = kitchens.find((k) => k.origin === reference?.issuer_origin) ?? null;
    if (!kitchen) {
      return { ok: false, code: "unknown_issuer", reason: `${reference?.issuer_origin} is not one of this site's partner kitchens, so the page did not ask it for the ticket.` };
    }
    const id = TicketRef.parseSlipId(reference.slip_id);
    if (!id) {
      return { ok: false, code: "bad_slip_id", reason: `${reference.slip_id} is not a pickup ticket id. Ask ${kitchen.label} for the ticket's slip_id again, exactly.` };
    }
    const meta = await loadMeta(kitchen);
    if (!meta || meta.issuer_origin !== kitchen.origin || typeof meta.terms_hash !== "string") {
      return { ok: false, code: "key_unavailable", reason: `${kitchen.label}'s published key could not be read, so the ticket can't be checked.` };
    }
    if (!meta.terms_hash.startsWith(id.hash6)) {
      return { ok: false, code: "terms_changed", reason: `${kitchen.label}'s lots or terms changed since this ticket was issued. Claim the lot again.` };
    }
    const dueAt = new Date(id.due_ms).toISOString();
    let lot = null;
    let signed = false;
    let unreachable = false;
    // The last slot that starts before safe-until is on this day, or the day before.
    for (const dayMs of [id.due_ms - 1, id.due_ms - 1 - 86400000]) {
      const day = new Date(dayMs).toISOString().slice(0, 10);
      const read = await TicketRef.loadShard(kitchen, day);
      unreachable ||= read.state === "unreachable";
      const shard = read.shard;
      // A shard for another kitchen or older terms can't hold this ticket's signature.
      if (read.state !== "found" || shard?.issuer_origin !== kitchen.origin || shard.terms_hash !== meta.terms_hash || !(shard.window_minutes > 0)) {
        continue;
      }
      lot ??= await TicketRef.lotFor(shard, id, meta.terms_hash);
      const signatures = lot ? shard.signatures[lot] : null;
      if (!Array.isArray(signatures)) {
        continue;
      }
      const size = shard.window_minutes * 60000;
      const dayStart = Date.parse(`${day}T00:00:00Z`);
      for (let index = Math.min(signatures.length - 1, Math.floor((id.due_ms - 1 - dayStart) / size)); index >= 0; index -= 1) {
        const startMs = dayStart + index * size;
        if (startMs < id.due_ms - TicketRef.LOOKBACK_MS) {
          break;
        }
        if (typeof signatures[index] !== "string") {
          continue;
        }
        signed = true;
        const ticket = {
          slip_id: reference.slip_id,
          item_id: lot,
          issuer_origin: kitchen.origin,
          terms_version: meta.terms_version,
          terms_hash: meta.terms_hash,
          issued_at: new Date(startMs).toISOString(),
          due_at: dueAt,
          key_id: meta.key_id,
          signature: signatures[index],
        };
        const verdict = await Slips.verify(ticket, meta, { nowMs: nowMs, expectedOrigin: kitchen.origin });
        if (verdict.state === "key_unavailable") {
          return { ok: false, code: "key_unavailable", reason: verdict.detail };
        }
        // Any verdict past the signature check (verified, or past safe-until) means this is
        // the slot the kitchen signed. The site's own rules judge the rest.
        if (verdict.state !== "bad_signature") {
          return { ok: true, kitchen: kitchen, ticket: ticket };
        }
      }
    }
    if (lot && signed) {
      return { ok: false, code: "bad_signature", reason: `The signatures ${kitchen.label} publishes for this ticket don't match its published key, so the page refuses it.` };
    }
    if (unreachable) {
      return { ok: false, code: "kitchen_unreachable", reason: `${kitchen.label}'s site could not be read just now, so the ticket can't be checked. Try again in a minute.` };
    }
    return { ok: false, code: "slip_not_found", reason: `${kitchen.label} publishes no ticket ${reference.slip_id}. Ask the kitchen for the ticket's slip_id again, exactly.` };
  }
}
