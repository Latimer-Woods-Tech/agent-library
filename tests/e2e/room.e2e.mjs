// Browser end-to-end check of a room: a kitchen tablet, a shelter phone and two driver phones,
// each in its own browser context (its own storage and keys), that have never met. Nothing is
// pasted between them; every record goes through the relay (relay/server.mjs), and every page
// checks what the relay sends. It also tries what must fail: a second phone taking a run that
// is held, a page in another room seeing the run, and the relay going away.
//
// Build the local sites first, with --relay 127.0.0.1:9110 (see rescue.e2e.mjs for the rest).
// Then (Node.js 22 or newer):
//   node tests/e2e/room.e2e.mjs <dir> --skill <skill dir> --chrome <chromium path>
//
// Or against the live sites and relay, the production receipt (opens two rooms there):
//   node tests/e2e/room.e2e.mjs --live --chrome <chromium path> [--proxy <http proxy>]
// It skips only the last step, which stops the relay.
// Chromium runs as a phone would, without experimental features (see rescue.e2e.mjs and
// --native-ed25519).
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Browser, Tap, pause, waitFor } from "./harness.mjs";

const args = process.argv.slice(2);
const LIVE = args.includes("--live");
const PORTS = { kitchen: 9104, bakery: 9105, shelter: 9106, driver: 9108 };
const ORIGIN = Object.fromEntries(Object.entries(PORTS).map(([id, port]) => [id, LIVE ? `https://${id}.ijustus.com` : `http://127.0.0.1:${port}`]));
const RELAY = LIVE ? "https://relay.altruist.work" : "http://127.0.0.1:9110";
const CDP_PORT = 9335;

const [buildDir, ...rest] = LIVE ? [null, ...args] : args;
const option = (name) => rest[rest.indexOf(name) + 1];
if (!rest.includes("--chrome") || (!LIVE && (!buildDir || !rest.includes("--skill")))) {
  console.error("Usage: node tests/e2e/room.e2e.mjs <local build dir> --skill <skill dir> --chrome <chromium path>\n   or: node tests/e2e/room.e2e.mjs --live --chrome <chromium path> [--proxy <http proxy>]");
  process.exit(2);
}
const env = { ...process.env };
for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) delete env[name];

const children = [];
const tap = new Tap();
const check = (...args) => tap.check(...args);

