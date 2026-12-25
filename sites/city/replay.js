// A recorded run of the city desk, replayed for visitors without a model key. The recording,
// tests/recorded/2026-12-24-city-desk.json (in the repository, not served), is one session on
// 2026-12-24 (openai/gpt-4o-mini, the demo's own key): its turns (each question, the confirm
// card as shown, the reply, and seconds from asking to the reply) and the page's trace log (each
// agent, hand-off and tool call). The key is never in it. Steps of kind you, handoff, confirm and
// reply are word for word from it; act and city are our captions of what the log shows, marked
// as captions on the page. Only the pacing is made up. tests/replay.test.mjs checks every step.

const STEPS = [
  { kind: "you", text: "Have Lantern Row Kitchen release its leftover food." },
  { kind: "handoff", from: "City desk", to: "Donor agent", agent: "donor_agent", text: "release food from Lantern Row Kitchen" },
  { kind: "act", who: "Donor agent", tool: "website_list_parties", text: "Looks up the city's donors." },
  { kind: "confirm", who: "Donor agent", title: "Release this lot?", text: "The donor signs a ticket and offers the lot to a receiver with room. Every party in the city can check it.", rows: [["Signed by", "Donor 1 (Lantern Row Kitchen)"], ["Cost", "Free: nothing is charged"]], answer: "Sign the ticket" },
  { kind: "act", who: "Donor agent", tool: "website_release_food", text: "Donor 1 signs the ticket and offers the lot." },
  { kind: "reply", who: "City desk", seconds: 13, text: "I have successfully released food from Lantern Row Kitchen. Here are the details:\n\nRun ID: 11c60287b679c0b4021548e605ede27f33b8c64715afc7b8bf4109d74527d10a\nWhat: Stew trays\nPortions: 30\nDonor: Donor 1 (Lantern Row Kitchen)\nReceiver: Receiver 4 (Underhill Shelter)\nState: Offered\nSafe Until: Day 1, 13:30\nPickup By: Day 1, 11:45\n\nIf you need any further assistance, feel free to ask!" },
  { kind: "city", text: "Nobody assigned it: in the next few city minutes, Driver 11's phone took the run on its own." },
  { kind: "you", text: "Which runs are on the road right now?" },
  { kind: "handoff", from: "City desk", to: "Driver agent", agent: "driver_agent", text: "list runs on the road" },
  { kind: "act", who: "Driver agent", tool: "website_get_runs", text: "Reads the open runs." },
  { kind: "reply", who: "City desk", seconds: 12, text: "There is currently one open run on the road:\n\nRun ID: 11c60287b679c0b4021548e605ede27f33b8c64715afc7b8bf4109d74527d10a\nWhat: Stew trays\nPortions: 30\nDonor: Donor 1 (Lantern Row Kitchen)\nReceiver: Receiver 4 (Underhill Shelter)\nDriver: Driver 11\nState: Accepted\nSafe Until: Day 1, 13:30\nPickup By: Day 1, 11:45\nBooked Ready At: Day 1, 11:23\nPromised Twice: No\n\nIf you need more information or assistance, let me know!" },
];

const PACE_MS = 1100;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

// Lines quoted word for word from the recording carry data-verbatim: they are what an agent or
// the visitor said, not the page's own words (so the page's word checks leave them out).
function line(step) {
  if (step.kind === "you") return el("li", { class: "you", "data-verbatim": "" }, el("strong", {}, "You: "), step.text);
  if (step.kind === "handoff") return el("li", { class: "handoff", "data-verbatim": "" }, el("strong", {}, `${step.from} → ${step.to}: `), el("q", {}, step.text));
  if (step.kind === "act") return el("li", { class: "act caption" }, el("strong", {}, `${step.who}: `), step.text);
  if (step.kind === "city") return el("li", { class: "city caption" }, step.text);
  if (step.kind === "confirm") {
    const rows = el("dl");
    for (const [term, value] of step.rows) rows.append(el("dt", {}, term), el("dd", {}, value));
    return el("li", { class: "confirm", "data-verbatim": "" }, el("strong", {}, `${step.who} asks you first: ${step.title}`), el("p", {}, step.text), rows, el("p", { class: "answer" }, `You: ${step.answer}`));
  }
  // The reply's first line, with the rest (word for word) a click away.
  const [first, ...rest] = step.text.split("\n");
  return el("li", { class: "reply", "data-verbatim": "" }, el("strong", {}, `${step.who} (${step.seconds} s): `), first, el("details", {}, el("summary", {}, "Its whole reply"), el("p", {}, rest.join("\n").trim())));
}

let timer = null;

function play() {
  const list = document.getElementById("replay-steps");
  if (!list) return;
  clearTimeout(timer);
  list.replaceChildren();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let i = 0;
  const next = () => {
    list.append(line(STEPS[i]));
    i += 1;
    if (i < STEPS.length) timer = setTimeout(next, still ? 0 : PACE_MS);
  };
  next();
}

export { STEPS };

if (typeof document !== "undefined") {
  document.getElementById("replay-again")?.addEventListener("click", play);
  play();
}
