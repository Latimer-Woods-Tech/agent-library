// The page around the city (city.js): the map, the clock, being one party, the ledger, a run's
// chain, the trouble panel, the counters and the invariants. Every verdict shown here comes
// from the city's ledger or from the protocol's own checks; this file decides none.
import { City, AVENUES, STREETS, DISTRICTS, GRID, FORGER_ACTS, REASONS, HOUR, MIN, clockText } from "./city.js";
import { placeLabels } from "./map-labels.js";
import { Break } from "./break.js";

const SVG = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);
const X = (x) => 90 + x * 80;
const Y = (y) => 90 + y * 80;
const GLYPH = { kitchen: "K", bakery: "B", grocer: "G", shelter: "S", pantry: "P", fridge: "F" };
const PROFILE_NAMES = { help: "a hand", lend: "a loan", ride: "a ride (no fare)", pet_care: "pet care (unpaid)", shifts: "shifts", ring: "a swap ring" };
const LEDGER_ROWS = 250;

const ui = {
  city: null,
  playing: false,
  speed: 60,
  picked: null,
  shapes: new Map(),
  ledgerSeen: 0,
  feedSeen: 0,
  busy: Promise.resolve(),
  lastBank: 0,
  lastPanel: 0,
  forgeNewest: "",
  forgePicked: false,
};

/**
 * Run fn when the city isn't running: one thing at a time touches the clock.
 */
function serial(fn) {
  const next = ui.busy.then(fn, fn);
  ui.busy = next.catch(() => {});
  return next;
}

/**
 * Wait for an act the city runs as events. While the clock is paused, move it on a few
 * seconds at a time (up to an hour of city time) so a reply over the network can arrive.
 */
async function settle(promise) {
  let done = false;
  let result;
  promise.then((value) => {
    done = true;
    result = value;
  }, (error) => {
    done = true;
    result = { ok: false, code: "error", reason: String(error?.message ?? error) };
  });
  await serial(() => ui.city.advance(0));
  for (let i = 0; i < 720 && !done; i += 1) {
    if (ui.playing) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    } else {
      await serial(() => ui.city.advance(5000));
    }
  }
  render();
  return done ? result : { ok: false, code: "waiting", reason: "Sent; no answer yet. Play the clock to let it arrive." };
}

function say(el, text, bad = false) {
  el.hidden = !text;
  el.textContent = text;
  el.classList.toggle("bad", bad);
}

function verdictText(result) {
  if (!result) return ["No answer.", true];
  if (result.ok) return [result.reason ?? "Signed and sent.", false];
  return [`${result.code}${result.reason ? `: ${result.reason}` : ""}`, true];
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : String(child));
  return node;
}

function svg(tag, attrs = {}, parent = null) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.append(node);
  return node;
}

function badge(verdict) {
  const ok = verdict === "ok" || verdict === "verified" || verdict === "received";
  return el("span", { class: ok ? "badge" : "badge bad" }, verdict ?? "?");
}

// --- The map ----------------------------------------------------------------------------

function drawMap() {
  const city = ui.city;
  const map = $("map");
  map.replaceChildren();
  ui.shapes.clear();
  // Four districts, one in each quarter.
  const midX = X((GRID.cols - 1) / 2);
  const midY = Y((GRID.rows - 1) / 2);
  const quarters = [[X(0) - 40, Y(0) - 40, midX, midY], [midX, Y(0) - 40, X(GRID.cols - 1) + 40, midY], [X(0) - 40, midY, midX, Y(GRID.rows - 1) + 40], [midX, midY, X(GRID.cols - 1) + 40, Y(GRID.rows - 1) + 40]];
  quarters.forEach(([x0, y0, x1, y1], i) => {
    svg("rect", { x: x0, y: y0, width: x1 - x0, height: y1 - y0, fill: `var(--district-${"abcd"[i]})` }, map);
    svg("text", { x: x0 + 10, y: y0 + 22, class: "dname" }, map).textContent = DISTRICTS[i];
  });
  for (let x = 0; x < GRID.cols; x += 1) {
    svg("line", { x1: X(x), y1: Y(0), x2: X(x), y2: Y(GRID.rows - 1), class: "street" }, map);
    const t = svg("text", { x: X(x) + 4, y: Y(GRID.rows - 1) + 30, class: "sname", transform: `rotate(-28 ${X(x) + 4} ${Y(GRID.rows - 1) + 30})` }, map);
    t.textContent = AVENUES[x];
  }
  for (let y = 0; y < GRID.rows; y += 1) {
    svg("line", { x1: X(0), y1: Y(y), x2: X(GRID.cols - 1), y2: Y(y), class: "street" }, map);
    svg("text", { x: X(GRID.cols - 1) + 12, y: Y(y) + 4, class: "sname" }, map).textContent = STREETS[y];
  }
  ui.routes = svg("g", {}, map);
  const add = (p, shape, glyph, focusable) => {
    const g = svg("g", { class: `party ${p.role}`, "data-id": p.id, role: "button", "aria-label": partyName(p), ...(focusable ? { tabindex: "0" } : {}) }, map);
    shape(g);
    if (glyph) {
      const t = svg("text", { class: "glyph", "text-anchor": "middle", "dominant-baseline": "central" }, g);
      t.textContent = glyph;
    }
    svg("title", {}, g).textContent = partyName(p);
    g.addEventListener("click", () => pick(p.id));
    g.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        pick(p.id);
      }
    });
    ui.shapes.set(p.id, g);
    return g;
  };
  const names = [];
  for (const p of [...city.donors, ...city.receivers]) {
    const g = add(p, (g) => svg(p.role === "donor" ? "rect" : "rect", { class: "shape", x: -17, y: -17, width: 34, height: 34, rx: p.role === "donor" ? 4 : 17 }, g), GLYPH[p.type], true);
    g.setAttribute("transform", `translate(${X(p.pos.x)} ${Y(p.pos.y)})`);
    const label = svg("text", { class: "bname", "text-anchor": "middle", y: 32 }, g);
    label.textContent = p.org;
    names.push({ id: p.id, x: X(p.pos.x), y: Y(p.pos.y), label });
  }
  // Names on neighbouring corners would overlap: measure each, then move the ones that would.
  const box = map.viewBox.baseVal;
  const spots = placeLabels(names.map((n) => ({ id: n.id, x: n.x, y: n.y, width: n.label.getComputedTextLength() || n.label.textContent.length * 7, height: 14 })), { width: box.width, height: box.height });
  for (const n of names) {
    const spot = spots.get(n.id);
    n.label.setAttribute("y", spot.dy);
    n.label.setAttribute("text-anchor", spot.anchor);
    if (spot.anchor !== "middle") n.label.setAttribute("x", spot.anchor === "start" ? -17 : 17);
  }
  // Partner shops: a tablet already there signs the stamp that says a phone was here, so offers
  // in this district reach it first (donors' doors stamp too). Nobody acts as a shop.
  for (const post of city.posts) {
    const g = svg("g", { class: "post", transform: `translate(${X(post.pos.x)} ${Y(post.pos.y)})` }, map);
    svg("rect", { class: "shape", x: -6, y: -6, width: 12, height: 12, transform: "rotate(45)" }, g);
    svg("title", {}, g).textContent = `${post.label}, ${DISTRICTS[post.district]}: a partner shop's tablet, which stamps drivers' phones (so do donors' doors)`;
  }
  const relay = city.relayParty;
  add(relay, (g) => svg("rect", { class: "shape", x: -26, y: -16, width: 52, height: 32, rx: 6 }, g), "Relay", true).setAttribute("transform", `translate(${X(relay.pos.x)} ${Y(relay.pos.y) + 10})`);
  add(city.forger, (g) => svg("polygon", { class: "shape", points: "0,-18 17,12 -17,12" }, g), "!", true).setAttribute("transform", `translate(${X(city.forger.pos.x) + 20} ${Y(city.forger.pos.y) + 10})`);
  for (const n of city.neighbours) add(n, (g) => svg("circle", { class: "shape", r: 6 }, g), null, false);
  for (const d of city.drivers) add(d, (g) => svg("circle", { class: "shape", r: 11 }, g), d.label.split(" ")[1], false);
  moveParties();
  renderFeed();
}

