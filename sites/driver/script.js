// The driver's phone page. A volunteer driver takes a run from a receiver's record, signs
// each step with this phone's own key, and shows the record at each door. The phone's key is
// Ed25519 in IndexedDB and can't be exported, so a copied record can't sign the next step:
// at the donor's door it can't answer the one-time code.
//
// The phone makes a new key each evening. Records are public to the room, so one key kept for
// months would tie all of a volunteer's evenings together. A run keeps the key that accepted
// it until it ends, even past the evening's end.
//
// No location is ever taken: a checkpoint is a temperature the driver types. No names: the
// record names sites and this phone's public key, never a person. In a room, each signed step
// goes to the relay (relay-link.js), so the doors see it without a paste; the first phone to
// accept a run holds it. Out of a room, nothing leaves the phone unless the driver copies it.
import { Custody } from "./custody.js";
import { RelayLink } from "./relay-link.js";
import { RoomBar } from "./room-bar.js";

/**
 * The run this phone is on, kept in this browser, and the steps the driver signs.
 */
export class DriverRun {
  static KEY = "rescue-driver-run:v1";
  // The relay's lapse_minutes: a run accepted and not picked up in this time opens to others.
  static LAPSE_MINUTES = 30;

  /**
   * The words a driver can pick for a reroute, a loss or a short delivery. Fixed words, so no
   * name or story ends up in a record.
   */
  static REASONS = {
    rerouted: ["receiver_full", "receiver_closed", "no_answer", "other"],
    lost: ["spilled", "too_warm", "too_cold", "vehicle", "other"],
    short: ["spilled", "damaged_pack", "too_warm", "other"],
  };

  // An evening runs from 06:00 to 06:00 the next morning, this phone's time, so a late run
  // isn't cut in two at midnight.
  static EVENING_STARTS_HOUR = 6;

  /**
   * Where this phone's keys live, one per evening: IndexedDB in a browser, memory elsewhere.
   */
  static keyStores = new Map();

  static keyStore(name) {
    if (!DriverRun.keyStores.has(name)) {
      DriverRun.keyStores.set(name, globalThis.indexedDB ? Custody.browserKeyStore(name) : Custody.memoryKeyStore());
    }
    return DriverRun.keyStores.get(name);
  }

  /**
   * The evening a time falls in, as its local date ("2026-12-20").
   *
   * :param ms: The time, in milliseconds.
   * :return: The date the evening started on.
   */
  static evening(ms) {
    const day = new Date(ms - DriverRun.EVENING_STARTS_HOUR * 3600000);
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  }

  /**
   * The key this phone signs a run with: the key that accepted it, while the phone still has
   * it (tonight's, last evening's, or the one key an older page kept), else tonight's key.
   *
   * :param chain: The record, or null for a run not yet accepted.
   * :return: A promise of the key.
   */
  static async key(chain = null) {
    const nowMs = Custody.now();
    const tonight = DriverRun.keyStore(`driver:${DriverRun.evening(nowMs)}`);
    const accepted = Array.isArray(chain) ? chain.findLast((link) => link?.event === "accepted") : null;
    if (accepted) {
      for (const name of [`driver:${DriverRun.evening(nowMs - 24 * 3600000)}`, "driver"]) {
        const kept = await DriverRun.keyStore(name).get();
        if (kept?.public_x === accepted.key) {
          return kept;
        }
      }
    }
    return Custody.deviceKey(tonight);
  }

  /**
   * Storage for the run: this browser's localStorage, or memory when it is blocked.
   */
  static storage = null;

