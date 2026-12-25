// What a courier has earned: credits, in the couriers' co-op's own unit, counted from signed chains.
//
// A donor's offer may say what a lot is worth to the couriers who carry it (value: {credits},
// custody.js). The credit is earned only when the receiver signs "received", and only for what
// the receiver counted, out of the portions the donor offered: a lot that arrives with 30 of 40
// portions earns three quarters of its value, whether the ten were lost on the way or miscounted.
// Refused, lost and withdrawn lots earn nothing; a problem reported later doesn't take the
// credit back (the receiver's report stays on the record, where the co-op and the donor see it).
//
// A lot that changed hands on the way is shared by the phones that held it. The phone handing
// on names share, the per-mille of what is still to be earned that it keeps, and the phone
// taking over signs after it, so both agreed to the split; the last phone keeps the rest. A
// chain where any handoff names no share splits equally between the phones that held the lot.
// Either way the parts add up to the lot's credit exactly, however many times it changed hands:
// nobody's part is counted from time or distance, which no chain proves.
//
// Credits are not money. The record never converts them; a separate party (the co-op, or a
// partner it chooses) may exchange them on its own terms, outside this protocol. All sums are
// in milli-credits, whole numbers, so every implementation counts the same.
//
// The co-op counts each courier's credit from chains it verifies itself, each lot once, for the
// shift keys it knows are that courier's, and signs a statement for the phone's current key. The
// statement is its own record, apart from the vouch: a door needs to know a phone is trusted,
// not what its courier has earned.
//
// Whose word counts. A courier's phone signs its own accepted and picked_up, so they prove only
// that it says so: one person with a public ticket and three fresh keys can sign an offer, a
// run and a "received" (deep-security a1). So a lot counts only when two parties the courier
// doesn't hold signed it: the offer by a donor's own device key the co-op knows for the ticket's
// kitchen, and the end by the receiver device that offer names (to_key). A reroute names its
// new receiver by the driver's word alone, so a lot rerouted to another receiver's key earns
// nothing here, honest or not.
import { Custody } from "./custody.js";

const encoder = new TextEncoder();
const MILLI = 1000n;

export class Credit {
  /**
   * Whether a chain's offer and its end were signed by parties other than its couriers: the
   * offer by a donor key the co-op knows for the ticket's kitchen, and the final received or
   * refused by the receiver device that offer names.
   *
   * :param chain: A chain.
   * :param verified: Custody.verify's result for it.
   * :param donors: A Map of ticket issuer origin to that donor's device key (public_x), or a
   *     Set of them.
   * :return: The receiver's final link, or null.
   */
  static witnessed(chain, verified, donors) {
    if (!verified?.ok || !(donors instanceof Map)) return null;
    const known = donors.get(chain[0]?.issuer_origin);
    const offered = chain.find((link) => link.event === "offered");
    if (!offered || !(known instanceof Set ? known.has(offered.key) : known === offered.key)) return null;
    // The very key the donor named, not one a driver's reroute named instead.
    const end = chain.findLast((link) => link.event === "received" || link.event === "refused");
    if (!Custody.isKey(offered.data?.to_key) || !end || end.key !== offered.data.to_key) return null;
    return end;
  }

