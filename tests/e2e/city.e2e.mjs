// Browser end-to-end check of Quillbrook, the city in one page: it loads from its own origin
// alone, makes its keys from the seed, runs an hour, and every invariant holds; the forger
// tries everything and each act is refused; "Break it" forges a link, plays a sybil driver and
// unplugs the relay, each verdict from the real checks; a visitor becomes a driver and takes a
// run, and opens a run's whole chain. It fetches nothing from any other host, and never the live relay.
//
// Build the local sites first, with --city 127.0.0.1:9111 (see rescue.e2e.mjs for the rest).
// Then (Node.js 22 or newer):
//   node tests/e2e/city.e2e.mjs <dir> --skill <skill dir> --chrome <chromium path> [--shots <dir>]
// With --shots, it saves screenshots of the page, wide and at phone width.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Browser, Tap, pause, phoneChecks, waitFor } from "./harness.mjs";

const PORT = 9111;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9338;
const SEED = 7;

const [buildDir, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
if (!buildDir || !rest.includes("--chrome") || !rest.includes("--skill")) {
  console.error("Usage: node tests/e2e/city.e2e.mjs <local build dir> --skill <skill dir> --chrome <chromium path> [--shots <dir>]");
  process.exit(2);
}
const env = { ...process.env };
for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) delete env[name];

const children = [];
const tap = new Tap();
const check = (...args) => tap.check(...args);

/**
 * Save a screenshot of a page, when --shots was given.
 *
 * :param page: The page.
 * :param name: The file's name, without .png.
 * :param width: The viewport's width in CSS pixels.
 */
async function shot(page, name, width) {
  const dir = option("--shots");
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const send = (method, params = {}) => page.browser.send(method, params, page.sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await pause(400);
  const { cssContentSize } = await send("Page.getLayoutMetrics");
  const height = Math.min(Math.ceil(cssContentSize.height), 6000);
  const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 }, captureBeyondViewport: true });
  await writeFile(path.join(dir, `${name}.png`), Buffer.from(data, "base64"));
}

