// The assistant's side of the neighbourhood board: its typed actions (site-actions.js) are the
// manifest's tools, each schema is the board's own, and the confirmation dialog (site.js) runs
// the board's checks, so a step the board would refuse never gets a dialog. On this browser
// alone (no room), which needs no relay.
// Run from the repo: node --test "sites/neighbors/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { Custody } = await import("../custody.js");
const { Board } = await import("../board.js");
const { RelayLink } = await import("../relay-link.js");
const { registerActions } = await import("../site-actions.js");
const { AssistantMount } = await import("../site.js");
const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));

function fresh() {
  globalThis.location = { origin: "https://neighbors.example", search: "", href: "https://neighbors.example/" };
  globalThis.localStorage = undefined;
  Custody.now = () => Date.parse("2026-12-20T10:00:00Z");
  Object.assign(RelayLink, { stored: null, held: {}, refused: [], outboxStored: {}, keyStore: null, status: "alone" });
  Object.assign(Board, { keyStore: Custody.memoryKeyStore(), memberStore: Custody.memoryKeyStore(), held: {}, refused: [], seen: new Map(), joined: new Set(), unopened: new Set() });
  const actions = {};
  registerActions({ register: (definition) => { actions[definition.name] = definition; } });
  return actions;
}

test("the registered actions are exactly the manifest's tools, and each post schema is the board's", () => {
  const actions = fresh();
  assert.deepEqual(Object.keys(actions).sort(), [...manifest.actions.agentTools].sort());
  for (const profile of Board.kinds()) {
    const schema = actions[`post_${profile}`].inputSchema;
    assert.deepEqual(schema.required, Board.postSchema(profile).required);
    assert.equal(schema.additionalProperties, false);
    for (const field of ["name", "address", "price", "fare", "phone"]) {
      assert.ok(!(field in schema.properties), `post_${profile} has no ${field} field`);
    }
  }
  assert.equal(actions.get_board.effect, "read");
  assert.equal(actions.take_step.effect, "irreversible");
  assert.ok(Object.values(AssistantMount.DIALOGS).length === Board.kinds().length + 1, "a dialog for each post and for a step");
});

test("a post through the assistant is the same post the page makes, words kept on the phone", async () => {
  const actions = fresh();
  const posted = await actions.post_pet_care.execute({ care: "feed", pets: 2, days: 3, text: "Two cats, evenings.", open_days: 5 });
  assert.equal(posted.ok, true, posted.reason);
  assert.equal(posted.summary, "Pet care: feed, 2 pets, 3 days");
  const board = await actions.get_board.execute({});
  assert.equal(board.posts.length, 1);
  assert.equal(board.posts[0].text, "Two cats, evenings.");
  assert.equal(Date.parse(board.posts[0].until) - Date.parse(board.posts[0].posted_at), 5 * 86400000);
  const refused = await actions.post_help.execute({ task: "babysitting" });
  assert.equal(refused.code, "bad_field");
});

test("the dialog shows the board's own words, and refuses before a dialog what the board would refuse", async () => {
  const actions = fresh();
  const post = await AssistantMount.reviewDetails("post_lend", { item: "tool", days: 3, text: "Ladder" });
  assert.equal(post.Post, "Lend something: tool, 3 days");
  assert.equal(post["Open for"], "7 days");
  assert.match((await AssistantMount.reviewDetails("post_help", {})).refusal, /needs "task"/);

  const id = (await actions.post_sale.execute({ item: "furniture", free: true })).id;
  assert.match((await AssistantMount.reviewDetails("take_step", { id: id, event: "taken" })).refusal, /isn't a step you can take/, "the seller can't claim their own post");
  assert.match((await AssistantMount.reviewDetails("take_step", { id: id, event: "offer" })).refusal, /can't offer/);
  assert.match((await AssistantMount.reviewDetails("take_step", { id: "0".repeat(64), event: "withdrawn" })).refusal, /no such post/);
  const step = await AssistantMount.reviewDetails("take_step", { id: id, event: "withdrawn", reason: "sold_elsewhere" });
  assert.equal(step.Step, "Withdraw the post");
  assert.equal(step.Why, "sold elsewhere");

  const content = await AssistantMount.dialogContent({ action: "take_step", origin: "https://neighbors.example", effect: "irreversible", arguments: { id: id, event: "withdrawn" } });
  assert.match(content.refusal, /needs "reason"/);
  const done = await actions.take_step.execute({ id: id, event: "withdrawn", reason: "sold_elsewhere" });
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.exchange.closed, true);
  assert.deepEqual(await actions.get_hours.execute({}), { given: 0, received: 0 });
});
