// Exchanges between neighbours: each profile's whole run, and what each must refuse.
// Run from the repo: node --test "protocol/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { Exchange } = await import("../exchange.js");
const { Custody } = await import("../../sites/kitchen/custody.js");
const START = Date.parse("2026-12-20T10:00:00Z");
let clock = START;
Custody.now = () => clock;
const until = () => new Date(clock + 3 * 86400000).toISOString();
const later = (minutes) => {
  clock += minutes * 60000;
};
const people = async () => ({ poster: await Custody.newDeviceKey(), taker: await Custody.newDeviceKey(), stranger: await Custody.newDeviceKey() });
const HASH = "a".repeat(64);

test("lend: offered, accepted, handed over, returned, both rate", async () => {
  clock = START;
  const { poster, taker } = await people();
  let chain = await Exchange.post("lend", { item: "tool", days: 3, text_hash: HASH }, until(), poster);
  const note = await Exchange.offer(chain[0], taker);
  assert.equal(await Exchange.offerOk(note, chain[0]), true);
  assert.equal(await Exchange.offerOk(await Exchange.offer(chain[0], poster), chain[0]), false, "the poster can't offer on their own post");
  chain = await Exchange.append(chain, "accepted", { taker_key: note.key, spot: "library-steps" }, poster);
  later(60);
  chain = await Exchange.append(chain, "handed_over", {}, taker);
  later(3 * 1440);
  chain = await Exchange.append(chain, "returned", { condition: "as_lent" }, poster);
  chain = await Exchange.append(chain, "rated", { stars: 5 }, poster);
  chain = await Exchange.append(chain, "rated", { stars: 4 }, taker);
  const verified = await Exchange.verify(chain);
  assert.equal(verified.ok, true, verified.reason);
  assert.equal(verified.state, "returned");
  assert.equal(verified.closed, true);
  assert.deepEqual(verified.ratings, { [poster.public_x]: 5, [taker.public_x]: 4 });
});

test("ratings come only after the end, once per side, from the two people in it", async () => {
  clock = START;
  const { poster, taker, stranger } = await people();
  let chain = await Exchange.post("help", { task: "groceries" }, until(), poster);
  chain = await Exchange.append(chain, "accepted", { taker_key: taker.public_x }, poster);
  assert.equal((await Exchange.verify(await Exchange.append(chain, "rated", { stars: 1 }, poster))).code, "out_of_order", "no rating before the end");
  chain = await Exchange.append(chain, "done", {}, taker);
  chain = await Exchange.append(chain, "confirmed", {}, poster);
  assert.equal((await Exchange.verify(await Exchange.append(chain, "rated", { stars: 5 }, stranger))).code, "wrong_signer", "a stranger can't rate it");
  const once = await Exchange.append(chain, "rated", { stars: 5 }, taker);
  assert.equal((await Exchange.verify(await Exchange.append(once, "rated", { stars: 1 }, taker))).code, "rated_twice");
  assert.equal((await Exchange.verify(await Exchange.append(chain, "rated", { stars: 9 }, taker))).code, "bad_field");
  const unmatched = await Exchange.post("help", { task: "yard" }, until(), poster);
  const withdrawn = await Exchange.append(unmatched, "withdrawn", { reason: "found_help" }, poster);
  assert.equal((await Exchange.verify(await Exchange.append(withdrawn, "rated", { stars: 1 }, poster))).code, "wrong_signer", "nobody to rate when nobody was accepted");
});

test("each step is signed by its role: the taker can't confirm their own work, nor accept themselves", async () => {
  clock = START;
  const { poster, taker } = await people();
  let chain = await Exchange.post("help", { task: "moving" }, until(), poster);
  assert.equal((await Exchange.verify(await Exchange.append(chain, "accepted", { taker_key: taker.public_x }, taker))).code, "wrong_signer");
  assert.equal((await Exchange.verify(await Exchange.append(chain, "accepted", { taker_key: poster.public_x }, poster))).code, "self_accept");
  chain = await Exchange.append(chain, "accepted", { taker_key: taker.public_x }, poster);
  chain = await Exchange.append(chain, "done", {}, taker);
  assert.equal((await Exchange.verify(await Exchange.append(chain, "confirmed", {}, taker))).code, "wrong_signer");
});

