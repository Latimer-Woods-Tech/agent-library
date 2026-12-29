// Stage 1 ops-board visual polish checks for city.ijustus.com:
// verifies dark-ops default palette, SVG route glow & curved quadratic arcs,
// verdict pill / tamper diff classes in #forge-out, and prefers-reduced-motion guard.
// Run: node --test sites/city/tests/ops-board.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const DIR = new URL("..", import.meta.url);
const css = await readFile(new URL("styles.css", DIR), "utf8");
const js = await readFile(new URL("script.js", DIR), "utf8");

test("styles.css promotes dark-ops palette to default :root with glow and reduced-motion guard", () => {
  const rootBlock = css.match(/:root\s*\{[^}]+\}/)?.[0] ?? "";
  assert.ok(rootBlock.length > 0, ":root block exists");
  assert.match(rootBlock, /--bg:\s*#0[0-9a-f]{5}/i, "dark obsidian/slate --bg in default :root");
  assert.match(rootBlock, /--card:\s*#1[0-9a-f]{5}/i, "dark --card in default :root");
  assert.match(css, /#map\s+\.route\s*\{[^}]*drop-shadow\(/, "SVG .route has drop-shadow glow");
  assert.match(css, /#map\s+\.offer\s*\{[^}]*drop-shadow\(/, "SVG .offer has drop-shadow glow");
  assert.match(css, /\.verdict-pill\.ok\b/, ".verdict-pill.ok styled");
  assert.match(css, /\.verdict-pill\.refused\b/, ".verdict-pill.refused styled");
  assert.match(css, /\.diff-orig\b/, ".diff-orig styled");
  assert.match(css, /\.diff-tampered\b/, ".diff-tampered styled");
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*animation:\s*none\s*!important/, "prefers-reduced-motion disables animations");
  assert.doesNotMatch(css, /#fffbeb|#fafbfc/i, "no hardcoded light runtime card backgrounds under dark --ns-fg");
  assert.match(css, /#agent-app\s+\.ns-consent\s*\{[^}]*background:\s*#2b210e/i, "consent card uses dark amber surface");
});

test("script.js emits curved quadratic SVG arcs and semantic forge-out verdict/diff classes", () => {
  assert.match(js, /function\s+arcPath\s*\(/, "arcPath helper defined");
  assert.match(js, /`M \$\{x1\} \$\{y1\} Q \$\{cx\} \$\{cy\} \$\{x2\} \$\{y2\}`/, "arcPath returns quadratic Q SVG path");
  assert.match(js, /class:\s*"route",\s*d:\s*arcPath\(/, "active carrier routes use curved arcPath");
  assert.match(js, /class:\s*"offer",\s*d:\s*arcPath\(/, "open offers use curved arcPath");
  assert.match(js, /class:\s*"diff-orig"/, "forge-out marks original value with .diff-orig");
  assert.match(js, /class:\s*"diff-tampered"/, "forge-out marks tampered value with .diff-tampered");
  assert.match(js, /verdict-pill ok/, "verdictLine renders .verdict-pill.ok");
  assert.match(js, /verdict-pill refused/, "verdictLine / tryForge renders .verdict-pill.refused");
  assert.match(js, /"data-honest"/, "preserves li[data-honest] selector");
  assert.match(js, /"Refused: "/, "preserves Refused: verdict text");
});