function partyName(p) {
  return p.org ? `${p.label}: ${p.org}` : p.label;
}

function arcPath(x1, y1, x2, y2, bend = 0.18) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const cx = Math.round((mx - (y2 - y1) * bend) * 10) / 10;
  const cy = Math.round((my + (x2 - x1) * bend) * 10) / 10;
  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
}

/**
 * Move the drivers and neighbours, and colour each by what it is doing now.
 */
function moveParties() {
  const city = ui.city;
  const t = city.clock.t;
  for (const d of city.drivers) {
    const g = ui.shapes.get(d.id);
    const pos = City.positionOf(d, t);
    // Cars at one corner spread out a little, so each can be picked.
    const n = Number(d.label.split(" ")[1]);
    g.setAttribute("transform", `translate(${X(pos.x) + ((n % 4) - 1.5) * 7} ${Y(pos.y) + ((Math.floor(n / 4) % 4) - 1.5) * 7})`);
    const phase = d.task?.phase ?? "";
    g.classList.toggle("carrying", ["to receiver", "at receiver", "broken down"].includes(phase));
    g.classList.toggle("to-donor", ["to donor", "at donor", "accepting", "reading"].includes(phase));
    g.classList.toggle("off", !d.onShift || city.net.isOff(d.id));
    g.setAttribute("aria-label", `${d.label}${d.task ? `, ${phase}` : d.onShift ? ", on shift" : ", off shift"}`);
  }
  for (const nb of city.neighbours) {
    const g = ui.shapes.get(nb.id);
    g.setAttribute("transform", `translate(${X(nb.pos.x)} ${Y(nb.pos.y)})`);
  }
  ui.shapes.get("relay")?.classList.toggle("down", city.net.relayDown);
  // A dotted line from each donor to where its open offer goes; a dashed one for a car on its way.
  ui.routes.replaceChildren();
  for (const run of city.runs.values()) {
    if (run.end) continue;
    const donor = city.parties.get(run.donor);
    const rcv = city.parties.get(run.receiver);
    const d = run.driver ? city.parties.get(run.driver) : null;
    if (d?.task?.run === run.id && d.task.phase === "to receiver") {
      const pos = City.positionOf(d, t);
      svg("path", { class: "route", d: arcPath(X(pos.x), Y(pos.y), X(rcv.pos.x), Y(rcv.pos.y), 0.16) }, ui.routes);
    } else if (["offered", "released"].includes(run.state) && t < run.pickupBy) {
      svg("path", { class: "offer", d: arcPath(X(donor.pos.x), Y(donor.pos.y), X(rcv.pos.x), Y(rcv.pos.y), -0.14) }, ui.routes);
    }
  }
  for (const [id, g] of ui.shapes) g.classList.toggle("picked", id === ui.picked);
}

// --- Being a party ----------------------------------------------------------------------

function pick(id) {
  ui.picked = id || null;
  ui.city.be(id && id !== "relay" ? id : null);
  $("who").value = id ?? "";
  say($("party-status"), "");
  renderParty(true);
  moveParties();
}

function runLine(run, ...actions) {
  const city = ui.city;
  const rcv = city.parties.get(run.receiver);
  const text = `${run.title} (${run.portions}) to ${rcv.org}: ${run.end ?? run.state}. Ends ${clockText(run.due)}.`;
  return el("li", {}, el("span", {}, text, run.double ? " Promised twice." : "", run.readyAt ? ` Booked for ${clockText(run.readyAt)}.` : "", run.batched ? " On one trip with another lot for the same door." : "", run.eta && !run.end ? ` At the door about ${clockText(run.eta.at)} (${run.eta.from === "record" ? "from past runs" : "from distance"}).` : "", run.promise ? ` Door time ${run.promise.kept ? "kept" : "missed"}.` : "", run.sealed && !run.sealed.rerouted ? " Drop-off sealed to the driver." : ""), ...actions, el("button", { type: "button", class: "quiet", onclick: () => showChain(run.id) }, "Chain"));
}

function partyAct(promise) {
  say($("party-status"), "Signing…");
  settle(promise).then((result) => {
    const [text, bad] = verdictText(result);
    say($("party-status"), text, bad);
    renderParty(true);
  });
}