test("a ride shares costs only: a fare, a phone number or a name has no field to go in", async () => {
  clock = START;
  const { poster } = await people();
  assert.equal((await Exchange.verify(await Exchange.post("ride", { purpose: "medical", seats: 1, cost_share: true }, until(), poster))).ok, true);
  for (const fields of [{ purpose: "medical", fare: 20 }, { purpose: "medical", phone: "555-0100" }, { purpose: "Ana's appointment" }, { seats: 40 }]) {
    assert.equal((await Exchange.verify(await Exchange.post("ride", fields, until(), poster))).code, "bad_field", JSON.stringify(fields));
  }
  assert.equal((await Exchange.verify(await Exchange.post("childcare", {}, until(), poster))).code, "bad_post", "no profile for paid care");
});

test("sale: the first to claim holds it; the poster can't claim their own", async () => {
  clock = START;
  const { poster, taker } = await people();
  let chain = await Exchange.post("sale", { item: "furniture", free: true }, until(), poster);
  assert.equal((await Exchange.verify(await Exchange.append(chain, "taken", {}, poster))).code, "self_accept");
  chain = await Exchange.append(chain, "taken", {}, taker);
  chain = await Exchange.append(chain, "met", { spot: "park-gate" }, poster);
  chain = await Exchange.append(chain, "completed", {}, poster);
  chain = await Exchange.append(chain, "confirmed", {}, taker);
  const verified = await Exchange.verify(chain);
  assert.equal(verified.ok && verified.state, "confirmed", verified.reason);
  assert.equal(verified.taker_key, taker.public_x);
});

test("an acceptance with no next step lapses at the profile's time", async () => {
  clock = START;
  const { poster, taker } = await people();
  const post = await Exchange.post("ride", { purpose: "work", seats: 2, cost_share: true }, until(), poster);
  const accepted = await Exchange.append(post, "accepted", { taker_key: taker.public_x }, poster);
  later(59);
  assert.equal(Exchange.lapsedAt(accepted, clock), -1);
  later(2);
  assert.equal(Exchange.lapsedAt(accepted, clock), 0, "the ride reopens from the post");
  assert.equal(Exchange.lapsedAt(await Exchange.append(accepted, "met", {}, taker), clock), -1);
});

