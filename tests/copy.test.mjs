// The words every page's own markup shows a visitor, checked without a browser (the e2e suites
// check the same on the built pages, with the scripts' words too):
// - no page calls food "safe": a lot has an end time, the demo's own rule, not food advice;
// - the banned words stay out ("AI", "LLM", "intake", "router" other than OpenRouter, the
//   relay's host);
// - "Driver", never "Courier";
// - every page with an assistant names its message box and keeps the key settings behind
//   one closed summary (chat-dress.js does both after the runtime draws the panel).
// Run: node --test tests/copy.test.mjs
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const ROOT = new URL("..", import.meta.url);
const ASSISTANTS = ["desk", "mimir", "reference", "kitchen", "bakery", "shelter", "pantry", "neighbors", "city"];

/**
 * The text a page's markup shows: tags, scripts and styles dropped, plus its title and
 * description. Quotes kept word for word from the recorded run (data-verbatim) are left out.
 *
 * :param html: The page.
 * :return: The words.
 */
function words(html) {
  const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? "";
  return `${description} ${html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]*\bdata-verbatim\b[^>]*>[\s\S]*?<\/[a-z]+>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/g, " ")}`;
}

const sites = (await readdir(new URL("sites/", ROOT), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);

for (const site of sites) {
  test(`${site}: the page's own words`, async () => {
    const html = await readFile(new URL(`sites/${site}/index.html`, ROOT), "utf8").catch(() => null);
    if (html === null) return;
    const text = words(html);
    assert.deepEqual(text.match(/[^.]{0,30}\bsafe\b[^.]{0,30}/gi) ?? [], [], "a lot ends; the page never calls food safe");
    assert.deepEqual(text.match(/(?<!\.)\bAI\b|\bLLM\b|(?<!Open)router|\bintake\b|relay\.altruist/gi) ?? [], [], "banned words");
    assert.deepEqual(text.match(/\bcouriers?\b/gi) ?? [], [], "the page says Driver");
    if (ASSISTANTS.includes(site)) {
      assert.match(html, /<details class="key-settings"><summary>[^<]+<\/summary><div data-ns-slot="settings"><\/div><\/details>/, "the key settings sit behind one summary");
      assert.match(html, /<script type="module" src="chat-dress\.js"><\/script>/, "the page loads chat-dress.js");
    }
  });
}

test("chat-dress names the message box and closes the key settings once", async () => {
  const input = { attrs: {}, hasAttribute(n) { return n in this.attrs; }, setAttribute(n, v) { this.attrs[n] = v; } };
  const settings = { open: true, dataset: {} };
  let drawn = false;
  globalThis.document = {
    getElementById: (id) => (drawn && id === "ns-input" ? input : null),
    querySelector: (selector) => (drawn && selector === "details.key-settings" ? settings : null),
  };
  const { dress } = await import(new URL("sites/kitchen/chat-dress.js", ROOT));
  assert.equal(dress(), false, "nothing to dress before the runtime draws the panel");
  drawn = true;
  assert.equal(dress(), true);
  assert.ok(input.attrs["aria-label"]?.length > 0, "the message box has a name");
  assert.equal(settings.open, false, "the settings start closed");
  settings.open = true;
  dress();
  assert.equal(settings.open, true, "a visitor who opens the settings keeps them open");
});
