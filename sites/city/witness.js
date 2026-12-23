// Places that sign: where a driver's phone was, proven by the place, not by a satellite.
//
// A street post or a door shows a one-time code; the phone asks it to stamp that code with the
// phone's own key named in it, and the place signs. A stamp says "this phone was at this place
// at this time" and nothing more: no route, no trail, no position the phone could make up.
// GPS can be faked on any phone and tells everyone where people are; a stamp can't be made
// without the place's key, and only says what the place saw.
//
// Two uses here. A donor's offer opens to drivers in its own district first, then the next
// districts, then everyone (WAVES); a driver shows its latest stamp when it accepts, and the
// donor's door checks it. And the signed times between places on past runs are what the city
// knows about how long a drive takes: an ETA from the record, not from a map.
import { Custody } from "./custody.js";

// When an offer reaches whom, in minutes after the donor offered it.
export const WAVES = [0, 4, 8];
// A stamp counts as where a phone is for this long.
export const STAMP_MAX_AGE_MIN = 60;
const MIN = 60000;

const encoder = new TextEncoder();

export class Witness {
  /**
   * The district a place is in: the city's four quarters (0 north-west, 1 north-east,
   * 2 south-west, 3 south-east).
   */
  static districtOf(pos, grid) {
    return (pos.y > (grid.rows - 1) / 2 ? 2 : 0) + (pos.x > (grid.cols - 1) / 2 ? 1 : 0);
  }

  /**
   * Whether two districts share a border (the two diagonal pairs don't).
   */
  static near(a, b) {
    return a === b || (a ^ b) !== 3;
  }

  /**
   * Who an offer is open to at a time: "own" district, "near" districts, "all", or null
   * before it was offered.
   */
  static reach(waves, offeredMs, atMs) {
    const after = (atMs - offeredMs) / MIN;
    if (after < waves[0]) return null;
    return after >= waves[2] ? "all" : after >= waves[1] ? "near" : "own";
  }

  /**
   * The time an offer opens to a driver in this district (null: no stamp, so the last wave).
   */
  static opensAt(waves, offeredMs, donorDistrict, driverDistrict) {
    if (driverDistrict === donorDistrict) return offeredMs + waves[0] * MIN;
    if (driverDistrict !== null && Witness.near(donorDistrict, driverDistrict)) return offeredMs + waves[1] * MIN;
    return offeredMs + waves[2] * MIN;
  }

  /**
   * A place stamps a phone: signs {place, district, phone, challenge, at} with the place's key.
   *
   * :param place: {id, district, key}.
   * :param phone: The phone's public key (public_x).
   * :param challenge: The code the place showed.
   * :param atMs: The place's own time.
   */
  static async stamp(place, phone, challenge, atMs) {
    const body = { v: 1, kind: "stamp", place: place.id, district: place.district, phone, challenge, at: new Date(atMs).toISOString(), key: place.key.public_x };
    const signature = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, place.key.privateKey, encoder.encode(Custody.canonical(body)));
    return { ...body, sig: Custody.toBase64Url(signature) };
  }

  /**
   * Check a stamp: a place the city knows, its own key and district, this phone, and not too
   * old (or later than) the moment it is shown for.
   *
   * :param stamp: A stamp.
   * :param options: places (a Map of public key to {id, district}), phone (the key it must
   *     name), atMs (the moment it's shown for), skewMs.
   * :return: A promise of {ok: true, district, at} or {ok: false, code, reason}.
   */
  static async verify(stamp, { places, phone, atMs, skewMs = 5 * MIN }) {
    const fail = (code, reason) => ({ ok: false, code, reason });
    if (!stamp || typeof stamp !== "object" || stamp.kind !== "stamp" || typeof stamp.at !== "string") return fail("bad_stamp", "That isn't a place's stamp.");
    const place = places.get(stamp.key);
    if (!place || place.id !== stamp.place || place.district !== stamp.district) return fail("unknown_place", "No place the city knows signed this stamp.");
    if (!(await Custody.signatureOk(stamp))) return fail("bad_signature", "The stamp's signature doesn't check.");
    if (stamp.phone !== phone) return fail("wrong_phone", "This stamp was made for another phone.");
    const at = Date.parse(stamp.at);
    if (!(at <= atMs + skewMs)) return fail("stamp_later", "The stamp is later than the moment it's shown for.");
    if (atMs - at > STAMP_MAX_AGE_MIN * MIN) return fail("stale_stamp", `The stamp is more than ${STAMP_MAX_AGE_MIN} minutes old.`);
    return { ok: true, district: stamp.district, at };
  }

  /**
   * The door's check of whose turn it was: the offer's waves, the acceptance's time and the
   * stamp it showed. A run accepted before the driver's district's turn is refused.
   *
   * :param chain: The run's chain (the driver's, as shown at the door).
   * :param options: places, donorDistrict.
   * :return: A promise of {ok: true, reach, district} or {ok: false, code, reason}.
   */
  static async turnCheck(chain, { places, donorDistrict }) {
    const offered = chain.find((link) => link.event === "offered");
    const accepted = chain.findLast((link) => link.event === "accepted");
    if (!offered || !accepted || !Array.isArray(offered.data?.waves)) return { ok: true, reach: "all", district: null };
    const acceptedMs = Date.parse(accepted.at);
    const reach = Witness.reach(offered.data.waves, Date.parse(offered.at), acceptedMs);
    if (reach === "all") return { ok: true, reach, district: null };
    let district = null;
    if (accepted.data?.seen) {
      const v = await Witness.verify(accepted.data.seen, { places, phone: accepted.key, atMs: acceptedMs });
      if (!v.ok) return { ok: false, code: v.code, reason: `${v.reason} Before the last wave, a driver shows where it is.` };
      district = v.district;
    }
    const allowed = reach === "own" ? district === donorDistrict : district !== null && Witness.near(donorDistrict, district);
    if (!allowed) return { ok: false, code: "not_your_turn", reason: district === null ? "Accepted before the offer was open to everyone, with no stamp to say where the phone was." : "Accepted before the offer was open to that phone's district." };
    return { ok: true, reach, district };
  }
}