function renderParty(force = false) {
  const city = ui.city;
  const body = $("party-body");
  const p = ui.picked === "relay" ? city.relayParty : city.parties.get(ui.picked);
  if (!force && document.activeElement && body.contains(document.activeElement)) return;
  if (!p) {
    $("party-h").textContent = "Nobody picked";
    body.replaceChildren(el("p", { class: "note" }, "The city runs itself. Pick someone to act as them."));
    return;
  }
  $("party-h").textContent = `You are ${partyName(p)}`;
  const facts = el("dl", {},
    el("dt", {}, "Role"), el("dd", {}, p.role),
    p.key ? [el("dt", {}, "Device key"), el("dd", { class: "mono" }, `${p.key.public_x.slice(0, 16)}…`)] : null,
    p.origin ? [el("dt", {}, "Site"), el("dd", { class: "mono" }, p.origin)] : null,
  );
  const parts = [facts];
  const recent = [...city.runs.values()].reverse();
  if (p.role === "donor") {
    parts.push(el("p", { class: "note small" }, "This donor releases no lots by itself while you are it. A lot goes to the receiver with room nearest the door."));
    parts.push(el("button", { type: "button", onclick: () => partyAct(city.releaseAs(p.id)) }, "Release a lot now"));
    parts.push(el("h3", {}, "Its lots"), el("ul", { class: "items" }, recent.filter((r) => r.donor === p.id).slice(0, 8).map((run) => runLine(run, ["offered", "accepted"].includes(run.state) && !run.end ? el("button", { type: "button", class: "quiet", onclick: () => partyAct(city.withdrawAs(p.id, run.id)) }, "Withdraw") : null))));
  } else if (p.role === "driver") {
    const stamp = city.freshStamp(p);
    const promises = p.promises ?? { kept: 0, broken: 0 };
    parts.push(el("dl", {}, el("dt", {}, "Now"), el("dd", {}, p.task ? `${p.task.phase} (run ${p.task.run.slice(0, 8)})` : p.onShift ? "on shift, free" : "off shift"),
      el("dt", {}, "Stamped"), el("dd", {}, stamp ? `${DISTRICTS[stamp.district]} at ${clockText(Date.parse(stamp.at))}` : "not lately: offers reach it in the last wave"),
      el("dt", {}, "Door times"), el("dd", {}, `${promises.kept} kept, ${promises.broken} broken`),
      el("dt", {}, "Vouched"), el("dd", {}, p.vouch ? `${city.coop.org}, for this shift's key until ${clockText(Date.parse(p.vouch.until))}; its record: ${p.vouch.record.runs} runs, ${p.vouch.record.kept} door times kept` : "no co-op has vouched: doors won't hand it a lot")));
    parts.push(el("p", { class: "note small" }, "While you are this driver it takes no run by itself. Take one: the relay keeps the first phone's acceptance. Then the phone drives, signs the door's code, and signs each checkpoint."));
    // Only runs the relay already holds: a lot just signed is still on its way there.
    const open = recent.filter((r) => r.held && r.state === "offered" && !r.end && city.clock.t < r.pickupBy);
    parts.push(el("h3", {}, "Open runs"), open.length ? el("ul", { class: "items" }, open.slice(0, 8).map((run) => runLine(run, el("button", { type: "button", disabled: !!p.task, onclick: () => partyAct(city.takeRun(p.id, run.id)) }, "Take this run")))) : el("p", { class: "note" }, "No open runs now."));
  } else if (p.role === "receiver") {
    parts.push(el("p", { class: "note small" }, "While you are this receiver, a driver at its door waits for you (40 minutes, then the site's own rules decide)."));
    parts.push(el("h3", {}, "At the door"));
    if (!p.waiting.length) parts.push(el("p", { class: "note" }, "Nobody is at the door."));
    for (const w of p.waiting) {
      const run = city.runs.get(w.run);
      const count = el("input", { type: "number", min: "1", max: String(run.portions), value: String(run.portions), "aria-label": "Portions counted" });
      const reason = el("select", { "aria-label": "Reason to refuse" }, REASONS.refused.map((r) => el("option", { value: r }, r)));
      parts.push(el("ul", { class: "items" }, el("li", {}, el("span", {}, `${run.title}: ${run.portions} sent, bag ${run.bag}, with ${city.parties.get(w.driver).label}.`),
        el("form", { onsubmit: (event) => {
          event.preventDefault();
          partyAct(city.receiveAs(p.id, run.id, { event: "received", counted: Number(count.value) }));
        } }, el("label", { class: "inline" }, "Counted ", count), el("button", { type: "submit" }, "Sign received")),
        el("form", { onsubmit: (event) => {
          event.preventDefault();
          partyAct(city.receiveAs(p.id, run.id, { event: "refused", reason: reason.value }));
        } }, reason, el("button", { type: "submit", class: "quiet" }, "Refuse")),
        el("button", { type: "button", class: "quiet", onclick: () => showChain(run.id) }, "Chain"))));
    }
    const mine = recent.filter((r) => r.receiver === p.id).slice(0, 8);
    parts.push(el("h3", {}, "Runs to this site"), el("ul", { class: "items" }, mine.map((run) => {
      const view = p.view.get(run.id);
      const warn = view?.double_offer ? el("span", { class: "badge bad" }, "double_offer") : null;
      const reason = el("select", { "aria-label": "Problem" }, REASONS.problem.map((r) => el("option", { value: r }, r)));
      const report = run.end === "received" && p.chains.has(run.id) && !run.problem ? el("form", { onsubmit: (event) => {
        event.preventDefault();
        partyAct(city.problemAs(p.id, run.id, reason.value));
      } }, reason, el("button", { type: "submit", class: "quiet" }, "Report a problem")) : null;
      return runLine(run, warn, report);
    })));
  } else if (p.role === "neighbour") {
    const profile = el("select", { "aria-label": "What to post" }, Object.entries(PROFILE_NAMES).map(([k, v]) => el("option", { value: k }, v)));
    parts.push(el("p", { class: "note small" }, "While you are this neighbour it does nothing by itself. Minutes count in the time bank only when the other side confirms."));
    parts.push(el("form", { onsubmit: (event) => {
      event.preventDefault();
      partyAct(city.postAs(p.id, profile.value).then((r) => ({ ok: true, reason: `Posted ${PROFILE_NAMES[r.record.profile]}.` })));
    } }, el("label", { class: "inline" }, "Ask for ", profile), el("button", { type: "submit" }, "Post")));
    const me = p.key.public_x;
    const mineIds = [...p.ex.keys()].reverse().slice(0, 8);
    parts.push(el("h3", {}, "My exchanges"), mineIds.length ? el("ul", { class: "items" }, mineIds.map((id) => exchangeLine(p, id, me))) : el("p", { class: "note" }, "None yet."));
    const open = [...city.exchanges.values()].reverse().filter((x) => x.held && !p.ex.has(x.id) && x.poster !== p.id).slice(0, 6);
    parts.push(el("h3", {}, "On the board"), el("ul", { class: "items" }, open.map((x) => el("li", {}, el("span", {}, `${city.parties.get(x.poster).label} asks for ${PROFILE_NAMES[x.profile]}.`),
      ["help", "lend", "ride", "pet_care"].includes(x.profile) ? el("button", { type: "button", disabled: p.offered.has(x.id), onclick: () => partyAct(city.offerAs(p.id, x.id)) }, p.offered.has(x.id) ? "Offered" : "Offer") : null,
      x.profile === "shifts" ? el("button", { type: "button", onclick: () => partyAct(city.stepAs(p.id, x.id, "take")) }, "Take a slot") : null,
      el("button", { type: "button", class: "quiet", onclick: () => showExchange(x.id) }, "Chain")))));
  } else if (p.role === "forger") {
    parts.push(el("p", { class: "note small" }, "The forger has only its own keys, and reads what the room shows anyone. Each act is tried against the real checks."));
    parts.push(el("ul", { class: "items" }, Object.entries(FORGER_ACTS).map(([act, title]) => el("li", {}, el("span", {}, plain(title)), el("button", { type: "button", onclick: () => forge([act]) }, "Try")))));
    parts.push(el("button", { type: "button", class: "quiet", onclick: () => sybil() }, "Two keys, one person (open issue)"));
  } else if (p.role === "relay") {
    const rooms = city.rooms.slice(-6).reverse();
    parts.push(el("p", { class: "note small" }, "The relay inside this page: the real relay.js over a store in memory. It keeps the first write of each step; it can't sign for anyone."));
    parts.push(el("ul", { class: "items" }, rooms.map((r) => el("li", {}, el("span", {}, `Room ${r.n} (${r.kind}), opened ${clockText(r.opened)}`)))));
  }
  body.replaceChildren(...parts);
}

