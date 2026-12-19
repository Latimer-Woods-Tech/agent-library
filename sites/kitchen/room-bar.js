// The room bar every food-rescue page shows: which room it is in, a button to open a new one,
// and a link that opens each other site in the same room, to send to the other phones. From the
// phone that opened the room, each link also carries that site's one-time seat.
// Shared byte for byte by every food-rescue site.
import { Ed25519 } from "./ed25519.js";
import { RelayLink } from "./relay-link.js";

const SITES = [
  ["Kitchen", "https://kitchen.agentlibrary.example"],
  ["Bakery", "https://bakery.agentlibrary.example"],
  ["Shelter", "https://shelter.agentlibrary.example"],
  ["Fridge", "https://pantry.agentlibrary.example"],
  ["Driver", "https://driver.agentlibrary.example"],
];

/**
 * Draws the room bar into #room-bar, if the page has one.
 */
export class RoomBar {
  /**
   * Fill the bar and wire its button.
   *
   * :param changed: Called after a new room is opened, so the page can sync.
   */
  static start(changed = () => {}) {
    const bar = document.getElementById("room-bar");
    if (!bar) {
      return;
    }
    document.getElementById("room-open")?.addEventListener("click", async () => {
      const opened = await RelayLink.open(SITES.map(([, origin]) => origin));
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
      line.textContent = problem ?? RelayLink.line();
      line.classList.toggle("bad", Boolean(problem) || RelayLink.status === "offline");
    }
    const links = document.getElementById("room-links");
    if (!links) {
      return;
    }
    links.replaceChildren();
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
    if (Object.keys(RelayLink.seats(RelayLink.room())).some((origin) => origin !== here)) {
      const note = document.createElement("li");
      note.className = "note";
      note.textContent = "Each link lets the first device that opens it sign for that site in this room. Send it to that site's phone only.";
      links.append(note);
    }
  }
}
