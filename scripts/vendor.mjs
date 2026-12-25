// The shared code each site carries. Every site is a static folder that ships on its own, so a
// shared file is copied into each one; this list names the one original of each copy. Edit only
// the original, then run this script to copy it out:
//   node scripts/vendor.mjs          copy every original over its copies
//   node scripts/vendor.mjs --check  exit 1 if any copy differs (tests/run-all.sh runs this)
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

// [original, copies, rewrite of the original's import paths for the copies]
const SHARED = [
  // The lending shelves: only catalog.js, index.html, styles.css and the network differ.
  ...["library.js", "script.js", "site-actions.js", "site.js", "bridge/bridge-actions.js", "bridge/borrow-window.js", "tests/agentified.test.mjs"]
    .map((f) => [`sites/mimir/${f}`, [`sites/reference/${f}`]]),
  ["sites/kitchen/library.js", ["sites/mimir/library.js"]],
  // The bakery is a second donor: only its catalog, page, styles and network differ from the kitchen.
  ...["library.js", "stock.js", "requests.js", "script.js", "site-actions.js", "site.js", "bridge/bridge-actions.js", "bridge/borrow-window.js", "tests/agentified.test.mjs", "tests/invariants.test.mjs", "tests/stock.test.mjs", "tests/matching.test.mjs"]
    .map((f) => [`sites/kitchen/${f}`, [`sites/bakery/${f}`]]),
  // The fridge is a second receiver: only its intake-config.js, page, styles and network differ.
  ...["intake.js", "ticket-ref.js", "script.js", "site-actions.js", "site.js", "tests/agentified.test.mjs", "tests/arrival.test.mjs"]
    .map((f) => [`sites/shelter/${f}`, [`sites/pantry/${f}`]]),
  // The chain of custody, the relay link and the room bar on every food-rescue site.
  ["sites/kitchen/custody.js", ["bakery", "shelter", "pantry", "driver", "neighbors", "city"].map((s) => `sites/${s}/custody.js`)],
  ["sites/kitchen/tests/custody.test.mjs", ["bakery", "shelter", "pantry"].map((s) => `sites/${s}/tests/custody.test.mjs`)],
  ["sites/kitchen/relay-link.js", ["bakery", "shelter", "pantry", "driver", "neighbors"].map((s) => `sites/${s}/relay-link.js`)],
  ["sites/kitchen/room-bar.js", ["bakery", "shelter", "pantry", "driver"].map((s) => `sites/${s}/room-bar.js`)],
  // Ed25519 with its fallback for browsers without it, on every site that signs or checks.
  ...["ed25519.js", "noble-ed25519.js", "noble-ed25519.LICENSE"]
    .map((f) => [`sites/kitchen/${f}`, ["bakery", "shelter", "pantry", "driver", "desk", "neighbors", "city"].map((s) => `sites/${s}/${f}`)]),
  // The chat panel's finishing touches (a name for the message box, settings start closed).
  ["sites/kitchen/chat-dress.js", ["bakery", "shelter", "pantry", "desk", "mimir", "reference", "neighbors", "city"].map((s) => `sites/${s}/chat-dress.js`)],
  ["sites/shelter/slips.js", ["sites/desk/slips.js", "sites/city/slips.js"]],
  // The exchange protocol and the relay, with their import paths changed for a site folder.
  ["protocol/exchange.js", ["sites/neighbors/exchange.js", "sites/city/exchange.js"], [['"../sites/kitchen/custody.js"', '"./custody.js"']]],
  ["relay/relay.js", ["sites/city/relay.js"], [['"../sites/kitchen/custody.js"', '"./custody.js"'], ['"../sites/shelter/slips.js"', '"./slips.js"'], ['"../protocol/exchange.js"', '"./exchange.js"']]],
];

const check = process.argv.includes("--check");
let differ = 0;
for (const [original, copies, rewrites = []] of SHARED) {
  let text = readFileSync(path.join(ROOT, original), "utf8");
  for (const [from, to] of rewrites) text = text.replaceAll(from, to);
  for (const copy of copies) {
    const at = path.join(ROOT, copy);
    let now = null;
    try { now = readFileSync(at, "utf8"); } catch { now = null; }
    if (now === text) continue;
    if (check) {
      console.log(`${copy} isn't a copy of ${original}: edit the original and run node scripts/vendor.mjs`);
      differ += 1;
    } else {
      writeFileSync(at, text);
      console.log(`copied ${original} -> ${copy}`);
    }
  }
}
if (check && differ) process.exit(1);