function exchangeLine(n, id, me) {
  const city = ui.city;
  const x = city.exchanges.get(id);
  const chain = n.ex.get(id);
  const last = chain.at(-1);
  const poster = chain[0].key === me;
  const minutes = el("input", { type: "number", min: "15", max: "720", step: "15", value: "60", "aria-label": "Minutes" });
  const step = (what) => el("button", { type: "button", class: "quiet", onclick: () => partyAct(city.stepAs(n.id, id, what, Number(minutes.value))) }, what.replace("_", " "));
  const steps = {
    help: poster ? ["accept", "confirm"] : ["done"],
    pet_care: poster ? ["accept", "confirm"] : ["done"],
    lend: poster ? ["accept", "returned"] : ["handed_over"],
    ride: poster ? ["accept", "completed"] : ["met", "confirm"],
    shifts: poster ? ["confirm"] : ["done"],
    ring: ["joined", "handed_over"],
  }[chain[0].profile] ?? [];
  return el("li", {}, el("span", {}, `${PROFILE_NAMES[chain[0].profile]}${poster ? " (my post)" : ""}: last step ${last.event ?? "post"}.`),
    steps.includes("done") ? minutes : null, steps.map(step),
    el("button", { type: "button", class: "quiet", onclick: () => showExchange(x?.id ?? id) }, "Chain"));
}

// --- The chain view ---------------------------------------------------------------------

async function showChain(runId) {
  const view = await serial(() => withTask(ui.city.chainView(runId)));
  if (!view) return;
  const city = ui.city;
  const donor = city.parties.get(view.run.donor);
  $("chain-h").textContent = `Run ${runId.slice(0, 8)}: ${view.run.title}`;
  $("chain-summary").replaceChildren(`${donor.org} to ${city.parties.get(view.run.receiver).org}. Lot ${view.run.lotKey}, ends ${clockText(view.run.due)} (the demo's own rule). The whole chain: `, badge(view.verdict), view.lapsed ? " (lapsed)" : "");
  fillLinks(view);
}

async function showExchange(exId) {
  const view = await serial(() => withTask(ui.city.exchangeView(exId)));
  if (!view) return;
  $("chain-h").textContent = `Exchange ${exId.slice(0, 8)}: ${PROFILE_NAMES[view.record.profile]}`;
  $("chain-summary").replaceChildren(`Posted by ${ui.city.parties.get(view.record.poster).label}. Confirmed minutes: ${view.minutes}. The whole chain: `, badge(view.verdict));
  fillLinks(view);
}

// A city task runs as an event: run the clock by zero so it does.
async function withTask(promise) {
  await ui.city.advance(0);
  return promise;
}

function fillLinks(view) {
  $("chain-links").replaceChildren(...view.links.map((link) => el("li", {}, el("strong", {}, link.event), ` by ${link.signer.label} at ${link.at ? clockText(Date.parse(link.at)) : "?"} `, badge(link.verdict), el("span", { class: "small" }, ` ${link.check} over links 0 to ${link.i}. `), el("code", {}, JSON.stringify(link.data)))));
  $("chain-entries").replaceChildren(...view.entries.map((e) => el("li", {}, `${clockText(e.t)} ${plain(e.event)} (${e.label}) `, badge(e.verdict), ` ${e.check}${e.note ? `: ${plain(e.note)}` : ""}`)));
  $("chain").hidden = false;
  $("chain-h").focus();
}

// --- Trouble ----------------------------------------------------------------------------

async function forge(acts) {
  const results = [];
  for (const act of acts) {
    results.push(await settle(ui.city.task(() => ui.city.forge(act))));
  }
  const tried = results.filter((r) => r && !r.skipped);
  const skipped = results.filter((r) => r?.skipped);
  const text = tried.length ? `${tried.filter((r) => r.refused).length} of ${tried.length} refused.${skipped.length ? ` ${skipped.length} had nothing to copy yet: let the city run a little.` : ""}` : "Nothing in the room to copy yet: let the city run a little.";
  say($("trouble-status"), text, tried.some((r) => !r.refused));
  renderForgeries();
}

