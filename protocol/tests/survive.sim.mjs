// The survival simulator: thousands of seeded hostile histories against the real ticket
// protocol code (sites/kitchen/custody.js, protocol/exchange.js, relay/relay.js, and the
// kitchen's and shelter's own checks), each judged against invariants I1-I11 (each world's
// violate() calls name them). Model-free: no network calls, no dependencies. Node 22.
//
//   node protocol/tests/survive.sim.mjs --seed 1 --runs 2000
//   node protocol/tests/survive.sim.mjs --seed 1 --runs 500 --profile mars --kind exchange
//   node protocol/tests/survive.sim.mjs --seed 1 --kind custody --profile normal --only 17 --trace
//   node protocol/tests/survive.sim.mjs --seed 1 --kind equivocation --no-gossip
//   node protocol/tests/survive.sim.mjs --replay '<plan JSON printed with a counterexample>'
//
// --profile normal|rural|drawer|mars|all (default all), --kind custody|exchange|equivocation|all
// (default all). --runs is per profile and kind. A counterexample is shrunk (faults removed one
// at a time while the same invariant still breaks) and printed with its plan and history.
import { mix, PROFILES } from "./sim/core.mjs";
import { planCustody, runCustody } from "./sim/custody-world.mjs";
import { planExchange, runExchange } from "./sim/exchange-world.mjs";
import { planEquivocation, runEquivocation } from "./sim/equivocation-world.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);
const seed = Number(opt("seed", 1));
const runs = Number(opt("runs", 200));
const profiles = opt("profile", "all") === "all" ? Object.keys(PROFILES) : opt("profile").split(",");
const kinds = opt("kind", "all") === "all" ? ["custody", "exchange", "equivocation"] : opt("kind").split(",");
const only = opt("only", null);
// --no-gossip: receivers don't pass offers to their peers (the relay is the only way to hear).
const gossip = !flag("no-gossip");
const json = opt("json", null);
const KINDS = {
  custody: { plan: planCustody, run: runCustody },
  exchange: { plan: planExchange, run: runExchange },
  equivocation: { plan: planEquivocation, run: runEquivocation },
};

