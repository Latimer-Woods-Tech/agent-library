// Test vectors for the ticket protocol (docs/TICKET-PROTOCOL.md), made by the real code.
// Every key comes from a fixed seed and every time from a fixed clock, and the few random
// bytes (envelope IVs, one-off report keys) from a seeded stream, so running this again
// writes the same files byte for byte. protocol/tests/vectors.test.mjs replays each vector
// against the code and checks this script still writes what is on disk.
//
// Run from the repo: node protocol/vectors/gen-vectors.mjs
//
// The seeds are public test seeds: never use these keys for anything real.
import { createECDH, createHash, createPrivateKey } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const { Custody } = await import("../../sites/kitchen/custody.js");
const { Slips } = await import("../../sites/desk/slips.js");
const { Exchange } = await import("../exchange.js");
const { Credit } = await import("../../sites/city/credit.js");
const { Point } = await import("../../sites/kitchen/noble-ed25519.js");

const encoder = new TextEncoder();
const sha256 = (text) => createHash("sha256").update(text).digest();
const hex = (bytes) => Buffer.from(bytes).toString("hex");

/**
 * An Ed25519 signature by a test key with a point of order 8 added to R: S is the honest
 * r + k*a, so [8][S]B = [8]R + [8][k]A holds (a cofactored check passes) while [S]B - [k]A is
 * not R (a cofactorless check, as native engines do, fails).
 *
 * :param seedHex: The key's seed, from keys.json.
 * :param message: The bytes signed.
 * :return: The 64 signature bytes.
 */