async function sybil() {
  const result = await settle(ui.city.task(() => ui.city.sybil()));
  $("sybil").textContent = `Tried here: Exchange.verify says ${result.verdict}, and Exchange.timebank counts ${result.minutes} minutes.`;
  say($("party-status"), `Open issue: ${result.minutes} minutes minted between two keys one person holds. Every step verifies (${result.verdict}).`, true);
}

function renderForgeries() {
  $("forgeries").replaceChildren(...ui.city.forgeries.slice(-12).reverse().map((f) => el("li", { class: f.refused ? "" : "bad" }, `${clockText(f.t)} ${plain(f.title)}: `, f.checks.map((c) => [el("span", { class: "small" }, ` ${c.check} `), badge(c.verdict)]))));
}

async function trouble(what, button) {
  const city = ui.city;
  let text = "";
  if (what === "relay") {
    const down = !city.net.relayDown;
    city.setRelayDown(down);
    text = down ? "The relay is down. Watch the outboxes fill, and doors keep checking records alone." : "The relay is back; outboxes empty.";
  } else if (what === "blackout") {
    city.blackout(2 * HOUR);
    text = `Blackout until ${clockText(city.clock.t + 2 * HOUR)}.`;
  } else if (what === "drawer") {
    const p = city.drawer();
    text = p ? `${p.label}'s phone is in a drawer until ${clockText(city.clock.t + 24 * HOUR)}.` : "No driver to put away.";
  } else if (what === "skew") {
    const p = city.skew();
    text = p.skew ? `${p.label}'s clock runs 12 minutes fast. Its links will be refused as bad_time.` : `${p.label}'s clock is right again.`;
  } else if (what === "double") {
    const record = await settle(city.task(() => city.doubleRelease()));
    text = record?.runs ? `A donor signed two tickets for ${record.title.toLowerCase()}: lot ${record.lotKey}. Follow it under Open issues.` : "No donor has a lot it could promise twice right now.";
  } else if (what === "forger") {
    await forge(Object.keys(FORGER_ACTS));
    return;
  } else if (what === "clear") {
    city.clearTrouble();
    $("net").value = "normal";
    text = "Trouble cleared.";
  }
  say($("trouble-status"), text);
  syncTroubleButtons();
  render();
  button?.focus();
}

function syncTroubleButtons() {
  const city = ui.city;
  document.querySelector('[data-trouble="relay"]').setAttribute("aria-pressed", String(city.net.relayDown));
  document.querySelector('[data-trouble="skew"]').setAttribute("aria-pressed", String(!!city.trouble.skew));
}

// --- Break it ---------------------------------------------------------------------------
// Three attacks on the live city (break.js). Every line below is filled from what the real
// checks returned for this city, now; none is written ahead.

function openBreak() {
  $("break").hidden = false;
  $("cheat").setAttribute("aria-expanded", "true");
  // A forge result still on show keeps its run picked: reopening must not let a newer run
  // take the selection from under it.
  if (!$("forge-out").textContent.trim()) ui.forgePicked = false;
  fillForgeRuns();
  $("break").scrollIntoView({ behavior: "smooth", block: "start" });
  $("break-h").focus({ preventScroll: true });
}

function fillForgeRuns() {
  const city = ui.city;
  const select = $("forge-run");
  const was = select.value;
  // Pressed while the city is still being made, the list waits for it (refreshForgeRuns).
  const all = city ? Break.delivered(city) : [];
  const runs = all.slice(0, 20);
  // A picked run that fell out of the newest 20 stays in the list, so its result keeps its name.
  const kept = ui.forgePicked && was && !runs.some((x) => x.id === was) ? all.find((x) => x.id === was) : null;
  if (kept) runs.push(kept);
  ui.forgeNewest = all[0]?.id ?? "";
  select.replaceChildren(...(runs.length ? runs.map(({ id, run, chain }) => el("option", { value: id }, `${run.title}: ${city.parties.get(run.donor).org} to ${city.parties.get(run.receiver).org}, ${clockText(Date.parse(chain.at(-1).at))}`)) : [el("option", { value: "" }, "No run delivered yet: let the city run")]));
  if (runs.some((x) => x.id === was)) select.value = was;
  $("forge-go").disabled = !runs.length;
  if (select.value !== was || !runs.length) fillForgeLinks();
}

// While "Break it" is open, a newly delivered run joins the list; the newest is picked until
// the visitor picks a run or forges one, so a result never sits under another run's name.
// Not while the list is open in the visitor's hand.
function refreshForgeRuns() {
  if ($("break").hidden || document.activeElement === $("forge-run") || !ui.city) return;
  const newest = Break.delivered(ui.city)[0]?.id ?? "";
  if (newest === ui.forgeNewest) return;
  const select = $("forge-run");
  const followNewest = !ui.forgePicked && (!select.value || select.value === ui.forgeNewest);
  if (followNewest) select.value = "";
  fillForgeRuns();
  if (followNewest && newest) {
    select.value = newest;
    fillForgeLinks();
  }
}

function fillForgeLinks() {
  const found = ui.city && Break.delivered(ui.city).find((x) => x.id === $("forge-run").value);
  const links = found ? found.chain.map((link, i) => el("option", { value: String(i) }, `${i}: ${i === 0 ? "ticket" : link.event}`)) : [];
  $("forge-link").replaceChildren(...links);
  // The offer by default: the link that says how much food and where it goes.
  if (links.length > 1) $("forge-link").value = "1";
}

// A value with its one changed character marked.
function marked(before, after) {
  let i = 0;
  while (i < before.length && before[i] === after[i]) i += 1;
  return [el("code", { class: "diff-orig" }, before), " to ", el("code", { class: "diff-tampered" }, after.slice(0, i), el("mark", {}, after[i] ?? ""), after.slice(i + 1))];
}

function verdictLine(v) {
  return v.ok
    ? [el("span", { class: "verdict-pill ok" }, v.state)]
    : [el("span", { class: "verdict-pill refused" }, v.code), ` at link ${v.at_link}: ${v.reason}`];
}

function out(id, ...lines) {
  const box = $(id);
  box.hidden = false;
  box.classList.remove("bad");
  box.replaceChildren(el("ul", {}, ...lines.filter(Boolean).map((line) => (line instanceof Node && line.tagName === "LI" ? line : el("li", {}, line)))));
}