  static store() {
    if (!DriverRun.storage) {
      try {
        globalThis.localStorage.getItem(DriverRun.KEY);
        DriverRun.storage = globalThis.localStorage;
      } catch {
        const values = new Map();
        DriverRun.storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) };
      }
    }
    return DriverRun.storage;
  }

  /**
   * The current run's record, or null.
   *
   * :return: The chain.
   */
  static current() {
    try {
      const saved = JSON.parse(DriverRun.store().getItem(DriverRun.KEY) || "null");
      return Array.isArray(saved) ? saved : null;
    } catch {
      return null;
    }
  }

  static save(chain) {
    try {
      DriverRun.store().setItem(DriverRun.KEY, JSON.stringify(chain));
    } catch {
      // Storage blocked: the run lasts until the page closes.
    }
  }

  /**
   * What a record says, checked: where the food is from and going, and the step it's at.
   *
   * :param chain: The record.
   * :return: A promise of {ok: true, lot, from, to, safe_until, state, mine} or the refusal.
   */
  static async describe(chain) {
    const result = await Custody.verify(chain);
    if (!result.ok) {
      return result;
    }
    const key = await DriverRun.key(chain);
    return {
      ok: true,
      lot: chain[0].item_id,
      from: chain[0].issuer_origin,
      to: result.destination ?? result.offered_to,
      safe_until: chain[0].due_at,
      pickup_by: chain[0].pickup_by ?? null,
      state: result.state,
      portions_left: result.portions_left,
      ended: result.ended,
      last_at: result.last_at,
      mine: result.driver_key === key.public_x,
    };
  }

  /**
   * Take a run: check the record a receiver gives, then sign "accepted" with this phone.
   *
   * :param text: The record as JSON text.
   * :param to: The receiver's site, for a ticket that wasn't offered to one.
   * :return: A promise of describe()'s answer for the accepted run, or the refusal.
   */
  static async accept(text, to) {
    let chain = null;
    try {
      chain = JSON.parse(text);
    } catch {
      return { ok: false, code: "bad_chain", reason: "That isn't a run record. Copy the whole record from the receiver's page." };
    }
    // A bare ticket is a record with nothing after it yet.
    if (chain && !Array.isArray(chain) && typeof chain.slip_id === "string") {
      chain = [chain];
    }
    const before = await Custody.verify(chain);
    if (!before.ok) {
      return before;
    }
    if (before.state === "withdrawn") {
      return { ok: false, code: "withdrawn", reason: `The donor withdrew this lot (${before.ended?.reason}). Don't go: ask the receiver for another run.` };
    }
    if (before.state !== "ticket" && before.state !== "offered") {
      return { ok: false, code: "taken", reason: "Another phone has already accepted this run." };
    }
    if (Date.parse(chain[0].due_at) <= Custody.now()) {
      return { ok: false, code: "past_safe_until", reason: `This lot ended at ${App.clock(chain[0].due_at)}. Don't take the run.` };
    }
    const data = before.offered_to ? {} : { to: to };
    if (!before.offered_to && !/^https?:\/\/[^/]+$/.test(String(to))) {
      return { ok: false, code: "no_destination", reason: "This ticket wasn't offered to a receiver. Enter the receiver's site (for example https://shelter.ijustus.com)." };
    }
    return DriverRun.sign(chain, "accepted", data);
  }

  /**
   * Sign the next step of the current run with this phone's key.
   *
   * :param chain: The record so far.
   * :param event: "accepted", "picked_up", "checkpoint" or "rerouted".
   * :param data: The step's facts.
   * :return: A promise of describe()'s answer, or the refusal.
   */
  static async sign(chain, event, data) {
    // Taking a run signs with tonight's key; every later step with the key that took it.
    const key = await DriverRun.key(event === "accepted" ? null : chain);
    const next = await Custody.append(chain, event, data, key);
    const checked = await DriverRun.describe(next);
    if (!checked.ok) {
      return checked;
    }
    // In a room the relay must take the step first: if another phone holds the run, this
    // phone keeps nothing. With the relay down, the step stays on this phone.
    const sent = await RelayLink.push(next);
    if (sent.code === "conflict") {
      return { ok: false, code: "taken", reason: "Another phone holds this run now. This phone signed nothing." };
    }
    if (!sent.ok && sent.code !== "offline" && sent.code !== "no_room") {
      return { ok: false, code: sent.code, reason: `The relay refused this step: ${sent.reason}` };
    }
    DriverRun.save(next);
    return { ...checked, record: next, shared: sent.ok };
  }

  /**
   * The runs in this room a driver can take: offered, not yet safe-until, and either not
   * accepted or accepted by a phone that never picked up (lapsed).
   *
   * :return: A promise of a list of {id, lot, from, to, safe_until, lapsed}.
   */
  static async openRuns() {
    const out = [];
    for (const run of await RelayLink.runs(null)) {
      const open = run.state === "offered" || run.lapsed;
      if (open && Date.parse(run.chain[0].due_at) > Custody.now()) {
        out.push({ id: run.id, lot: run.chain[0].item_id, from: run.chain[0].issuer_origin, to: run.verified.offered_to ?? run.verified.destination, safe_until: run.chain[0].due_at, portions: run.verified.portions, lapsed: run.lapsed, double_offer: run.double_offer, chain: run.chain });
      }
    }
    return out;
  }

  /**
   * Take a run from the room. A lapsed run is taken from the link before the old acceptance.
   *
   * :param chain: The run's record from openRuns().
   * :return: A promise of the accepted run, or the refusal.
   */
  static async take(chain) {
    const accepted = chain.findIndex((link) => link.event === "accepted");
    return DriverRun.accept(JSON.stringify(accepted === -1 ? chain : chain.slice(0, accepted)), "");
  }

  /**
   * Bring this phone's run up to date from the room: a door's received or refused, the
   * donor's withdrawal, or another phone taking the run after this one let it lapse.
   *
   * :return: A promise of {ok: true, changed} or the refusal.
   */
  static async refresh() {
    const chain = DriverRun.current();
    if (!chain || !RelayLink.room()) {
      return { ok: true, changed: false };
    }
    const held = await RelayLink.pull(chain[0]);
    if (!held.ok) {
      return { ok: true, changed: false };
    }
    const mine = (await DriverRun.key(chain)).public_x;
    if (held.verified.driver_key && held.verified.driver_key !== mine) {
      DriverRun.clear();
      return { ok: false, code: "taken", reason: "This run lapsed and another phone took it. Nothing to carry." };
    }
    const ours = await Promise.all(chain.map((link) => Custody.hash(link)));
    const theirs = await Promise.all(held.chain.map((link) => Custody.hash(link)));
    if (held.chain.length > chain.length && ours.every((h, i) => h === theirs[i])) {
      DriverRun.save(held.chain);
      return { ok: true, changed: true };
    }
    return { ok: true, changed: false };
  }

  /**
   * At the donor's door: sign the code the door shows.
   *
   * :param code: The door's one-time code.
   * :return: A promise of the run, or the refusal.
   */
  static async pickUp(code) {
    const chain = DriverRun.current();
    if (!chain) {
      return { ok: false, code: "no_run", reason: "Take a run first." };
    }
    if (!/^[A-Za-z0-9_-]{16,}$/.test(String(code).trim())) {
      return { ok: false, code: "bad_code", reason: "Type the code exactly as the door shows it." };
    }
    // A wrong code can be signed again: replace an earlier pickup rather than adding a second.
    const base = chain[chain.length - 1].event === "picked_up" ? chain.slice(0, -1) : chain;
    return DriverRun.sign(base, "picked_up", { challenge: String(code).trim() });
  }

  /**
   * On the way: a temperature reading the driver types (this demo's rule, not food-safety
   * advice). No location.
   *
   * :param tempC: Degrees Celsius.
   * :return: A promise of the run, or the refusal.
   */
  static async reading(tempC) {
    const chain = DriverRun.current();
    // Phones type 4,5 in some languages and a typographic minus on some keyboards.
    const t = Number(String(tempC).trim().replace(",", ".").replace("\u2212", "-"));
    if (!chain) {
      return { ok: false, code: "no_run", reason: "Take a run first." };
    }
    if (String(tempC).trim() === "" || !Number.isFinite(t)) {
      return { ok: false, code: "bad_reading", reason: "Type the temperature in °C, for example 4 or 63." };
    }
    if (t < -30 || t > 100) {
      // Most often a missed decimal point: 400 for 4.0 or 40.0.
      const guesses = [t / 10, t / 100].filter((g) => g >= -30 && g <= 100 && Math.abs(g) >= 0.5).map((g) => String(Math.round(g * 10) / 10));
      return { ok: false, code: "bad_reading", reason: `${t} °C can't be right.${guesses.length ? ` Did you mean ${guesses.join(" or ")}?` : ""} Type the temperature in °C, for example 4 or 63.` };
    }
    return DriverRun.sign(chain, "checkpoint", { temp_c: t, source: "manual" });
  }

  /**
   * Take the food somewhere else when the receiver can't take it.
   *
   * :param to: The new receiver's site.
   * :param reason: Why, in a few words.
   * :return: A promise of the run, or the refusal.
   */
  static async reroute(to, reason) {
    const chain = DriverRun.current();
    if (!chain) {
      return { ok: false, code: "no_run", reason: "Take a run first." };
    }
    if (!/^https?:\/\/[^/]+$/.test(String(to))) {
      return { ok: false, code: "no_destination", reason: "Enter the new receiver's site, for example https://pantry.ijustus.com." };
    }
    if (!DriverRun.REASONS.rerouted.includes(reason)) {
      return { ok: false, code: "bad_reason", reason: `Pick why: ${DriverRun.REASONS.rerouted.join(", ")}.` };
    }
    return DriverRun.sign(chain, "rerouted", { to: to, reason: reason });
  }

  /**
   * The lot is lost on the way: spilled, too warm or cold to serve, or the car broke down.
   * The record ends here, and the receiver sees why instead of waiting.
   *
   * :param reason: One of REASONS.lost.
   * :return: A promise of the run, or the refusal.
   */
  static async lose(reason) {
    const chain = DriverRun.current();
    if (!chain) {
      return { ok: false, code: "no_run", reason: "Take a run first." };
    }
    if (!DriverRun.REASONS.lost.includes(reason)) {
      return { ok: false, code: "bad_reason", reason: `Pick what happened: ${DriverRun.REASONS.lost.join(", ")}.` };
    }
    return DriverRun.sign(chain, "lost", { reason: reason });
  }

  /**
   * Part of the lot is lost on the way: say how many portions are left.
   *
   * :param portionsLeft: Whole portions still good, at least 1.
   * :param reason: One of REASONS.short.
   * :return: A promise of the run, or the refusal.
   */
  static async short(portionsLeft, reason) {
    const chain = DriverRun.current();
    const left = Number(portionsLeft);
    if (!chain) {
      return { ok: false, code: "no_run", reason: "Take a run first." };
    }
    if (!Number.isInteger(left) || left < 1) {
      return { ok: false, code: "bad_portions", reason: "Type how many whole portions are still good. If none are, record the lot as lost." };
    }
    if (!DriverRun.REASONS.short.includes(reason)) {
      return { ok: false, code: "bad_reason", reason: `Pick what happened: ${DriverRun.REASONS.short.join(", ")}.` };
    }
    return DriverRun.sign(chain, "short", { portions_left: left, reason: reason });
  }

  /**
   * End this run on this phone. The record stays wherever it was copied.
   */
  static clear() {
    try {
      DriverRun.store().removeItem(DriverRun.KEY);
    } catch {
      // Nothing kept.
    }
  }
}

