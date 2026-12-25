// What a visitor sees when the model service fails: a bad key (HTTP 401), a rate limit
// (HTTP 429), a service that can't be reached, and a model too slow for the message's 90
// seconds. No model is called: the runtime's own client talks to a stubbed fetch, so the
// path is the one a browser takes, up to the message the chat shows ("⚠️ " + the error's
// message, runtime/ui.js). For each failure:
// - the message names what happened and what to do, in plain words, short, with no raw
//   provider JSON and never the visitor's key;
// - the page still works without the model: its actions answer, nothing on the page changed,
//   and the next message runs once the model is back.
// The message's wording is the vendored runtime's (provider-http-error.js, provider-error.js,
// runner.js OUT_OF_TIME), which this repo does not edit. It says "AI provider", "AI router"
// and "AI model settings", words this project's copy rules keep off a visitor's screen; the
// todo test below records that gap until the runtime's words change upstream.
// Run: node --test tests/model-failure.test.mjs                (the kitchen)
//      SITE=shelter node --test tests/model-failure.test.mjs   (any of kitchen, bakery, shelter, pantry)
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const SITE = process.env.SITE || "kitchen";
// Each site's read action: what the page shows, without the model.
const READ_ACTION = { kitchen: "get_lots", bakery: "get_lots", shelter: "get_intake", pantry: "get_intake" }[SITE];
assert.ok(READ_ACTION, `SITE must be one of kitchen, bakery, shelter, pantry, not ${SITE}`);
const DIR = new URL(`../sites/${SITE}/`, import.meta.url);
const BASE = "http://localhost:8080";
const ROUTER = "https://openrouter.ai/api/v1";
// A made-up key. The stub provider repeats it, as some providers do, to show it is removed.
const KEY = "sk-or-v1-test-not-a-real-key-0000";
// Words the project's copy rules keep off a visitor's screen (tests/copy.test.mjs).
const BANNED = /\bAI\b|\bLLM\b|\bintake\b|\brouter\b/i;

const { ActionRegistry } = await import(new URL("runtime/actions.js", DIR));
const { AgentNetwork } = await import(new URL("runtime/kernel.js", DIR));
const { DeadlineClock, runAgent } = await import(new URL("runtime/runner.js", DIR));
const { LlmClient } = await import(new URL("runtime/llm.js", DIR));
const { TraceBus } = await import(new URL("runtime/trace.js", DIR));
const { StubDocument } = await import(new URL("tests/stub_document.mjs", DIR));
const { StubOption } = await import(new URL("tests/stub_option.mjs", DIR));
const { ScriptedModel } = await import(new URL("tests/scripted_model.mjs", DIR));

const MANIFEST = JSON.parse(await readFile(new URL("agent-manifest.json", DIR), "utf8"));
const NETWORK_NAME = MANIFEST.networks[0].name;
const CONFIG = JSON.parse(await readFile(new URL(`${NETWORK_NAME}.network.json`, DIR), "utf8"));
globalThis.document = StubDocument.fromHtml(await readFile(new URL("index.html", DIR), "utf8"), `${BASE}/`);
globalThis.Option = StubOption;
const { registerActions } = await import(new URL("site-actions.js", DIR));
await import(new URL("script.js", DIR));
const FETCH = globalThis.fetch;

/**
 * A failed message and what is left of the page after it.
 */
class ModelFailureTest {
  /**
   * The page's actions, registered as the runtime does.
   *
   * :return: The action registry.
   */
  static async registry() {
    const registry = new ActionRegistry();
    await registerActions({ register: registry.register.bind(registry, { base: BASE, network: NETWORK_NAME }) });
    return registry;
  }

  /**
   * The runner context the engine builds for one message.
   *
   * :param registry: The action registry.
   * :param llm: The model client.
   * :param composition: The message's limits and clock, or undefined.
   * :return: The context.
   */
  static context(registry, llm, composition) {
    const network = new AgentNetwork(CONFIG, NETWORK_NAME);
    return {
      network, manifest: MANIFEST, actions: registry, baseOrigin: BASE, displayOrigin: new URL(BASE).host,
      trace: new TraceBus(), isTop: true, frontMan: network.findFrontMan(), history: [], llm,
      confirmWebsiteActions: async () => true, composition,
    };
  }

  /**
   * The message's limits as runTurn sets them, with its deadline after `ms` milliseconds.
   *
   * :param ms: Milliseconds the message has.
   * :return: The composition, its clock running.
   */
  static composition(ms) {
    const composition = { remoteCalls: 0, peerCalls: new Map(), maxRemoteCalls: 4, maxCallsPerPeer: 1,
      agentCalls: 0, maxAgentCalls: 24, deadline: Date.now() + ms };
    composition.clock = new DeadlineClock(composition);
    return composition;
  }