test("a changed field, a dropped step or a post open too long doesn't verify", async () => {
  clock = START;
  const { poster, taker } = await people();
  let chain = await Exchange.post("lend", { item: "books", days: 7 }, until(), poster);
  chain = await Exchange.append(chain, "accepted", { taker_key: taker.public_x }, poster);
  chain = await Exchange.append(chain, "handed_over", {}, taker);
  const changed = structuredClone(chain);
  changed[0].fields.days = 30;
  assert.equal((await Exchange.verify(changed)).code, "bad_signature");
  assert.equal((await Exchange.verify([chain[0], chain[2]])).code, "broken_chain");
  assert.equal((await Exchange.verify(await Exchange.post("lend", { item: "books" }, new Date(clock + 31 * 86400000).toISOString(), poster))).code, "bad_time");
  await assert.rejects(Exchange.append(chain, "picked_up", {}, taker), /isn't a step/);
});

test("care log: one item across loans, counted from signed hand-overs and returns", async () => {
  clock = START;
  const { poster: owner, taker: ana, stranger: ben } = await people();
  const drill = await Exchange.item("tool", HASH, owner);
  const itemId = await Custody.hash(drill);
  const loan = async (borrower, condition, fields = {}) => {
    let chain = await Exchange.post("lend", { item: "tool", days: 2, item_id: itemId, ...fields }, until(), owner);
    chain = await Exchange.append(chain, "accepted", { taker_key: borrower.public_x }, owner);
    chain = await Exchange.append(chain, "handed_over", {}, borrower);
    later(2 * 1440);
    return condition ? Exchange.append(chain, "returned", { condition }, owner) : chain;
  };
  const first = await loan(ana, "as_lent");
  later(30 * 1440);
  const second = await loan(ben, "worn");
  const third = await loan(ana, null);
  const notMine = await Exchange.post("lend", { item: "tool", days: 2, item_id: itemId }, until(), ben);
  const forged = structuredClone(second);
  forged[forged.length - 1].data.condition = "as_lent";
  const log = await Exchange.careLog(drill, [first, second, second, third, notMine, forged]);
  assert.equal(log.ok, true, log.reason);
  assert.equal(log.loans, 3, "a repeated, forged or someone else's loan isn't counted");
  assert.equal(log.out, 1);
  assert.deepEqual(log.returned, { as_lent: 1, worn: 1, damaged: 0, not_returned: 0 });
  assert.deepEqual(log.months, { "2026-12": 1, "2027-01": 2 });
  assert.equal(log.since, "2026-12");
  assert.equal(JSON.stringify(log).includes(ana.public_x), false, "the care log names no borrower");
  const changed = { ...drill, item: "books" };
  assert.equal((await Exchange.careLog(changed, [first])).code, "bad_item");
});

test("words: sealed with the room key, opened only with it, and only as the post's own", async () => {
  clock = START;
  const { poster, stranger } = await people();
  const text = "Two cats, evenings. Back door.";
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const chain = await Exchange.post("pet_care", { care: "feed", pets: 2, days: 3, text_hash: hash }, until(), poster);
  const roomKey = crypto.getRandomValues(new Uint8Array(32));
  const note = await Exchange.words(chain[0], text, roomKey, poster);
  assert.equal(await Exchange.wordsOk(note, chain[0]), true);
  assert.ok(!JSON.stringify(note).includes("cats"), "the note carries no plain words");
  assert.equal(await Exchange.openWords(note, chain[0], roomKey), text);
  assert.equal(await Exchange.openWords(note, chain[0], crypto.getRandomValues(new Uint8Array(32))), null, "another room's key opens nothing");
  assert.equal(await Exchange.unseal(roomKey, note.env, "another-label"), null, "the label is bound in");

  const other = await Exchange.post("pet_care", { care: "walk", pets: 1, days: 1, text_hash: hash }, until(), poster);
  assert.equal(await Exchange.wordsOk(note, other[0]), false, "a note is for one post");
  assert.equal(await Exchange.wordsOk(await Exchange.words(chain[0], text, roomKey, stranger), chain[0]), false, "only the poster writes a post's words");
  const swapped = await Exchange.words(chain[0], "Front door, key under the mat.", roomKey, poster);
  assert.equal(await Exchange.wordsOk(swapped, chain[0]), true);
  assert.equal(await Exchange.openWords(swapped, chain[0], roomKey), null, "words that aren't the hashed ones are refused");
  assert.equal(await Exchange.wordsOk({ ...note, extra: 1 }, chain[0]), false);
});

test("talk: the poster and the picked neighbour read each other; nobody else can, or can write in", async () => {
  clock = START;
  const { poster, taker, stranger } = await people();
  const [posterM, takerM, strangerM] = await Promise.all([0, 1, 2].map(() => Exchange.newMemberKey()));
  const cards = {
    poster: await Exchange.member(posterM, poster),
    taker: await Exchange.member(takerM, taker),
    stranger: await Exchange.member(strangerM, stranger),
  };
  for (const card of Object.values(cards)) {
    assert.equal(await Exchange.memberOk(card), true);
  }
  assert.equal(await Exchange.memberOk({ ...cards.taker, member: cards.stranger.member }), false, "a card is signed by its device");
  let chain = await Exchange.post("help", { task: "yard" }, until(), poster);
  chain = await Exchange.append(chain, "accepted", { taker_key: taker.public_x }, poster);
  const keys = Exchange.keysIn(chain[0], await Exchange.verify(chain));

  const note = await Exchange.talk(chain[0], cards.taker, "Side gate is open.", posterM, poster);
  assert.equal(await Exchange.talkOk(note, chain[0], keys), true);
  assert.ok(!JSON.stringify(note).includes("gate"));
  assert.equal(await Exchange.openTalk(note, chain[0], takerM, cards.poster), "Side gate is open.", "the taker reads it");
  assert.equal(await Exchange.openTalk(note, chain[0], posterM, cards.taker), "Side gate is open.", "and the poster reads what they sent");
  assert.equal(await Exchange.openTalk(note, chain[0], strangerM, cards.poster), null, "a stranger can't");
  const reply = await Exchange.talk(chain[0], cards.poster, "On my way.", takerM, taker);
  assert.equal(await Exchange.openTalk(reply, chain[0], posterM, cards.taker), "On my way.");

  assert.equal(await Exchange.talkOk(await Exchange.talk(chain[0], cards.poster, "hi", strangerM, stranger), chain[0], keys), false, "someone not in the exchange can't write");
  assert.equal(await Exchange.talkOk({ ...note, to: stranger.public_x }, chain[0], keys), false);
  const other = await Exchange.post("help", { task: "groceries" }, until(), poster);
  assert.equal(await Exchange.openTalk(note, other[0], takerM, cards.poster), null, "a note is for one exchange");
});

test("a new room key: sealed to the members kept, not to one left out", async () => {
  clock = START;
  const { poster: steward, taker: ben, stranger: dee } = await people();
  const [stewardM, benM, deeM] = await Promise.all([0, 1, 2].map(() => Exchange.newMemberKey()));
  const cards = [await Exchange.member(stewardM, steward), await Exchange.member(benM, ben)];
  const key = crypto.getRandomValues(new Uint8Array(32));
  const note = await Exchange.roomKey("room123", 1, key, cards, stewardM, steward);
  assert.equal(await Exchange.roomKeyOk(note, "room123"), true);
  assert.equal(await Exchange.roomKeyOk(note, "room999"), false, "a note is for one room");
  assert.deepEqual(await Exchange.openRoomKey(note, "room123", ben.public_x, benM), key);
  assert.equal(await Exchange.openRoomKey(note, "room123", dee.public_x, deeM), null, "dee was left out");
  assert.equal(await Exchange.openRoomKey({ ...note, sealed: { [dee.public_x]: note.sealed[ben.public_x] } }, "room123", dee.public_x, deeM), null, "and can't take ben's copy");

  const words = await Exchange.words((await Exchange.post("help", { task: "yard", text_hash: "b".repeat(64) }, until(), ben))[0], "x", key, ben, 1);
  assert.equal(words.epoch, 1);
  assert.equal(await Exchange.unseal(key, words.env, `${Exchange.WORDS_LABEL}:0`), null, "the epoch is bound in");
});

test("reports: sealed to the steward, naming nobody outside; a reported message is checked as its sender signed it", async () => {
  clock = START;
  const { poster, taker, stranger } = await people();
  const steward = await Custody.newDeviceKey();
  const [posterM, takerM, stewardM] = await Promise.all([0, 1, 2].map(() => Exchange.newMemberKey()));
  const cards = { poster: await Exchange.member(posterM, poster), taker: await Exchange.member(takerM, taker), steward: await Exchange.member(stewardM, steward) };
  let chain = await Exchange.post("help", { task: "yard" }, until(), poster);
  chain = await Exchange.append(chain, "accepted", { taker_key: taker.public_x }, poster);
  const id = await Custody.hash(chain[0]);
  const talk = await Exchange.talk(chain[0], cards.taker, "Pay me first.", posterM, poster);
  const pair = await Exchange.pairKey(takerM, cards.poster.member, id, Exchange.TALK_LABEL);

  const report = await Exchange.report(chain[0], "scam", "Wanted money.", cards.steward, taker, { talk: talk, pair: pair });
  assert.equal(Exchange.reportOk(report), true);
  const outside = JSON.stringify(report);
  assert.ok(!outside.includes(taker.public_x) && !outside.includes(id) && !outside.includes("money"), "the outside names nobody and no post");
  const opened = await Exchange.openReport(report, stewardM, steward.public_x);
  assert.deepEqual([opened.post, opened.reason, opened.note, opened.by, opened.message.from, opened.message.text],
    [id, "scam", "Wanted money.", taker.public_x, poster.public_x, "Pay me first."]);
  assert.equal(await Exchange.openReport(report, posterM, poster.public_x), null, "only the steward opens it");

  const plain = await Exchange.report(chain[0], "spam", "", cards.steward, stranger);
  assert.equal((await Exchange.openReport(plain, stewardM, steward.public_x)).message, null, "a post report carries no message");
  assert.equal(await Exchange.openReport(await Exchange.report(chain[0], "rude", "", cards.steward, taker), stewardM, steward.public_x), null, "a reason off the list");

  // Words the sender never sent: a changed envelope breaks the sender's signature; a wrong key opens nothing.
  const forged = await Exchange.seal(pair, new TextEncoder().encode("I will hurt you."), `${Exchange.TALK_LABEL}:${talk.key}>${talk.to}`);
  assert.equal(await Exchange.openReport(await Exchange.report(chain[0], "abuse", "", cards.steward, taker, { talk: { ...talk, env: forged }, pair: pair }), stewardM, steward.public_x), null);
  assert.equal(await Exchange.openReport(await Exchange.report(chain[0], "abuse", "", cards.steward, taker, { talk: talk, pair: new Uint8Array(32) }), stewardM, steward.public_x), null);
  assert.equal(await Exchange.openReport(await Exchange.report(chain[0], "abuse", "", cards.steward, stranger, { talk: talk, pair: pair }), stewardM, steward.public_x), null, "only a side of the conversation reports it");

  const hide = await Exchange.hide(id, steward);
  assert.equal(await Exchange.hideOk(hide), true);
  assert.equal(await Exchange.hideOk({ ...hide, hide: "b".repeat(64) }), false);
});
