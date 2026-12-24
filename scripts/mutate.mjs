// Do the tests catch a broken rule? Each mutation in tests/mutations.json breaks one rule in a
// copy of the repo, and at least one of the tests named for it must then fail. A mutation the
// tests let through is a gap: write the test that catches it. A mutation whose text isn't found
// (the code moved on) fails too, so the list can't quietly go stale.
//
// Run from the repo: node scripts/mutate.mjs [name filter]
import { execSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const plan = JSON.parse(readFileSync(join(root, "tests/mutations.json"), "utf8"));
const only = process.argv[2];
const copy = mkdtempSync(join(tmpdir(), "mutate-"));
cpSync(root, copy, { recursive: true, filter: (path) => !/\/(\.git|node_modules)(\/|$)/.test(path.slice(root.length - 1)) });

const passes = (command) => {
  try {
    execSync(command, { cwd: copy, stdio: "ignore", env: { ...process.env, TZ: "UTC" }, timeout: 600000 });
    return true;
  } catch {
    return false;
  }
};

let survived = 0;
try {
  for (const m of plan.mutations) {
    if (only && !m.name.includes(only)) continue;
    const path = join(copy, m.file);
    const text = readFileSync(path, "utf8");
    const found = text.split(m.find).length - 1;
    if (found !== 1) {
      console.log(`STALE    ${m.name}: found ${found} times in ${m.file}`);
      survived += 1;
      continue;
    }
    writeFileSync(path, text.replace(m.find, m.replace));
    const caught = m.tests.filter((name) => !passes(plan.tests[name]));
    writeFileSync(path, text);
    if (!caught.length) survived += 1;
    console.log(`${caught.length ? "caught  " : "SURVIVED"} ${m.name}${caught.length ? ` (${caught.join(", ")})` : ""}`);
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
console.log(survived ? `${survived} mutations not caught` : "every mutation caught");
process.exit(survived ? 1 : 0);
