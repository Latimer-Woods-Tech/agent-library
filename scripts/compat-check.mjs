// What an older custody.js (the one deployed, or a past commit's) says about today's chains.
// Replays the custody vectors against it and lists every vector it answers differently, so a
// deploy that changes the rules knows which chains the old pages and relay will refuse, and
// which they would take that the new code refuses. An old verifier must fail closed: taking a
// chain the new code refuses is the dangerous kind, and the exit code is 1 if there is any.
//
// Run from the repo: node scripts/compat-check.mjs <directory holding the old custody.js>
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dir = resolve(process.argv[2] ?? "");
const { Custody: Old } = await import(pathToFileURL(join(dir, "custody.js")).href);
const { replay, testKeys } = await import("../protocol/vectors/gen-vectors.mjs");
const { vectors } = JSON.parse(readFileSync(new URL("../protocol/vectors/custody.json", import.meta.url), "utf8"));
const keys = await testKeys();

const brief = (r) => (r?.ok ? `ok ${r.state}` : `${r?.code}`);
const refuses = [];
const takes = [];
for (const v of vectors.filter((x) => x.fn === "Custody.verify")) {
  const now = await replay(v, keys);
  const nowMs = Date.parse(v.now);
  Old.now = () => nowMs;
  const old = JSON.parse(JSON.stringify(await Old.verify(v.input.chain, v.options)));
  if (old.ok === now.ok && (old.ok ? old.state === now.state : old.code === now.code)) continue;
  (now.ok && !old.ok ? refuses : takes).push(`${v.name}: old ${brief(old)}, now ${brief(now)}`);
}
console.log(`Chains today's code takes and the old one refuses (${refuses.length}):`);
for (const line of refuses) console.log(`  ${line}`);
console.log(`Chains the old code answers otherwise, taking or refusing for another reason (${takes.length}):`);
for (const line of takes) console.log(`  ${line}`);
const unsafe = takes.filter((line) => / old ok /.test(line));
console.log(unsafe.length ? `${unsafe.length} chains the old code takes that today's refuses` : "The old code takes nothing today's refuses.");
process.exit(unsafe.length ? 1 : 0);
