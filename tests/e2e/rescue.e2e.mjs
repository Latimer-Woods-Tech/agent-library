// Browser end-to-end check of the food-rescue sites, each on its own origin, with no model.
// It drives the real pages and the real action bridge in headless Chromium: a receiver leaves a
// standing request with the kitchen in a confirmation window, the kitchen's page offers a lot,
// the receiver collects the signed ticket and checks it. It also tries the things that must
// fail: a card read by another receiver, a caller the kitchen doesn't list, a tampered ticket.
//
// Build the local sites first, on ports 9100 to 9108 in the build's site order:
//   node scripts/build-deployment.mjs <dir> --skill <skill dir> --home 127.0.0.1:9100
//        --desk 127.0.0.1:9101 ... --pantry 127.0.0.1:9107 --driver 127.0.0.1:9108 --scheme http
// Then (Node.js 22 or newer):
//   node tests/e2e/rescue.e2e.mjs <dir> --skill <skill dir> --chrome <chromium path>
// Chromium runs headless without its sandbox: this is a test of our pages, on our own machine.
// It runs Chromium as a phone would: on a Chromium without Ed25519 in WebCrypto (before 137,
// 131 here) the pages sign and check with their fallback (ed25519.js). --native-ed25519 turns
// on experimental web platform features, which gives 131 its own Ed25519 instead.
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Browser, Tap, pause, phoneChecks, waitFor } from "./harness.mjs";

const PORTS = { home: 9100, desk: 9101, mimir: 9102, reference: 9103, kitchen: 9104, bakery: 9105, shelter: 9106, pantry: 9107, driver: 9108 };
const ORIGIN = Object.fromEntries(Object.entries(PORTS).map(([id, port]) => [id, `http://127.0.0.1:${port}`]));
const CDP_PORT = 9334;

const [buildDir, ...rest] = process.argv.slice(2);
const option = (name) => rest[rest.indexOf(name) + 1];
if (!buildDir || !rest.includes("--skill") || !rest.includes("--chrome")) {
  console.error("Usage: node tests/e2e/rescue.e2e.mjs <local build dir> --skill <skill dir> --chrome <chromium path>");
  process.exit(2);
}
// Local servers and Chrome must not go through a proxy.
const env = { ...process.env };
for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) delete env[name];

const children = [];
const tap = new Tap();
const check = (...args) => tap.check(...args);

/**
 * Call one of a site's bridge actions from a caller's page, the way the runtime does: a
 * hidden frame for reads, else the visitor opens the site's own window. A separate copy of
 * the runtime module (the query string) keeps the page's chat prompt out of it.
 *
 * :param browser: The browser.
 * :param caller: The calling page.
 * :param site: The site id whose bridge is called.
 * :param name: The action.
 * :param args: Its arguments.
 * :param options: window (open the site's window), confirm (click its confirmation).
 * :return: {ok: true, value} or {ok: false, error}.
 */
async function bridgeCall(browser, caller, site, name, args, { window = false, confirm = false } = {}) {
  const url = `${ORIGIN[site]}/bridge/action-bridge.html`;
  const since = browser.created.length;
  await caller.eval(`window.__e2e = (async () => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js?e2e");
    const client = new ActionBridgeClient(${JSON.stringify(url)}, "e2e");
    try {
      await client.connect(${window});
      return { ok: true, value: await client.request("execute", { name: ${JSON.stringify(name)}, args: ${JSON.stringify(args)}, requestId: crypto.randomUUID(), slyData: {} }) };
    } catch (error) {
      return { ok: false, error: String(error.message || error) };
    } finally {
      client.dispose();
    }
  })(); true`);
  if (window) {
    await caller.click("Open action site");
    const popup = await browser.popup(since);
    if (confirm) await popup.click("Confirm actions");
  }
  return caller.eval("window.__e2e");
}

