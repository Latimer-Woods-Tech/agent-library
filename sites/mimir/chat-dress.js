// Small finishing touches on the chat panel, done from the page's side so the vendored runtime
// stays byte for byte upstream. The runtime draws the panel after the page loads, so this waits
// for it:
// - the message box gets a name a screen reader can say (the runtime gives it a placeholder only);
// - the key settings start closed. A visitor without a key still sees the recorded run and the
//   page's own content first, and opens the settings with one click when they want to ask.
const LABEL = "Your message to this page's assistant";

/**
 * Labels the message box and closes the key settings once, whenever the runtime draws them.
 *
 * :return: True once the panel has been dressed.
 */
export function dress() {
  const input = document.getElementById("ns-input");
  if (!input) return false;
  if (!input.hasAttribute("aria-label")) input.setAttribute("aria-label", LABEL);
  const settings = document.querySelector("details.key-settings");
  if (settings && !settings.dataset.dressed) {
    settings.dataset.dressed = "true";
    settings.open = false;
  }
  return true;
}

if (typeof document !== "undefined" && typeof MutationObserver !== "undefined" && document.body) {
  // Keep watching: the runtime can draw the panel again (a new key, a reset), and the new box
  // needs its name too.
  // Only the panel is watched: a page whose map or ledger changes many times a second (the
  // city) doesn't pay for this on every change.
  new MutationObserver(() => dress()).observe(document.getElementById("agent-app") ?? document.body, { childList: true, subtree: true });
  dress();
}