async function tryForge() {
  const runId = $("forge-run").value;
  const i = Number($("forge-link").value);
  if (!runId) return;
  ui.forgePicked = true;
  const r = await serial(() => Break.forge(ui.city, runId, i));
  if (!r) {
    say($("forge-out"), "That run isn't in the city any more. Pick another.", true);
    fillForgeRuns();
    return;
  }
  const refused = !r.forged.ok;
  out("forge-out",
    refused ? el("li", { class: "verdict verdict-pill refused" }, "Refused: ", el("code", {}, r.forged.code)) : null,
    [`Run ${r.id.slice(0, 8)}, link ${r.i} (${r.event}), ${r.field}: `, ...marked(r.before, r.after), "."],
    el("li", { "data-verdict": r.forged.ok ? r.forged.state : r.forged.code }, "The changed copy: Custody.verify says ", ...verdictLine(r.forged)),
    el("li", { "data-honest": r.honest.ok ? r.honest.state : r.honest.code }, "The untouched chain: Custody.verify says ", ...verdictLine(r.honest)),
  );
  $("forge-out").classList.toggle("bad", r.forged.ok);
  $("forge-out").classList.toggle("refused", refused);
}

const credits = (milli) => `${milli / 1000} credit${milli === 1000 ? "" : "s"}`;
const many = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function judged(j) {
  const yes = (b) => (b ? "yes" : "no");
  return [
    [`Offer signed by a donor key the co-op knows: ${yes(j.donor_known)}. End signed by the receiver the offer names: ${yes(j.receiver_named)}.`],
    el("li", { "data-credit": String(j.credit.credits_milli) }, `The co-op's Credit.record: `, badge(credits(j.credit.credits_milli)), ` from ${many(j.credit.lots, "lot")}. Vouch.record: ${many(j.vouch.runs, "run")}.`),
    el("li", { class: "toy", "data-old-rule": String(j.old_rule.credits_milli) }, `A toy rule, for comparison only: counting every chain that verifies, as the co-op did before this check, would have given ${credits(j.old_rule.credits_milli)} from ${many(j.old_rule.lots, "lot")}. Worked out now from this chain; the city never counts by it.`),
  ];
}

async function trySybil() {
  const r = await serial(() => Break.sybil(ui.city));
  if (r.skipped) {
    say($("sybil-out"), "The room holds no ticket to copy yet: let the city run a little.", true);
    return;
  }
  const fake = r.fake;
  const lines = [
    el("li", { "data-verify": fake.verify.ok ? fake.verify.state : fake.verify.code }, el("strong", {}, "Three keys, one driver"), `, on a real ticket copied from the room (${r.ticket.donor}): Custody.verify says `, ...verdictLine(fake.verify), fake.verify.ok ? ". Every link is well signed, by keys the driver made." : "."),
    [`With ${r.ticket.donor}'s own device key: Custody.verify says `, ...verdictLine(fake.with_donor_key)],
    ...judged(fake),
  ];
  if (r.reroute) {
    const re = r.reroute;
    lines.push(el("li", { "data-verify": re.verify.ok ? re.verify.state : re.verify.code }, el("strong", {}, "A reroute to its own key"), `: ${re.driver}'s phone takes a real lot from ${re.donor} and signs a reroute to a receiver key it holds. Custody.verify says `, ...verdictLine(re.verify), re.verify.named_by ? ` (receiver named by the ${re.verify.named_by}).` : "."));
    lines.push(...judged(re));
  } else {
    lines.push(["No phone has picked up a lot on its current key yet, so the reroute can't be tried: let the city run a little."]);
  }
  if (r.honest) lines.push(el("li", { "data-honest": String(r.honest.credits_milli) }, `The same Credit.record on ${r.honest.driver}'s real runs counts ${credits(r.honest.credits_milli)} from ${many(r.honest.lots, "lot")}. Credits are the co-op's own unit, not money.`));
  out("sybil-out", ...lines);
  $("sybil-out").classList.toggle("bad", fake.credit.credits_milli > 0 || (r.reroute?.credit.credits_milli ?? 0) > 0);
}

async function tryUnplug() {
  const button = $("unplug-go");
  button.disabled = true;
  say($("unplug-out"), "Running the clock until a lot is on the road…");
  try {
    const r = await serial(() => Break.unplug(ui.city));
    render();
    syncTroubleButtons();
    const ends = Object.entries(r.ended).map(([how, n]) => `${how} ${n}`).join(", ");
    const held = (inv) => el("span", {}, badge(inv.broken.length ? "broken" : "ok"), ` ${inv.held} of ${inv.of} invariants hold${inv.broken.length ? `; broken: ${inv.broken.join(", ")}` : ""}.`);
    out("unplug-out",
      r.waited ? [`Waited ${r.waited} minutes of city time for a lot on the road.`] : null,
      [`The relay was off from ${clockText(r.from)} to ${clockText(r.to)} (${r.minutes} minutes).`],
      el("li", { "data-runs": String(r.runs.length) }, r.runs.length ? `Lots on the road when it went off: ${r.runs.length}. How their runs stood when it came back: ${ends}.` : "No lot was on the road in three hours of city time; the relay was off for half an hour anyway."),
      el("li", { "data-links": String(r.links.ok) }, `Links signed and checked with Custody.verify while it was off: ${r.links.ok} ok, ${r.links.refused} refused.`),
      [`Records waiting in phones' outboxes: ${r.outbox.before} before, ${r.outbox.down} while it was off${r.outbox.after === null ? "" : `, ${r.outbox.after} ten minutes after it came back`}.`],
      el("li", { "data-held": `${r.during.held}/${r.during.of}` }, "With the relay off: ", held(r.during)),
      r.after ? el("li", { "data-held-after": `${r.after.held}/${r.after.of}` }, "With it back: ", held(r.after)) : ["The relay was already down before, so it stays down. Clear trouble to bring it back."],
    );
    $("unplug-out").classList.toggle("bad", r.during.broken.length > 0 || (r.after?.broken.length ?? 0) > 0);
  } finally {
    button.disabled = false;
  }
}

// --- Counters, invariants, ledger -------------------------------------------------------