/**
 * Tell the driver when a new run opens in the room, while this page is open on the phone. No
 * push server: the page looks every 15 seconds, and a new run shows as a notification (where
 * the phone allows one), a buzz, a short tone, the tab's title and the bar at the bottom.
 * Closed, the page can't tell anyone, and it says so.
 */
export class RunAlert {
  static KEY = "rescue-driver-alerts:v1";

  // Runs already seen, so each is told once. A lapsed run is a new chance, so it's told again.
  static seen = new Set();
  static started = false;
  static audio = null;

  static mark(run) {
    return `${run.id}:${run.lapsed ? "lapsed" : "open"}`;
  }

  static on() {
    try {
      return DriverRun.store().getItem(RunAlert.KEY) === "on";
    } catch {
      return false;
    }
  }

  /**
   * Turn alerts on or off. Turning on asks the phone for notifications; a no still leaves the
   * buzz, tone and title.
   *
   * :param on: True to tell.
   * :return: A promise of {ok: true, alerts, line}.
   */
  static async set(on) {
    try {
      on ? DriverRun.store().setItem(RunAlert.KEY, "on") : DriverRun.store().removeItem(RunAlert.KEY);
    } catch {
      // Storage blocked: on until the page closes.
    }
    let allowed = false;
    if (on && globalThis.Notification) {
      try {
        allowed = (await Notification.requestPermission()) === "granted";
      } catch {
        allowed = false;
      }
      try {
        // The tone needs a tap to start; this is the tap.
        RunAlert.audio ??= new AudioContext();
      } catch {
        RunAlert.audio = null;
      }
    }
    return { ok: true, alerts: on, line: RunAlert.line(on, allowed) };
  }

