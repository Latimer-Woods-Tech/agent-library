// The recorded run (replay.js) against its recording (tests/recorded/2026-12-24-city-desk.json):
// what the agents said is word for word, each caption names something the trace shows, and
// the steps come in the trace's order.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { STEPS } = await import("../replay.js");
const recording = JSON.parse(await readFile(new URL("./recorded/2026-12-24-city-desk.json", import.meta.url), "utf8"));

// Each log line is a kind, a label, and maybe a JSON body: "TOOL · 5918ms{...}".
const log = recording.log.map((line) => {
  const brace = line.indexOf("{");
  let body = null;
  if (brace >= 0) try { body = JSON.parse(line.slice(brace)); } catch { body = null; }
  return { line, body };
});
const replyText = (turn) => turn.reply.split("\n---\n").at(-1).replace(/^bot [^:]*: /, "");

test("the recording holds no key", async () => {
  const raw = await readFile(new URL("./recorded/2026-12-24-city-desk.json", import.meta.url), "utf8");
  assert.doesNotMatch(raw, /sk-[A-Za-z0-9-]{8}|authorization|bearer /i);
  assert.equal(recording.model, "openai/gpt-4o-mini");
});

test("every step is in the recording, in its order", () => {
  let at = 0;
  let turn = -1;
  const find = (match, what) => {
    const i = log.findIndex((entry, n) => n >= at && match(entry));
    assert.ok(i >= 0, `${what} is in the trace after line ${at}`);
    at = i + 1;
  };
  for (const step of STEPS) {
    if (step.kind === "you") {
      turn += 1;
      assert.equal(step.text, recording.turns[turn].q);
      find((e) => e.line.startsWith(`RUN${step.text} ·`), `the question "${step.text}"`);
    } else if (step.kind === "handoff") {
      find((e) => e.line.startsWith("TOOL") && e.body?.args?.request === step.text, `the hand-off "${step.text}"`);
      find((e) => e.line.startsWith(`AGENT${step.agent} @`), `${step.agent} taking it`);
    } else if (step.kind === "act") {
      find((e) => e.line.startsWith(`RESULT${step.tool} `), `the call ${step.tool}`);
    } else if (step.kind === "confirm") {
      const card = recording.turns[turn].agreed.join("\n");
      for (const part of [step.title, step.text, step.answer, ...step.rows.flat()]) assert.ok(card.includes(part), `the card shows "${part}"`);
    } else if (step.kind === "reply") {
      assert.equal(step.text, replyText(recording.turns[turn]));
      assert.equal(step.seconds, recording.turns[turn].seconds);
    } else {
      assert.equal(step.kind, "city");
    }
  }
  assert.equal(turn, recording.turns.length - 1, "every turn is replayed");
});

test("the city's caption says only what the next reply shows", () => {
  const city = STEPS.find((step) => step.kind === "city");
  const after = replyText(recording.turns[1]);
  assert.match(city.text, /Driver 11/);
  assert.match(after, /Driver: Driver 11/);
  assert.match(after, /State: Accepted/);
});