  /**
   * What the page shows without the model: its read action's result and the page's text.
   *
   * :param registry: The action registry.
   * :return: The read action's result and the page body's text.
   */
  static async page(registry) {
    const ref = registry.catalog({ base: BASE, network: NETWORK_NAME }).find((a) => a.name === READ_ACTION).ref;
    const plan = registry.prepare({ kind: "action", action: ref, arguments: {} });
    const receipts = await registry.execute(plan, async () => true, `read-${Math.random()}`);
    return { state: receipts[0].result, text: document.body.textContent };
  }

  /**
   * Send one message through the real model client with the given fetch, and return the
   * message the chat shows.
   *
   * :param fakeFetch: The provider's stand-in.
   * :param ms: Milliseconds the message has.
   * :return: The error message, and the page before and after.
   */
  static async fail(fakeFetch, ms = 90_000) {
    const registry = await ModelFailureTest.registry();
    const before = await ModelFailureTest.page(registry);
    const llm = new LlmClient({ baseUrl: ROUTER, apiKey: KEY, trace: new TraceBus() });
    const composition = ModelFailureTest.composition(ms);
    globalThis.fetch = fakeFetch;
    let message;
    try {
      await assert.rejects(runAgent(ModelFailureTest.context(registry, llm, composition), CONFIG.tools[0].name, "What do you have tonight?", null, []),
        (err) => { message = err.message; return true; });
    } finally {
      globalThis.fetch = FETCH;
      composition.clock.end();
    }
    const after = await ModelFailureTest.page(registry);
    return { message, before, after, registry };
  }

  /**
   * A provider's error reply in the shape OpenRouter sends, repeating the key.
   *
   * :param status: The HTTP status.
   * :param text: The provider's own message.
   * :return: A fetch stand-in.
   */
  static reply(status, text) {
    return async () => new Response(JSON.stringify({ error: { code: status, message: `${text} (key ${KEY})` } }),
      { status, headers: { "Content-Type": "application/json" } });
  }

  /**
   * The checks every failure shares: a plain message and a page that still works.
   *
   * :param run: The result of fail().
   * :param says: What the message must say, as a pattern.
   */
  static async plainAndUsable(run, says) {
    const { message, before, after, registry } = run;
    assert.match(message, says);
    assert.ok(!message.includes(KEY), `the message shows the visitor's key: ${message}`);
    assert.doesNotMatch(message, /[{}]|"error"|\bat \w+ \(|Error:/, `the message is raw provider output: ${message}`);
    assert.ok(message.length <= 400, `the message runs to ${message.length} characters`);
    // The page works without the model, and the failed message changed nothing on it.
    assert.deepEqual(after.state, before.state);
    assert.equal(after.text, before.text);
    // Once the model is back, the next message runs.
    const ctx = ModelFailureTest.context(registry, new ScriptedModel([{ text: "Back again." }]));
    assert.match((await runAgent(ctx, ctx.frontMan, "And now?", null, [])).text, /Back again/);
  }
}

const messages = [];

test(`${SITE}: a bad key (HTTP 401) says to check the key, and the page still works`, async () => {
  const run = await ModelFailureTest.fail(ModelFailureTest.reply(401, "No auth credentials found"));
  messages.push(run.message);
  await ModelFailureTest.plainAndUsable(run, /did not accept the key \(HTTP 401\)\. Check the key/);
});

test(`${SITE}: a rate limit (HTTP 429) says to wait and try again, and the page still works`, async () => {
  const run = await ModelFailureTest.fail(ModelFailureTest.reply(429, "Rate limit exceeded"));
  messages.push(run.message);
  await ModelFailureTest.plainAndUsable(run, /reached its limit \(HTTP 429\)\. Wait a minute and try again/);
});

test(`${SITE}: a service that can't be reached says so, and the page still works`, async () => {
  const run = await ModelFailureTest.fail(async () => { throw new TypeError("Failed to fetch"); });
  messages.push(run.message);
  await ModelFailureTest.plainAndUsable(run, /^Couldn’t connect to .*openrouter\.ai\. Check that the URL is correct/);
});

test(`${SITE}: a model too slow for the message's time says to try again, and the page still works`, async () => {
  // The provider never answers; the message's clock stops the call at its deadline.
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const run = await ModelFailureTest.fail(hang, 50);
  messages.push(run.message);
  await ModelFailureTest.plainAndUsable(run, /did not finish within the 90 seconds each message gets\. Try again/);
});

test(`${SITE}: the failure messages keep to the project's visible words`, { todo: "runtime wording: says 'AI provider', 'AI router', 'AI model settings'; fix upstream, not in sites/*/runtime" }, () => {
  assert.equal(messages.length, 4, "run the failure tests first");
  for (const message of messages) assert.doesNotMatch(message, BANNED, message);
});
