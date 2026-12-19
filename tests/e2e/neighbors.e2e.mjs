// Browser end-to-end check of the neighbours' board with its assistant off: two phones, each in
// its own browser context (its own storage and keys), that have never met. One opens a room and
// asks for pet care; the other joins from the link, reads the post's words (sealed with the room
// key in the link, so the relay can't), and offers; the first picks them; it's done,
// confirmed and rated, and both phones show the hours. It also tries what must fail: a step the
// other side must take, a second neighbour taking a slot already taken, and the relay going away.
//
// Build the local sites first, with --neighbors 127.0.0.1:9109 and --relay 127.0.0.1:9110 (see
// rescue.e2e.mjs for the rest). Then (Node.js 22 or newer):
//   node tests/e2e/neighbors.e2e.mjs <dir> --skill <skill dir> --chrome <chromium path>
// Chromium runs as a phone would, without experimental features (see rescue.e2e.mjs).
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Browser, Tap, pause, waitFor } from "./harness.mjs";

const PORT = 9109;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const RELAY = "http://127.0.0.1:9110";
const CDP_PORT = 9336;

const [buildDir, ...rest] = process.argv.slice(2);
const option = (name) => rest[rest.indexOf(name) + 1];
if (!buildDir || !rest.includes("--chrome") || !rest.includes("--skill")) {
  console.error("Usage: node tests/e2e/neighbors.e2e.mjs <local build dir> --skill <skill dir> --chrome <chromium path>");
  process.exit(2);
}
const env = { ...process.env };
for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) delete env[name];

const children = [];
const tap = new Tap();
const check = (...args) => tap.check(...args);

// Set a form control as the person would, so the page's own listeners run.
const set = (page, selector, value) => page.eval(`(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (input.type === "checkbox") { input.checked = ${JSON.stringify(value)}; } else { input.value = ${JSON.stringify(String(value))}; }
  input.dispatchEvent(new Event("change", { bubbles: true }));
})()`);
const said = (page) => page.text("#post-result");
// The page's last word, once it changes from what it said before.
async function answer(page, before) {
  await page.until(`document.querySelector("#post-result").textContent !== ${JSON.stringify(before)}`, 15000);
  return said(page);
}

