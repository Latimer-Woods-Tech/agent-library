// Checks the deploy's _headers rules and the build's check that a site's pages fit its own
// Content-Security-Policy (scripts/deploy-headers.mjs).
// Run: node --test protocol/tests/deploy-headers.test.mjs   (tests/run-all.sh runs it with the protocol tests.)
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cspValue, headersFile, policyProblems, runtimeOrigins, WORKER_CSP } from "../../scripts/deploy-headers.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const RELAY = "https://relay.agentlibrary.example";
const KITCHEN = "https://kitchen.agentlibrary.example";
const SHELTER = "https://shelter.agentlibrary.example";

/**
 * Checks for the deploy headers.
 */
class DeployHeadersTest {
  /**
   * Make a small site folder from a map of file names to contents.
   *
   * :param files: The files.
   * :return: A promise of the folder's path.
   */
  static async site(files) {
    const dir = await mkdtemp(path.join(tmpdir(), "headers-"));
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), text);
    }
    return dir;
  }

  /**
   * Split a policy into its directives.
   *
   * :param value: The header value.
   * :return: A map of directive name to its sources.
   */
  static directives(value) {
    return new Map(value.split("; ").map((part) => {
      const [name, ...sources] = part.split(" ");
      return [name, sources];
    }));
  }

  /**
   * The policy allows only this site by default, runs no inline or generated script, can't be
   * framed, and lists exactly the calls it is given.
   */
  static testPolicy() {
    const csp = DeployHeadersTest.directives(cspValue({ connect: [RELAY, KITCHEN], frame: [KITCHEN], ancestors: null }));
    assert.deepEqual(csp.get("default-src"), ["'self'"]);
    assert.deepEqual(csp.get("script-src"), ["'self'"]);
    assert.deepEqual(csp.get("connect-src"), ["'self'", RELAY, KITCHEN]);
    assert.deepEqual(csp.get("frame-src"), ["'self'", KITCHEN]);
    assert.deepEqual(csp.get("frame-ancestors"), ["'none'"]);
    assert.deepEqual(csp.get("object-src"), ["'none'"]);
    assert.deepEqual(csp.get("base-uri"), ["'self'"]);
    const bridge = DeployHeadersTest.directives(cspValue({ connect: [], frame: [], ancestors: [SHELTER] }));
    assert.deepEqual(bridge.get("frame-ancestors"), ["'self'", SHELTER]);
  }

  /**
   * _headers gives the whole site its policy, lets only the callers frame the bridge, keeps the
   * sandbox worker's own policy, and serves a kitchen's ticket shards with CORS.
   */
  static testHeadersFile() {
    const text = headersFile({ network: "kitchen_rescue", slips: true, connect: [RELAY], frame: [], callers: [SHELTER] });
    const rules = new Map(text.split(/\n(?=\S)/).map((rule) => [rule.split("\n")[0], rule.split("\n").slice(1).map((line) => line.trim()).filter(Boolean)]));
    assert.deepEqual(rules.get("/slips/*"), ["Access-Control-Allow-Origin: *"]);
    assert.deepEqual(rules.get("/kitchen_rescue.network.json"), ["Access-Control-Allow-Origin: *"]);
    assert.match(rules.get("/*")[0], /^Content-Security-Policy: default-src 'self';.* frame-ancestors 'none'$/);
    // Pages merges every matching rule, so the narrower ones detach "/*" first.
    assert.equal(rules.get("/bridge/*")[0], "! Content-Security-Policy");
    assert.match(rules.get("/bridge/*")[1], new RegExp(`frame-ancestors 'self' ${SHELTER}$`));
    assert.deepEqual(rules.get("/runtime/sandbox-worker.js"), ["! Content-Security-Policy", `Content-Security-Policy: ${WORKER_CSP}`]);
    // A site that publishes no tickets gives its shards no CORS.
    assert.ok(!headersFile({ network: "shelter_intake", slips: false, connect: [], frame: [], callers: [] }).includes("/slips/*"));
    // Every policy line has no 'unsafe-inline' for scripts and no 'unsafe-eval' at all.
    assert.ok(!/script-src[^;]*unsafe|unsafe-eval/.test(text));
  }

  /**
   * A donor's relay link lists the donor itself; 'self' already allows its own origin.
   */
  static async testOwnOriginNeedsNoEntry() {
    const dir = await DeployHeadersTest.site({ "relay-link.js": `const RULES = { donors: ["${KITCHEN}"] };` });
    try {
      assert.deepEqual(await policyProblems(dir, { connect: [], frame: [], self: KITCHEN }), []);
    } finally {
      await rm(dir, { recursive: true });
    }
  }

  /**
   * A page fits when it loads only its own scripts and styles and calls what its policy lists.
   */
  static async testCleanSiteFits() {
    const dir = await DeployHeadersTest.site({
      "index.html": '<!doctype html><link rel="stylesheet" href="styles.css"><a href="https://elsewhere.example/">link</a><script type="module" src="script.js"></script>',
      "relay-link.js": `const RULES = { base: "${RELAY}" };`,
      "agent-manifest.json": JSON.stringify({ allowed_peers: [`${KITCHEN}/kitchen_rescue`] }),
    });
    try {
      assert.deepEqual(await policyProblems(dir, { connect: [RELAY, KITCHEN], frame: [KITCHEN] }), []);
    } finally {
      await rm(dir, { recursive: true });
    }
  }

  /**
   * Each thing the policy would block fails the check: inline script, a handler, a javascript:
   * link, a script or stylesheet from elsewhere, and a partner, relay or model address missing
   * from connect-src.
   */
  static async testBlockedThingsFail() {
    const cases = [
      [{ "index.html": "<script>alert(1)</script>" }, /inline <script>/],
      [{ "index.html": '<button onclick="go()">Go</button>' }, /onclick= handler/],
      [{ "index.html": '<a href="javascript:void 0">x</a>' }, /javascript: URL/],
      [{ "index.html": '<script src="https://cdn.example/x.js"></script>' }, /script from https:\/\/cdn\.example/],
      [{ "index.html": '<link rel="stylesheet" href="https://fonts.example/a.css">' }, /<link> from https:\/\/fonts\.example/],
      [{ "index.html": '<iframe src="https://other.example/"></iframe>' }, /<iframe> from https:\/\/other\.example/],
      [{ "agent-manifest.json": JSON.stringify({ allowed_peers: [`${KITCHEN}/kitchen_rescue`] }) }, /allowed_peers calls https:\/\/kitchen/],
      [{ "links.json": JSON.stringify({ networks: { a: { b: `${KITCHEN}/kitchen_rescue` } } }) }, /links\.json a calls https:\/\/kitchen/],
      [{ "relay-link.js": `const RULES = { base: "${RELAY}" };` }, /relay-link\.js calls https:\/\/relay/],
      [{ "intake-config.js": `kitchens: [{ site: "${KITCHEN}/" }]` }, /intake-config\.js calls https:\/\/kitchen/],
      [{ "relay-link.js": `const RULES = { donors: ["${KITCHEN}"] };` }, /relay-link\.js donors calls https:\/\/kitchen/],
      [{ "runtime/ui.js": 'const R = { router: "https://api.model.example/v1" };' }, /chat runtime calls https:\/\/api\.model\.example/],
      // Unquoted attributes and single-quoted or template strings are read the same way.
      [{ "index.html": "<script src=https://cdn.example/x.js></script>" }, /script from https:\/\/cdn\.example/],
      // An empty src runs the page itself as a script; a > inside a quoted value doesn't end the tag.
      [{ "index.html": '<script src=""></script>' }, /empty src/],
      [{ "index.html": '<img alt="a > b" src="https://img.example/a.png">' }, /<img> from https:\/\/img\.example/],
      [{ "index.html": '<script data-x="1>2" src="https://cdn.example/x.js"></script>' }, /script from https:\/\/cdn\.example/],
      [{ "index.html": "<img alt=x src=https://img.example/a.png>" }, /<img> from https:\/\/img\.example/],
      // Text inside another attribute's quoted value is not an attribute.
      [{ "index.html": '<script title=" src=x.js" src="https://evil.example/a.js"></script>' }, /script from https:\/\/evil\.example/],
      [{ "index.html": '<link title=" rel=icon" rel="stylesheet" href="https://fonts.example/a.css">' }, /<link> from https:\/\/fonts\.example/],
      [{ "index.html": "<iframe src='https://other.example/'></iframe>" }, /<iframe> from https:\/\/other\.example/],
      [{ "relay-link.js": `const RULES = { base: '${RELAY}' };` }, /relay-link\.js calls https:\/\/relay/],
      [{ "relay-link.js": "const RULES = { base: `" + RELAY + "` };" }, /relay-link\.js calls https:\/\/relay/],
      [{ "relay-link.js": `const RULES = { donors: ['${KITCHEN}'] };` }, /relay-link\.js donors calls https:\/\/kitchen/],
      [{ "runtime/otari-connect.js": 'static TOKEN_URL = "https://auth.model.example/token";' }, /chat runtime calls https:\/\/auth\.model\.example/],
    ];
    for (const [files, problem] of cases) {
      const dir = await DeployHeadersTest.site(files);
      try {
        const problems = await policyProblems(dir, { connect: [], frame: [] });
        assert.ok(problems.some((line) => problem.test(line)), `${JSON.stringify(files)} gave ${JSON.stringify(problems)}`);
      } finally {
        await rm(dir, { recursive: true });
      }
    }
    // A partner in connect-src but not frame-src still fails: the runtime frames its bridge.
    const dir = await DeployHeadersTest.site({ "agent-manifest.json": JSON.stringify({ allowed_peers: [`${KITCHEN}/kitchen_rescue`] }) });
    try {
      assert.deepEqual(await policyProblems(dir, { connect: [KITCHEN], frame: [] }), [`agent-manifest.json allowed_peers frames ${KITCHEN}, not in frame-src`]);
    } finally {
      await rm(dir, { recursive: true });
    }
  }

  /**
   * The vendored runtime names the model companies it calls, and every site's own pages fit a
   * policy of its own origin, its partners, the relay and those model addresses.
   */
  static async testRealSitesFit() {
    const models = await runtimeOrigins(path.join(ROOT, "sites", "shelter", "runtime"));
    for (const origin of ["https://api.otari.ai", "https://eu.api.otari.ai", "https://openrouter.ai", "https://api.openai.com", "https://api.anthropic.com"]) {
      assert.ok(models.includes(origin), `The runtime's ${origin} was not found.`);
    }
    const all = ["home", "desk", "mimir", "reference", "kitchen", "bakery", "shelter", "pantry", "driver", "neighbors", "city"].map((id) => `https://${id}.agentlibrary.example`);
    for (const entry of await readdir(path.join(ROOT, "sites"), { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const problems = await policyProblems(path.join(ROOT, "sites", entry.name), { connect: [...all, RELAY, ...models, "https://api.otari.ai"], frame: all });
      assert.deepEqual(problems.filter((line) => !line.startsWith("tests")), [], entry.name);
    }
  }
}

test("the policy allows only the site, its calls and no inline script, and refuses framing", DeployHeadersTest.testPolicy);
test("_headers detaches the site policy for the bridge and the sandbox worker and serves shards with CORS", DeployHeadersTest.testHeadersFile);
test("a site that loads only its own files and lists its calls fits its policy", DeployHeadersTest.testCleanSiteFits);
test("a site's own origin in its donor list needs no connect-src entry", DeployHeadersTest.testOwnOriginNeedsNoEntry);
test("inline script, handlers, outside scripts and unlisted calls fail the check", DeployHeadersTest.testBlockedThingsFail);
test("every real site's pages fit a policy of its partners, the relay and the runtime's model addresses", DeployHeadersTest.testRealSitesFit);