function torsionSign(seedHex, message) {
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  const sha512 = (...parts) => createHash("sha512").update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
  const le = (b) => [...b].reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
  const toLe = (n) => Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
  const h = sha512(Buffer.from(seedHex, "hex"));
  const clamped = Uint8Array.from(h.subarray(0, 32));
  clamped[0] &= 248;
  clamped[31] &= 127;
  clamped[31] |= 64;
  const a = le(clamped) % L;
  const A = Point.BASE.multiply(a).toBytes();
  const r = le(sha512(h.subarray(32), message)) % L;
  const order8 = Point.fromBytes(Uint8Array.from(Buffer.from("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "hex")));
  const R = Point.BASE.multiply(r).add(order8).toBytes();
  const k = le(sha512(R, A, message)) % L;
  return new Uint8Array([...R, ...toLe((r + k * a) % L)]);
}
const START = Date.parse("2026-12-20T17:00:00Z");
const at = (minutes) => START + minutes * 60000;
const iso = (ms) => new Date(ms).toISOString();

// Ed25519 seed: SHA-256 of this prefix and the key's name. P-256: the same, "p256:" first.
const SEED_PREFIX = "agent-library test vector key v1:";
const ED_NAMES = ["issuer", "other_issuer", "donor", "driver", "receiver", "second_receiver", "stranger", "poster", "taker", "neighbour", "m1", "m2", "m3", "steward"];
const P256_NAMES = ["poster", "taker", "stranger", "steward", "report_once_1", "report_once_2"];
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/**
 * The fixed test keys, made from their seeds.
 *
 * :return: A promise of {ed: {name: device key}, p256: {name: member key}, listing}, listing
 *     being the public halves and seeds as written to keys.json.
 */
export async function testKeys() {
  const ed = {};
  const p256 = {};
  const listing = { recipe: { ed25519: `seed = SHA-256("${SEED_PREFIX}" + name)`, p256: `d = SHA-256("${SEED_PREFIX}p256:" + name)` }, ed25519: {}, p256: {} };
  for (const name of ED_NAMES) {
    const seed = sha256(SEED_PREFIX + name);
    const jwk = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" }).export({ format: "jwk" });
    const privateKey = await globalThis.crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
    ed[name] = { privateKey: privateKey, public_x: jwk.x, jwk: { kty: "OKP", crv: "Ed25519", x: jwk.x } };
    listing.ed25519[name] = { seed: hex(seed), public_x: jwk.x };
  }
  for (const name of P256_NAMES) {
    const d = sha256(`${SEED_PREFIX}p256:${name}`);
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    const raw = ecdh.getPublicKey();
    const jwk = { kty: "EC", crv: "P-256", d: Custody.toBase64Url(d), x: Custody.toBase64Url(raw.subarray(1, 33)), y: Custody.toBase64Url(raw.subarray(33, 65)) };
    const privateKey = await globalThis.crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    p256[name] = { privateKey: privateKey, public_x: Custody.toBase64Url(raw) };
    listing.p256[name] = { d: hex(d), public_x: Custody.toBase64Url(raw) };
  }
  return { ed, p256, listing };
}

// --- Replay: one vector in, the code's answer out, as plain JSON -------------------------

const asSet = (list) => ({ has: async (value) => (list ?? []).includes(value) });
const plain = (value) => JSON.parse(JSON.stringify(value ?? null, (_, v) => (v instanceof Uint8Array ? { hex: hex(v) } : v)));
const bytes = (text) => Uint8Array.from(Buffer.from(text, "hex"));

/**
 * Run one vector against the code.
 *
 * :param vector: {fn, input, options, now}.
 * :param keys: From testKeys(), for the vectors that open sealed notes.
 * :return: A promise of the result as plain JSON.
 */
export async function replay(vector, keys) {
  const nowMs = Date.parse(vector.now);
  Custody.now = () => nowMs;
  const { input, options } = vector;
  const member = (name) => keys.p256[name];
  switch (vector.fn) {
    case "Slips.verify":
      return plain(await Slips.verify(input.slip, input.meta, { ...options, nowMs: nowMs }));
    case "Custody.verify":
      return plain(await Custody.verify(input.chain, options));
    case "Custody.doorCheck":
      return plain(await Custody.doorCheck(input.chain, { ...options, collected: asSet(options.collected), withdrawn: asSet(options.withdrawn) }));
    case "Custody.doubleOffer":
      return plain(await Custody.doubleOffer(input.a, input.b));
    case "Custody.lotKey":
      return plain(Custody.lotKey(input.ticket));
    case "Custody.temperatureOk":
      return plain(Custody.temperatureOk(input.tags, input.readings));
    case "Credit.split":
      return plain(Credit.split(input.chain, await Custody.verify(input.chain, options)));
    case "Exchange.verify":
      return plain(await Exchange.verify(input.chain, options));
    case "Exchange.lapsedAt":
      return plain(Exchange.lapsedAt(input.chain, nowMs));
    case "Exchange.timebank": {
      const verified = [];
      for (const chain of input.chains) verified.push(await Exchange.verify(chain, options));
      return plain(Exchange.timebank(verified));
    }
    case "Exchange.careLog":
      return plain(await Exchange.careLog(input.record, input.chains, options));
    case "Exchange.offerOk":
      return plain(await Exchange.offerOk(input.note, input.post));
    case "Exchange.wordsOk":
      return plain(await Exchange.wordsOk(input.note, input.post));
    case "Exchange.openWords":
      return plain(await Exchange.openWords(input.note, input.post, bytes(input.room_key)));
    case "Exchange.memberOk":
      return plain(await Exchange.memberOk(input.card));
    case "Exchange.talkOk":
      return plain(await Exchange.talkOk(input.note, input.post, input.keys));
    case "Exchange.openTalk":
      return plain(await Exchange.openTalk(input.note, input.post, member(input.member_key), input.other));
    case "Exchange.roomKeyOk":
      return plain(await Exchange.roomKeyOk(input.note, input.room));
    case "Exchange.openRoomKey":
      return plain(await Exchange.openRoomKey(input.note, input.room, input.me, member(input.member_key)));
    case "Exchange.reportOk":
      return plain(Exchange.reportOk(input.note));
    case "Exchange.openReport":
      return plain(await Exchange.openReport(input.note, member(input.member_key), input.steward_key));
    case "Exchange.hideOk":
      return plain(await Exchange.hideOk(input.note));
    case "Exchange.unseal":
      return plain(await Exchange.unseal(bytes(input.key), input.envelope, input.label));
    default:
      throw new Error(`No replay for ${vector.fn}.`);
  }
}

// --- Building the vectors ---------------------------------------------------------------

const KITCHEN = "https://kitchen.example.test";
const SHELTER = "https://shelter.example.test";
const FRIDGE = "https://fridge.example.test";
const TERMS_HASH = hex(sha256("test kitchen terms v1"));
const TERMS_VERSION = "2026-12-20.1";
const BAG = "K7QM";
const CHALLENGE = "c2VlZGVkLWRvb3ItY29kZQ";
const textHash = (text) => hex(sha256(text));

/**
 * Make every vector.
 *
 * :return: A promise of {file name: JSON text}.
 */
export async function build() {
  const keys = await testKeys();
  const { ed, p256 } = keys;
  const files = {};
  const realNow = Custody.now;
  const realRandom = globalThis.crypto.getRandomValues;
  const realMemberKey = Exchange.newMemberKey;
  // Seeded "random" bytes: SHA-256("agent-library test vector random v1:" + counter), in turn.
  let counter = 0;
  let pool = [];
  globalThis.crypto.getRandomValues = (array) => {
    const out = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < out.length; i += 1) {
      if (!pool.length) {
        pool = [...sha256(`agent-library test vector random v1:${counter}`)];
        counter += 1;
      }
      out[i] = pool.shift();
    }
    return array;
  };
  const onceKeys = [p256.report_once_1, p256.report_once_2];
  Exchange.newMemberKey = async () => onceKeys.shift();
  try {
    const clock = (ms) => {
      Custody.now = () => ms;
    };
    const suites = {};
    const add = async (suite, name, description, fn, input, options, nowMs, want) => {
      const vector = { name: name, description: description, fn: fn, input: input, options: options ?? {}, now: iso(nowMs) };
      const expected = await replay(vector, keys);
      const got = expected && typeof expected === "object" && ("ok" in expected || "state" in expected) ? (expected.code ?? expected.state ?? expected.ok) : expected;
      if (want !== undefined && JSON.stringify(got) !== JSON.stringify(want)) {
        throw new Error(`${suite}/${name}: wanted ${JSON.stringify(want)}, the code gave ${JSON.stringify(expected)}`);
      }
      (suites[suite] ??= []).push({ ...vector, expected: expected });
    };

    // --- The ticket (slip v1) ---
    const signSlip = async (fields, key) => ({ ...fields, signature: hex(new Uint8Array(await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, Slips.payload(fields)))) });
    const dueMs = at(90);
    const due36 = Math.floor(dueMs / 1000).toString(36);
    const item = "veg-soup";
    const fields = {
      slip_id: `s_${due36}_${TERMS_HASH.slice(0, 6)}_${hex(sha256(`${TERMS_HASH}|${due36}|${item}`)).slice(0, 8)}`,
      item_id: item,
      issuer_origin: KITCHEN,
      terms_version: TERMS_VERSION,
      terms_hash: TERMS_HASH,
      issued_at: iso(at(0)),
      due_at: iso(dueMs),
    };
    const ticket = { ...(await signSlip(fields, ed.issuer)), key_id: "test-kitchen-1" };
    const meta = { protocol: Slips.PROTOCOL, alg: "Ed25519", issuer_origin: KITCHEN, key_id: "test-kitchen-1", public_key_jwk: ed.issuer.jwk, terms_version: TERMS_VERSION, terms_hash: TERMS_HASH, lease_minutes: 45 };
    const slip = (name, description, s, m, options, nowMs, want) => add("slips", name, description, "Slips.verify", { slip: s, meta: m }, options, nowMs, want);
    const asked = { expectedOrigin: KITCHEN };
    await slip("verified", "A ticket signed by the kitchen's published key, under current terms, before due_at.", ticket, meta, asked, at(10), "verified");
    await slip("verified_key_id_not_signed", "key_id is outside the signed fields: changing it still verifies.", { ...ticket, key_id: "anything" }, meta, asked, at(10), "verified");
    await slip("verified_before_issued_at", "Slips.verify doesn't check issued_at: a ticket for a later window verifies early (the door's openItem refuses it as not_yet).", ticket, meta, asked, at(-60), "verified");
    await slip("unsigned_missing", "No signature field.", { ...fields }, meta, asked, at(10), "unsigned");
    await slip("unsigned_empty", "An empty signature.", { ...fields, signature: "" }, meta, asked, at(10), "unsigned");
    await slip("bad_signature_missing_field", "A signed field is missing: forgery is reported before the issuer is looked at.", { ...ticket, terms_version: undefined, issuer_origin: "https://elsewhere.example.test" }, meta, asked, at(10), "bad_signature");
    await slip("bad_signature_tampered_due", "due_at moved one hour later after signing.", { ...ticket, due_at: iso(dueMs + 3600000) }, meta, asked, at(10), "bad_signature");
    await slip("bad_signature_short", "A signature that isn't 64 bytes.", { ...ticket, signature: ticket.signature.slice(0, 126) }, meta, asked, at(10), "bad_signature");
    await slip("bad_signature_not_hex", "A signature in base64url, not hex.", { ...ticket, signature: Custody.toBase64Url(bytes(ticket.signature)) }, meta, asked, at(10), "bad_signature");
    await slip("bad_signature_other_key", "Signed by a key the kitchen doesn't publish.", await signSlip(fields, ed.other_issuer), meta, asked, at(10), "bad_signature");
    await slip("unknown_issuer", "The ticket names another kitchen than the one asked.", ticket, meta, { expectedOrigin: "https://bakery.example.test" }, at(10), "unknown_issuer");
    await slip("unknown_issuer_none_asked", "No expectedOrigin: nothing is trusted by default.", ticket, meta, {}, at(10), "unknown_issuer");
    await slip("key_unavailable_no_meta", "The kitchen's manifest couldn't be read.", ticket, null, asked, at(10), "key_unavailable");
    await slip("key_unavailable_other_meta", "The manifest read is another kitchen's.", ticket, { ...meta, issuer_origin: "https://bakery.example.test" }, asked, at(10), "key_unavailable");
    await slip("terms_changed", "The kitchen published new terms since the ticket.", ticket, { ...meta, terms_hash: hex(sha256("test kitchen terms v2")), terms_version: "2026-12-20.2" }, asked, at(10), "terms_changed");
    await slip("loan_ended_at_due", "At due_at exactly the ticket has ended (due_at must be strictly later than now).", ticket, meta, asked, dueMs, "loan_ended");
    await slip("verified_just_before_due", "One millisecond before due_at.", ticket, meta, asked, dueMs - 1, "verified");

    // --- The custody chain (food run) ---
    const step = async (chain, event, data, key, minutes) => {
      clock(at(minutes));
      return Custody.append(chain, event, data, key);
    };
    const offer = { to: SHELTER, to_key: ed.receiver.public_x, bag: BAG, kind: ["cold"], portions: 12 };
    const offered = await step([ticket], "offered", offer, ed.donor, 2);
    const accepted = await step(offered, "accepted", {}, ed.driver, 5);
    const pickedUp = await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 20);
    const check1 = await step(pickedUp, "checkpoint", { temp_c: 4, source: "sensor" }, ed.driver, 35);
    const check2 = await step(check1, "checkpoint", { temp_c: 3.5 }, ed.driver, 50);
    const received = await step(check2, "received", { site: SHELTER, bag: BAG, portions: 12 }, ed.receiver, 60);
    const verify = (name, description, chain, options, nowMs, want) => add("custody", name, description, "Custody.verify", { chain: chain }, options, nowMs, want);
    const NOW = at(65);
    await verify("ticket_only", "A ticket with no links yet.", [ticket], {}, NOW, "ticket");
    await verify("offered", "The donor's device offers the lot to a named site and receiver key, with a bag code.", offered, {}, NOW, "offered");
    await verify("accepted", "A driver accepts; the destination comes from the offer.", accepted, {}, NOW, "accepted");
    await verify("picked_up", "The driver's phone signs the door's one-time code.", pickedUp, {}, NOW, "picked_up");
    await verify("checkpoints", "Two readings, one from a sensor and one typed (manual).", check2, {}, NOW, "checkpoint");
    await verify("received", "The named receiver signs received with the bag code and the count.", received, {}, NOW, "received");
    await verify("received_donor_checks", "The donor checks with its own device key.", received, { donorKey: ed.donor.public_x }, NOW, "received");
    const refused = await step(check2, "refused", { site: SHELTER, reason: "too_warm" }, ed.receiver, 60);
    await verify("refused", "The receiver refuses at its door.", refused, {}, NOW, "refused");
    await verify("withdrawn_after_offer", "The donor withdraws before anyone accepts.", await step(offered, "withdrawn", { reason: "spoiled" }, ed.donor, 4), {}, NOW, "withdrawn");
    await verify("withdrawn_after_accept", "The donor withdraws after a driver accepts.", await step(accepted, "withdrawn", { reason: "gone" }, ed.donor, 10), {}, NOW, "withdrawn");
    await verify("lost", "The driver reports the lot lost on the way.", await step(pickedUp, "lost", { reason: "spilled" }, ed.driver, 30), {}, NOW, "lost");
    const short = await step(pickedUp, "short", { portions_left: 9, reason: "container cracked" }, ed.driver, 30);
    await verify("short_then_received", "A short delivery, then received counting no more than is left.", await step(short, "received", { site: SHELTER, bag: BAG, portions: 9 }, ed.receiver, 60), {}, NOW, "received");
    const rerouted = await step(pickedUp, "rerouted", { to: FRIDGE, to_key: ed.second_receiver.public_x }, ed.driver, 30);
    await verify("rerouted_then_received", "The driver reroutes to another site and names its key; that site signs received.", await step(rerouted, "received", { site: FRIDGE, bag: BAG }, ed.second_receiver, 60), {}, NOW, "received");
    // Changing hands: a run given back before the pickup, and a lot handed on to another phone.
    const givenBack = await step(accepted, "released", { reason: "car won't start" }, ed.driver, 8);
    await verify("released", "The driver gives the run back before the pickup.", givenBack, {}, NOW, "released");
    const reaccepted = await step(givenBack, "accepted", {}, ed.taker, 10);
    await verify("released_then_accepted", "Another phone accepts a run given back; its pickup is that phone's to sign.", await step(reaccepted, "picked_up", { challenge: CHALLENGE }, ed.taker, 20), {}, NOW, "picked_up");
    await verify("wrong_signer_pickup_after_release", "The phone that gave the run back signs the pickup of the next phone's acceptance.", await step(reaccepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 20), {}, NOW, "wrong_signer");
    await verify("withdrawn_after_release", "The donor withdraws a run given back.", await step(givenBack, "withdrawn", { reason: "gone" }, ed.donor, 9), {}, NOW, "withdrawn");
    const handedOn = await step(check1, "handed_on", { to_key: ed.taker.public_x, reason: "end of shift" }, ed.driver, 40);
    await verify("handed_on", "On the way, the driver hands the lot on to a named phone; until it takes over, the first driver holds the run.", handedOn, {}, NOW, "handed_on");
    const tookOver = await step(handedOn, "took_over", {}, ed.taker, 42);
    const carried = await step(tookOver, "checkpoint", { temp_c: 3.8 }, ed.taker, 50);
    await verify("handed_on_then_received", "The named phone takes the lot over and signs its own checkpoint; the receiver signs received.", await step(carried, "received", { site: SHELTER, bag: BAG, portions: 12 }, ed.receiver, 60), {}, NOW, "received");
    await verify("handed_on_again", "Before anyone takes over, the first driver names another phone instead.", await step(await step(handedOn, "handed_on", { to_key: ed.stranger.public_x, reason: "the first one didn't come" }, ed.driver, 45), "took_over", {}, ed.stranger, 46), {}, NOW, "took_over");
    await verify("wrong_signer_took_over", "A phone the driver didn't name takes the lot over.", await step(handedOn, "took_over", {}, ed.stranger, 42), {}, NOW, "wrong_signer");
    await verify("wrong_signer_old_driver_after_handoff", "After the handoff, the first driver signs a checkpoint.", await step(tookOver, "checkpoint", {}, ed.driver, 50), {}, NOW, "wrong_signer");
    await verify("wrong_signer_old_driver_receives", "A phone that carried the lot earlier signs received.", await step(tookOver, "received", { site: SHELTER, bag: BAG }, ed.driver, 60), {}, NOW, "wrong_signer");
    await verify("bad_link_handed_on_to_self", "A handoff naming the driver's own key.", await step(check1, "handed_on", { to_key: ed.driver.public_x, reason: "test" }, ed.driver, 40), {}, NOW, "bad_link");
    await verify("bad_link_handed_on_no_key", "A handoff naming no device key.", await step(check1, "handed_on", { reason: "end of shift" }, ed.driver, 40), {}, NOW, "bad_link");
    await verify("bad_link_released_no_reason", "Giving a run back without saying why.", await step(accepted, "released", {}, ed.driver, 8), {}, NOW, "bad_link");
    await verify("bad_order_released_after_pickup", "A run given back after the pickup: on the way it's handed on instead.", await step(pickedUp, "released", { reason: "late" }, ed.driver, 25), {}, NOW, "bad_order");
    await verify("bad_order_took_over_without_handoff", "took_over with no handoff before it.", await step(check1, "took_over", {}, ed.taker, 40), {}, NOW, "bad_order");
    // What a lot is worth, and who earns it (credit.js): only received, only what was counted,
    // shared by the phones that held it.
    const valued = await step([ticket], "offered", { ...offer, value: { credits: 20 } }, ed.donor, 2);
    const vPicked = await step(await step(valued, "accepted", {}, ed.driver, 5), "picked_up", { challenge: CHALLENGE }, ed.driver, 20);
    const LOT = "veg-soup@2026-12-20#1";
    const [A, B, C] = [ed.driver.public_x, ed.taker.public_x, ed.stranger.public_x];
    const credit = (name, description, chain, want, nowMs = NOW) => add("custody", name, description, "Credit.split", { chain: chain }, {}, nowMs, want);
    const arrive = (chain, data = { portions: 12 }) => step(chain, "received", { site: SHELTER, bag: BAG, ...data }, ed.receiver, 60);
    const vReceived = await arrive(vPicked);
    await verify("offered_with_value", "The donor's offer says what the lot is worth to its couriers, in the co-op's own unit.", valued, {}, NOW, "offered");
    await verify("offered_value_zero", "A lot worth nothing to its couriers.", await step([ticket], "offered", { ...offer, value: { credits: 0 } }, ed.donor, 2), {}, NOW, "offered");
    await verify("bad_link_value_fraction", "A value that isn't a whole number of credits.", await step([ticket], "offered", { ...offer, value: { credits: 2.5 } }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_value_extra_field", "A value with a field this protocol doesn't know: refused, not ignored.", await step([ticket], "offered", { ...offer, value: { credits: 5, usd: 5 } }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_value_too_big", "A value over the most a lot can carry.", await step([ticket], "offered", { ...offer, value: { credits: 10001 } }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_portions_zero", "An offer of no portions: a value spread over nothing would divide by zero.", await step([ticket], "offered", { ...offer, portions: 0, value: { credits: 100 } }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_portions_negative", "An offer of fewer than no portions.", await step([ticket], "offered", { ...offer, portions: -5, value: { credits: 100 } }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_portions_fraction", "An offer of part of a portion.", await step([ticket], "offered", { ...offer, portions: 2.5 }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_value_not_object", "A value written as a bare number.", await step([ticket], "offered", { ...offer, value: 5 }, ed.donor, 2), {}, NOW, "bad_link");
    await credit("credit_received", "Received with every portion counted: the phone that carried it earns the whole value.", vReceived, { lot: LOT, credits_milli: 20000, to: [{ key: A, milli: 20000 }] });
    await credit("credit_counted_fewer", "The receiver counted 9 of the 12 offered: three quarters of the value.", await arrive(vPicked, { portions: 9 }), { lot: LOT, credits_milli: 15000, to: [{ key: A, milli: 15000 }] });
    const vShort = await step(vPicked, "short", { portions_left: 9, reason: "container cracked" }, ed.driver, 30);
    await credit("credit_short", "Three portions lost on the way, the rest received uncounted: the credit is for the 9 left.", await arrive(vShort, {}), { lot: LOT, credits_milli: 15000, to: [{ key: A, milli: 15000 }] });
    const overclaim = await step(vPicked, "short", { portions_left: 50, reason: "test" }, ed.driver, 30);
    await credit("credit_short_overclaim", "A short claiming more portions than offered, all counted: the credit stops at the value offered.", await arrive(overclaim, { portions: 50 }), { lot: LOT, credits_milli: 20000, to: [{ key: A, milli: 20000 }] });
    const handTo = (chain, from, to, extra, minutes) => step(chain, "handed_on", { to_key: to.public_x, reason: "car stopped", ...extra }, from, minutes);
    const vShared = await step(await handTo(vPicked, ed.driver, ed.taker, { share: 400 }, 40), "took_over", {}, ed.taker, 42);
    await credit("credit_shared", "Handed on keeping 400 per mille: the first phone earns 40%, the one that took over the rest.", await arrive(vShared), { lot: LOT, credits_milli: 20000, to: [{ key: A, milli: 8000 }, { key: B, milli: 12000 }] });
    const vEqual = await step(await handTo(vPicked, ed.driver, ed.taker, {}, 40), "took_over", {}, ed.taker, 42);
    await credit("credit_equal", "A handoff naming no share: the phones that held the lot share it equally.", await arrive(vEqual), { lot: LOT, credits_milli: 20000, to: [{ key: A, milli: 10000 }, { key: B, milli: 10000 }] });
    const vBack = await step(await handTo(vShared, ed.taker, ed.driver, { share: 500 }, 44), "took_over", {}, ed.driver, 46);
    await credit("credit_handed_back", "Handed on and back again (A to B to A): each share is of what was still to earn, so the parts still add up to the value.", await arrive(vBack), { lot: LOT, credits_milli: 20000, to: [{ key: A, milli: 14000 }, { key: B, milli: 6000 }] });
    const one = await step(await step(await step([ticket], "offered", { ...offer, value: { credits: 1 } }, ed.donor, 2), "accepted", {}, ed.driver, 5), "picked_up", { challenge: CHALLENGE }, ed.driver, 20);
    const three = await step(await handTo(await step(await handTo(one, ed.driver, ed.taker, {}, 40), "took_over", {}, ed.taker, 42), ed.taker, ed.stranger, {}, 44), "took_over", {}, ed.stranger, 46);
    await credit("credit_equal_remainder", "One credit shared by three phones: 333 milli-credits each, and the 1 left over to the phone that delivered.", await arrive(three), { lot: LOT, credits_milli: 1000, to: [{ key: A, milli: 333 }, { key: B, milli: 333 }, { key: C, milli: 334 }] });
    await credit("credit_refused", "Refused at the door: no credit.", await step(vPicked, "refused", { site: SHELTER, reason: "too_warm" }, ed.receiver, 60), null);
    await credit("credit_no_value", "Received, but the offer named no value: no credit.", received, null);
    await credit("credit_problem_later", "A problem reported after received doesn't take the credit back.", await step(vReceived, "problem", { site: SHELTER, reason: "packaging_damaged" }, ed.receiver, 120), { lot: LOT, credits_milli: 20000, to: [{ key: A, milli: 20000 }] }, at(125));
    await verify("bad_link_share_over", "A share over 1000 per mille.", await handTo(vPicked, ed.driver, ed.taker, { share: 1001 }, 40), {}, NOW, "bad_link");
    await verify("bad_link_share_fraction", "A share that isn't a whole per-mille.", await handTo(vPicked, ed.driver, ed.taker, { share: 0.5 }, 40), {}, NOW, "bad_link");
    await verify("bad_link_handed_on_to_receiver", "A handoff naming the receiver's own key: the receiver signs how the run ends, so it can't carry it.", await handTo(vPicked, ed.driver, ed.receiver, {}, 40), {}, NOW, "bad_link");
    const unoffered = await step(await step([ticket], "accepted", { to: SHELTER }, ed.driver, 5), "picked_up", { challenge: CHALLENGE }, ed.driver, 20);
    await verify("bad_link_handed_on_to_donor_checked", "No offer link, and the donor checks at its own door: a handoff naming the donor's key.", await handTo(unoffered, ed.driver, ed.donor, {}, 40), { donorKey: ed.donor.public_x }, NOW, "bad_link");
    const problem = await step(received, "problem", { site: SHELTER, reason: "packaging_damaged" }, ed.receiver, 120);
    await verify("problem_after_received", "The receiver reports a problem within 24 hours; the state stays received.", problem, {}, at(125), "received");
    const driverOnly = await step([ticket], "accepted", { to: SHELTER }, ed.driver, 5);
    await verify("accepted_without_offer", "A driver accepts a ticket the donor never offered, naming the site.", driverOnly, {}, NOW, "accepted");
    const openReceiver = await step(await step(await step(await step([ticket], "offered", { to: SHELTER }, ed.donor, 2), "accepted", {}, ed.driver, 5), "picked_up", { challenge: CHALLENGE }, ed.driver, 20), "received", { site: SHELTER }, ed.stranger, 60);
    await verify("received_by_any_key_when_none_named", "When the offer names no receiver key, any key but the driver's or donor's can sign received.", openReceiver, {}, NOW, "received");
    await verify("withdrawn_by_any_key_without_offer", "On a chain with no offer and no donorKey option, a key other than the driver's can sign withdrawn.", await step(driverOnly, "withdrawn", { reason: "gone" }, ed.stranger, 10), {}, NOW, "withdrawn");
    await verify("link_before_ticket_issued", "Link times aren't checked against the ticket's issued_at or due_at: a link after due_at verifies.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 200), {}, at(205), "picked_up");
    let long = pickedUp;
    for (let n = 0; n < 36; n += 1) long = await step(long, "checkpoint", {}, ed.driver, 21 + n);
    await verify("forty_links", "40 links (the ticket and 39) is the most a chain holds.", long, {}, at(60), "checkpoint");
    await verify("too_long", "41 links.", await step(long, "checkpoint", {}, ed.driver, 58), {}, at(60), "too_long");
    await verify("bad_chain_empty", "An empty array.", [], {}, NOW, "bad_chain");
    await verify("bad_chain_no_ticket", "Link 0 has no slip_id.", offered.slice(1), {}, NOW, "bad_chain");
    await verify("bad_link_unknown_event", "An event no rule lists, properly signed.", [...offered, await Exchange.signed({ v: 1, prev: await Custody.hash(offered[1]), event: "eaten", at: iso(at(3)), data: {}, key: ed.driver.public_x }, ed.driver)], {}, NOW, "bad_link");
    await verify("bad_link_version", "A link with v 2 (checked before the signature).", [ticket, { ...offered[1], v: 2 }], {}, NOW, "bad_link");
    await verify("bad_link_offer_no_site", "An offer that names no site.", await step([ticket], "offered", { portions: 3 }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_offer_bad_key", "An offer whose receiver key isn't a device key.", await step([ticket], "offered", { to: SHELTER, to_key: "not-a-key" }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_bag_code", "A bag code with a letter outside the alphabet (O).", await step([ticket], "offered", { to: SHELTER, bag: "OK7Q" }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("bad_link_accept_elsewhere", "A driver accepts to a different site from the offer's.", await step(offered, "accepted", { to: FRIDGE }, ed.driver, 5), {}, NOW, "bad_link");
    await verify("bad_link_accept_no_site", "A driver accepts a ticket with no offer and names no site.", await step([ticket], "accepted", {}, ed.driver, 5), {}, NOW, "bad_link");
    await verify("bad_link_withdraw_no_reason", "A withdrawal with no reason.", await step(offered, "withdrawn", {}, ed.donor, 4), {}, NOW, "bad_link");
    await verify("bad_link_reroute_same_site", "A reroute to the site already named.", await step(pickedUp, "rerouted", { to: SHELTER }, ed.driver, 30), {}, NOW, "bad_link");
    await verify("bad_link_reroute_bad_key", "A reroute whose receiver key isn't a device key.", await step(pickedUp, "rerouted", { to: FRIDGE, to_key: 42 }, ed.driver, 30), {}, NOW, "bad_link");
    await verify("bad_link_lost_no_reason", "A loss that says nothing.", await step(pickedUp, "lost", {}, ed.driver, 30), {}, NOW, "bad_link");
    await verify("bad_link_short_not_fewer", "A second short that doesn't go down.", await step(short, "short", { portions_left: 9, reason: "recount" }, ed.driver, 40), {}, NOW, "bad_link");
    await verify("bad_link_received_too_many", "Received counts more portions than were sent.", await step(check2, "received", { site: SHELTER, bag: BAG, portions: 13 }, ed.receiver, 60), {}, NOW, "bad_link");
    await verify("bad_link_problem_reason", "A problem with a reason off the list.", await step(received, "problem", { site: SHELTER, reason: "rude_driver" }, ed.receiver, 120), {}, at(125), "bad_link");
    await verify("broken_chain_removed", "The accepted link removed: picked_up no longer follows.", [ticket, offered[1], pickedUp[3]], {}, NOW, "broken_chain");
    await verify("broken_chain_ticket_swapped", "The ticket's unsigned key_id changed: link 1 commits to the whole ticket object.", [{ ...ticket, key_id: "anything" }, ...offered.slice(1)], {}, NOW, "broken_chain");
    await verify("bad_signature_tampered", "The bag code in received changed after signing.", [...check2, { ...received[6], data: { ...received[6].data, portions: 11 } }], {}, NOW, "bad_signature");
    await verify("bad_signature_other_key", "A link that names a key other than the one that signed it.", [...accepted, { ...pickedUp[3], key: ed.stranger.public_x }], {}, NOW, "bad_signature");
    // A key has one spelling: these decode to the donor's bytes, so as a second signer they
    // would let the donor accept its own run.
    const respell = (text) => text.slice(0, -1) + [..."AEIMQUYcgkosw048"].find((c) => c !== text.at(-1) && Custody.fromBase64Url(text.slice(0, -1) + c).at(-1) === Custody.fromBase64Url(text).at(-1));
    await verify("bad_signature_key_respelled", "The donor accepts its own run under its key with other trailing bits.", await step(offered, "accepted", {}, { ...ed.donor, public_x: respell(ed.donor.public_x) }, 5), {}, NOW, "bad_signature");
    await verify("bad_signature_sig_respelled", "A good signature with other trailing bits.", [...pickedUp, { ...check1[4], sig: respell(check1[4].sig) }], {}, NOW, "bad_signature");
    // The identity point, R at the identity and S = 0: some Ed25519 libraries verify it over any message.
    const weak = new Uint8Array(32);
    weak[0] = 1;
    const trivial = new Uint8Array(64);
    trivial[0] = 1;
    const forged = { v: 1, prev: await Custody.hash(pickedUp.at(-1)), event: "lost", at: iso(at(30)), data: { reason: "spilled" }, key: Custody.toBase64Url(weak) };
    await verify("bad_signature_identity_key", "A link signed as the identity point with the trivial signature.", [...accepted, { ...pickedUp[3], key: forged.key, sig: Custody.toBase64Url(trivial) }], {}, NOW, "bad_signature");
    await verify("bad_signature_identity_key_lost", "A stranger, as the identity point, reports the lot lost.", [...pickedUp, { ...forged, sig: Custody.toBase64Url(trivial) }], {}, NOW, "bad_signature");
    await verify("bad_signature_zero_key", "A link signed as the all-zero key (a point of order 4) with an all-zero signature, which noble's ZIP-215 check takes.", [...pickedUp, { ...forged, key: Custody.toBase64Url(new Uint8Array(32)), sig: Custody.toBase64Url(new Uint8Array(64)) }], {}, NOW, "bad_signature");
    // The driver's own key, with a point of order 8 added to R. Upstream noble checked
    // cofactored and took it while Node, browsers and Python refuse it: one link, two verdicts.
    // Every engine must refuse it (ed25519.js runs the fallback cofactorless).
    const torsionBody = { v: 1, prev: await Custody.hash(accepted.at(-1)), event: "picked_up", at: iso(at(20)), data: { challenge: CHALLENGE }, key: ed.driver.public_x };
    const torsionSig = torsionSign(keys.listing.ed25519.driver.seed, encoder.encode(Custody.canonical(torsionBody)));
    await verify("bad_signature_torsion_R", "The driver's pickup signed with a point of order 8 added to R: a cofactored check passes it, a cofactorless one (every native engine) refuses.", [...accepted, { ...torsionBody, sig: Custody.toBase64Url(torsionSig) }], {}, NOW, "bad_signature");
    await verify("bad_order_skip_accept", "picked_up straight after offered.", await step(offered, "picked_up", { challenge: CHALLENGE }, ed.driver, 20), {}, NOW, "bad_order");
    await verify("bad_order_after_final", "A checkpoint after received.", await step(received, "checkpoint", {}, ed.driver, 61), {}, NOW, "bad_order");
    await verify("bad_order_second_problem", "A run takes one problem report.", await step(problem, "problem", { site: SHELTER, reason: "other" }, ed.receiver, 121), {}, at(125), "bad_order");
    await verify("bad_order_offer_twice", "An offer after an offer.", await step(offered, "offered", { to: FRIDGE }, ed.donor, 3), {}, NOW, "bad_order");
    await verify("bad_time_backwards", "A link more than 5 minutes earlier than the one before.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, -1), {}, NOW, "bad_time");
    await verify("lapsed_picked_up", "Past due_at, a run still picked up has lapsed: the food is past safe, and a pickup the door refused has nothing true left to sign.", pickedUp, {}, at(95), "picked_up");
    await verify("not_lapsed_received", "A run that ended stays ended past due_at; it doesn't lapse.", received, {}, at(95), "received");
    await verify("not_lapsed_before_due", "Before due_at a run in transit hasn't lapsed.", pickedUp, {}, at(89), "picked_up");
    await verify("skew_behind", "The driver's clock runs 3 minutes behind the donor's: picked_up reads earlier than accepted, within the 5-minute skew.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 2), {}, NOW, "picked_up");
    await verify("bad_time_skew_compounds", "Skew is measured from the latest time seen, so it can't add up: 4 minutes back, then 4 more.", await step(await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 1), "checkpoint", {}, ed.driver, -3), {}, NOW, "bad_time");
    await verify("bad_time_future", "A link more than 5 minutes ahead of the checker's clock.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 71), {}, NOW, "bad_time");
    await verify("time_skew_edge", "A link exactly 5 minutes ahead is allowed.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.driver, 70), {}, NOW, "picked_up");
    await verify("not_our_offer", "The donor checks a chain offered from another device.", received, { donorKey: ed.stranger.public_x }, NOW, "not_our_offer");
    await verify("wrong_signer_donor_accepts", "The donor's device accepts its own offer as driver.", await step(offered, "accepted", {}, ed.donor, 5), {}, NOW, "wrong_signer");
    await verify("wrong_signer_pickup", "picked_up signed by a device other than the accepting one.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.stranger, 20), {}, NOW, "wrong_signer");
    await verify("wrong_signer_driver_receives", "The driver signs received.", await step(check2, "received", { site: SHELTER, bag: BAG }, ed.driver, 60), {}, NOW, "wrong_signer");
    await verify("wrong_signer_unnamed_receiver", "A device other than the named receiver signs received.", await step(check2, "received", { site: SHELTER, bag: BAG }, ed.stranger, 60), {}, NOW, "wrong_signer");
    await verify("wrong_signer_driver_withdraws", "The driver signs withdrawn.", await step(accepted, "withdrawn", { reason: "gone" }, ed.driver, 10), {}, NOW, "wrong_signer");
    await verify("wrong_signer_problem", "A different device reports the problem.", await step(received, "problem", { site: SHELTER, reason: "spoiled" }, ed.second_receiver, 120), {}, at(125), "wrong_signer");
    await verify("wrong_destination", "Received names another site.", await step(check2, "received", { site: FRIDGE, bag: BAG }, ed.receiver, 60), {}, NOW, "wrong_destination");
    await verify("wrong_bag", "Received names another bag code.", await step(check2, "received", { site: SHELTER, bag: "ZZZZ" }, ed.receiver, 60), {}, NOW, "wrong_bag");
    await verify("too_late", "A problem 24 hours and a minute after received.", await step(received, "problem", { site: SHELTER, reason: "spoiled" }, ed.receiver, 60 + 1441), {}, at(60 + 1445), "too_late");
    // Links Custody.append wouldn't write, signed as written, for the strict-reading rules.
    const signed = async (chain, fields, key) => {
      const body = { v: 1, prev: await Custody.hash(chain.at(-1)), key: key.public_x, ...fields };
      const sig = new Uint8Array(await globalThis.crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(Custody.canonical(body))));
      return [...chain, { ...body, sig: Custody.toBase64Url(sig) }];
    };
    const pickup = (fields) => signed(accepted, { event: "picked_up", at: iso(at(20)), data: { challenge: CHALLENGE }, ...fields }, ed.driver);
    await verify("bad_link_event_array", "An event name in a one-element array: names are strings.", await pickup({ event: ["picked_up"] }), {}, NOW, "bad_link");
    await verify("bad_link_event_prototype", "An event named after an object built-in.", await pickup({ event: "constructor" }), {}, NOW, "bad_link");
    await verify("bad_time_not_utc", "A time with an offset instead of Z: one form, so every verifier reads one instant.", await pickup({ at: "2026-12-20T12:20:00-05:00" }), {}, NOW, "bad_time");
    await verify("bad_time_no_zone", "A time with no zone, which engines read as their own local time.", await pickup({ at: "2026-12-20T17:20:00" }), {}, NOW, "bad_time");
    await verify("bad_time_not_iso", "A date written in words.", await pickup({ at: "Dec 20 2026 17:20 UTC" }), {}, NOW, "bad_time");
    await verify("bad_time_no_such_day", "February 30th, which some engines roll into March.", await signed([ticket], { event: "offered", at: "2026-02-30T17:20:00.000Z", data: { to: SHELTER } }, ed.donor), {}, NOW, "bad_time");
    await verify("time_without_ms", "Seconds without milliseconds is the same form.", await pickup({ at: "2026-12-20T17:20:00Z" }), {}, NOW, "picked_up");
    await verify("bad_link_short_no_reason", "A short delivery with an empty reason.", await signed(pickedUp, { event: "short", at: iso(at(30)), data: { portions_left: 9, reason: "" } }, ed.driver), {}, NOW, "bad_link");
    await verify("hash_skips_undefined", "A field with no value isn't part of the link: it hashes as JSON reads it back.", await step(offered, "accepted", { note: undefined }, ed.driver, 5), {}, NOW, "accepted");
    await verify("bad_link_part_zero", "An offer's part is 1 to 20.", await step([ticket], "offered", { ...offer, part: 0 }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("offered_part", "A lot split between two sites: this offer is part 2.", await step([ticket], "offered", { ...offer, part: 2 }, ed.donor, 2), {}, NOW, "offered");
    await verify("bad_link_part_too_big", "An offer's part is at most max_parts (20).", await step([ticket], "offered", { ...offer, part: 21 }, ed.donor, 2), {}, NOW, "bad_link");
    await verify("offered_part_last", "Part 20, the last a lot splits into.", await step([ticket], "offered", { ...offer, part: 20 }, ed.donor, 2), {}, NOW, "offered");
    await verify("bad_link_hand_on_to_donor", "With no donorKey given, the driver hands the lot on to the key that signed the offer: the donor would earn as a courier.", await step(pickedUp, "handed_on", { to_key: ed.donor.public_x, reason: "flat tyre" }, ed.driver, 30), {}, NOW, "bad_link");
    await verify("checkpoint_source_other", "A reading whose source is neither sensor nor manual reads as manual: only \"sensor\" is ever reported as one.", await step(pickedUp, "checkpoint", { temp_c: 4, source: "satellite" }, ed.driver, 30), {}, NOW, "checkpoint");
    // --- A donor offering one lot twice ---
    const twice = (name, description, a, b, want) => add("custody", name, description, "Custody.doubleOffer", { a: a, b: b }, {}, NOW, want);
    const toFridge = await step([ticket], "offered", { to: FRIDGE, kind: ["cold"], portions: 12 }, ed.donor, 3);
    const ticket2 = { ...(await signSlip({ ...fields, issued_at: iso(at(1)) }, ed.issuer)), key_id: "test-kitchen-1" };
    await twice("double_offer_same_ticket", "One ticket offered to the shelter and to the fridge: the two offers prove it.", received, toFridge, undefined);
    await twice("double_offer_second_ticket", "A second ticket for the same lot and day, offered elsewhere: the lot key ties them.", offered, await step([ticket2], "offered", { to: FRIDGE, portions: 12 }, ed.donor, 3), undefined);
    await twice("double_offer_not_parts", "Part 1 to the shelter and part 2 to the fridge is a split, not a second offer.", await step([ticket], "offered", { ...offer, part: 1 }, ed.donor, 2), await step([ticket], "offered", { to: FRIDGE, part: 2 }, ed.donor, 3), null);
    await twice("double_offer_not_same_offer", "Two copies of one run hold one offer.", offered, received, null);
    await twice("double_offer_not_withdrawn", "The donor withdrew the first offer (the shelter is told), then offered again.", await step(offered, "withdrawn", { reason: "reoffered" }, ed.donor, 3), toFridge, null);
    await twice("double_offer_not_other_key", "An offer signed by another key isn't the donor's second offer.", offered, await step([ticket], "offered", { to: FRIDGE }, ed.driver, 3), null);
    await twice("double_offer_not_bad_offer", "An offer that doesn't verify proves nothing.", offered, [ticket, { ...toFridge[1], data: { ...toFridge[1].data, portions: 99 } }], null);
    const temp = (name, description, tags, readings, want) => add("custody", name, description, "Custody.temperatureOk", { tags: tags, readings: readings }, {}, NOW, want);
    await temp("temperature_cold_ok", "Chilled at 5 °C exactly.", ["cold"], [{ at: iso(at(35)), temp_c: 5, source: "sensor" }], true);
    await temp("temperature_breach_cold", "Chilled at 5.5 °C.", ["cold"], [{ at: iso(at(35)), temp_c: 4, source: "sensor" }, { at: iso(at(50)), temp_c: 5.5, source: "manual" }], "temperature_breach");
    await temp("temperature_breach_hot", "Hot at 56 °C.", ["hot"], [{ at: iso(at(35)), temp_c: 56, source: "manual" }], "temperature_breach");
    await temp("temperature_breach_not_a_number", "A reading that isn't a number fails the rule.", ["hot"], [{ at: iso(at(35)), temp_c: "warm", source: "manual" }], "temperature_breach");
    for (const [name, value] of [["null", null], ["empty", ""], ["list", []], ["false", false], ["numeric_text", "4"]]) {
      await temp(`temperature_breach_${name}`, `A chilled lot's reading of ${JSON.stringify(value)} isn't a number, so it fails the rule (Number() would read it as ${Number(value)} °C).`, ["cold"], [{ at: iso(at(35)), temp_c: value, source: "manual" }], "temperature_breach");
    }
    await temp("temperature_untagged", "A lot tagged neither hot nor cold passes any reading.", ["dry"], [{ at: iso(at(35)), temp_c: 30, source: "manual" }], true);
    await add("custody", "lot_key", "The door's at-most-once name: item_id and the UTC day of due_at.", "Custody.lotKey", { ticket: ticket }, {}, NOW, "veg-soup@2026-12-20");

    // --- The donor's door ---
    const doorOptions = { donorKey: ed.donor.public_x, challenge: CHALLENGE, collected: [], withdrawn: [] };
    const door = (name, description, chain, options, want) => add("door", name, description, "Custody.doorCheck", { chain: chain }, options, at(21), want);
    await door("handed_over", "The accepting phone signed this door's code on a lot this donor offered.", pickedUp, doorOptions, true);
    await door("vouched", "A ticket the donor didn't offer, taken because the person at the door vouches.", await step(driverOnly, "picked_up", { challenge: CHALLENGE }, ed.driver, 20), { ...doorOptions, vouched: true }, true);
    await door("not_offered", "The same ticket without vouching.", await step(driverOnly, "picked_up", { challenge: CHALLENGE }, ed.driver, 20), doorOptions, "not_offered");
    await door("withdrawn_on_chain", "The chain ends in withdrawn.", await step(offered, "withdrawn", { reason: "spoiled" }, ed.donor, 4), doorOptions, "withdrawn");
    await door("withdrawn_by_list", "The donor withdrew this lot on another chain.", pickedUp, { ...doorOptions, withdrawn: ["veg-soup@2026-12-20"] }, "withdrawn");
    await door("wrong_challenge_code", "The phone signed an old code.", pickedUp, { ...doorOptions, challenge: "b2xkLWRvb3ItY29kZS0x" }, "wrong_challenge");
    await door("wrong_challenge_not_picked_up", "A chain that ends at accepted.", accepted, doorOptions, "wrong_challenge");
    await door("already_collected", "This lot was already handed over today.", pickedUp, { ...doorOptions, collected: ["veg-soup@2026-12-20"] }, "already_collected");
    await door("not_our_offer", "Another donor device's offer: the chain check fails first.", pickedUp, { ...doorOptions, donorKey: ed.stranger.public_x }, "not_our_offer");
    await door("wrong_signer_copied_chain", "Someone else appends picked_up to a copied chain.", await step(accepted, "picked_up", { challenge: CHALLENGE }, ed.stranger, 20), doorOptions, "wrong_signer");

    // --- Exchanges ---
    const xstep = async (chain, event, data, key, minutes) => {
      clock(at(minutes));
      return Exchange.append(chain, event, data, key);
    };
    const xpost = async (profile, postFields, untilMs, key, minutes = 0) => {
      clock(at(minutes));
      return Exchange.post(profile, postFields, iso(untilMs), key);
    };
    const DAYS = (n) => at(n * 1440);
    const xv = (name, description, chain, nowMs, want) => add("exchange", name, description, "Exchange.verify", { chain: chain }, {}, nowMs, want);
    const { poster, taker, stranger, neighbour, m1, m2, m3 } = ed;
    // help
    const helpPost = await xpost("help", { task: "groceries", text_hash: textHash("Need a hand carrying groceries up two flights.") }, DAYS(3), poster);
    const helpAccepted = await xstep(helpPost, "accepted", { taker_key: taker.public_x }, poster, 10);
    const helpDone = await xstep(helpAccepted, "done", { minutes: 45 }, taker, 120);
    const helpConfirmed = await xstep(helpDone, "confirmed", {}, poster, 130);
    const helpRated = await xstep(await xstep(helpConfirmed, "rated", { stars: 5 }, poster, 131), "rated", { stars: 4 }, taker, 132);
    await xv("help_post", "An open help post.", helpPost, at(5), "post");
    await xv("help_accepted", "The poster accepts one neighbour's offer.", helpAccepted, at(15), "accepted");
    await xv("help_confirmed", "Done with 45 minutes, confirmed: the minutes count.", helpConfirmed, at(135), "confirmed");
    await xv("help_rated", "Both sides rate once.", helpRated, at(135), "confirmed");
    await xv("help_backed_out", "The taker backs out.", await xstep(helpAccepted, "backed_out", { reason: "cant_make_it" }, taker, 20), at(25), "backed_out");
    await xv("help_withdrawn", "The poster withdraws an accepted request.", await xstep(helpAccepted, "withdrawn", { reason: "found_help" }, poster, 20), at(25), "withdrawn");
    await xv("help_after_until", "Nothing stops a step after the post's until: only open turns false.", await xstep(helpAccepted, "done", { minutes: 30 }, taker, 4 * 1440), DAYS(4) + 60000, "done");
    await xv("bad_field_accepted_no_taker", "An acceptance that names no taker.", await xstep(helpPost, "accepted", {}, poster, 10), at(15), "bad_field");
    await xv("bad_field_rated_no_stars", "A rating with no stars.", await xstep(helpConfirmed, "rated", {}, poster, 131), at(135), "bad_field");
    await xv("help_closed_by_until", "A post past until is no longer open.", helpPost, DAYS(3) + 1, "post");
    // lend, with an item record and its care log
    clock(at(-1440));
    const record = await Exchange.item("tool", textHash("Cordless drill, two batteries."), poster);
    const lendPost = await xpost("lend", { item: "tool", days: 3, text_hash: textHash("Lending my drill for a weekend."), item_id: await Custody.hash(record) }, DAYS(7), poster);
    const lendHanded = await xstep(await xstep(lendPost, "accepted", { taker_key: taker.public_x, spot: "library-steps" }, poster, 10), "handed_over", {}, taker, 60);
    const lendReturned = await xstep(lendHanded, "returned", { condition: "as_lent" }, poster, 3 * 1440);
    await xv("lend_handed_over", "The borrower signs that they got it.", lendHanded, at(65), "handed_over");
    await xv("lend_returned", "The owner signs it came back as lent.", lendReturned, DAYS(3) + 60000, "returned");
    await add("exchange", "care_log", "The drill's care log: one loan, returned as lent.", "Exchange.careLog", { record: record, chains: [lendReturned, lendHanded, helpPost] }, {}, DAYS(3) + 60000, true);
    await add("exchange", "care_log_bad_item", "An item record whose signature doesn't match.", "Exchange.careLog", { record: { ...record, item: "kitchen" }, chains: [lendReturned] }, {}, DAYS(3) + 60000, "bad_item");
    // ride
    const ridePost = await xpost("ride", { purpose: "medical", seats: 1, cost_share: true, text_hash: textHash("Ride to the clinic Tuesday morning.") }, DAYS(2), poster);
    const rideAccepted = await xstep(ridePost, "accepted", { taker_key: taker.public_x, spot: "corner-shop" }, poster, 10);
    const rideConfirmed = await xstep(await xstep(await xstep(rideAccepted, "met", {}, taker, 30), "completed", {}, poster, 70), "confirmed", {}, taker, 75);
    await xv("ride_confirmed", "Met, completed by the poster, confirmed by the taker.", rideConfirmed, at(80), "confirmed");
    await xv("ride_backed_out_after_met", "A ride taker may back out after meeting.", await xstep(await xstep(rideAccepted, "met", {}, taker, 30), "backed_out", { reason: "not_safe" }, taker, 31), at(35), "backed_out");
    // pet care
    const petPost = await xpost("pet_care", { care: "walk", pets: 1, days: 1, text_hash: textHash("Evening walk for a calm old dog.") }, DAYS(1), poster);
    await xv("pet_care_confirmed", "A walk, 30 minutes, confirmed.", await xstep(await xstep(await xstep(petPost, "accepted", { taker_key: taker.public_x }, poster, 10), "done", { minutes: 30 }, taker, 90), "confirmed", {}, poster, 95), at(100), "confirmed");
    // sale
    const salePost = await xpost("sale", { item: "furniture", free: true, text_hash: textHash("Free bookshelf, you carry.") }, DAYS(5), poster);
    const saleTaken = await xstep(salePost, "taken", {}, taker, 10);
    await xv("sale_taken", "The first to claim it holds it.", saleTaken, at(15), "taken");
    await xv("sale_completed_lapsed", "A sale the taker never confirmed lapses after 14 days.", await xstep(await xstep(saleTaken, "met", { spot: "corner-shop" }, poster, 60), "completed", {}, poster, 61), DAYS(15), "completed");
    await xv("sale_confirmed", "Met at a spot, completed, confirmed, rated.", await xstep(await xstep(await xstep(await xstep(saleTaken, "met", { spot: "corner-shop" }, poster, 60), "completed", {}, poster, 61), "confirmed", {}, taker, 62), "rated", { stars: 5 }, taker, 63), at(65), "confirmed");
    // shifts
    const shiftsPost = await xpost("shifts", { task: "meal", slots: 3, text_hash: textHash("Meals for a family with a new baby.") }, DAYS(10), poster);
    const took1 = await xstep(await xstep(shiftsPost, "took", { slot: 1 }, taker, 10), "took", { slot: 2 }, neighbour, 11);
    const slot1Confirmed = await xstep(await xstep(took1, "done", { slot: 1, minutes: 90 }, taker, 1440), "confirmed", { slot: 1 }, poster, 1450);
    await xv("shifts_slot_confirmed", "Slot 1 done and confirmed; slot 2 still held.", slot1Confirmed, at(1455), "post");
    const released = await xstep(slot1Confirmed, "released", { slot: 2, reason: "cant_make_it" }, neighbour, 1460);
    await xv("shifts_released_retaken", "A released slot is taken by someone else.", await xstep(released, "took", { slot: 2 }, stranger, 1470), at(1475), "post");
    const took3 = await xstep(shiftsPost, "took", { slot: 3 }, taker, 10);
    await xv("shifts_retake_after_lapse", "A slot taken and not done within 12 hours may be taken again.", await xstep(took3, "took", { slot: 3 }, neighbour, 10 + 721), at(735), "post");
    await xv("shifts_all_closed", "Every slot confirmed: the post is closed.", await xstep(await xstep(await xstep(await xstep(await xstep(await xstep(slot1Confirmed, "done", { slot: 2, minutes: 60 }, neighbour, 1500), "confirmed", { slot: 2 }, poster, 1501), "took", { slot: 3 }, stranger, 1502), "done", { slot: 3, minutes: 30 }, stranger, 1600), "confirmed", { slot: 3 }, poster, 1601), "rated", { slot: 3, stars: 5 }, poster, 1602), at(1605), "post");
    await xv("shifts_withdrawn_after_confirmed", "The poster can withdraw a shifts post after slots were done and confirmed; their minutes stay.", await xstep(slot1Confirmed, "withdrawn", { reason: "not_needed" }, poster, 1460), at(1465), "withdrawn");
    await add("exchange", "timebank", "Minutes from confirmed done steps only.", "Exchange.timebank", { chains: [helpConfirmed, slot1Confirmed, helpDone] }, {}, at(1455), undefined);
    await add("exchange", "timebank_copies", "One exchange handed in three times, as a copy, a prefix and a longer copy: its 45 minutes count once.", "Exchange.timebank", { chains: [helpConfirmed, helpConfirmed, helpDone, helpRated] }, {}, at(1455), undefined);
    // ring
    const legs = [{ from: m1.public_x, to: m2.public_x, item: "books" }, { from: m2.public_x, to: m3.public_x, item: "kids" }, { from: m3.public_x, to: m1.public_x, item: "tool" }];
    const ringPost = await xpost("ring", { legs: legs, text_hash: textHash("Three-way swap: books, kids' boots, a saw.") }, DAYS(7), poster);
    const joined2 = await xstep(await xstep(ringPost, "joined", {}, m1, 10), "joined", {}, m2, 20);
    const ringSet = await xstep(joined2, "joined", {}, m3, 30);
    await xv("bad_field_ring_no_legs", "A ring post that lists no hand-offs.", await xpost("ring", { text_hash: textHash("A ring with no one in it.") }, DAYS(7), poster), at(5), "bad_field");
    await xv("bad_post_profile_prototype", "A post whose profile is named after an object built-in.", [{ ...helpPost[0], profile: "constructor" }], at(5), "bad_post");
    await xv("ring_waiting", "Two of three members joined.", joined2, at(35), "post");
    await xv("ring_set", "Everyone joined: the ring is set.", ringSet, at(35), "set");
    await xv("ring_done", "Every hand-off signed by its receiver.", await xstep(await xstep(await xstep(ringSet, "handed_over", { leg: 0 }, m2, 60), "handed_over", { leg: 1 }, m3, 70), "handed_over", { leg: 2 }, m1, 80), at(85), "done");
    await xv("ring_withdrawn", "A member pulls out before everyone joined: off for everyone.", await xstep(joined2, "withdrawn", { reason: "cant_make_it" }, m1, 25), at(35), "withdrawn");
    await xv("ring_lapsed", "Not everyone joined within 48 hours.", joined2, at(48 * 60 + 1), "lapsed");

    // Exchange failures
    await xv("bad_chain_empty", "An empty array.", [], at(5), "bad_chain");
    await xv("bad_chain_too_long", "81 records.", Array(81).fill(helpPost[0]), at(5), "bad_chain");
    await xv("bad_post_profile", "A profile no one defines.", [{ ...helpPost[0], profile: "barter" }], at(5), "bad_post");
    await xv("bad_post_prev", "A post that names a prev.", [{ ...helpPost[0], prev: "0".repeat(64) }], at(5), "bad_post");
    await xv("bad_field_post_value", "A task off the list.", await xpost("help", { task: "money", text_hash: textHash("x") }, DAYS(3), poster), at(5), "bad_field");
    await xv("bad_field_post_extra", "A field the profile doesn't list (a price).", await xpost("sale", { item: "furniture", free: false, price: 20 }, DAYS(3), poster), at(5), "bad_field");
    await xv("bad_field_step", "An acceptance whose taker key isn't a key.", await xstep(helpPost, "accepted", { taker_key: "someone" }, poster, 10), at(15), "bad_field");
    await xv("bad_field_no_slots", "A shifts post with no slots field.", await xpost("shifts", { task: "meal" }, DAYS(3), poster), at(5), "bad_field");
    await xv("bad_field_missing_slot", "A step on slot 4 of a 3-slot post.", await xstep(shiftsPost, "took", { slot: 4 }, taker, 10), at(15), "bad_field");
    await xv("bad_field_ring_legs", "A ring whose leg goes from a key to itself.", await xpost("ring", { legs: [{ from: m1.public_x, to: m1.public_x, item: "books" }, legs[1]] }, DAYS(3), poster), at(5), "bad_field");
    await xv("bad_time_open_too_long", "A post open for 31 days.", await xpost("help", { task: "yard" }, DAYS(31), poster), at(5), "bad_time");
    await xv("bad_time_until_not_after", "until equal to at.", await xpost("help", { task: "yard" }, at(0), poster), at(5), "bad_time");
    await xv("bad_time_post_future", "A post more than 5 minutes ahead of the checker.", await xpost("help", { task: "yard" }, DAYS(3), poster, 20), at(14), "bad_time");
    await xv("bad_time_step_backwards", "A step more than 5 minutes earlier than the one before.", await xstep(helpAccepted, "done", { minutes: 15 }, taker, 4), at(15), "bad_time");
    await xv("done_waiting", "Done 13 days ago and not yet confirmed: still waiting on the poster.", helpDone, DAYS(13), "done");
    await xv("done_lapsed", "Done and never confirmed for over 14 days: it lapses and closes, with no minutes.", helpDone, DAYS(15), "done");
    await xv("done_confirmed_late", "A confirmation after the lapse still verifies, and the minutes count.", await xstep(helpDone, "confirmed", {}, poster, 20 * 1440), DAYS(20) + 60000, "confirmed");
    await xv("ride_met_lapsed", "A ride met and never completed lapses after 14 days.", await xstep(rideAccepted, "met", {}, taker, 30), DAYS(15), "met");
    await xv("step_skew_behind", "The taker's clock runs 3 minutes behind the poster's: done reads earlier than accepted, within the skew.", await xstep(helpAccepted, "done", { minutes: 15 }, taker, 7), at(15), "done");
    await xv("bad_time_step_before_post", "A step earlier than the post.", await xstep(helpPost, "accepted", { taker_key: taker.public_x }, poster, -10), at(15), "bad_time");
    await xv("bad_signature_post", "The post's task changed after signing.", [{ ...helpPost[0], fields: { ...helpPost[0].fields, task: "moving" } }], at(5), "bad_signature");
    await xv("bad_signature_step", "The minutes changed after signing.", [...helpAccepted, { ...helpDone[2], data: { minutes: 600 } }], at(125), "bad_signature");
    await xv("bad_step_unknown", "An event the profile doesn't list, properly signed.", [...helpAccepted, await Exchange.signed({ v: 1, prev: await Custody.hash(helpAccepted[1]), event: "paid", at: iso(at(20)), data: {}, key: taker.public_x }, taker)], at(25), "bad_step");
    await xv("broken_chain", "The acceptance removed.", [helpPost[0], helpDone[2]], at(125), "broken_chain");
    await xv("out_of_order_done_first", "done before accepted.", await xstep(helpPost, "done", { minutes: 15 }, taker, 10), at(15), "out_of_order");
    await xv("out_of_order_rated_open", "A rating before the exchange closed.", await xstep(helpAccepted, "rated", { stars: 1 }, poster, 20), at(25), "out_of_order");
    await xv("out_of_order_after_withdrawn", "A step after the post was withdrawn.", await xstep(await xstep(helpAccepted, "withdrawn", { reason: "no_show" }, poster, 20), "done", { minutes: 15 }, taker, 30), at(35), "out_of_order");
    await xv("out_of_order_retake_early", "A held slot taken again before the lapse time.", await xstep(took3, "took", { slot: 3 }, neighbour, 60), at(65), "out_of_order");
    await xv("out_of_order_ring_withdraw_set", "Withdrawing after everyone joined.", await xstep(ringSet, "withdrawn", { reason: "other" }, m1, 40), at(45), "out_of_order");
    await xv("out_of_order_ring_early_handoff", "A hand-off before the ring is set.", await xstep(joined2, "handed_over", { leg: 0 }, m2, 25), at(30), "out_of_order");
    await xv("self_accept", "The poster accepts their own post.", await xstep(helpPost, "accepted", { taker_key: poster.public_x }, poster, 10), at(15), "self_accept");
    await xv("self_accept_taken", "The poster takes their own sale.", await xstep(salePost, "taken", {}, poster, 10), at(15), "self_accept");
    await xv("wrong_signer_done", "done signed by someone other than the taker.", await xstep(helpAccepted, "done", { minutes: 15 }, stranger, 20), at(25), "wrong_signer");
    await xv("wrong_signer_confirm", "The taker confirms their own done.", await xstep(helpDone, "confirmed", {}, taker, 130), at(135), "wrong_signer");
    await xv("wrong_signer_rating_no_taker", "Rating a post withdrawn before anyone accepted: no taker, so no one can rate.", await xstep(await xstep(helpPost, "withdrawn", { reason: "not_needed" }, poster, 10), "rated", { stars: 3 }, poster, 11), at(15), "wrong_signer");
    await xv("wrong_signer_ring_handoff", "A hand-off signed by its giver, not its receiver.", await xstep(ringSet, "handed_over", { leg: 0 }, m1, 60), at(65), "wrong_signer");
    await xv("wrong_signer_ring_outsider", "Someone outside the ring joins.", await xstep(ringPost, "joined", {}, stranger, 10), at(15), "wrong_signer");
    await xv("joined_twice", "A member joins twice.", await xstep(joined2, "joined", {}, m1, 25), at(30), "joined_twice");
    await xv("lapsed", "The last member joins after 48 hours.", await xstep(joined2, "joined", {}, m3, 48 * 60 + 1), at(48 * 60 + 2), "lapsed");
    await xv("rated_twice", "One side rates twice.", await xstep(helpRated, "rated", { stars: 1 }, taker, 133), at(135), "rated_twice");
    const lapse = (name, description, chain, nowMs, want) => add("exchange", name, description, "Exchange.lapsedAt", { chain: chain }, {}, nowMs, want);
    await lapse("lapsed_at_not_yet", "An acceptance 24 hours old to the minute has not lapsed.", helpAccepted, at(10 + 1440), -1);
    await lapse("lapsed_at_help", "An acceptance more than 24 hours old with no next step: the relay may replace it from the post.", helpAccepted, at(10 + 1441), 0);
    await lapse("lapsed_at_ride", "A ride acceptance lapses after an hour.", rideAccepted, at(71), 0);
    await lapse("lapsed_at_moved_on", "Once a step follows, nothing lapses.", helpDone, at(9999), -1);

    // --- Notes and sealing ---
    const note = (name, description, fn, input, want) => add("notes", name, description, fn, input, {}, at(30), want);
    const roomKey = sha256("test room key epoch 0");
    const offerNote = await Exchange.offer(helpPost[0], taker);
    await note("offer_ok", "A neighbour's signed offer on a post.", "Exchange.offerOk", { note: offerNote, post: helpPost[0] }, true);
    await note("offer_by_poster", "The poster can't offer on their own post.", "Exchange.offerOk", { note: await Exchange.offer(helpPost[0], poster), post: helpPost[0] }, false);
    await note("offer_other_post", "An offer made for another post.", "Exchange.offerOk", { note: offerNote, post: ridePost[0] }, false);
    await note("offer_tampered", "The offer's time changed after signing.", "Exchange.offerOk", { note: { ...offerNote, body: { ...offerNote.body, at: iso(at(40)) } }, post: helpPost[0] }, false);
    const helpText = "Need a hand carrying groceries up two flights.";
    const wordsNote = await Exchange.words(helpPost[0], helpText, roomKey, poster, 0);
    await note("words_ok", "The poster's words, sealed with the room key: anyone can check the shape and signature.", "Exchange.wordsOk", { note: wordsNote, post: helpPost[0] }, true);
    await note("words_open", "With the room key, the words open and match the post's text_hash.", "Exchange.openWords", { note: wordsNote, post: helpPost[0], room_key: hex(roomKey) }, helpText);
    await note("words_wrong_room_key", "The wrong room key opens nothing.", "Exchange.openWords", { note: wordsNote, post: helpPost[0], room_key: hex(sha256("another room")) }, null);
    await note("words_not_poster", "Words signed by someone other than the poster.", "Exchange.wordsOk", { note: await Exchange.words(helpPost[0], helpText, roomKey, stranger, 0), post: helpPost[0] }, false);
    await note("words_swapped", "Words that don't match the post's text_hash open to nothing.", "Exchange.openWords", { note: await Exchange.words(helpPost[0], "Need cash, send money.", roomKey, poster, 0), post: helpPost[0], room_key: hex(roomKey) }, null);
    await note("words_bad_epoch", "An epoch past the most a room may have.", "Exchange.wordsOk", { note: await Exchange.words(helpPost[0], helpText, roomKey, poster, 101), post: helpPost[0] }, false);
    const card = {};
    for (const name of ["poster", "taker", "stranger", "steward"]) card[name] = await Exchange.member(p256[name], ed[name]);
    await note("member_ok", "A member card: a P-256 key signed by the device key.", "Exchange.memberOk", { card: card.taker }, true);
    await note("member_swapped", "A card whose P-256 key was swapped for another's.", "Exchange.memberOk", { card: { ...card.taker, member: card.stranger.member } }, false);
    const talkNote = await Exchange.talk(helpAccepted[0], card.taker, "Third floor, ring twice.", p256.poster, poster);
    const inExchange = Exchange.keysIn(helpAccepted[0], await Exchange.verify(helpAccepted, { nowMs: at(15) }));
    await note("talk_ok", "A message between the poster and the taker.", "Exchange.talkOk", { note: talkNote, post: helpAccepted[0], keys: inExchange }, true);
    await note("talk_outsider", "A message to someone not in the exchange.", "Exchange.talkOk", { note: await Exchange.talk(helpAccepted[0], card.stranger, "hello", p256.poster, poster), post: helpAccepted[0], keys: inExchange }, false);
    await note("talk_open_by_taker", "The taker opens it with their own P-256 key and the poster's card.", "Exchange.openTalk", { note: talkNote, post: helpAccepted[0], member_key: "taker", other: card.poster }, "Third floor, ring twice.");
    await note("talk_open_by_stranger", "A stranger's key opens nothing.", "Exchange.openTalk", { note: talkNote, post: helpAccepted[0], member_key: "stranger", other: card.poster }, null);
    const room = "test-room";
    const nextKey = sha256("test room key epoch 1");
    const roomKeyNote = await Exchange.roomKey(room, 1, nextKey, [card.poster, card.taker], p256.steward, ed.steward);
    await note("room_key_ok", "The steward seals epoch 1's key to two member cards.", "Exchange.roomKeyOk", { note: roomKeyNote, room: room }, true);
    await note("room_key_epoch_0", "A room key note can't be for epoch 0.", "Exchange.roomKeyOk", { note: await Exchange.roomKey(room, 0, nextKey, [card.taker], p256.steward, ed.steward), room: room }, false);
    await note("room_key_open", "A member it was sealed to opens it.", "Exchange.openRoomKey", { note: roomKeyNote, room: room, me: taker.public_x, member_key: "taker" }, { hex: hex(nextKey) });
    await note("room_key_left_out", "A member left out gets nothing.", "Exchange.openRoomKey", { note: roomKeyNote, room: room, me: stranger.public_x, member_key: "stranger" }, null);
    const reportNote = await Exchange.report(helpPost[0], "spam", "Posted three times today.", card.steward, taker);
    await note("report_ok", "A report's outside: a one-off key, a time, a sealed part.", "Exchange.reportOk", { note: reportNote }, true);
    await note("report_extra_field", "A report's outside may not say who sent it.", "Exchange.reportOk", { note: { ...reportNote, key: taker.public_x } }, false);
    await note("report_open", "The steward opens and checks it.", "Exchange.openReport", { note: reportNote, member_key: "steward", steward_key: ed.steward.public_x }, undefined);
    await note("report_wrong_steward", "Another key opens nothing.", "Exchange.openReport", { note: reportNote, member_key: "stranger", steward_key: ed.steward.public_x }, null);
    const pair = await Exchange.pairKey(p256.taker, card.poster.member, await Custody.hash(helpAccepted[0]), Exchange.TALK_LABEL);
    const reportTalk = await Exchange.report(helpAccepted[0], "abuse", "This message.", card.steward, taker, { talk: talkNote, pair: pair });
    await note("report_with_message", "A report carrying a message and the one key that opens it.", "Exchange.openReport", { note: reportTalk, member_key: "steward", steward_key: ed.steward.public_x }, undefined);
    const hideNote = await Exchange.hide(await Custody.hash(helpPost[0]), ed.steward);
    await note("hide_ok", "The steward's hide note.", "Exchange.hideOk", { note: hideNote }, true);
    await note("hide_bad_id", "A hide note that names no chain id.", "Exchange.hideOk", { note: await Exchange.hide("not-an-id", ed.steward) }, false);
    const envKey = sha256("test envelope key");
    const envelope = await Exchange.seal(envKey, encoder.encode("hello"), "test-label");
    await note("unseal_ok", "The envelope opens with its key and label.", "Exchange.unseal", { key: hex(envKey), envelope: envelope, label: "test-label" }, { hex: hex(encoder.encode("hello")) });
    await note("unseal_wrong_label", "The label is bound in as additional data.", "Exchange.unseal", { key: hex(envKey), envelope: envelope, label: "other-label" }, null);
    await note("unseal_wrong_alg", "An envelope that says another algorithm.", "Exchange.unseal", { key: hex(envKey), envelope: { ...envelope, alg: "A128GCM" }, label: "test-label" }, null);

    // Every code each verifier returns, at least once.
    const codes = {
      slips: ["verified", "unsigned", "bad_signature", "unknown_issuer", "key_unavailable", "terms_changed", "loan_ended"],
      custody: ["bad_chain", "too_long", "bad_link", "broken_chain", "bad_signature", "bad_order", "bad_time", "not_our_offer", "wrong_signer", "wrong_destination", "wrong_bag", "too_late", "temperature_breach"],
      door: ["withdrawn", "not_offered", "wrong_challenge", "already_collected"],
      exchange: ["bad_chain", "bad_post", "bad_field", "bad_time", "bad_signature", "bad_step", "broken_chain", "out_of_order", "self_accept", "wrong_signer", "joined_twice", "lapsed", "rated_twice", "bad_item"],
    };
    for (const [suite, list] of Object.entries(codes)) {
      const seen = new Set(suites[suite].map((v) => v.expected?.code ?? v.expected?.state));
      const missing = list.filter((code) => !seen.has(code));
      if (missing.length) {
        throw new Error(`${suite} has no vector for ${missing.join(", ")}.`);
      }
    }
    for (const profile of Object.keys(Exchange.PROFILES)) {
      if (!suites.exchange.some((v) => v.fn === "Exchange.verify" && v.expected.ok && v.expected.profile === profile)) {
        throw new Error(`No valid vector for the ${profile} profile.`);
      }
    }

    files["keys.json"] = `${JSON.stringify({ note: "Fixed TEST keys for these vectors. Never use them for anything real.", ...keys.listing }, null, 2)}\n`;
    for (const [suite, vectors] of Object.entries(suites)) {
      files[`${suite}.json`] = `${JSON.stringify({ suite: suite, protocol: "docs/TICKET-PROTOCOL.md", generated_by: "protocol/vectors/gen-vectors.mjs", count: vectors.length, vectors: vectors }, null, 2)}\n`;
    }
    return files;
  } finally {
    Custody.now = realNow;
    globalThis.crypto.getRandomValues = realRandom;
    Exchange.newMemberKey = realMemberKey;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = await build();
  let total = 0;
  for (const [name, text] of Object.entries(files)) {
    await writeFile(new URL(name, import.meta.url), text);
    total += JSON.parse(text).count ?? 0;
    console.log(`wrote protocol/vectors/${name}`);
  }
  console.log(`${total} vectors`);
}