async function main() {
  let relay = null;
  if (!LIVE) {
    const serve = path.join(path.resolve(option("--skill")), "scripts", "serve_site.mjs");
    const folders = await readdir(buildDir);
    for (const [id, port] of Object.entries(PORTS)) {
      if (!folders.includes(`127.0.0.1:${port}`)) throw new Error(`${buildDir} has no 127.0.0.1:${port} folder for ${id}`);
      children.push(spawn(process.execPath, [serve, path.join(buildDir, `127.0.0.1:${port}`), "--host", "127.0.0.1", "--port", String(port)], { env, stdio: "ignore" }));
    }
    const server = fileURLToPath(new URL("../../relay/server.mjs", import.meta.url));
    relay = spawn(process.execPath, [server, "--port", "9110", "--issuers", path.join(buildDir, "relay-issuers.json")], { env, stdio: "ignore" });
    children.push(relay);
    await Promise.all(Object.values(ORIGIN).map((origin) => waitFor(`${origin}/`)));
  }
  // The relay answers an unknown room with 404, which is enough to know it is up.
  for (let tries = 0; !(await fetch(`${RELAY}/v1/rooms/none00000`).then(() => true, () => false)); tries += 1) {
    if (tries > 75) throw new Error("The relay did not answer");
    await pause(200);
  }

  const profile = await mkdtemp(path.join(tmpdir(), "room-e2e-"));
  children.push(spawn(option("--chrome"), ["--headless=new", "--no-sandbox", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--no-first-run", ...(rest.includes("--native-ed25519") ? ["--enable-experimental-web-platform-features"] : []), ...(LIVE && rest.includes("--proxy") ? [`--proxy-server=${option("--proxy")}`] : []), "about:blank"], { env, stdio: "ignore" }));
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const browser = await Browser.connect(CDP_PORT);

  try {
    // The kitchen tablet opens a room; the others join from its links.
    const kitchen = await browser.open(`${ORIGIN.kitchen}/`, await browser.context());
    // The page names no server: the relay's host is a banned word once deployed.
    await kitchen.until(`/signed records/.test(document.querySelector("#room-line")?.textContent ?? "")`);
    const roomWords = await kitchen.text("#room-bar");
    check(!roomWords.includes(new URL(RELAY).host) && /7 days after the room's last record/.test(roomWords), "the room bar says what the server keeps and for how long, without naming its host", roomWords);
    await kitchen.click("Open a new room");
    await kitchen.until(`new URLSearchParams(location.search).get("room")`);
    const room = await kitchen.eval(`new URLSearchParams(location.search).get("room")`);
    const links = await kitchen.eval(`[...document.querySelectorAll("#room-links a")].map((a) => a.href)`);
    const linkTo = (origin) => links.find((link) => link.startsWith(`${origin}/?room=${room}&seat=`));
    const driverLink = `${ORIGIN.driver}/?room=${room}`;
    check(/^[a-z0-9]{10}$/.test(room) && linkTo(ORIGIN.shelter) && links.includes(driverLink), "the kitchen opens a room and links the other sites into it: each site with its seat, the driver with none", { room, links });

    const shelter = await browser.open(linkTo(ORIGIN.shelter), await browser.context());
    const driver = await browser.open(driverLink, await browser.context());
    const second = await browser.open(driverLink, await browser.context());
    await shelter.until(`document.querySelectorAll("#ask-kitchens input").length > 0`);
    check(!(await shelter.eval(`location.search`)).includes("seat="), "the seat leaves the shelter's address bar once kept", await shelter.eval(`location.search`));

    // A phone that knows the room but wasn't sent the shelter's link can't sign for the shelter.
    const uninvited = await browser.open(`${ORIGIN.shelter}/?room=${room}`, await browser.context());
    await uninvited.until(`document.querySelectorAll("#ask-kitchens input").length > 0`);
    await uninvited.click("Leave the request");
    await uninvited.until(`!document.querySelector("#ask-result").hidden`);
    check(/wasn't invited/.test(await uninvited.text("#ask-result")), "a shelter phone without the room's link for it can't sign for the shelter", await uninvited.text("#ask-result"));

    // The second driver asks to be told of new runs, and leaves the page open.
    await second.until(`Boolean(document.querySelector("#run-alerts"))`);
    await second.eval(`(() => { const box = document.querySelector("#run-alerts"); box.checked = true; box.dispatchEvent(new Event("change")); })()`, { gesture: true });
    await second.until(`/while this page is open/.test(document.querySelector("#alert-line").textContent)`);

    // The shelter asks; the kitchen's page shows the card with no window or paste between them.
    await shelter.click("Leave the request");
    await shelter.until(`!document.querySelector("#ask-result").hidden`);
    const asked = await shelter.text("#ask-result");
    check(/Kitchen[^.]*: left/.test(asked), "the shelter leaves its request with the kitchens through the room", asked);
    await kitchen.reload();
    await kitchen.until(`document.querySelector("#request-list")?.textContent.includes(${JSON.stringify(ORIGIN.shelter)})`, 20000);
    check(true, "the kitchen's tablet shows the shelter's request");
    // This kitchen writes a code on each bag.
    await kitchen.eval(`(() => { const box = document.querySelector("#bag-codes"); box.checked = true; box.dispatchEvent(new Event("change")); })()`);
    await kitchen.click("Offer Roasted vegetable trays");
    await kitchen.until(`document.querySelector("#shelf-status")?.textContent.startsWith("Offered Roasted vegetable trays to")`);
    check(true, "the kitchen offers a lot on the request");

    // The shelter sees the offer and expects it; both drivers see the open run.
    await shelter.reload();
    await shelter.until(`document.querySelector("#runs-list")?.textContent.includes("waiting for a driver")`, 20000);
    check(/Now expected/.test(await shelter.text("#runs-list")), "the shelter's phone sees the offer and expects it", await shelter.text("#runs-list"));
    await driver.reload();
    await driver.until(`document.querySelector("#runs-list")?.textContent.includes("Take roast-veg")`, 20000);
    // No reload: the open page finds the run itself and says so.
    await second.until(`document.title.startsWith("(1) ") && /^New run: roast-veg, 40 portions/.test(document.querySelector("#step-toast").textContent)`, 40000);
    check(await second.text("#runs-list").then((t) => t.includes("Take roast-veg")), "a driver who asked is told of the new run without reloading", await second.text("#step-toast"));
    check(true, "both driver phones see the open run");
    // Without Ed25519 in the browser, the page says it signs with its own code; with it, nothing.
    const signing = await driver.eval(`document.querySelector("#sign-line")?.textContent ?? ""`);
    check(rest.includes("--native-ed25519") ? signing === "" : /its own code/.test(signing), "the page says how this browser signs", signing);

    // The first phone takes it; the second, a moment late, is told and signs nothing.
    await driver.click("Take roast-veg");
    await driver.until(`/Step: accepted/.test(document.querySelector("#run-status").textContent)`);
    check(/doors see each step/.test(await driver.text("#run-status")), "the first driver takes the run and the room has it", await driver.text("#run-status"));
    check(/Pick up by \d{1,2}:\d{2}.*, or the run opens to other drivers/.test(await driver.text("#run-status")), "the driver is told when to pick up by", await driver.text("#run-status"));
    await second.eval(`document.querySelector("#run-status").textContent = ""`);
    await second.click("Take roast-veg");
    await second.until(`document.querySelector("#run-status").textContent !== ""`);
    const late = await second.text("#run-status");
    check(/Another phone holds this run/.test(late) && !(await second.eval(`document.querySelector("#record").value`)), "the second driver is told another phone holds it, and keeps no record", late);

    // At the door: the driver signs the code the tablet shows; the tablet hands over with
    // nothing pasted.
    await kitchen.click("Show a pickup code");
    const code = await kitchen.text("#door-code");
    await driver.eval(`document.querySelector("#run-status").textContent = ""; document.querySelector("#pickup-code").value = ${JSON.stringify(code)}`);
    await driver.click("Sign the pickup");
    await driver.until(`/Step: picked up/.test(document.querySelector("#run-status").textContent)`);

    // Mistakes on the way: a reading with no decimal point, and End pressed by a thumb.
    await driver.eval(`document.querySelector("#reading-temp").value = "630"`);
    await driver.click("Add the reading");
    await driver.until(`/can't be right/.test(document.querySelector("#run-status").textContent)`);
    check(/Did you mean 63 or 6.3\?/.test(await driver.text("#run-status")), "a reading of 630 °C asks what was meant and signs nothing", await driver.text("#run-status"));
    await driver.click("End this run on this phone");
    await driver.until(`/press End again within 10 seconds/.test(document.querySelector("#run-status").textContent)`);
    check(Boolean(await driver.eval(`document.querySelector("#record").value`)), "End pressed once on a run with food on it keeps the run", await driver.text("#run-status"));
    await kitchen.eval(`document.querySelector("#door-chain").value = ""; document.querySelector("#door-result").textContent = ""`);
    await kitchen.click("Check and hand over");
    await kitchen.until(`document.querySelector("#door-result").textContent !== ""`);
    const handed = await kitchen.text("#door-result");
    check(/^Hand over Roasted vegetable trays/.test(handed), "the tablet finds the run by its code and hands over", handed);
    const bag = /Write ([A-Z2-9]{4}) on the bag/.exec(handed)?.[1];
    check(Boolean(bag), "the tablet says which code to write on the bag", handed);

    // At the shelter: the run is in its list; it checks and signs received.
    await shelter.reload();
    await shelter.until(`[...document.querySelectorAll("#runs-list button")].some((b) => b.textContent.includes("Check roast-veg at the door"))`, 20000);
    await shelter.click("Check roast-veg at the door");
    await shelter.until(`/You can sign received/.test(document.querySelector("#arrive-result").textContent)`);
    check(!(await shelter.eval(`document.querySelector("#arrive-bag-row").hidden`)) && !(await shelter.text("#arrive-result")).includes(bag), "the shelter asks for the code on the bag, without showing it");
    // The wrong bag first: not signed.
    const wrong = bag === "AAAA" ? "BBBB" : "AAAA";
    await shelter.eval(`document.querySelector("#arrive-result").textContent = ""; document.querySelector("#arrive-bag").value = ${JSON.stringify(wrong)}`);
    await shelter.click("Sign received");
    await shelter.until(`document.querySelector("#arrive-result").textContent !== ""`);
    check(/isn't this lot's/.test(await shelter.text("#arrive-result")), "a bag with another code isn't signed for", await shelter.text("#arrive-result"));
    // The right bag, with 4 fewer portions than were sent.
    await shelter.eval(`document.querySelector("#arrive-result").textContent = ""; document.querySelector("#arrive-bag").value = ${JSON.stringify(bag.toLowerCase())}; document.querySelector("#arrive-counted").value = "36"`);
    await shelter.click("Sign received");
    await shelter.until(`document.querySelector("#arrive-result").textContent !== ""`);
    check(/36 portions, 4 fewer than sent\. .*see it in the room/.test(await shelter.text("#arrive-result")), "the shelter signs received with the portions it counted and sends it to the room", await shelter.text("#arrive-result"));
    let held = await (await fetch(`${RELAY}/v1/rooms/${room}/chains`)).json();
    check(held.ok && held.chains.length === 1 && held.chains[0].state === "received", "the relay holds one run, ended received", held.chains?.map((c) => c.state));
    // That night the lot is opened and found spoiled: one note, and the run stays received.
    await shelter.until(`[...document.querySelectorAll("#problem-list button")].some((b) => b.textContent.includes("Report a problem with roast-veg"))`, 20000);
    await shelter.eval(`document.querySelector("#problem-why").value = "spoiled"`);
    await shelter.click("Report a problem with roast-veg");
    await shelter.until(`!document.querySelector("#problem-result").hidden`);
    check(/Reported: spoiled\. The kitchen sees it/.test(await shelter.text("#problem-result")), "the shelter reports a problem found after receiving", await shelter.text("#problem-result"));
    held = await (await fetch(`${RELAY}/v1/rooms/${room}/chains`)).json();
    const last = held.chains?.[0]?.chain?.at(-1);
    check(held.chains?.[0]?.state === "received" && last?.event === "problem" && last.data.reason === "spoiled", "the relay holds the note on the received run", last);
    check(/Problem reported: spoiled/.test(await shelter.text("#runs-list")) && !(await shelter.text("#problem-list")).includes("Report a problem"), "the run shows the problem, and can't take a second one", await shelter.text("#runs-list"));
    await kitchen.reload();
    await kitchen.until(`document.querySelector("#ended-list")?.textContent.includes("roast-veg")`, 20000);
    const ended = await kitchen.text("#ended-list");
    check(/roast-veg: received at .*, 36 of 40 portions counted\. Problem found after: spoiled\./.test(ended), "the kitchen sees how the run ended: the count and the problem", ended);

    // Who's in: the kitchen sees the sites still waiting, and its own recovery code behind a button.
    await kitchen.until(`/Not in yet: .*Bakery/.test(document.querySelector("#room-in")?.textContent)`);
    check(/In this room: [^.]*Kitchen/.test(await kitchen.text("#room-in")) && /In this room: [^.]*Shelter/.test(await kitchen.text("#room-in")), "the room bar says which sites are in and which aren't yet", await kitchen.text("#room-in"));
    check(await kitchen.eval(`!document.querySelector("#recovery-code") && !/[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/.test(document.body.textContent)`), "the recovery code isn't on the page until asked for");
    await kitchen.click("Show this site's recovery code");
    const recovery = (await kitchen.text("#recovery-code")).match(/[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/)?.[0];
    check(Boolean(recovery), "the kitchen shows its recovery code when asked", await kitchen.text("#recovery-code"));

    // A lost bakery link: the kitchen makes a new one, and the old one stops working.
    const bakeryLink = linkTo(ORIGIN.bakery);
    await kitchen.click("Show this site's recovery code");
    await kitchen.until(`Boolean(document.querySelector("#room-reissue"))`);
    await kitchen.click("New links for");
    await kitchen.until(`/old links for those sites no longer work/.test(document.querySelector("#room-line").textContent)`);
    const fresh = await kitchen.eval(`[...document.querySelectorAll("#room-links a")].map((a) => a.href).find((href) => href.startsWith(${JSON.stringify(ORIGIN.bakery)}))`);
    check(fresh && fresh !== bakeryLink && fresh.includes("&seat="), "the kitchen makes a new link for a site not in yet", { bakeryLink, fresh });

    // The kitchen's tablet is lost: a new one takes the site over with the code.
    const tablet = await browser.open(`${ORIGIN.kitchen}/?room=${room}`, await browser.context());
    await tablet.until(`Boolean(document.querySelector("#takeover-code"))`);
    await tablet.eval(`(() => { document.querySelector("#takeover-code").value = "AAAA-BBBB-CCCC"; document.querySelector("#takeover").requestSubmit(); })()`);
    await tablet.until(`/recovery code/.test(document.querySelector("#room-line").textContent)`);
    check(/isn't the recovery code/.test(await tablet.text("#room-line")), "a wrong recovery code doesn't take the site", await tablet.text("#room-line"));
    await tablet.eval(`(() => { document.querySelector("#takeover-code").value = ${JSON.stringify(recovery.toLowerCase())}; document.querySelector("#takeover").requestSubmit(); })()`);
    await tablet.until(`/signs for this site now/.test(document.querySelector("#room-line").textContent)`);
    check(!/[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/.test(await tablet.text("#room-line")), "the new code isn't shown without a press", await tablet.text("#room-line"));
    await tablet.click("Show this site's recovery code");
    await tablet.until(`Boolean(document.querySelector("#recovery-code"))`);
    const newCode = (await tablet.text("#recovery-code")).match(/[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/)?.[0];
    check(newCode && newCode !== recovery, "a new tablet takes the kitchen over with its code and gets a new one", await tablet.text("#recovery-code"));
    await tablet.until(`/Kitchen changed phones/.test(document.querySelector("#room-who")?.textContent)`);
    check(true, "the room says the kitchen changed phones");
    await kitchen.eval(`location.reload()`);
    await kitchen.until(`Boolean(document.querySelector("#takeover-code"))`);
    check(true, "the old tablet no longer signs for the kitchen");

    // Another room sees none of it.
    const other = (await (await fetch(`${RELAY}/v1/rooms`, { method: "POST" })).json()).id;
    const stranger = await browser.open(`${ORIGIN.driver}/?room=${other}`, await browser.context());
    await stranger.until(`document.querySelector("#runs-list")?.textContent.includes("No open runs")`);
    check(true, "a phone in another room sees no runs");
    await shelter.eval(`location.href = ${JSON.stringify(`${ORIGIN.shelter}/?room=${other}`)}`);
    await shelter.until(`document.querySelector("#room-back")?.href.endsWith(${JSON.stringify(`?room=${room}`)})`);
    check(true, "a phone that opens another room's link is offered the way back to its room");

    // The relay goes away: the pages say so and keep working alone. (Not on the live relay.)
    if (relay) {
      relay.kill();
      await new Promise((resolve) => relay.once("exit", resolve));
      await stranger.click("Look again");
      await stranger.until(`/isn't answering/.test(document.querySelector("#room-line").textContent)`);
      check(true, "with the relay gone, the page says it works alone");
    }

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