  /**
   * Who earned what on one lot.
   *
   * The split is the protocol's rule (TICKET-PROTOCOL.md 6.7) and says nothing of who signed
   * the offer; record() is where the co-op decides whether a lot counts at all.
   *
   * :param chain: A chain.
   * :param verified: Custody.verify's result for it.
   * :return: {lot, credits_milli, to: [{key, milli}]} in the order the phones first held the lot,
   *     or null when the lot carries no value or wasn't received.
   */
  static split(chain, verified) {
    if (!verified?.ok || verified.state !== "received") return null;
    const offered = chain.find((link) => link.event === "offered");
    const credits = offered?.data?.value?.credits;
    if (!Number.isInteger(credits)) return null;
    let milli = BigInt(credits) * MILLI;
    // What the receiver counted (else what a "short" left) against the portions offered, so
    // portions lost on the way earn nothing.
    const offeredPortions = verified.portions;
    const counted = verified.received_portions ?? verified.portions_left;
    // Never more than offered: a first "short" may claim more portions than the offer said.
    if (Number.isInteger(offeredPortions) && offeredPortions >= 1 && Number.isInteger(counted)) milli = (milli * BigInt(Math.min(counted, offeredPortions))) / BigInt(offeredPortions);
    // The phones in the order they held the lot, and each handoff's agreed share.
    let holder = null;
    let pending = null;
    const steps = [];
    for (const link of chain) {
      if (link.event === "picked_up") holder = link.key;
      if (link.event === "handed_on") pending = link;
      if (link.event === "took_over") {
        steps.push({ from: holder, share: pending.data.share });
        holder = link.key;
        pending = null;
      }
    }
    const parts = new Map();
    const add = (key, n) => parts.set(key, (parts.get(key) ?? 0n) + n);
    for (const step of steps) add(step.from, 0n);
    add(holder, 0n);
    if (steps.some((step) => step.share === undefined)) {
      const each = milli / BigInt(parts.size);
      for (const key of parts.keys()) add(key, each);
      add(holder, milli - each * BigInt(parts.size));
    } else {
      let left = milli;
      for (const step of steps) {
        const kept = (left * BigInt(step.share)) / BigInt(Custody.RULES.share_scale);
        add(step.from, kept);
        left -= kept;
      }
      add(holder, left);
    }
    return { lot: `${Custody.lotKey(chain[0])}#${offered.data.part ?? 1}`, credits_milli: Number(milli), to: [...parts].map(([key, n]) => ({ key, milli: Number(n) })) };
  }

  /**
   * A courier's credit from the chains the relay holds: each verified, each lot counted once.
   *
   * :param chains: Chains, as the relay holds them.
   * :param keys: A Set of this courier's shift keys.
   * :param verify: async (chain) => Custody.verify's result.
   * :param options: donors (see witnessed()): without them, nothing counts.
   * :return: A promise of {lots, credits_milli}.
   */
  static async record(chains, keys, verify, { donors } = {}) {
    const out = { lots: 0, credits_milli: 0 };
    const seen = new Set();
    for (const chain of chains) {
      const verified = await verify(chain);
      const split = Credit.witnessed(chain, verified, donors) ? Credit.split(chain, verified) : null;
      if (!split || seen.has(split.lot)) continue;
      seen.add(split.lot);
      const mine = split.to.filter((part) => keys.has(part.key));
      if (!mine.length) continue;
      out.lots += 1;
      out.credits_milli += mine.reduce((sum, part) => sum + part.milli, 0);
    }
    return out;
  }

  /**
   * The co-op's signed statement of a courier's credit, for the phone's current key.
   *
   * :param coop: {id, key}.
   * :param phone: The shift key's public_x.
   * :param record: From record().
   * :param atMs: Now.
   */
  static async sign(coop, phone, record, atMs) {
    const body = { v: 1, kind: "credit", coop: coop.id, phone, lots: record.lots, credits_milli: record.credits_milli, at: new Date(atMs).toISOString(), key: coop.key.public_x };
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, coop.key.privateKey, encoder.encode(Custody.canonical(body)));
    return { ...body, sig: Custody.toBase64Url(signature) };
  }

  /**
   * Check a statement: from a co-op the checker trusts, for this phone.
   *
   * :param statement: From sign().
   * :param options: coops (a Map of public key to {id}), phone.
   * :return: A promise of {ok: true, coop, lots, credits_milli, at} or {ok: false, code, reason}.
   */
  static async verify(statement, { coops, phone }) {
    const fail = (code, reason) => ({ ok: false, code, reason });
    if (statement?.kind !== "credit" || !Number.isInteger(statement.lots) || !Number.isInteger(statement.credits_milli) || statement.credits_milli < 0) return fail("bad_credit", "That isn't a co-op's credit statement.");
    const coop = coops.get(statement.key);
    if (!coop || coop.id !== statement.coop) return fail("unknown_coop", "No co-op this checker trusts signed the statement.");
    if (!(await Custody.signatureOk(statement))) return fail("bad_signature", "The statement's signature doesn't check.");
    if (statement.phone !== phone) return fail("wrong_phone", "The statement is for another phone.");
    return { ok: true, coop: coop.id, lots: statement.lots, credits_milli: statement.credits_milli, at: statement.at };
  }
}
