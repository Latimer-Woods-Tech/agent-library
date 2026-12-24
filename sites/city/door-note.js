// A sealed drop-off: where exactly to take a lot, for one driver's phone and nobody else.
//
// Two hops, each sealed to one key. The receiver (a shelter, or someone's home) seals its own
// drop-off to the donor when it asks for food, as an order. A driver's acceptance carries its
// phone's member card (a key-agreement key, signed by its device key; exchange.js); at the
// pickup, the donor's door opens the order and seals the drop-off again to that card, and hands
// it to the phone at the door, so it needs no network. The donor learns where the food goes, as
// a kitchen that takes an order does.
// The relay, the room and every other phone see only that a run was offered and taken; the
// phone that carries the lot learns where it goes once it holds the lot, not before.
//
// It reuses what the neighbours' private messages use: ECDH P-256, HKDF on a salt naming the
// run, AES-GCM with a label. Nothing in custody.js changes: the card rides in the accepted
// link's data, which the driver's device key signs, so nobody can swap it for their own.
import { Custody } from "./custody.js";
import { Exchange } from "./exchange.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LABEL = "door_note";
const salt = (run) => `ijustus-door-note-v1:${run}`;

export class DoorNote {
  /**
   * Seal a drop-off to one key: the donor's door to the phone that accepted the run, or a
   * receiver to a donor (its order).
   *
   * :param from: Who seals: {key (device key), member (its key-agreement key), card (its member card)}.
   * :param run: What it's for: the run id, or "order:" and the receiver's site.
   * :param to: The member card it's sealed to (the phone's, from the accepted link).
   * :param drop: What it says: {door, pos}.
   * :return: A promise of {v, kind, run, to, from, at, env, key, sig}.
   */
  static async give(from, run, to, drop) {
    const pair = await Exchange.pairKey(from.member, to.member, salt(run), LABEL);
    const env = await Exchange.seal(pair, encoder.encode(JSON.stringify(drop)), `${LABEL}:${run}`);
    return Exchange.signed({ v: 1, kind: "door_note", run, to: to.member, from: from.card, at: new Date(Custody.now()).toISOString(), env, key: from.key.public_x }, from.key);
  }

  /**
   * Open a drop-off: signed by who should have sealed it, for this run, to this card.
   *
   * :param note: From give().
   * :param options: run, fromKey (the sealer's device key, public_x), member (this side's key-agreement key).
   * :return: A promise of {ok: true, drop} or {ok: false, code, reason}; code is bad_signature,
   *     not_the_sender, wrong_run, not_for_this_phone, sealed, or bad_drop (opens, but no drop in it).
   */
  static async open(note, { run, fromKey, member }) {
    const fail = (code, reason) => ({ ok: false, code, reason });
    if (note?.kind !== "door_note" || !(await Custody.signatureOk(note))) return fail("bad_signature", "The note's signature doesn't check.");
    if (note.key !== fromKey || note.from?.key !== fromKey || !(await Exchange.memberOk(note.from))) return fail("not_the_sender", "The note isn't from the one who should have sealed it.");
    if (note.run !== run) return fail("wrong_run", "The note is for another run.");
    if (note.to !== member.public_x) return fail("not_for_this_phone", "The note is sealed to another key.");
    const pair = await Exchange.pairKey(member, note.from.member, salt(run), LABEL);
    const bytes = await Exchange.unseal(pair, note.env, `${LABEL}:${run}`);
    if (!bytes) return fail("sealed", "The note doesn't open with this phone's key.");
    try {
      return { ok: true, drop: JSON.parse(decoder.decode(bytes)) };
    } catch {
      return fail("bad_drop", "The note opens but doesn't hold a drop.");
    }
  }
}
