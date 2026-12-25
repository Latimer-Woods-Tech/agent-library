// The room bar every food-rescue page shows: which room it is in, a button to open a new one,
// and a link that opens each other site in the same room, to send to the other phones. From the
// phone that opened the room, each link also carries that site's one-time seat. Below the
// links: who is in the room and who isn't yet, this site's recovery code, taking the site
// over from a lost phone, and new links for the sites not in yet.
// Shared byte for byte by every food-rescue site.
import { Ed25519 } from "./ed25519.js";
import { Custody } from "./custody.js";
import { RelayLink } from "./relay-link.js";

const SITES = [
  ["Kitchen", "https://kitchen.agentlibrary.example"],
  ["Bakery", "https://bakery.agentlibrary.example"],
  ["Shelter", "https://shelter.agentlibrary.example"],
  ["Fridge", "https://pantry.agentlibrary.example"],
  ["Driver", "https://driver.agentlibrary.example"],
];
// Any phone can drive, so the driver's link has no seat: drivers sign as themselves.
const DRIVER = "https://driver.agentlibrary.example";
const label = (origin) => SITES.find(([, o]) => o === origin)?.[0] ?? origin;

/**
 * Draws the room bar into #room-bar, if the page has one.
 */
export class RoomBar {
  /**
   * Fill the bar and wire its button.
   *
   * :param changed: Called after a new room is opened, so the page can sync.
   * :param keyStore: This site's device key store, or null on a page that signs as no site
   *     (the driver's).
   */
  static start(changed = () => {}, keyStore = null) {
    const bar = document.getElementById("room-bar");
    if (!bar) {
      return;
    }
    RoomBar.keyStore = keyStore;
    RelayLink.keyStore = keyStore;
    RoomBar.changed = changed;
    document.getElementById("room-open")?.addEventListener("click", async () => {
      const opened = await RelayLink.open(SITES.map(([, origin]) => origin).filter((origin) => origin !== DRIVER));
      if (opened.ok) {
        const url = new URL(globalThis.location.href);
        url.searchParams.set("room", opened.room);
        globalThis.history?.replaceState(null, "", url);
      }
      RoomBar.draw(opened.ok ? null : opened.reason);
      changed();
    });
    RoomBar.draw();
    RoomBar.signing(bar);
    if (globalThis.navigator?.storage?.persist) {
      // Ask the browser not to clear this site's key and codes when space runs low.
      globalThis.navigator.storage.persist().catch(() => {});
    }
  }

  static keyStore = null;

  static changed = () => {};

  // What this phone just did to the room (new links, a takeover): kept on the line across
  // redraws for a minute, so a page's own refresh doesn't wipe it before it's read.
  static notice = null;

  static tell(text) {
    RoomBar.notice = { text: text, until: Date.now() + 60000 };
  }

  /**
   * Who is in the room, and what this phone can do about it: show its recovery code, take the
   * site over from a lost phone, or make new links for the sites not in yet.
   */
  static async drawWho() {
    const bar = document.getElementById("room-bar");
    let box = document.getElementById("room-who");
    if (!bar) {
      return;
    }
    if (!box) {
      box = document.createElement("div");
      box.id = "room-who";
      bar.append(box);
    }
    if (!RelayLink.room()) {
      box.replaceChildren();
      return;
    }
    // Not while someone is typing a code, or reading this site's: checked again after each wait,
    // since a code can be opened while the room is being read.
    const busy = () => document.getElementById("takeover-code")?.value || document.getElementById("recovery-code");
    const status = await RelayLink.who();
    if (!status.ok || busy()) {
      return;
    }
    const here = globalThis.location?.origin;
    const parts = [];
    const inRoom = Object.keys(status.keys).map(label);
    parts.push(RoomBar.para(`In this room: ${inRoom.length ? inRoom.join(", ") : "no site has signed yet"}.${status.waiting.length ? ` Not in yet: ${status.waiting.map(label).join(", ")}.` : ""}`, "room-in"));
    for (const handover of status.handovers) {
      parts.push(RoomBar.para(`${label(handover.origin)} changed phones at ${new Date(handover.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Records from its old phone still check; only the new one signs now.`, null, "note"));
    }
    if (RoomBar.keyStore) {
      const mine = (await Custody.deviceKey(RoomBar.keyStore)).public_x;
      const bound = status.keys[here];
      if (bound === mine) {
        const code = RelayLink.recoveryCode();
        if (code) {
          parts.push(RoomBar.reveal(code));
        }
        const missing = status.waiting.filter((origin) => origin !== here);
        if (missing.length) {
          parts.push(RoomBar.button(`New links for ${missing.map(label).join(", ")}`, "room-reissue", async () => {
            const made = await RelayLink.reissue(missing, RoomBar.keyStore);
            if (made.ok) {
              RoomBar.tell("New links below. The old links for those sites no longer work.");
            }
            RoomBar.draw(made.ok ? null : made.reason);
          }));
        }
      } else if (bound) {
        parts.push(RoomBar.takeOverForm());
      }
    }
    if (!busy()) {
      box.replaceChildren(...parts);
    }
  }

