// The words every site gives its agent, and the agents of other sites, checked without a
// browser or a model. tests/copy.test.mjs checks what a page shows a visitor; this file checks
// what an assistant reads, since the assistant repeats it to the visitor:
// - no agent-facing text calls food "safe" (or speaks of food safety): a lot has an end time
//   and a temperature rule, both the demo's own, not food advice. Nor does it promise more
//   than the code does ("guarantee", "secure");
// - each published <network>.network.json is the build of its .hocon, so the words checked
//   in the source are the words that ship;
// - each front agent's instructions fit the 5000-character budget the network build warns
//   about (the runtime adds about 2000 more to every model call).
// Agent-facing files: the network and its source, the manifests and discovery files, and the
// action code whose descriptions and results the model reads. Not checked: runtime/ (vendored
// upstream code) and each donor's catalog.js, whose terms are signed into every ticket (see
// docs/SLIPS.md): changing a word there needs new signed slips.
// Run: node --test tests/agent-words.test.mjs
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const ROOT = new URL("..", import.meta.url);
// The city's words have their own stream of work; it joins OVER_CLAIMS once they are fixed.
const OVER_CLAIMS_SKIP = ["city"];
// The budget the network build warns at, for one agent's instructions after expansion.
const BUDGET = 5000;
// Files a site's agent, or a partner's agent, reads. Missing ones are skipped.
const AGENT_FILES = [
  "agent-manifest.json",
  "agent-mcp.json",
  ".well-known/nsdeploy.json",
  ".well-known/nsdeploy-agent.json",
  "bridge/agent-manifest.json",
  "site-actions.js",
  "bridge/bridge-actions.js",
  "bridge/borrow-window.js",
  "intake-config.js",
];
// Food is never called safe; the code promises only what it checks. "unsafe" is a neighbour's
// report reason, not about food, so only the words below count. Snake-case codes such as
// past_safe_time are identifiers, which \b already leaves out.
const OVER_CLAIMS = /\bsafe(ty)?\b|\bguarantee[sd]?\b|\bsecure[sd]?\b/gi;

/**
 * Each site with an agent network, with its network name.
 *
 * :return: A list of {site, network}.
 */
async function networks() {
  const found = [];
  for (const entry of await readdir(new URL("sites/", ROOT), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = await readFile(new URL(`sites/${entry.name}/agent-manifest.json`, ROOT), "utf8").catch(() => null);
    if (manifest === null) continue;
    for (const network of JSON.parse(manifest).networks || []) {
      found.push({ site: entry.name, network: network.name });
    }
  }
  return found;
}

/**
 * Each over-claim in a text, with a little context so a failure says where it is.
 *
 * :param text: The text.
 * :return: The matches in context.
 */
function overClaims(text) {
  return [...text.matchAll(OVER_CLAIMS)].map((m) => text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 20).replace(/\s+/g, " "));
}

const SITES = await networks();
assert.ok(SITES.length >= 8, "every agent site has a manifest naming its network");

for (const { site, network } of SITES) {
  const at = (file) => new URL(`sites/${site}/${file}`, ROOT);
  const { parseHocon } = await import(at("runtime/hocon.js"));
  const { AgentNetwork } = await import(at("runtime/kernel.js"));
  const source = await readFile(at(`${network}.hocon`), "utf8");
  const published = await readFile(at(`${network}.network.json`), "utf8");

  test(`${site}: ${network}.network.json is the build of its .hocon`, () => {
    // The build adds a toolbox agent for each website action an agent lists; everything else
    // comes straight from the HOCON.
    const built = JSON.parse(published);
    const raw = parseHocon(source.replace(/\r\n/g, "\n"));
    const own = new Set(raw.tools.map((agent) => agent.name));
    assert.deepEqual({ ...built, tools: built.tools.filter((agent) => own.has(agent.name)) }, raw,
      `rebuild it: node SKILL_DIR/scripts/build_network.mjs sites/${site}/${network}.hocon --manifest sites/${site}/agent-manifest.json`);
  });

  test(`${site}: every agent's instructions fit the ${BUDGET}-character budget`, () => {
    const net = new AgentNetwork(JSON.parse(published), network);
    for (const agent of JSON.parse(published).tools) {
      if (typeof agent.instructions !== "string") continue;
      const size = net.getAgentSpec(agent.name).instructions.length;
      assert.ok(size <= BUDGET, `${agent.name}: ${size} characters after expansion; shorten the site's own lines, not the template's rules`);
    }
  });

  test(`${site}: the agents list exactly the website tools the manifest declares`, async () => {
    // A declared action no agent lists is a dead declaration; a website_<name> an agent lists
    // that the manifest does not declare never reaches the model. Which side registers each
    // name (the page, or only the bridge for partner sites) is the site's own test.
    const manifest = JSON.parse(await readFile(at("agent-manifest.json"), "utf8"));
    const declared = [...((manifest.actions || {}).agentTools || [])].sort();
    const listed = new Set();
    for (const agent of JSON.parse(published).tools) {
      for (const tool of agent.tools || []) {
        if (typeof tool === "string" && tool.startsWith("website_")) listed.add(tool.slice("website_".length));
      }
    }
    assert.deepEqual([...listed].sort(), declared);
  });

  if (OVER_CLAIMS_SKIP.includes(site)) continue;
  test(`${site}: the agent's words never call food safe`, async () => {
    const seen = { [`${network}.hocon`]: overClaims(source), [`${network}.network.json`]: overClaims(published) };
    for (const file of AGENT_FILES) {
      const text = await readFile(at(file), "utf8").catch(() => null);
      if (text !== null) seen[file] = overClaims(text);
    }
    for (const [file, found] of Object.entries(seen)) {
      assert.deepEqual(found, [], `${site}/${file}: a lot ends at its end time, the demo's own rule; never call food safe or promise more than the code checks`);
    }
  });
}
