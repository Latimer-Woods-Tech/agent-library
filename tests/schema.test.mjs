// Every site's real actions, through that site's own runtime schema check. The runtime refuses
// a schema keyword it doesn't know (such as "pattern") when the assistant starts, and then the
// page has no assistant at all. Site tests that register into a stand-in never see that, so
// this test loads each site's real site-actions.js and checks every schema it registers.
//
// Each site loads in its own node process: the page scripts touch the DOM when they load, and
// one page's stand-in must not leak into the next. Run: node --test tests/schema.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const ROOT = new URL("..", import.meta.url);
// Every site with an assistant. The driver page and the home page have none.
const SITES = ["desk", "mimir", "reference", "kitchen", "bakery", "shelter", "pantry", "neighbors", "city"];

/**
 * In the child: load one site's page and actions, and print what the schema check said.
 */
async function probe(site) {
  const dir = new URL(`sites/${site}/`, ROOT);
  const { StubDocument } = await import(new URL("sites/kitchen/tests/stub_document.mjs", ROOT));
  const { StubOption } = await import(new URL("sites/kitchen/tests/stub_option.mjs", ROOT));
  globalThis.document = StubDocument.fromHtml(await readFile(new URL("index.html", dir), "utf8"), `https://${site}.example/`);
  globalThis.Option = StubOption;
  globalThis.location = { origin: `https://${site}.example`, search: "", href: `https://${site}.example/` };
  // The city's page wires its trouble buttons and asks about reduced motion when it loads.
  document.provide("[data-trouble]", []);
  globalThis.matchMedia = () => ({ matches: true });
  const { checkSchema } = await import(new URL("runtime/actions.js", dir));
  const { registerActions } = await import(new URL("site-actions.js", dir));
  const actions = [];
  await registerActions({ register: (definition) => actions.push(definition) });
  const report = { names: actions.map((a) => a.name), refused: [] };
  for (const action of actions) {
    try {
      checkSchema(action.inputSchema);
      if (action.inputSchema.type !== "object") throw new Error("Action input must be an object.");
      if (action.outputSchema) checkSchema(action.outputSchema);
    } catch (error) {
      report.refused.push(`${action.name}: ${error.message}`);
    }
  }
  // The neighbours' post id lost its "pattern", so the step itself must refuse an id that
  // isn't 64 hex characters before it reaches the board.
  if (site === "neighbors") {
    const step = actions.find((a) => a.name === "take_step");
    report.badId = await step.execute({ id: "Z".repeat(64), event: "offer" });
  }
  process.stdout.write(`\n@@${JSON.stringify(report)}\n`);
  process.exit(0);
}

function run(site) {
  const out = execFileSync(process.execPath, [new URL(import.meta.url).pathname], {
    env: { ...process.env, SCHEMA_SITE: site },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 120000,
  });
  return JSON.parse(out.split("\n@@").pop());
}

if (process.env.SCHEMA_SITE) {
  await probe(process.env.SCHEMA_SITE);
} else {
  for (const site of SITES) {
    test(`${site}: every action schema passes the site's own runtime check`, async () => {
      const report = run(site);
      assert.ok(report.names.length > 0, `${site} registers its actions`);
      assert.deepEqual(report.refused, []);
      if (site === "neighbors") {
        assert.equal(report.badId.ok, false);
        assert.equal(report.badId.code, "bad_field");
      }
    });
  }
}