async function main() {
  const skill = path.resolve(option("--skill"));
  const serve = path.join(skill, "scripts", "serve_site.mjs");
  const folders = await readdir(buildDir);
  for (const [id, port] of Object.entries(PORTS)) {
    const folder = folders.find((name) => name === `127.0.0.1:${port}`);
    if (!folder) throw new Error(`${buildDir} has no 127.0.0.1:${port} folder for ${id}`);
    children.push(spawn(process.execPath, [serve, path.join(buildDir, folder), "--host", "127.0.0.1", "--port", String(port)], { env, stdio: "ignore" }));
  }
  await Promise.all(Object.values(ORIGIN).map((origin) => waitFor(`${origin}/`)));

  const profile = await mkdtemp(path.join(tmpdir(), "rescue-e2e-"));
  children.push(spawn(option("--chrome"), ["--headless=new", "--no-sandbox", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--no-first-run", ...(rest.includes("--native-ed25519") ? ["--enable-experimental-web-platform-features"] : []), "about:blank"], { env, stdio: "ignore" }));
  await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const browser = await Browser.connect(CDP_PORT);

  try {
    const shelter = await browser.open(`${ORIGIN.shelter}/`);
    const pantry = await browser.open(`${ORIGIN.pantry}/`);
    const mimir = await browser.open(`${ORIGIN.mimir}/`);

    // A hidden-frame read works across origins.
    const lots = await bridgeCall(browser, shelter, "kitchen", "get_lots", {});
    check(lots.ok && lots.value?.items?.length > 0, "shelter reads the kitchen's lots through a hidden frame", lots);

    // A write needs the kitchen's own window and the visitor's confirmation there.
    const until = new Date(Date.now() + 3 * 3600000).toISOString();
    const receiverKey = await shelter.eval(`(async () => { const { Intake } = await import("/intake.js"); return Intake.receiverKey(); })()`);
    const left = await bridgeCall(browser, shelter, "kitchen", "leave_request", { takes: ["hot"], portions: 30, min_minutes_left: 60, until, receiver_key: receiverKey }, { window: true, confirm: true });
    check(left.ok && left.value?.ok, "shelter leaves a standing request in the kitchen's window", left);
    check(left.value?.card?.from === ORIGIN.shelter, "the kitchen stamps the card with the shelter's own origin", left.value?.card);

    const framed = await bridgeCall(browser, shelter, "kitchen", "leave_request", { takes: ["hot"], portions: 30, min_minutes_left: 60, until });
    check(!framed.ok && /confirmation window/.test(framed.error), "a write through a hidden frame is refused", framed);

    const stranger = await bridgeCall(browser, mimir, "kitchen", "leave_request", { takes: ["hot"], portions: 30, min_minutes_left: 60, until }, { window: true });
    check(!stranger.ok && /not exposed/.test(stranger.error), "a site the kitchen doesn't list can't leave a card", stranger);

    // The kitchen's own page shows the card and offers a lot that fits.
    const kitchen = await browser.open(`${ORIGIN.kitchen}/`);
    await kitchen.until(`document.querySelector("#request-list")?.textContent.includes(${JSON.stringify(ORIGIN.shelter)})`);
    check(true, "the kitchen's page lists the shelter's card");
    // Each open lot's gone reason sits on its own labelled line with "Mark gone", not beside Claim.
    const lotCards = await kitchen.eval(`[...document.querySelectorAll("#catalog-list > li")].filter((li) => li.querySelector("select")).map((li) => {
      const select = li.querySelector("select"), claim = [...li.querySelectorAll("button")].find((b) => b.textContent.startsWith("Claim "));
      const row = select.closest(".gone-row");
      return { row: !!row, label: select.closest("label")?.firstChild?.textContent ?? "", mark: !!row?.querySelector("button")?.textContent.startsWith("Mark "),
        apart: !!claim && !row?.contains(claim) && claim.getBoundingClientRect().bottom <= select.getBoundingClientRect().top };
    })`);
    check(lotCards.length > 0 && lotCards.every((c) => c.row && c.label === "Gone because " && c.mark && c.apart), "each lot's gone reason is labelled and grouped with Mark gone, below Claim", lotCards);
    await kitchen.click("Offer Roasted vegetable trays");
    // The kitchen's own status line, not the card's "Offered: nothing yet".
    await kitchen.until(`document.querySelector("#shelf-status")?.textContent.startsWith("Offered Roasted vegetable trays to")`);
    check(true, "the kitchen's page offers a lot on the card");

    // The shelter collects its offer; the fridge sees none of it.
    const offers = await bridgeCall(browser, shelter, "kitchen", "get_offers", {}, { window: true });
    check(offers.ok && offers.value?.offers?.length === 1, "shelter collects exactly one offer in the kitchen's window", offers);
    const theirs = await bridgeCall(browser, pantry, "kitchen", "get_offers", {}, { window: true });
    check(theirs.ok && theirs.value?.request === null && theirs.value?.offers?.length === 0, "the fridge can't read the shelter's card or offers", theirs);

    const ticket = offers.value?.offers?.[0];
    const verdict = await shelter.eval(`(async () => { const { Intake } = await import("/intake.js?e2e"); const r = await Intake.checkTicket(${JSON.stringify(ticket)}); return { ok: r.ok, state: r.state, detail: r.detail }; })()`);
    check(verdict.ok && verdict.state === "verified", "the shelter verifies the offered ticket against the kitchen's published key", verdict);

    const tampered = { ...ticket, due_at: new Date(Date.parse(ticket.due_at) + 3600000).toISOString() };
    const refused = await shelter.eval(`(async () => { const { Intake } = await import("/intake.js?e2e"); const r = await Intake.checkTicket(${JSON.stringify(tampered)}); return { ok: r.ok, state: r.state, detail: r.detail }; })()`);
    check(!refused.ok, "the shelter refuses a ticket with a later safe-until time written in", refused);

    // At the kitchen's door, with the driver's own phone page: it accepts the run with its own
    // key, then signs the code the door shows.
    const chain = offers.value?.custody?.[0];
    const driver = await browser.open(`${ORIGIN.driver}/`);
    const driverStep = async (button, fields) => {
      await driver.eval(`document.querySelector("#run-status").textContent = ""; ${Object.entries(fields).map(([id, value]) => `document.querySelector("#${id}").value = ${JSON.stringify(value)};`).join(" ")}`);
      await driver.click(button);
      await driver.until(`document.querySelector("#run-status").textContent !== ""`);
      return { status: await driver.eval(`document.querySelector("#run-status").textContent`), record: JSON.parse(await driver.eval(`document.querySelector("#record").value || "null"`)) };
    };
    const doorCheck = async (record) => {
      await kitchen.eval(`document.querySelector("#door-chain").value = ${JSON.stringify(JSON.stringify(record))}`);
      await kitchen.eval(`document.querySelector("#door-result").textContent = ""`);
      await kitchen.click("Check and hand over");
      await kitchen.until(`document.querySelector("#door-result").textContent !== ""`);
      return kitchen.eval(`document.querySelector("#door-result").textContent`);
    };
    check(Array.isArray(chain) && chain[1]?.event === "offered" && chain[1]?.data?.to === ORIGIN.shelter, "the offer carries a chain the kitchen signed, to the shelter", chain);
    check(chain?.[1]?.data?.to_key === receiverKey, "the kitchen signs the shelter's receiver key into the offer", chain?.[1]?.data);
    const accepted = await driverStep("Accept this run", { "accept-record": JSON.stringify(chain) });
    check(/Step: accepted/.test(accepted.status) && accepted.record?.at(-1)?.event === "accepted", "the driver's phone checks the record and accepts the run", accepted.status);
    await kitchen.click("Show a pickup code");
    const code = await kitchen.eval(`document.querySelector("#door-code").textContent`);
    const picked = await driverStep("Sign the pickup", { "pickup-code": code });
    const handed = await doorCheck(picked.record);
    check(/^Hand over Roasted vegetable trays/.test(handed), "the door hands over the lot to the phone that signed its code", handed);
    await kitchen.click("Show a pickup code");
    const twice = await doorCheck(picked.record);
    check(/Don't hand over/.test(twice) && /code this door is showing/.test(twice), "a copied record can't answer a new code", twice);
    const again = await driverStep("Sign the pickup", { "pickup-code": await kitchen.eval(`document.querySelector("#door-code").textContent`) });
    check(/already been collected/.test(await doorCheck(again.record)), "the same lot leaves the door only once");
    const reading = await driverStep("Add the reading", { "reading-temp": "63" });
    check(/Step: on the way/.test(reading.status) && reading.record?.at(-1)?.data?.temp_c === 63, "the driver's phone adds a signed reading on the way", reading.status);
    const collected = await kitchen.eval(`(async () => { const { Stock } = await import("/stock.js?e2e"); return Stock.availability("roast-veg")?.code ?? null; })()`);
    check(collected === "collected", "a lot handed over at the door can't be claimed again tonight", collected);

    // At the receiver's door: the record is checked and signed with the receiver's own key.
    const arrive = async (page, record) => {
      await page.eval(`document.querySelector("#arrive-result").textContent = ""; document.querySelector("#arrive-record").value = ${JSON.stringify(JSON.stringify(record))}`);
      await page.click("Check the record");
      await page.until(`document.querySelector("#arrive-result").textContent !== ""`);
      return page.eval(`document.querySelector("#arrive-result").textContent`);
    };
    const misdelivered = await arrive(pantry, reading.record);
    check(/Not ours to sign/.test(misdelivered) && /going to/.test(misdelivered), "the fridge won't sign for a run going to the shelter", misdelivered);
    const forged = await driver.eval(`(async () => { const { Custody } = await import("/custody.js"); const puppet = await Custody.newDeviceKey(); const chain = await Custody.append(${JSON.stringify(reading.record)}, "received", { site: ${JSON.stringify(ORIGIN.shelter)} }, puppet); return (await Custody.verify(chain)).code; })()`);
    check(forged === "wrong_signer", "a driver's second device can't sign the shelter's receipt", forged);
    const seen = await arrive(shelter, reading.record);
    check(/You can sign received/.test(seen) && /63 °C/.test(seen), "the shelter checks the driver's record and its readings", seen);
    await shelter.eval(`document.querySelector("#arrive-result").textContent = ""`);
    await shelter.click("Sign received");
    await shelter.until(`document.querySelector("#arrive-result").textContent !== ""`);
    const signed = JSON.parse(await shelter.eval(`document.querySelector("#arrive-signed").value || "null"`));
    check(signed?.at(-1)?.event === "received" && signed.at(-1).data?.site === ORIGIN.shelter, "the shelter signs received with its own key", signed?.at(-1));
    check(/already ended: received/.test(await arrive(shelter, signed)), "a received run can't be signed again");

    // Every page on a 390px phone, as a first-time visitor opens it: nothing scrolls sideways,
    // the page never calls food safe, and every control is big enough for a thumb.
    for (const id of Object.keys(PORTS)) {
      const fresh = await browser.open(`${ORIGIN[id]}/`, await browser.context());
      await pause(1500);
      await phoneChecks(fresh, check, id, { taps: true });
      if (["kitchen", "bakery", "shelter", "pantry", "desk", "mimir", "reference"].includes(id)) {
        check(await fresh.eval(`document.querySelector("#ns-input")?.getAttribute("aria-label")?.length > 0`), `${id}: the message box has a name a screen reader says`);
        check(await fresh.eval(`document.querySelector("details.key-settings")?.open === false`), `${id}: the key settings start closed`);
      }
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