  static line(on, allowed) {
    if (!on) {
      return "New runs aren't announced. Look again to see them.";
    }
    const how = allowed ? "a notification, a buzz and a tone" : "a buzz, a tone and the tab's title (this phone said no to notifications)";
    return `New runs in this room are announced with ${how}, while this page is open. Close it, and nothing tells you.`;
  }

  /**
   * The runs not told yet. The first look only learns what is already open.
   *
   * :param runs: openRuns()'s list.
   * :return: The new runs.
   */
  static fresh(runs) {
    const fresh = RunAlert.started ? runs.filter((run) => !RunAlert.seen.has(RunAlert.mark(run))) : [];
    RunAlert.started = true;
    for (const run of runs) {
      RunAlert.seen.add(RunAlert.mark(run));
    }
    return fresh;
  }

  /**
   * Tell the driver about new runs, unless alerts are off or this phone is already on a run.
   *
   * :param runs: openRuns()'s list.
   * :return: The runs told.
   */
  static async tell(runs) {
    const fresh = RunAlert.fresh(runs);
    const busy = DriverRun.current() && !["received", "refused", "lost", "withdrawn"].includes((await Custody.verify(DriverRun.current())).state);
    if (!fresh.length || !RunAlert.on() || busy) {
      return [];
    }
    const text = fresh.length === 1 ? `New run: ${fresh[0].lot}${fresh[0].portions ? `, ${fresh[0].portions} portions` : ""}, from ${fresh[0].from} to ${fresh[0].to}.` : `${fresh.length} new runs in this room.`;
    globalThis.document && (document.title = `(${fresh.length}) ${document.title.replace(/^\(\d+\) /, "")}`);
    globalThis.navigator?.vibrate?.([200, 100, 200]);
    RunAlert.tone();
    if (globalThis.Notification?.permission === "granted") {
      try {
        // Android only shows one through the page's service worker.
        const worker = await globalThis.navigator?.serviceWorker?.getRegistration?.();
        worker ? await worker.showNotification("A run is open", { body: text, tag: "rescue-run" }) : new Notification("A run is open", { body: text, tag: "rescue-run" });
      } catch {
        // The buzz, tone and title still tell.
      }
    }
    return fresh.map((run) => ({ ...run, text: text }));
  }