async function main() {
  const serve = path.join(path.resolve(option("--skill")), "scripts", "serve_site.mjs");
  const folder = `127.0.0.1:${PORT}`;
  if (!(await readdir(buildDir)).includes(folder)) throw new Error(`${buildDir} has no ${folder} folder for the neighbours' board`);
  children.push(spawn(process.execPath, [serve, path.join(buildDir, folder), "--host", "127.0.0.1", "--port", String(PORT)], { env, stdio: "ignore" }));
  const server = fileURLToPath(new URL("../../relay/server.mjs", import.meta.url));
  const relay = spawn(process.execPath, [server, "--port", "9110", "--issuers", path.join(buildDir, "relay-issuers.json")], { env, stdio: "ignore" });
  children.push(relay);
  await waitFor(`${ORIGIN}/`);
  for (let tries = 0; !(await fetch(`${RELAY}/v1/rooms/none00000`).then(() => true, () => false)); tries += 1) {
    if (tries > 75) throw new Error("The relay did not answer");
    await pause(200);
  }

  const profile = await mkdtemp(path.join(tmpdir(), "neighbors-e2e-"));
  children.push(spawn(option("--chrome"), ["--headless=new", "--no-sandbox", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { env, stdio: "ignore" }));
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const browser = await Browser.connect(CDP_PORT);

  try {
    // Ana's phone opens a room; the link is all Ben's phone gets.
    const ana = await browser.open(`${ORIGIN}/`, await browser.context());
    await ana.until(`document.querySelectorAll("#post-kind option").length > 0`);
    check(/alone/.test(await ana.text("#room-line")), "with no room, the page says it works on this browser alone", await ana.text("#room-line"));
    await ana.click("Open a new room");
    await ana.until(`new URLSearchParams(location.search).get("room")`);
    const link = await ana.text("#room-link");
    check(/\?room=[a-z0-9]{8,32}#k=[A-Za-z0-9_-]{43}$/.test(link), "the page opens a room and shows the link to send, room key after the #", link);
    const roomId = new URL(link).searchParams.get("room");
    const kinds = await ana.eval(`[...document.querySelectorAll("#post-kind option")].map((o) => o.value)`);
    check(!kinds.includes("ring") && kinds.includes("pet_care") && !kinds.some((k) => /child|elder/.test(k)), "the post form offers the board's kinds, and no paid care", kinds);

    // Ana asks for pet care, with words sealed to the room.
    await set(ana, "#post-kind", "pet_care");
    await ana.until(`Boolean(document.querySelector("[name=care]"))`);
    await set(ana, "[name=care]", "walk");
    await set(ana, "#post-text", "Morning walks for an old dog.");
    let before = await said(ana);
    await ana.click("Post it");
    const posted = await answer(ana, before);
    check(/^Posted: Pet care: walk, 1 pet, 1 day\.$/.test(posted), "the post is signed and sent, and said back in plain fields", posted);
    await ana.until(`document.querySelector("#mine-list").textContent.includes("Morning walks")`);
    check(true, "the poster's own phone shows the post's words");

    // What the relay holds for the post: a sealed note, never the words.
    const postId = await ana.eval(`document.querySelector("#mine-list li[data-id]").dataset.id`);
    const held = await fetch(`${RELAY}/v1/rooms/${roomId}/words?post=${postId}`, { headers: { origin: ORIGIN } }).then((r) => r.text());
    check(/"ct":/.test(held) && !held.includes("Morning") && !held.includes("dog"), "the relay holds the words sealed, and can't read them", held.slice(0, 120));

    // Ben joins from the link: he reads the post's words with the room key, and offers.
    const ben = await browser.open(link, await browser.context());
    await ben.until(`document.querySelector("#board-list").textContent.includes("Morning walks")`, 15000);
    check(true, "a neighbour with the link reads the post's words");
    check(!(await ben.eval("location.href")).includes("#k="), "the room key leaves the address bar once the phone keeps it", await ben.eval("location.href"));

    // Dee has the room but not the key: the post's fields, its words sealed.
    const dee = await browser.open(link.split("#")[0], await browser.context());
    await dee.until(`document.querySelector("#board-list").textContent.includes("Pet care: walk")`, 15000);
    const deeSees = await dee.text("#board-list");
    check(!deeSees.includes("Morning walks") && deeSees.includes("Words sealed"), "a phone without the room key sees the fields, never the words", deeSees);
    before = await said(ben);
    await ben.click("Offer to help");
    check(/Offer to help: done/.test(await answer(ben, before)), "a neighbour offers", await said(ben));
    check(!(await ben.eval(`[...document.querySelectorAll("button")].some((b) => b.textContent.startsWith("Mark it done"))`)), "nobody picked him yet, so he has no step to mark it done");

    // Ana picks Ben from the offers.
    await ana.click("Look again");
    await ana.click("Pick this neighbour");
    await ana.until(`document.querySelector("#mine-list").textContent.includes("accepted")`, 15000);
    check(true, "the poster picks the neighbour who offered");

    // Ben marks it done with the minutes it took; Ana confirms and rates.
    await ben.click("Look again");
    await ben.until(`document.querySelector("#mine-list").textContent.includes("Pet care: walk")`, 15000);
    await set(ben, "#mine-list .move input[name=minutes]", 45);
    before = await said(ben);
    await ben.click("Mark it done");
    check(/Mark it done: done/.test(await answer(ben, before)), "the helper marks it done, with the minutes it took", await said(ben));
    await ana.click("Look again");
    before = await said(ana);
    await ana.click("Confirm it happened");
    check(/Confirm it happened: done/.test(await answer(ana, before)), "the poster confirms it", await said(ana));
    await ana.until(`document.querySelector("#hours-got").textContent === "45"`, 15000);
    check(true, "the poster's phone counts 45 minutes got");
    await ben.click("Look again");
    await ben.until(`document.querySelector("#hours-given").textContent === "45"`, 15000);
    check(true, "the helper's phone counts 45 minutes given");
    await set(ana, "#mine-list .move input[name=stars]", 5);
    before = await said(ana);
    await ana.click("Rate it");
    check(/Rate it: done/.test(await answer(ana, before)), "the poster rates it", await said(ana));
    check(!(await ana.eval(`[...document.querySelectorAll("#mine-list button")].some((b) => b.textContent.startsWith("Rate it"))`)), "and can't rate it twice");

    // Shifts: Ben takes slot 1; a third phone, from an older page, is told slot 1 is gone.
    await set(ana, "#post-kind", "shifts");
    await ana.until(`Boolean(document.querySelector("[name=task]"))`);
    await set(ana, "[name=task]", "food_run");
    await set(ana, "[name=slots]", 2);
    before = await said(ana);
    await ana.click("Post it");
    check(/^Posted: Shifts: food run, 2 slots/.test(await answer(ana, before)), "a shift post with two slots", await said(ana));
    const cy = await browser.open(link, await browser.context());
    await cy.until(`document.querySelector("#board-list").textContent.includes("food run")`, 15000);
    await ben.click("Look again");
    await ben.click("Take this slot: slot 1");
    await ben.until(`document.querySelector("#mine-list").textContent.includes("food run")`, 15000);
    before = await said(cy);
    await cy.click("Take this slot: slot 1");
    const late = await answer(cy, before);
    check(/2 is open/.test(late), "a neighbour a moment late is told which slot is left", late);
    before = await said(cy);
    await cy.click("Take this slot: slot 2");
    check(/Take this slot: done/.test(await answer(cy, before)), "and takes slot 2", await said(cy));

    // The relay goes away: a post waits on the phone and the page keeps working.
    relay.kill();
    await new Promise((resolve) => relay.once("exit", resolve));
    await set(ben, "#post-kind", "help");
    await ben.until(`Boolean(document.querySelector("[name=task]"))`);
    await set(ben, "[name=task]", "groceries");
    before = await said(ben);
    await ben.click("Post it");
    const queued = await answer(ben, before);
    check(/goes to the room when the relay answers/.test(queued), "with the relay gone, a post waits on the phone", queued);
    await ben.until(`document.querySelector("#mine-list").textContent.includes("Ask for a hand: groceries")`, 15000);
    check(true, "and shows on that phone's board");

    check(browser.errors.length === 0, "no page threw an uncaught error", browser.errors);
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
