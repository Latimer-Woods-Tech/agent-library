// Page script for the Wren Hollow board. Everything goes through Board (board.js), which checks
// each step against the exchange protocol: this file only draws forms and lists from what Board
// says and hands back what the person picked. site-actions.js uses the same Board, so the page
// and the assistant can't disagree. It exports App so that site-actions.js and site.js can
// refresh the page after an action.
import { Custody } from "./custody.js";
import { Exchange } from "./exchange.js";
import { RelayLink } from "./relay-link.js";
import { Board } from "./board.js";

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
};

// A report's reasons, in plain words (the keys are Exchange.REPORT_REASONS).
const REASONS = {
  unsafe: "It feels unsafe",
  scam: "It looks like a scam, or asks for money",
  abuse: "It's abusive or threatening",
  spam: "It's spam or posted over and over",
  other: "Something else",
};

/**
 * One field's input, from its rule: a list, a number in range, or a checkbox.
 */
function fieldInput(field, id) {
  if (field.rule.one) {
    const select = el("select", { id: id, name: field.name });
    if (!field.required) {
      select.append(el("option", { value: "", textContent: "(leave out)" }));
    }
    for (const value of field.rule.one) {
      select.append(el("option", { value: value, textContent: value.replaceAll("_", " ") }));
    }
    return select;
  }
  if (field.rule.int) {
    return el("input", { id: id, name: field.name, type: "number", min: field.rule.int[0], max: field.rule.int[1], value: field.required ? field.rule.int[0] : "" });
  }
  if (field.rule.bool) {
    return el("input", { id: id, name: field.name, type: "checkbox" });
  }
  return null;
}

/**
 * What the person filled in, typed by each field's rule. An optional field left empty is left out.
 */
function readFields(fields, box) {
  const out = {};
  for (const field of fields) {
    const input = box.querySelector(`[name="${field.name}"]`);
    if (!input) {
      continue;
    }
    if (field.rule.bool) {
      out[field.name] = input.checked;
    } else if (input.value !== "") {
      out[field.name] = field.rule.int ? Number(input.value) : input.value;
    }
  }
  return out;
}

export class App {
  // What the assistant's actions call: the same board the page uses.
  static page = Board;

  static start() {
    Board.keyStore = Custody.browserKeyStore("neighbors");
    RelayLink.keyStore = Board.keyStore;
    Board.memberStore = Custody.browserKeyStore("neighbors-member");
    App.startRoom();
    App.startPost();
    App.startMembers();
    document.getElementById("board-refresh")?.addEventListener("click", () => App.refresh());
    App.refresh();
    setInterval(() => App.refresh(), 20000);
    if (globalThis.navigator?.storage?.persist) {
      // Ask the browser not to clear this phone's key and posts when space runs low.
      globalThis.navigator.storage.persist().catch(() => {});
    }
  }

  static startRoom() {
    if (Board.roomKey() && globalThis.location.hash) {
      // The room key is kept on this phone now: out of the address bar, so it isn't in a
      // screenshot or a bookmark. The share link below still carries it.
      globalThis.history?.replaceState(null, "", globalThis.location.pathname + globalThis.location.search);
    }
    document.getElementById("room-open")?.addEventListener("click", async () => {
      const opened = await RelayLink.open([], await Board.me());
      if (opened.ok) {
        const url = new URL(globalThis.location.href);
        url.searchParams.set("room", opened.room);
        url.hash = "";
        globalThis.history?.replaceState(null, "", url);
        await Board.newRoomKey(opened.room);
      }
      App.drawRoom(opened.ok ? null : opened.reason);
      App.refresh();
    });
    App.drawRoom();
  }

  static drawRoom(problem = null) {
    const room = RelayLink.room();
    const sealed = room && !Board.roomKey() ? " This phone came in without the room key, so the words in posts stay sealed: ask a neighbour for the whole link." : "";
    App.set("room-line", problem ?? (room ? `In room ${room}. Everyone with the link below sees the same board, and only they can read the words in posts.${sealed}` : "This page works on this browser alone until it joins a room. Open one to share the board with your neighbours."));
    const share = document.getElementById("room-share");
    if (share) {
      share.hidden = !room;
    }
    if (room) {
      const url = new URL(globalThis.location.href);
      url.search = "";
      url.hash = "";
      url.searchParams.set("room", room);
      App.set("room-link", url.toString() + Board.linkKey());
    }
    App.drawMembers();
  }