  static tone() {
    const audio = RunAlert.audio;
    if (!audio) {
      return;
    }
    try {
      const beep = audio.createOscillator();
      beep.frequency.value = 880;
      beep.connect(audio.destination);
      beep.start();
      beep.stop(audio.currentTime + 0.25);
    } catch {
      // No tone.
    }
  }
}

/**
 * The page: buttons for each step, and the record to show at each door.
 */
class App {
  static start() {
    App.on("accept-button", () => DriverRun.accept(App.value("accept-record"), App.value("accept-to").trim()));
    App.on("pickup-button", () => DriverRun.pickUp(App.value("pickup-code")));
    App.on("reading-button", () => DriverRun.reading(App.value("reading-temp")));
    App.on("reroute-button", () => DriverRun.reroute(App.value("reroute-to").trim(), App.value("reroute-why")));
    App.on("short-button", () => DriverRun.short(App.value("short-left"), App.value("short-why")));
    App.on("lost-button", () => DriverRun.lose(App.value("lost-why")));
    for (const [id, words] of [["reroute-why", DriverRun.REASONS.rerouted], ["short-why", DriverRun.REASONS.short], ["lost-why", DriverRun.REASONS.lost]]) {
      document.getElementById(id)?.append(...words.map((word) => new Option(word.replace(/_/g, " "), word)));
    }
    App.on("copy-button", async () => {
      try {
        await navigator.clipboard.writeText(App.value("record"));
        return { ok: true, copied: true };
      } catch {
        return { ok: false, reason: "Couldn't copy. Select the record and copy it yourself." };
      }
    });
    App.on("clear-button", async () => {
      // Ending a run the phone holds is hard to undo: the record then stays only where it was
      // copied. So once the run is accepted, End asks to be pressed again.
      // The second press counts only 1 to 10 seconds after the first, so a double tap doesn't.
      const since = Date.now() - App.endAsked;
      const chain = DriverRun.current();
      const run = chain ? await DriverRun.describe(chain) : null;
      const holding = run?.ok && ["accepted", "picked_up", "checkpoint", "rerouted", "short"].includes(run.state);
      if (holding && !(since >= 1000 && since <= 10000)) {
        if (since > 10000) {
          App.endAsked = Date.now();
        }
        return { ok: false, code: "press_again", reason: run.state === "accepted" ? "This phone holds this run until pickup. Wait a second, then press End again within 10 seconds to drop it here; the record then stays only where it was copied." : "This phone carries food on this run. Wait a second, then press End again within 10 seconds to end it here; the record then stays only where it was copied." };
      }
      App.endAsked = 0;
      DriverRun.clear();
      return { ok: true, cleared: true };
    });
    App.on("runs-button", () => App.showRuns());
    const alerts = document.getElementById("run-alerts");
    if (alerts) {
      alerts.checked = RunAlert.on();
      document.getElementById("alert-line").textContent = RunAlert.line(alerts.checked, globalThis.Notification?.permission === "granted");
      alerts.addEventListener("change", async () => {
        document.getElementById("alert-line").textContent = (await RunAlert.set(alerts.checked)).line;
      });
    }
    globalThis.navigator?.serviceWorker?.register?.("sw.js").catch(() => {});
    globalThis.addEventListener?.("focus", () => (document.title = document.title.replace(/^\(\d+\) /, "")));
    RoomBar.start(() => App.showRuns());
    App.show({ ok: true }, false);
    App.showRuns();
    setInterval(async () => {
      const fresh = await DriverRun.refresh();
      if (fresh.changed || !fresh.ok) {
        App.show(fresh);
      }
      if (RunAlert.on() && RelayLink.room()) {
        await App.showRuns();
      }
      RoomBar.draw();
    }, 15000);
  }