function renderCounts() {
  const s = ui.city.stats();
  const tiles = [
    ["Received", s.ended.received], ["Refused at the door", s.ended.refused], ["Lost on the way", s.ended.lost], ["Withdrawn", s.ended.withdrawn],
    ["Not collected", s.ended.not_collected], ["Door refused pickup", s.ended.door_refused], ["Lapsed", s.ended.lapsed], ["Arrived short", s.short],
    ["Portions received", s.portions], ["Exchanges confirmed", s.confirmed], ["Time bank, minutes", s.timebank],
    ["Forgeries refused", `${s.forgeries_refused}/${s.forgeries_tried}`], ["Forks seen", s.forks], ["Races lost", s.races_lost],
    ["Driver credits earned", `${s.credits.earned}/${s.credits.offered}`], ["Links signed", s.links], ["Waiting in outboxes", s.outbox], ["Messages lost", s.dropped],
  ];
  $("counts").replaceChildren(...tiles.map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v))));
}

function renderInvariants() {
  const inv = ui.city.invariants();
  const names = { door_once: "Door at most once", end_times: "Lot end times kept", honest_links: "Honest links verify", forgeries: "Forgeries refused", timebank: "Time bank = confirmed minutes", vouched: "Drivers vouched for", turns: "District turns kept", credits: "Credits split exactly" };
  $("invariants").replaceChildren(...Object.entries(inv).map(([k, v]) => el("li", { class: v.ok ? "" : "bad" }, el("strong", {}, names[k]), " ", badge(v.ok ? "ok" : "broken"), ` ${plain(v.text)}`)));
}

function matches(e) {
  const party = $("filter-party").value;
  const kind = $("filter-kind").value;
  if (party && e.party !== party) return false;
  if (kind === "refused") return !e.ok;
  if (kind && e.kind !== kind) return false;
  return true;
}

// The simulation's log names the lot's end time "safe-until" (its field is due). The page says
// what it is, the lot's end time, the demo's own rule and not food advice.
const plain = (text) => String(text)
  .replace(/\bsafe-until passed\b/gi, "lot ended")
  .replace(/\bpast safe-until\b/gi, "past the lot's end time")
  .replace(/\bsafe until\b/gi, "ends")
  .replace(/\bsafe-until\b/gi, "end time");

function ledgerRow(e) {
  const city = ui.city;
  const full = e.id ? [...city.runs.keys()].find((k) => k.startsWith(e.id)) ?? [...city.exchanges.keys()].find((k) => k.startsWith(e.id)) : null;
  const open = full ? () => (city.runs.has(full) ? showChain(full) : showExchange(full)) : null;
  const row = el("tr", open ? { class: "pick", tabindex: "0", onclick: open, onkeydown: (event) => {
    if (event.key === "Enter") open();
  } } : {},
  el("td", {}, clockText(e.t).replace("Day ", "D")),
  el("td", { class: "mono" }, e.id ?? "—"),
  el("td", {}, plain(e.event), e.note ? el("span", { class: "why" }, plain(e.note)) : null),
  el("td", {}, `${e.label} (${e.role})`),
  el("td", {}, badge(e.verdict)),
  el("td", { class: "small" }, e.check));
  return row;
}

function renderLedger(all = false) {
  const city = ui.city;
  const body = $("ledger");
  if (all) {
    body.replaceChildren(...city.ledger.filter(matches).slice(-LEDGER_ROWS).reverse().map(ledgerRow));
  } else {
    const fresh = city.ledger.slice(ui.ledgerSeen).filter(matches).reverse().map(ledgerRow);
    body.prepend(...fresh);
    while (body.children.length > LEDGER_ROWS) body.lastChild.remove();
  }
  ui.ledgerSeen = city.ledger.length;
  renderFeed();
}

// --- What's happening: a run's steps in plain words --------------------------------------

const FEED_ROWS = 10;
const STEPS = {
  offered: (r, e) => `${r.from} offers ${r.title} to ${r.to}.`,
  accepted: (r, e) => `${e.label} takes the run for ${r.title}.`,
  picked_up: (r, e) => `${r.from}'s door checks ${e.label}'s ticket and hands over ${r.title}.`,
  handed_on: (r, e) => `${e.label} hands ${r.title} on to another driver's phone.`,
  took_over: (r, e) => `${e.label} takes ${r.title} over and signs the credit split.`,
  received: (r) => `${r.to} signs for ${r.title}. The drivers who carried it earn credits.`,
  refused: (r) => `${r.to} refuses ${r.title} at its door.`,
  lost: (r, e) => `${e.label} reports ${r.title} lost on the way.`,
};

function feedLine(e) {
  const city = ui.city;
  const full = e.id ? [...city.runs.keys()].find((k) => k.startsWith(e.id)) : null;
  let text = null;
  if (e.kind === "forgery") {
    text = plain(e.note);
  } else if (e.kind === "run" && e.ok && full && STEPS[e.event]) {
    const run = city.runs.get(full);
    text = STEPS[e.event]({ title: run.title, from: city.parties.get(run.donor).org, to: city.parties.get(run.receiver).org }, e);
  }
  if (!text) return null;
  return el("li", { class: e.kind === "forgery" && e.ok ? "bad" : "" },
    el("time", {}, clockText(e.t)),
    el("span", {}, text, e.kind === "forgery" ? [" ", badge(e.verdict)] : null),
    full ? el("button", { type: "button", class: "quiet", onclick: () => showChain(full) }, "Proof") : null);
}

function renderFeed() {
  const list = $("feed");
  const fresh = ui.city.ledger.slice(ui.feedSeen).map(feedLine).filter(Boolean).reverse();
  ui.feedSeen = ui.city.ledger.length;
  if (!fresh.length) return;
  if (list.querySelector("li.note")) list.replaceChildren();
  list.prepend(...fresh.slice(0, FEED_ROWS));
  while (list.children.length > FEED_ROWS) list.lastChild.remove();
}

function renderDouble() {
  const steps = ui.city.doubles.flatMap((d) => d.steps.map((s) => ({ ...s, n: d.n })));
  $("double-steps").replaceChildren(...steps.map((s) => el("li", {}, `${clockText(s.t)} `, badge(s.verdict), ` ${s.text}`)));
}