  /**
   * For the room's steward: its members, and a new room key that leaves out the ones ticked.
   */
  static async drawMembers() {
    const box = document.getElementById("room-members");
    if (!box) {
      return;
    }
    box.hidden = !(await Board.steward());
    if (box.hidden) {
      return;
    }
    const list = document.getElementById("member-list");
    const members = await Board.memberList();
    list.replaceChildren(...members.map((member) => {
      const id = `member-${member.key.slice(0, 12)}`;
      const tick = el("input", { type: "checkbox", id: id, value: member.key, disabled: member.you });
      return el("li", {}, tick, " ", el("label", { htmlFor: id, textContent: member.you ? `${member.label} (this phone)` : member.label }));
    }));
    await App.drawReports();
  }

  /**
   * For the room's steward: the reports sealed to this phone, each with a button to hide its post.
   */
  static async drawReports() {
    const list = document.getElementById("report-list");
    const reports = list ? await Board.reports() : [];
    if (!list || !Array.isArray(reports)) {
      return;
    }
    list.replaceChildren(...(reports.length ? reports.map((report) => {
      const li = el("li", {}, el("strong", { textContent: report.summary }), ` — ${REASONS[report.reason]}, from ${report.by}`);
      if (report.note) {
        li.append(el("p", { className: "words", textContent: report.note }));
      }
      if (report.message) {
        li.append(el("p", { className: "note", textContent: `Message from ${report.message.from}, as they signed it:` }), el("p", { className: "words", textContent: report.message.text }));
      }
      const button = el("button", { type: "button", textContent: report.hidden ? "Hidden" : "Hide this post", disabled: report.hidden });
      button.addEventListener("click", async () => {
        button.disabled = true;
        const done = await Board.hide(report.post);
        App.say("rekey-result", done.ok ? `Hidden: "${report.summary}" is off the board.` : done.reason, !done.ok);
        await App.refresh();
      });
      li.append(button);
      return li;
    }) : [el("li", { className: "note", textContent: "No reports." })]));
  }

  static startMembers() {
    document.getElementById("room-rekey")?.addEventListener("click", async (event) => {
      event.target.disabled = true;
      const leave = [...document.querySelectorAll("#member-list input:checked")].map((input) => input.value);
      const done = await Board.rotate(leave);
      App.say("rekey-result", done.ok ? `New room key sealed to ${done.members} phone${done.members === 1 ? "" : "s"}${leave.length ? `, leaving out ${leave.length}` : ""}. Send the new link below to anyone joining from now on.` : done.reason, !done.ok);
      App.drawRoom();
      event.target.disabled = false;
    });
  }