  /**
   * List the runs open in this room, each with a Take button.
   *
   * :return: A promise of {ok: true}.
   */
  static async showRuns() {
    const list = document.getElementById("runs-list");
    if (!list) {
      return { ok: true };
    }
    const runs = await DriverRun.openRuns();
    const told = await RunAlert.tell(runs);
    if (told.length) {
      App.flash(document.getElementById("step-toast"), told[0].text, false);
    }
    RoomBar.draw();
    list.replaceChildren();
    if (!runs.length) {
      const li = document.createElement("li");
      li.textContent = RelayLink.room() ? "No open runs in this room right now." : "Join a room to see open runs, or paste a record below.";
      list.append(li);
    }
    for (const run of runs) {
      const li = document.createElement("li");
      li.textContent = `${run.lot}${run.portions ? `, ${run.portions} portions` : ""}: from ${run.from} to ${run.to}, ends ${App.clock(run.safe_until)}.${run.lapsed ? " The last driver didn't pick it up." : ""}${run.double_offer ? " The donor offered this lot to another site too: the door may say it's already collected." : ""} `;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `Take ${run.lot}`;
      button.addEventListener("click", async () => {
        await App.show(await DriverRun.take(run.chain));
        await App.showRuns();
      });
      li.append(button);
      list.append(li);
    }
    return { ok: true };
  }