async function main() {
  const serve = path.join(path.resolve(option("--skill")), "scripts", "serve_site.mjs");
  const folder = `127.0.0.1:${PORT}`;
  if (!(await readdir(buildDir)).includes(folder)) throw new Error(`${buildDir} has no ${folder} folder for the city`);
  children.push(spawn(process.execPath, [serve, path.join(buildDir, folder), "--host", "127.0.0.1", "--port", String(PORT)], { env, stdio: "ignore" }));
  await waitFor(`${ORIGIN}/`);

  const profile = await mkdtemp(path.join(tmpdir(), "city-e2e-"));
  children.push(spawn(option("--chrome"), ["--headless=new", "--no-sandbox", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { env, stdio: "ignore" }));
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const browser = await Browser.connect(CDP_PORT);

  try {
    const page = await browser.open(`${ORIGIN}/?seed=${SEED}`, await browser.context());
    await page.until(`document.body.dataset.ready === "true"`, 60000);
    check(true, "the city makes its keys and draws itself");
    check((await page.eval(`document.querySelector("#seed").value`)) === String(SEED), "the seed in the address is the city's seed");
    const parties = await page.eval(`({ donors: document.querySelectorAll("#map .party.donor").length, receivers: document.querySelectorAll("#map .party.receiver").length, drivers: document.querySelectorAll("#map .party.driver").length, neighbours: document.querySelectorAll("#map .party.neighbour").length })`);
    check(parties.donors === 6 && parties.receivers === 5 && parties.drivers === 15 && parties.neighbours === 30, "the map shows 6 donors, 5 receivers, 15 drivers' phones and 30 neighbours", parties);
    // Buildings on neighbouring corners: no name covers another (seed 7 put two on one line).
    const covered = await page.eval(`(() => { const r = [...document.querySelectorAll("#map text.bname")].map((t) => [t.textContent, t.getBoundingClientRect()]);
      const hit = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
      return r.flatMap(([n, a], i) => r.slice(i + 1).filter(([, b]) => hit(a, b)).map(([m]) => n + " / " + m)); })()`);
    check(covered.length === 0, "no building's name on the map covers another's", covered);

    // Play runs the clock; Pause stops it.
    const before = await page.text("#clock");
    await page.click("Play");
    await page.until(`document.querySelector("#clock").textContent !== ${JSON.stringify(before)}`, 20000);
    await page.click("Pause");
    await pause(300);
    const stopped = await page.text("#clock");
    await pause(800);
    check((await page.text("#clock")) === stopped && stopped !== before, "Play runs the city's clock and Pause stops it", [before, stopped]);

    // Run an hour of city time, twice.
    for (let i = 0; i < 2; i += 1) {
      await page.click("Skip 1 hour");
      await page.until(`!document.querySelector("#skip").disabled && /^It is/.test(document.querySelector("#status").textContent)`, 120000);
    }
    const rows = await page.eval(`document.querySelectorAll("#ledger tr").length`);
    check(rows > 20, "the ledger fills with signed links and their verdicts", rows);
    const signers = await page.eval(`[...document.querySelectorAll("#ledger tr td:nth-child(4)")].map((td) => td.textContent)`);
    check(signers.every((s) => /^(Donor|Receiver|Driver|Neighbour|Relay|Forger)( \d+)? \(/.test(s)), "every signer is a role label, never a name", signers.filter((s) => !/^(Donor|Receiver|Driver|Neighbour|Relay|Forger)/.test(s)).slice(0, 5));
    const broken = await page.eval(`[...document.querySelectorAll("#invariants li.bad")].map((li) => li.textContent)`);
    check(broken.length === 0 && (await page.eval(`document.querySelectorAll("#invariants li").length`)) === 8, "every invariant holds after two hours", broken);

    // The forger tries everything: each act refused by the real checks.
    await page.click("The forger tries everything");
    await page.until(`/refused/.test(document.querySelector("#trouble-status").textContent)`, 120000);
    const forged = await page.text("#trouble-status");
    const m = /(\d+) of (\d+) refused/.exec(forged);
    check(m && m[1] === m[2] && Number(m[2]) >= 6, "the forger's acts are all refused", forged);
    check((await page.eval(`document.querySelectorAll("#forgeries li.bad").length`)) === 0, "no forgery is shown as accepted");

    // Try to cheat opens "Break it": three attacks on the live city, each verdict from the real
    // checks. The data attributes carry the verdict each line shows.
    await page.eval(`document.querySelector("#cheat").click()`);
    await page.until(`!document.querySelector("#break").hidden`, 5000);
    check(await page.eval(`document.querySelector("#cheat").getAttribute("aria-expanded") === "true"`), "Try to cheat opens the Break it panel");
    await page.eval(`(() => { const s = document.querySelector("#forge-link"); s.value = "0"; s.dispatchEvent(new Event("change")); document.querySelector("#forge-go").click(); })()`);
    await page.until(`document.querySelector("#forge-out li[data-honest]")`, 30000);
    const ticket = await page.eval(`({ verdict: document.querySelector("#forge-out [data-verdict]")?.dataset.verdict, honest: document.querySelector("#forge-out [data-honest]")?.dataset.honest })`);
    // A changed ticket changes its hash, so the offer after it no longer follows it.
    check(ticket.verdict === "broken_chain" && ticket.honest === "received", "a forged ticket breaks the chain, and the untouched one verifies", ticket);
    await page.eval(`(() => { const s = document.querySelector("#forge-link"); s.value = "2"; s.dispatchEvent(new Event("change")); document.querySelector("#forge-go").click(); })()`);
    await page.until(`/link 2 /.test(document.querySelector("#forge-out").textContent) && document.querySelector("#forge-out li[data-honest]")`, 30000);
    const link = await page.eval(`({ verdict: document.querySelector("#forge-out [data-verdict]")?.dataset.verdict, honest: document.querySelector("#forge-out [data-honest]")?.dataset.honest })`);
    check(link.verdict === "bad_signature" && link.honest === "received", "a forged later link fails its signature, and the untouched chain verifies", link);
    const shown = await page.eval(`({ refused: document.querySelector("#forge-out").classList.contains("refused"), verdict: document.querySelector("#forge-out .verdict")?.textContent })`);
    check(shown.refused && shown.verdict === "Refused: bad_signature", "the refused forgery is shown as refused, not as a success", shown);
    // The ops board draws what the page computed: the changed value beside the original, a red
    // pill, curved routes, and dark form controls on the dark page.
    const board = await page.eval(`(() => {
      const orig = document.querySelector("#forge-out .diff-orig"), tampered = document.querySelector("#forge-out .diff-tampered");
      const pill = document.querySelector("#forge-out .verdict.verdict-pill.refused");
      const paths = [...document.querySelectorAll("#map path.route, #map path.offer")].map((p) => p.getAttribute("d"));
      return { orig: orig?.textContent, tampered: tampered?.textContent, marked: !!tampered?.querySelector("mark")?.textContent,
        pill: pill ? getComputedStyle(pill).backgroundColor : null, paths: paths.length, curved: paths.every((d) => / Q /.test(d)),
        scheme: getComputedStyle(document.documentElement).colorScheme };
    })()`);
    check(board.orig && board.tampered && board.orig !== board.tampered && board.marked, "the forge shows the original and the changed value, with the change marked", board);
    check(board.pill && !/rgba\(0, 0, 0, 0\)|transparent/.test(board.pill), "the refused verdict is a filled pill", board);
    check(board.paths > 0 && board.curved && board.scheme === "dark", "routes on the map are curves, and the page asks for dark controls", board);
    // A run delivered after the forge joins the list, but the forged run stays picked, so the
    // result never sits under another run's name.
    const forgedRun = await page.eval(`({ picked: document.querySelector("#forge-run").value, newest: document.querySelector("#forge-run option").value })`);
    // Close and reopen "Break it" with the result still shown: the reopen must not let the next
    // delivered run take the selection from under it.
    await page.eval(`document.querySelector("#break-close").click()`);
    await page.eval(`document.querySelector("#cheat").click()`);
    await page.until(`!document.querySelector("#break").hidden`, 5000);
    await page.click("Play");
    await page.until(`document.querySelector("#forge-run option").value !== ${JSON.stringify(forgedRun.newest)}`, 180000);
    await page.click("Pause");
    const kept = await page.eval(`({ picked: document.querySelector("#forge-run").value, out: document.querySelector("#forge-out").textContent })`);
    check(kept.picked === forgedRun.picked && kept.out.includes(`Run ${forgedRun.picked.slice(0, 8)}`), "a newer run joins the list, and the forged run stays picked under its result", { forgedRun, picked: kept.picked });
    await page.eval(`document.querySelector("#sybil-go").click()`);
    await page.until(`document.querySelector("#sybil-out li[data-credit]")`, 60000);
    const sybil = await page.eval(`({ verify: [...document.querySelectorAll("#sybil-out [data-verify]")].map((li) => li.dataset.verify), credit: [...document.querySelectorAll("#sybil-out [data-credit]")].map((li) => li.dataset.credit), toy: [...document.querySelectorAll("#sybil-out [data-old-rule]")].map((li) => Number(li.dataset.oldRule)) })`);
    check(sybil.verify[0] === "received" && sybil.credit.length >= 1 && sybil.credit.every((c) => c === "0"), "a sybil driver's well-signed chain verifies, and the co-op's credit code pays it 0", sybil);
    check(sybil.toy.length === sybil.credit.length && sybil.toy.every((n) => n > 0), "the labelled toy rule, worked out live, would have paid it", sybil);
    await page.eval(`document.querySelector("#unplug-go").click()`);
    await page.until(`document.querySelector("#unplug-out li[data-held]")`, 240000);
    const unplug = await page.eval(`(() => { const d = (k) => document.querySelector("#unplug-out [data-" + k + "]")?.getAttribute("data-" + k); return { runs: d("runs"), links: d("links"), held: d("held"), after: d("held-after") }; })()`);
    check(Number(unplug.runs) > 0 && Number(unplug.links) > 0, "with the relay unplugged, lots on the road still move", unplug);
    check(unplug.held === "8/8" && unplug.after === "8/8", "every invariant holds with the relay off and once it is back", unplug);
    check(await page.eval(`document.querySelector('[data-trouble="relay"]').getAttribute("aria-pressed") === "false"`), "the relay is plugged back in after");

    // Be a driver and take a run, if one is open; else release a lot as a donor, then take it.
    await page.eval(`(() => { const s = document.querySelector("#who"); s.value = "donor-1"; s.dispatchEvent(new Event("change")); })()`);
    check(/You are Donor 1/.test(await page.text("#party-h")), "a visitor can be a donor");
    await page.click("Release a lot now");
    await page.until(`/Signed|ok|no_room/.test(document.querySelector("#party-status").textContent) && !/Signing/.test(document.querySelector("#party-status").textContent)`, 60000);
    const released = await page.text("#party-status");
    check(/Signed and sent|no_room/.test(released), "the donor signs a ticket and offer with its own key", released);
    await page.eval(`(() => { const s = document.querySelector("#who"); s.value = "driver-3"; s.dispatchEvent(new Event("change")); })()`);
    check(/You are Driver 3/.test(await page.text("#party-h")), "a visitor can be a driver's phone");
    const open = await page.eval(`[...document.querySelectorAll("#party-body button")].some((b) => b.textContent === "Take this run" && !b.disabled)`);
    if (open) {
      await page.click("Take this run");
      await page.until(`document.querySelector("#party-status").textContent && !/Signing/.test(document.querySelector("#party-status").textContent)`, 60000);
      const took = await page.text("#party-status");
      // A run in another district isn't this phone's turn yet: the city says so before it signs.
      check(/accepted|ok|Signed|taken|conflict|race|not_your_turn/i.test(took), "taking a run gets the relay's real answer, or not this district's turn yet", took);
    } else {
      check(true, "no open run to take at this moment (the city's drivers were quicker)");
    }

    // A run's whole chain, each link checked.
    await page.eval(`(() => { const s = document.querySelector("#filter-kind"); s.value = "door"; s.dispatchEvent(new Event("change")); })()`);
    const hasRun = await page.eval(`Boolean(document.querySelector("#ledger tr.pick"))`);
    if (hasRun) {
      await page.eval(`document.querySelector("#ledger tr.pick").click()`);
      await page.until(`!document.querySelector("#chain").hidden && document.querySelectorAll("#chain-links li").length > 0`, 30000);
      const links = await page.eval(`[...document.querySelectorAll("#chain-links li")].map((li) => li.textContent)`);
      check(/Slips\.verify/.test(links[0]) && links.slice(1).every((l) => /Custody\.verify/.test(l)), "a run's chain shows each link and the check that judged it", links);
    } else {
      check(false, "a door check is in the ledger after two hours");
    }

    // The city desk: one agent per sector, whose tools are the page's own acts. Each action
    // runs here in the page, against the same city the buttons use.
    const desk = await page.eval(`(async () => {
      const manifest = await (await fetch("agent-manifest.json")).json();
      const network = await (await fetch("city_desk.network.json")).json();
      const { registerActions } = await import("./site-actions.js");
      const { AssistantMount } = await import("./site.js");
      const actions = {};
      registerActions({ register: (d) => { actions[d.name] = d; } });
      const city = await actions.get_city.execute({});
      const donors = await actions.list_parties.execute({ sector: "donors" });
      const released = await actions.release_food.execute({ donor: donors.parties[0].id });
      const drivers = await actions.list_parties.execute({ sector: "drivers" });
      // Offers reach drivers stamped in the donor's district first: prefer one of those.
      const idle = drivers.parties.filter((d) => !d.run);
      let free = idle.find((d) => d.stamped_in === donors.parties[0].district) ?? idle[0];
      const runId = released.run?.id;
      // The new run reaches the relay over the network: move the clock a few seconds at a time
      // and take it as soon as the room holds it and it's this driver's district's turn (in five
      // minutes another driver may have).
      const { App } = await import("./script.js");
      let taken = null;
      for (let i = 0; runId && free && i < 60; i += 1) {
        taken = await actions.take_run.execute({ driver: free.id, run: runId });
        // While the clock moves, the city's own drivers take runs too: one picked idle may be
        // busy by now, so pick another idle phone and go on.
        if (taken.code === "busy") {
          const now = await actions.list_parties.execute({ sector: "drivers" });
          free = now.parties.find((d) => !d.run && d.stamped_in === donors.parties[0].district) ?? now.parties.find((d) => !d.run) ?? free;
          continue;
        }
        // The city's network loses and delays messages on purpose: a relay that didn't answer
        // this time is asked again after a few more seconds.
        if (taken.code !== "no_chain" && taken.code !== "not_your_turn" && taken.code !== "no_answer") break;
        await App.serial(() => App.city.advance(10000));
      }
      const record = runId ? await actions.get_record.execute({ id: runId }) : null;
      const wrong = await actions.receive_run.execute({ receiver: "receiver-1", run: "0".repeat(64), event: "received" });
      const wrongRole = await actions.release_food.execute({ donor: "driver-1" });
      const trouble = await actions.set_trouble.execute({ what: "relay_down" });
      const clock = await actions.run_clock.execute({ minutes: 30 });
      const cleared = await actions.set_trouble.execute({ what: "clear" });
      const forged = await actions.attack.execute({ kind: "forger" });
      const posted = await actions.post_exchange.execute({ neighbour: "neighbour-3", profile: "pet_care" });
      const bank = await actions.get_timebank.execute({});
      const refusal = await AssistantMount.reviewDetails("take_run", { driver: "driver-99", run: "0".repeat(64) });
      const irreversible = Object.values(actions).filter((a) => a.effect === "irreversible").map((a) => a.name);
      return {
        tools: Object.keys(actions).sort(), listed: [...manifest.actions.agentTools].sort(),
        agents: network.tools.map((t) => t.name),
        dialogs: irreversible.every((n) => AssistantMount.DIALOGS[n]),
        city: city.ok && city.sectors.drivers === 15, released: released.ok && !!runId, taken: taken?.ok, record: record?.ok && record.links.length >= 2,
        wrong: wrong.ok === false && wrongRole.code === "no_party", trouble: trouble.trouble.relay_down === true, clock: clock.ok, cleared: cleared.trouble.relay_down === false,
        forged: forged.tried > 0 && forged.got_through.length === 0, posted: posted.ok && !!posted.exchange?.id, bank: bank.ok && bank.holds,
        refusal: !!refusal.refusal, status: document.getElementById("assistant-status").textContent + (AssistantMount.error ? " " + AssistantMount.error : ""), takenWhy: taken,
      };
    })()`);
    check(JSON.stringify(desk.tools) === JSON.stringify(desk.listed), "the city desk's actions are exactly the manifest's tools", desk.tools);
    check(["front_man", "donor_agent", "driver_agent", "receiver_agent", "neighbour_agent", "timebank_agent", "trouble_agent"].every((n) => desk.agents.includes(n)), "the network has a city desk and an agent for each sector", desk.agents);
    check(desk.dialogs, "every signed act has its own confirmation dialog");
    check(desk.city && desk.released && desk.taken && desk.record, "the agents' acts run in the page: a donor releases, a driver takes it, its chain reads back", desk);
    check(desk.wrong && desk.refusal, "an act on a run or party that doesn't exist, or as a party of the wrong kind, is refused, before a dialog too");
    check(desk.trouble && desk.clock && desk.cleared, "the trouble agent takes the relay down, runs the clock and clears it");
    check(desk.forged, "every forgery the trouble agent tries is refused");
    check(desk.posted && desk.bank, "a neighbour posts pet care, and the time bank still holds");
    check(/key from a model company/.test(desk.status), "the assistant asks for the visitor's own key", desk.status);

    // Nothing came from any other host, and nothing went to the live relay.
    const hosts = await page.eval(`[...new Set(performance.getEntriesByType("resource").map((e) => new URL(e.name).origin))]`);
    check(hosts.every((h) => h === ORIGIN), "the page loads nothing from any other host", hosts);
    const copy = await page.eval("document.body.innerText");
    check(!/(?<!\.)\bAI\b|LLM|(?<!Open)router|intake|relay\.altruist/i.test(copy), "the page's words avoid the banned ones", (copy.match(/(?<!\.)\bAI\b|LLM|(?<!Open)router|intake|relay\.altruist/gi) ?? []).slice(0, 5));
    check(!/\b(food is safe|allergen-free)\b/i.test(copy), "the page never calls food safe or allergen-free");

    await page.eval(`(() => { const s = document.querySelector("#filter-kind"); s.value = ""; s.dispatchEvent(new Event("change")); window.scrollTo(0, 0); })()`);
    await shot(page, "city-wide", 1280);
    await shot(page, "city-phone", 400);
    const overflow = await page.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    check(overflow <= 0, "at 400px wide nothing scrolls sideways", overflow);
    // The Break it panel is still open here, every attack's result showing.
    const send0 = (method, params = {}) => page.browser.send(method, params, page.sessionId);
    await send0("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await pause(400);
    const narrow = await page.eval(`({ open: !document.querySelector("#break").hidden, over: document.documentElement.scrollWidth - document.documentElement.clientWidth })`);
    check(narrow.open && narrow.over <= 0, "at 390px wide, with Break it open, nothing scrolls sideways", narrow);
    await send0("Emulation.clearDeviceMetricsOverride");
    // A first visit, with no seed: the clock starts by itself and the feed has a readable step
    // within about 3 seconds of the page being ready (the quiet first hour is run at once).
    const first = await browser.open(`${ORIGIN}/`, await browser.context());
    const send = (method, params = {}) => first.browser.send(method, params, first.sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await first.until(`document.body.dataset.ready === "true"`, 30000);
    const readyAt = Date.now();
    await first.until(`document.querySelector("#feed li:not(.note)")`, 3500).catch(() => {});
    const feedMs = Date.now() - readyAt;
    check(feedMs <= 3500, "a first visit's feed shows a step within about 3 seconds", feedMs);
    check(await first.eval(`document.querySelector("#play").getAttribute("aria-pressed") === "true"`), "a first visit's clock is running");
    const box = await first.eval(`(() => { const top = (s) => Math.round(document.querySelector(s).getBoundingClientRect().top + scrollY);
      return { map: top("#map"), feed: top("#feed"), dispatcher: top(".dispatcher"), assistant: top("#assistant"), dispatched: document.querySelector(".dispatcher .empty")?.textContent }; })()`);
    check(box.map < 900 && box.feed < 900 && box.dispatcher < 900, "at 1280x900 the map, the feed and the dispatcher's box are on the first screen", box);
    check(box.dispatcher < box.assistant && /empty/i.test(box.dispatched ?? ""), "the dispatcher's box is there, and empty", box);
    check(await first.eval(`document.querySelector("details.key-settings")?.open === false`), "the key settings start closed");
    await first.until(`document.querySelector("#ns-input")`, 15000).catch(() => {});
    check(await first.eval(`document.querySelector("#ns-input")?.getAttribute("aria-label")?.length > 0`), "the message box has a name a screen reader says");
    await first.until(`document.querySelectorAll("#replay-steps li").length >= 11`, 20000).catch(() => {});
    // The recording has words, not signatures: the page must not suggest its run can be verified.
    check(/can't be checked here/.test(await first.text(".replay .note")), "the recorded run says it can't be checked, unlike the live city's");
    await phoneChecks(first, check, "city", { taps: true });
    await phoneChecks(page, check, "city after a run");

    check(browser.errors.length === 0, "the page threw no uncaught error", browser.errors);
  } catch (error) {
    check(false, "the run finished", String(error.stack || error));
  } finally {
    browser.ws.close();
    for (const child of children) child.kill();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  process.exit(tap.end());
}

main().catch((error) => {
  console.error(error);
  for (const child of children) child.kill();
  process.exit(1);
});