  static para(text, id = null, className = null) {
    const p = document.createElement("p");
    if (id) {
      p.id = id;
    }
    if (className) {
      p.className = className;
    }
    p.textContent = text;
    return p;
  }

  static button(text, id, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.id = id;
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  }

  static say(text, bad = false) {
    const line = document.getElementById("room-line");
    if (line) {
      line.textContent = text;
      line.classList.toggle("bad", bad);
    }
  }

  /**
   * This site's recovery code, behind a button so it isn't on screen for anyone passing.
   */
  static reveal(code) {
    const box = document.createElement("div");
    // Put on the page only when asked for, and taken off again.
    box.append(RoomBar.button("Show this site's recovery code", "recovery-show", () => {
      const shown = document.getElementById("recovery-code");
      if (shown) {
        shown.remove();
      } else {
        const para = RoomBar.para(`Recovery code: ${code}. Write it down and keep it off this phone. If this phone is lost, the site's next phone takes over with it.`, "recovery-code", "door-code");
        box.append(para);
        setTimeout(() => para.remove(), 60000);
      }
    }));
    return box;
  }

  /**
   * The form for a phone whose site already signs from another phone in this room.
   */
  static takeOverForm() {
    const form = document.createElement("form");
    form.id = "takeover";
    const note = RoomBar.para("Another phone signs for this site in this room. If that phone is lost, enter its recovery code and this phone signs instead.", null, "note");
    const input = document.createElement("input");
    input.id = "takeover-code";
    input.autocomplete = "off";
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("aria-label", "Recovery code");
    input.placeholder = "XXXX-XXXX-XXXX";
    const go = document.createElement("button");
    go.type = "submit";
    go.textContent = "Take over this site";
    form.append(note, input, go);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const taken = await RelayLink.takeOver(input.value, RoomBar.keyStore);
      if (taken.ok) {
        input.value = "";
        RoomBar.tell("This phone signs for this site now, with a new recovery code: press \"Show this site's recovery code\" and write it down. The old code no longer works.");
        RoomBar.draw();
        RoomBar.changed();
      } else {
        RoomBar.say(taken.reason, true);
      }
    });
    return form;
  }

  /**
   * Say under the bar when this browser signs with the page's own code, or can't sign at all.
   *
   * :param bar: The #room-bar element.
   */
  static async signing(bar) {
    const status = await Ed25519.status();
    if (!status.line) {
      return;
    }
    const note = document.createElement("p");
    note.id = "sign-line";
    note.className = status.ok ? "note" : "bad";
    note.setAttribute("role", "status");
    note.textContent = status.line;
    bar.append(note);
  }

  /**
   * Redraw the line and the links.
   *
   * :param problem: A reason to show instead of the line, or null.
   */
  static draw(problem = null) {
    const line = document.getElementById("room-line");
    if (line) {
      const notice = RoomBar.notice && Date.now() < RoomBar.notice.until ? RoomBar.notice.text : null;
      line.textContent = problem ?? [notice, RelayLink.line()].filter(Boolean).join(" ");
      line.classList.toggle("bad", Boolean(problem) || RelayLink.status === "offline");
    }
    const links = document.getElementById("room-links");
    if (!links) {
      return;
    }
    links.replaceChildren();
    RoomBar.drawWho();
    if (!RelayLink.room()) {
      return;
    }
    const here = globalThis.location?.origin;
    for (const [label, origin] of SITES.filter(([, origin]) => origin !== here)) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = RelayLink.joinLink(origin);
      a.textContent = `${label} in this room`;
      li.append(a);
      links.append(li);
    }
    const before = RelayLink.previous();
    if (before) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.id = "room-back";
      a.href = `${here}/?room=${before}`;
      a.textContent = `Back to room ${before}`;
      li.append("This phone was in another room before this link. Its records there are kept: ", a);
      links.append(li);
    }
    if (Object.keys(RelayLink.seats(RelayLink.room())).some((origin) => origin !== here)) {
      const note = document.createElement("li");
      note.className = "note";
      note.textContent = "Each link lets the first device that opens it sign for that site in this room. Send it to that site's phone only.";
      links.append(note);
    }
  }
}
