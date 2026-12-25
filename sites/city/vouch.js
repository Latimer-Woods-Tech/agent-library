// Who stands behind a driver's phone, and how it has done: a couriers' co-op signs for it.
//
// The record proves which phone signed each link, never who holds the phone. A co-op that
// takes on couriers knows its people; at the start of each shift it signs a vouch for the
// phone's new key: this key is one of ours until this time, and here is its record so far
// (runs it carried, door times kept and broken), counted from signed chains the relay holds,
// never from what the courier says. A donor's door takes a lot only to a phone some co-op it
// trusts has vouched for.
//
// A new key each shift: the street sees a key that is gone tomorrow, so stamps and chains can't
// be strung into one person's days; only the co-op can link a courier's shifts, and it says
// only the counts. A vouch is plain JSON, signed like a custody link, so any donor, any co-op's
// app and any other platform checks it the same way: the record goes where the courier goes.
//
// The record counts only what someone other than the courier signed (credit.js, witnessed()):
// a run offered by a donor key the co-op knows and ended by the receiver that offer names.
// Runs a phone signed for itself, end to end, are not runs. A door time is kept when the
// pickup came by the promised time and the receiver signed the end before the kitchen's
// ticket ran out; the pickup time itself is still the phone's own word (no door countersigns
// it), and a promise later than the ticket's end is no promise, so it counts as broken.
import { Credit } from "./credit.js";
import { Custody } from "./custody.js";

const encoder = new TextEncoder();

export class Vouch {
  /**
   * A co-op signs for a phone's shift key.
   *
   * :param coop: {id, key}.
   * :param phone: The shift key's public_x.
   * :param record: {runs, kept, broken}.
   * :param atMs: Now; untilMs: when the vouch ends.
   */
  static async sign(coop, phone, record, atMs, untilMs) {
    const body = { v: 1, kind: "vouch", coop: coop.id, phone, record, at: new Date(atMs).toISOString(), until: new Date(untilMs).toISOString(), key: coop.key.public_x };
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, coop.key.privateKey, encoder.encode(Custody.canonical(body)));
    return { ...body, sig: Custody.toBase64Url(signature) };
  }

  /**
   * Check a vouch: from a co-op this door trusts, for this phone, in force at this moment.
   *
   * :param vouch: From sign(), or undefined.
   * :param options: coops (a Map of public key to {id}), phone, atMs.
   * :return: A promise of {ok: true, coop, record} or {ok: false, code, reason}.
   */
  static async verify(vouch, { coops, phone, atMs }) {
    const fail = (code, reason) => ({ ok: false, code, reason });
    if (!vouch) return fail("not_vouched", "No couriers' co-op has vouched for this phone.");
    if (vouch.kind !== "vouch" || typeof vouch.at !== "string" || typeof vouch.until !== "string") return fail("bad_vouch", "That isn't a co-op's vouch.");
    const coop = coops.get(vouch.key);
    if (!coop || coop.id !== vouch.coop) return fail("unknown_coop", "No co-op this door trusts signed the vouch.");
    if (!(await Custody.signatureOk(vouch))) return fail("bad_signature", "The vouch's signature doesn't check.");
    if (vouch.phone !== phone) return fail("wrong_phone", "The vouch is for another phone.");
    if (!(Date.parse(vouch.at) <= atMs && atMs <= Date.parse(vouch.until))) return fail("vouch_expired", "The vouch isn't in force at this time.");
    return { ok: true, coop: coop.id, record: vouch.record };
  }

  /**
   * A courier's record from the chains the relay holds: each one verified, then counted for the
   * phone keys the co-op knows are this courier's.
   *
   * :param chains: Chains, as the relay holds them.
   * :param keys: A Set of this courier's shift keys.
   * :param verify: async (chain) => Custody.verify's result.
   * :param options: donors (a Map of ticket issuer origin to that donor's device key; see
   *     Credit.witnessed): without them, no run counts.
   * :return: A promise of {runs, kept, broken}.
   */
  static async record(chains, keys, verify, { donors } = {}) {
    const out = { runs: 0, kept: 0, broken: 0 };
    for (const chain of chains) {
      const accepted = chain.findLast((link) => link.event === "accepted");
      const picked = chain.find((link) => link.event === "picked_up");
      if (!accepted || !picked || !keys.has(accepted.key) || picked.key !== accepted.key) continue;
      const end = Credit.witnessed(chain, await verify(chain), donors);
      if (!end) continue;
      out.runs += 1;
      const by = Date.parse(accepted.data?.by ?? "");
      if (!Number.isFinite(by)) continue;
      const kept = Date.parse(picked.at) <= by && by <= Date.parse(chain[0].due_at) && Date.parse(end.at) <= Date.parse(chain[0].due_at);
      out[kept ? "kept" : "broken"] += 1;
    }
    return out;
  }
}