function render() {
  const city = ui.city;
  $("clock").textContent = clockText(city.clock.t);
  moveParties();
  if (city.ledger.length !== ui.ledgerSeen) {
    renderLedger();
    renderCounts();
    renderInvariants();
    renderDouble();
  }
  const now = performance.now();
  if (now - ui.lastPanel > 1500) {
    ui.lastPanel = now;
    renderParty();
    renderForgeries();
    refreshForgeRuns();
  }
}

// --- The clock --------------------------------------------------------------------------

async function loop() {
  let last = performance.now();
  while (ui.playing) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = performance.now();
    const ms = Math.min(now - last, 250) * ui.speed;
    last = now;
    await serial(() => ui.city.advance(ms, 400));
    // The time bank reads every exchange the rooms hold: now and then, not every frame.
    if (now - ui.lastBank > 4000) {
      ui.lastBank = now;
      await serial(() => ui.city.timebank());
      renderInvariants();
      renderCounts();
    }
    render();
  }
}

/**
 * Runs the city's quiet first hour at once, up to its first step a visitor can read (kitchens
 * open their first offers around noon). A first visit then sees the feed filled at once instead
 * of an empty list for a minute or more. Every step still happens and is checked; only the
 * waiting is skipped, and the clock shows the city's real time.
 *
 * :return: A promise of the number of city minutes run.
 */
async function preroll() {
  const readable = (e) => e.kind === "run" && e.ok && STEPS[e.event];
  let minutes = 0;
  // A city with nothing to say in three hours is left to the clock.
  while (!ui.city.ledger.some(readable) && minutes < 180) {
    await serial(() => ui.city.advance(MIN, 400));
    minutes += 1;
  }
  render();
  return minutes;
}

function setPlaying(on) {
  ui.playing = on;
  $("play").textContent = on ? "Pause" : "Play";
  $("play").setAttribute("aria-pressed", String(on));
  if (on) loop();
}

async function start(seed) {
  setPlaying(false);
  await ui.busy;
  say($("status"), `Making Quillbrook from seed ${seed}: ${6 + 5 + 15 + 30 + 1} device keys…`);
  const city = await City.create(seed);
  ui.city = city;
  window.quillbrook = city;
  ui.ledgerSeen = 0;
  ui.feedSeen = 0;
  $("feed").replaceChildren(el("li", { class: "note" }, "Press Watch the city run, or Play, to start the clock."));
  ui.picked = null;
  $("seed").value = String(city.seed);
  const who = $("who");
  const filter = $("filter-party");
  who.replaceChildren(el("option", { value: "" }, "Nobody: let the city run itself"));
  filter.replaceChildren(el("option", { value: "" }, "Everyone"));
  for (const p of [...city.parties.values(), city.relayParty]) {
    who.append(el("option", { value: p.id }, partyName(p)));
    filter.append(el("option", { value: p.id }, partyName(p)));
  }
  drawMap();
  renderLedger(true);
  renderCounts();
  renderInvariants();
  renderParty(true);
  renderDouble();
  $("chain").hidden = true;
  $("trouble-status").hidden = true;
  $("forgeries").replaceChildren();
  $("sybil").textContent = "";
  $("net").value = "normal";
  syncTroubleButtons();
  render();
  say($("status"), `Quillbrook from seed ${city.seed}: ${city.donors.length} donors, ${city.receivers.length} receivers, ${city.drivers.length} drivers' phones, ${city.neighbours.length} neighbours and one relay. Press Play.`);
  document.body.dataset.ready = "true";
}

$("play").addEventListener("click", () => setPlaying(!ui.playing));
$("speed").addEventListener("change", (event) => {
  ui.speed = Number(event.target.value);
});
$("skip").addEventListener("click", async () => {
  const button = $("skip");
  button.disabled = true;
  say($("status"), "Running an hour…");
  for (let i = 0; i < 12; i += 1) {
    await serial(() => ui.city.advance(5 * MIN));
    render();
  }
  await serial(() => ui.city.timebank());
  renderInvariants();
  renderCounts();
  say($("status"), `It is ${clockText(ui.city.clock.t)}.`);
  button.disabled = false;
});
$("seed-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const seed = Number.parseInt($("seed").value, 10);
  start(Number.isFinite(seed) ? seed : 1);
});
$("watch").addEventListener("click", () => {
  if (!ui.playing) setPlaying(true);
  $("story").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("cheat").addEventListener("click", openBreak);
$("break-close").addEventListener("click", () => {
  $("break").hidden = true;
  $("cheat").setAttribute("aria-expanded", "false");
  $("cheat").focus();
});
$("forge-run").addEventListener("change", () => {
  ui.forgePicked = true;
  fillForgeLinks();
});
$("forge-go").addEventListener("click", tryForge);
$("sybil-go").addEventListener("click", trySybil);
$("unplug-go").addEventListener("click", tryUnplug);
$("who").addEventListener("change", (event) => pick(event.target.value));
$("filter-party").addEventListener("change", () => renderLedger(true));
$("filter-kind").addEventListener("change", () => renderLedger(true));
$("chain-close").addEventListener("click", () => {
  $("chain").hidden = true;
});
$("net").addEventListener("change", (event) => {
  ui.city.setProfile(event.target.value);
  say($("trouble-status"), `Network: ${event.target.selectedOptions[0].textContent}.`);
  render();
});
for (const button of document.querySelectorAll("[data-trouble]")) {
  button.addEventListener("click", () => trouble(button.dataset.trouble, button));
}

// The page as the city's assistants use it (site-actions.js): the same city, clock and acts
// as the buttons, so they can do nothing a visitor can't.
export const App = {
  get city() {
    return ui.city;
  },
  get playing() {
    return ui.playing;
  },
  ready: null,
  settle,
  serial,
  render,
  pick,
  trouble,
  renderForgeries,
  renderParty,
};

const fromUrl = Number.parseInt(new URLSearchParams(location.search).get("seed") ?? "", 10);
App.ready = start(Number.isFinite(fromUrl) ? fromUrl : 2026).then(async () => {
  // A first visit starts the clock, so something is moving on the first screen. A link
  // with a seed (someone's saved city) and a reduced-motion setting both wait for Play.
  if (!Number.isFinite(fromUrl) && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    await preroll();
    setPlaying(true);
    say($("status"), `Quillbrook from seed ${ui.city.seed} is running. Pause stops the clock.`);
  }
});
