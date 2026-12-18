// The room bar every food-rescue page shows: which room it is in, a button to open a new one,
// and a link that opens each other site in the same room, to send to the other phones.
// Shared byte for byte by every food-rescue site.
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
      const opened = await RelayLink.open();
      if (opened.ok) {
        const url = new URL(globalThis.location.href);
        url.searchParams.set("room", opened.room);
        globalThis.history?.replaceState(null, "", url);
      }
      RoomBar.draw(opened.ok ? null : opened.reason);
      changed();
    });
    RoomBar.draw();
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
  }
}