  // When End was first pressed on a run this phone holds.
  static endAsked = 0;
  static flashTimer = 0;

  static value(id) {
    return document.getElementById(id)?.value ?? "";
  }

  static on(id, action) {
    document.getElementById(id)?.addEventListener("click", async () => App.show(await action()));
  }

  /**
   * Show the run and what the last step did.
   *
   * :param result: The last step's answer.
   * :param toast: Whether to repeat it in the bar at the bottom: yes after a step, not when
   *     the page first opens, where the status is already on screen.
   */
  static async show(result, toast = true) {
    const chain = DriverRun.current();
    const run = chain ? await DriverRun.describe(chain) : null;
    const status = document.getElementById("run-status");
    status.classList.toggle("bad", !result.ok);
    if (!result.ok) {
      status.textContent = `Not done: ${result.reason}`;
    } else if (result.copied) {
      status.textContent = "Record copied. Paste it at the door.";
    } else if (!run) {
      status.textContent = "No run on this phone. Paste a record from a receiver to take one.";
    } else if (!run.ok) {
      status.textContent = `This phone's record doesn't check: ${run.reason}`;
    } else {
      const steps = { offered: "offered", accepted: "accepted: go to the donor", picked_up: "picked up: on the way", checkpoint: "on the way", rerouted: "rerouted", short: "on the way, short", received: "received", refused: "refused", lost: "lost", withdrawn: "withdrawn by the donor" };
      const left = run.portions_left ? ` ${run.portions_left} portions left.` : "";
      const why = run.ended?.reason ? ` (${run.ended.reason.replace(/_/g, " ")})` : "";
      const sent = RelayLink.room() ? (RelayLink.status === "shared" ? " The doors see each step." : " Not sent yet: copy the record for the door.") : "";
      let due = "";
      if (run.state === "accepted" && RelayLink.room() && run.last_at) {
        const by = Date.parse(run.last_at) + DriverRun.LAPSE_MINUTES * 60000;
        due = !Number.isFinite(by) ? "" : by > Date.now() ? ` Pick up by ${new Date(by).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, or the run opens to other drivers.` : " The pickup time has passed: another driver may take this run.";
      }
      status.textContent = `${run.lot} from ${run.from} to ${run.to}. Ends ${App.clock(run.safe_until)}. Step: ${steps[run.state] ?? run.state}${why}.${left}${due}${sent}`;
    }
    document.getElementById("record").value = chain ? JSON.stringify(chain) : "";
    // The status sits at the top; the buttons are far below it on a phone. Screen readers
    // hear the status, so the bar at the bottom repeats it for the eye only.
    const bar = document.getElementById("step-toast");
    if (bar && toast) {
      App.flash(bar, status.textContent, !result.ok);
    }
  }

  /**
   * Show a line in the bar at the bottom for a few seconds. A tap hides it sooner, so it never
   * sits over the page.
   *
   * :param bar: The bar.
   * :param text: The line.
   * :param bad: Whether it says a step failed.
   */
  static flash(bar, text, bad) {
    bar.textContent = text;
    bar.classList.toggle("bad", bad);
    bar.hidden = false;
    bar.onclick = () => (bar.hidden = true);
    clearTimeout(App.flashTimer);
    App.flashTimer = setTimeout(() => (bar.hidden = true), 8000);
  }

  /**
   * Write a record's time as a person reads it: the hour and minute, in UTC like the record.
   *
   * :param iso: The time as the record writes it.
   * :return: For example "13:46 UTC", or the text as given when it isn't a time.
   */
  static clock(iso) {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(11, 16)} UTC` : String(iso);
  }
}

if (typeof window !== "undefined") {
  App.start();
}
