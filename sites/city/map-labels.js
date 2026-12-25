// Where each building's name goes on the city map, so no two names overlap. Two buildings on
// neighbouring corners are 80 units apart and a long name is wider than that, so a name that
// would cover another moves above its building, or slides to one side. The page measures each
// name and draws it where this says.
//
// No DOM code: the page (script.js) and the node tests (tests/map-labels.test.mjs) run it alike.

// A building's square, either side of its corner, and the gap a name keeps from things.
const HALF = 17;
const GAP = 2;

// The places a name may go, best first: below its building, then above, each centred, then
// slid right, then slid left. dy is the text's baseline from the corner.
const SPOTS = [
  { dy: 32, anchor: "middle" },
  { dy: -24, anchor: "middle" },
  { dy: 32, anchor: "start" },
  { dy: 32, anchor: "end" },
  { dy: -24, anchor: "start" },
  { dy: -24, anchor: "end" },
];

/**
 * The box a name covers in one spot.
 *
 * :param item: {x, y, width, height}: the corner, and the name's measured size.
 * :param spot: One of SPOTS.
 * :return: {x0, y0, x1, y1}.
 */
export function labelBox(item, spot) {
  const x0 = spot.anchor === "middle" ? item.x - item.width / 2 : spot.anchor === "start" ? item.x - HALF : item.x + HALF - item.width;
  // A baseline sits about a fifth of the text's height above its bottom.
  const y1 = item.y + spot.dy + item.height * 0.25;
  return { x0, y0: y1 - item.height, x1: x0 + item.width, y1 };
}

function overlap(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + GAP;
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + GAP;
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * A spot for every name, so none covers another name or another building.
 *
 * Names are placed left to right; each takes the first spot that covers nothing placed so
 * far, no building and nothing outside the map. When every spot covers something, it takes
 * the one that covers least.
 *
 * :param items: [{id, x, y, width, height}]: each building's corner and its name's size.
 * :param bounds: {width, height} of the map, or null for no edge.
 * :return: A Map of id to {dy, anchor, box}.
 */
export function placeLabels(items, bounds = null) {
  const buildings = items.map((item) => ({ x0: item.x - HALF, y0: item.y - HALF, x1: item.x + HALF, y1: item.y + HALF }));
  const placed = [];
  const out = new Map();
  for (const item of [...items].sort((a, b) => a.x - b.x || a.y - b.y)) {
    let best = null;
    for (const spot of SPOTS) {
      const box = labelBox(item, spot);
      const outside = bounds ? Math.max(0, -box.x0) + Math.max(0, box.x1 - bounds.width) + Math.max(0, -box.y0) + Math.max(0, box.y1 - bounds.height) : 0;
      const cost = placed.reduce((sum, other) => sum + overlap(box, other), 0) + buildings.reduce((sum, b) => sum + overlap(box, b), 0) + outside * item.height;
      if (!best || cost < best.cost) best = { ...spot, box, cost };
      if (cost === 0) break;
    }
    placed.push(best.box);
    out.set(item.id, { dy: best.dy, anchor: best.anchor, box: best.box });
  }
  return out;
}