async function shrink(kind, plan, inv) {
  let best = plan;
  for (let pass = 0; pass < 2; pass += 1) {
    let changed = false;
    for (let i = best.faults.length - 1; i >= 0; i -= 1) {
      const trial = { ...best, faults: best.faults.filter((_, j) => j !== i) };
      const w = await KINDS[kind].run(trial, { trace: false, gossip });
      if (w.violations.some((v) => v.inv === inv)) {
        best = trial;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const w = await KINDS[kind].run(best, { trace: true, gossip });
  return { plan: best, world: w, violation: w.violations.find((v) => v.inv === inv) };
}

const pct = (list, q) => {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};

/**
 * Equivocation histories, per profile and variant: how many honest receivers were left on a
 * branch the door never honors, how many still had nothing in hand to tell them by the lot's
 * safe-until, and how long (sim minutes after the second offer) until the first honest party
 * held evidence: from what it holds, from a refusal at the door, a proof (two live offers),
 * and when the relay first held both records.
 */
function summarize(metrics) {
  const out = {};
  for (const [name, list] of Object.entries(metrics)) {
    for (const variant of ["all", ...new Set(list.map((m) => m.variant))]) {
      const ms = list.filter((m) => variant === "all" || m.variant === variant);
      const times = (f) => ms.map((m) => m[f]).filter((x) => x !== null);
      const row = { runs: ms.length, losers: 0, blindAtDue: 0, blindAtEnd: 0 };
      for (const m of ms) for (const f of ["losers", "blindAtDue", "blindAtEnd"]) row[f] += m[f];
      for (const f of ["detectHeldMin", "detectAnyMin", "proofMin", "relayHoldsBothMin"]) {
        const t = times(f);
        row[f] = { found: t.length, never: ms.length - t.length, p50: pct(t, 0.5), p90: pct(t, 0.9) };
      }
      row.runsWithBlindAtDue = ms.filter((m) => m.blindAtDue > 0).length;
      out[`${name}/${variant}`] = row;
    }
  }
  return out;
}

function equivocationTable(metrics) {
  const rows = summarize(metrics);
  if (!Object.keys(rows).length) return [];
  const t = (x) => (x.found ? `${x.p50 === null ? "-" : x.p50.toFixed(0)}/${x.p90.toFixed(0)}m ${Math.round((100 * x.never) / (x.found + x.never))}%never` : "never");
  const lines = [["equivocation".padEnd(28), "runs", "losers", "blind@due", "held-evidence p50/p90", "any(incl door)", "proof", "relay-holds-both"].join("  ")];
  for (const [name, r] of Object.entries(rows)) {
    lines.push([name.replace("equivocation/", "").padEnd(28), String(r.runs).padStart(4), String(r.losers).padStart(6), `${r.blindAtDue}(${r.runsWithBlindAtDue})`.padStart(9), t(r.detectHeldMin).padStart(21), t(r.detectAnyMin).padStart(14), t(r.proofMin), t(r.relayHoldsBothMin)].join("  "));
  }
  return lines;
}

async function main() {
  if (opt("replay", null)) {
    const plan = JSON.parse(opt("replay"));
    const w = await KINDS[plan.kind].run(plan, { trace: true, gossip });
    console.log(w.lines.join("\n"));
    console.log(w.violations.length ? w.violations.map((v) => `${v.inv}: ${v.detail}`).join("\n") : "no violation");
    return;
  }
  const table = {};
  const examples = {};
  const notes = {};
  const metrics = {};
  const started = Date.now();
  let total = 0;
  for (const kind of kinds) {
    for (const profile of profiles) {
      const row = (table[`${kind}/${profile}`] = { runs: 0, violations: {}, histories: {} });
      const n = (notes[`${kind}/${profile}`] = {});
      for (let i = 0; i < runs; i += 1) {
        if (only !== null && String(i) !== only) continue;
        const runSeed = mix(seed, kind, profile, i);
        const plan = KINDS[kind].plan(runSeed, profile);
        let w;
        try {
          w = await KINDS[kind].run(plan, { trace: flag("trace"), gossip });
        } catch (error) {
          // A bug in the simulator, not the protocol: say so and go on.
          console.error(`sim error ${kind}/${profile} run ${i}: ${error.stack?.split("\n").slice(0, 2).join(" ")}`);
          row.errors = (row.errors ?? 0) + 1;
          continue;
        }
        row.runs += 1;
        total += 1;
        if (flag("trace")) console.log(w.lines.join("\n"));
        for (const [k, v] of Object.entries(w.notes)) n[k] = (n[k] ?? 0) + v;
        if (w.metrics) (metrics[`${kind}/${profile}`] ??= []).push(w.metrics);
        const seen = new Set();
        for (const v of w.violations) {
          row.violations[v.inv] = (row.violations[v.inv] ?? 0) + 1;
          if (!seen.has(v.inv)) row.histories[v.inv] = (row.histories[v.inv] ?? 0) + 1;
          seen.add(v.inv);
          const key = `${kind}/${profile}/${v.inv}`;
          if (!examples[key]) examples[key] = { kind, profile, run: i, plan, inv: v.inv };
        }
      }
    }
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`survive.sim: seed ${seed}, ${total} histories in ${secs}s\n`);
  const invs = [...new Set(Object.values(table).flatMap((r) => Object.keys(r.histories)))].sort();
  console.log(["kind/profile".padEnd(22), "runs".padStart(6), ...invs.map((i) => i.padStart(6))].join(" "));
  for (const [name, row] of Object.entries(table)) {
    console.log([name.padEnd(22), String(row.runs).padStart(6), ...invs.map((i) => String(row.histories[i] ?? 0).padStart(6))].join(" "));
  }
  console.log("\n(cells: histories with at least one violation of that invariant)\n");
  const eq = equivocationTable(metrics);
  if (eq.length) console.log(`${eq.join("\n")}\n`);
  const out = { seed, runs, total, secs, table, notes, equivocation: summarize(metrics), metrics, examples: [] };
  if (!flag("no-shrink")) {
    for (const ex of Object.values(examples)) {
      const s = await shrink(ex.kind, ex.plan, ex.inv);
      console.log(`--- ${ex.inv} (${ex.kind}/${ex.profile}) seed ${seed} run ${ex.run}: ${s.violation?.detail}`);
      console.log(`replay: node protocol/tests/survive.sim.mjs --replay '${JSON.stringify(s.plan)}'`);
      console.log(s.world.lines.map((l) => `  ${l}`).join("\n"));
      out.examples.push({ ...ex, detail: s.violation?.detail, plan: s.plan, history: s.world.lines });
    }
  }
  if (flag("notes")) console.log(JSON.stringify(notes, null, 1));
  if (json) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(json, JSON.stringify(out, null, 1));
  }
}

await main();