  static startPost() {
    const kind = document.getElementById("post-kind");
    const form = document.getElementById("post-form");
    if (!kind || !form) {
      return;
    }
    for (const profile of Board.kinds()) {
      kind.append(el("option", { value: profile, textContent: Board.WORDS.profiles[profile] ?? profile }));
    }
    kind.addEventListener("change", () => App.drawPostFields());
    App.drawPostFields();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fields = readFields(Board.postFields(kind.value), document.getElementById("post-fields"));
      const text = document.getElementById("post-text")?.value.trim() ?? "";
      const days = Number(document.getElementById("post-days")?.value);
      const posted = await Board.post(kind.value, fields, text, days);
      App.say("post-result", posted.ok ? (posted.queued ? "Posted on this phone. It goes to the room when the relay answers." : `Posted: ${posted.exchange.summary}.`) : posted.reason, !posted.ok);
      if (posted.ok) {
        document.getElementById("post-text").value = "";
        App.refresh();
      }
    });
  }

  static drawPostFields() {
    const box = document.getElementById("post-fields");
    const profile = document.getElementById("post-kind")?.value;
    if (!box || !profile) {
      return;
    }
    box.replaceChildren();
    for (const field of Board.postFields(profile)) {
      const id = `post-field-${field.name}`;
      const input = fieldInput(field, id);
      if (input) {
        box.append(el("label", { htmlFor: id, textContent: field.label }), input);
      }
    }
  }

  static refreshing = null;
  static again = null;

  /**
   * Read the board again and draw both lists and the hours. A call made while one runs gets one
   * more read after it (calls meanwhile share that one), so a step just taken is always drawn.
   */
  static refresh() {
    if (typeof document === "undefined") {
      return Promise.resolve();
    }
    if (App.refreshing) {
      App.again ??= App.refreshing.then(() => {
        App.again = null;
        return App.refresh();
      });
      return App.again;
    }
    App.refreshing = App.draw().finally(() => {
      App.refreshing = null;
    });
    return App.refreshing;
  }

  // Whether this phone is the room's steward, as of the last draw: a steward hides, not reports.
  static stewarding = false;

  static async draw() {
    App.stewarding = await Board.steward();
    const views = await Board.list();
    App.drawList("board-list", views.filter((view) => view.open && !view.role), "Nothing open from other neighbours yet.");
    App.drawList("mine-list", views.filter((view) => view.role), "Nothing of yours yet. Post something, or offer on a post above.");
    await App.drawMembers();
    const hours = await Board.hours();
    App.set("hours-given", String(hours.given));
    App.set("hours-got", String(hours.received));
    for (const refused of Board.refused.splice(0)) {
      App.say("post-result", `The room turned down "${refused.summary}": ${refused.reason}.`, true);
    }
  }

  static drawList(id, views, empty) {
    const list = document.getElementById(id);
    if (!list) {
      return;
    }
    list.replaceChildren(...(views.length ? views.map((view) => App.item(view)) : [el("li", { textContent: empty })]));
  }

  /**
   * One exchange: what it is, where it stands, and a button for each step this phone may take.
   */
  static item(view) {
    const li = el("li");
    const state = `${view.state.replaceAll("_", " ")}${view.lapsed ? " (the last claim lapsed)" : ""}`;
    li.append(el("strong", { textContent: view.summary }), " ", el("span", { className: "state", textContent: state }));
    if (view.text) {
      li.append(el("p", { className: "words", textContent: view.text }));
    } else if (view.sealed) {
      li.append(el("p", { className: "note", textContent: "(Words sealed: this phone has no room key.)" }));
    }
    if (view.hidden) {
      li.append(el("p", { className: "note", textContent: "(The room's steward hid this post: it's off the board for everyone but the phones in it.)" }));
    }
    if (view.strands) {
      const taken = Object.entries(view.strands).map(([name, strand]) => `${name.replace(":", " ")}: ${strand.taker ?? "open"}`);
      li.append(el("p", { className: "note", textContent: taken.join(" · ") }));
    }
    for (const move of view.moves) {
      li.append(App.move(view, move));
    }
    for (const other of view.talk_with ?? []) {
      li.append(App.thread(view, other));
    }
    if (RelayLink.room() && !App.stewarding && view.role !== "poster") {
      li.append(App.report(view, null, "Report this post to the room's steward"));
    }
    const result = el("p", { role: "status", hidden: true });
    li.append(result);
    li.dataset.id = view.id;
    return li;
  }

  static move(view, move) {
    const box = el("div", { className: "move" });
    const label = [move.label];
    if ("slot" in move) {
      label.push(`slot ${move.slot}`);
    }
    if ("leg" in move) {
      label.push(`hand-off ${move.leg + 1}`);
    }
    if ("taker_key" in move) {
      label.push(`neighbour ${move.taker_key.slice(0, 8)}`);
    }
    for (const need of move.needs) {
      const id = `move-${view.id.slice(0, 12)}-${move.event}-${move.slot ?? move.leg ?? move.taker_key?.slice(0, 8) ?? ""}-${need.name}`;
      const input = fieldInput(need, id);
      if (input) {
        box.append(el("label", { htmlFor: id, textContent: need.label }), input);
      }
    }
    const button = el("button", { type: "button", textContent: label.join(": ") });
    button.addEventListener("click", async () => {
      button.disabled = true;
      const data = { ...readFields(move.needs, box) };
      for (const name of ["slot", "leg", "taker_key"]) {
        if (name in move) {
          data[name] = move[name];
        }
      }
      const done = await Board.act(view.id, move.event, data);
      App.say("post-result", done.ok ? `${move.label}: done.${done.queued ? " It goes to the room when the relay answers." : ""}` : done.reason, !done.ok);
      await App.refresh();
      button.disabled = false;
    });
    box.append(button);
    return box;
  }

  /**
   * The private messages with one neighbour on an exchange, and a box to write another. They
   * are read when opened, so the list doesn't fetch every thread each time it's drawn.
   */
  static thread(view, other) {
    const box = el("details", { className: "talk" });
    const list = el("ol", { className: "messages" });
    const input = el("textarea", { maxLength: Board.RULES.max_talk, rows: 2 });
    input.setAttribute("aria-label", `Message to ${other.label}`);
    const button = el("button", { type: "button", textContent: "Send privately" });
    const said = el("p", { role: "status", hidden: true });
    const load = async () => {
      const thread = (await Board.talk(view.id)).find((t) => t.key === other.key);
      list.replaceChildren(...(thread?.messages.length ? thread.messages.map((m) => el("li", { className: m.you ? "you" : "" }, el("span", { className: "note", textContent: m.you ? "You: " : "Them: " }), m.text)) : [el("li", { className: "note", textContent: "No messages yet." })]));
    };
    box.addEventListener("toggle", () => box.open && load());
    button.addEventListener("click", async () => {
      button.disabled = true;
      const done = await Board.say(view.id, other.key, input.value);
      said.hidden = false;
      said.className = done.ok ? "" : "bad";
      said.textContent = done.ok ? "Sent, sealed to this neighbour." : done.reason;
      if (done.ok) {
        input.value = "";
        await load();
      }
      button.disabled = false;
    });
    box.append(el("summary", { textContent: `Messages with ${other.label} (only your two phones can read them)` }), list, input, button, said);
    if (!App.stewarding) {
      box.append(App.report(view, other.key, `Report ${other.label}'s latest message to the steward`));
    }
    return box;
  }

  /**
   * A report to the room's steward: on a post, or with about, on that neighbour's latest message.
   */
  static report(view, about, label) {
    const box = el("details", { className: "report" });
    const id = `report-${view.id.slice(0, 12)}-${about?.slice(0, 8) ?? "post"}`;
    const reason = el("select", { id: id }, ...Object.entries(REASONS).map(([value, words]) => el("option", { value: value, textContent: words })));
    const note = el("textarea", { maxLength: Exchange.REPORT_NOTE_MAX, rows: 2 });
    note.setAttribute("aria-label", "What the steward should know (optional)");
    const button = el("button", { type: "button", textContent: "Send report" });
    const said = el("p", { role: "status", hidden: true });
    button.addEventListener("click", async () => {
      button.disabled = true;
      const done = await Board.report(view.id, reason.value, note.value, about);
      said.hidden = false;
      said.className = done.ok ? "" : "bad";
      said.textContent = done.ok ? "Sent, sealed to the steward. Nobody else can see that you reported it." : done.reason;
      note.value = done.ok ? "" : note.value;
      button.disabled = false;
    });
    box.append(el("summary", { textContent: label }), el("label", { htmlFor: id, textContent: "Why" }), reason, note, button, said);
    return box;
  }

  static set(id, text) {
    const node = document.getElementById(id);
    if (node) {
      node.textContent = text;
    }
  }

  static say(id, text, bad) {
    const node = document.getElementById(id);
    if (node) {
      node.hidden = false;
      node.className = bad ? "bad" : "";
      node.textContent = text;
    }
  }
}

if (typeof window !== "undefined") {
  App.start();
}
