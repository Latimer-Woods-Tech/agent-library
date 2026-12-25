// Building names on the city map (map-labels.js): no name covers another name or a building.
// Run from the repo: node --test "sites/city/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

const { placeLabels, labelBox } = await import("../map-labels.js");

const touch = (a, b) => Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
const square = (i) => ({ x0: i.x - 17, y0: i.y - 17, x1: i.x + 17, y1: i.y + 17 });

test("two long names on neighbouring corners don't overlap", () => {
  // The seed-7 case: corners 80 apart, each name about 120 wide.
  const items = [
    { id: "bakery", x: 200, y: 200, width: 118, height: 14 },
    { id: "shelter", x: 280, y: 200, width: 150, height: 14 },
  ];
  const out = placeLabels(items, { width: 640, height: 480 });
  const [a, b] = items.map((i) => out.get(i.id).box);
  assert.equal(touch(a, b), false, JSON.stringify([a, b]));
  for (const box of [a, b]) for (const i of items) assert.equal(touch(box, square(i)), false);
});

test("a row and a column of buildings: every name clear of every other and of every building", () => {
  const items = [];
  for (let k = 0; k < 4; k += 1) items.push({ id: `row${k}`, x: 80 + 80 * k, y: 240, width: 130, height: 14 });
  for (let k = 0; k < 3; k += 1) items.push({ id: `col${k}`, x: 500, y: 80 + 80 * k, width: 110, height: 14 });
  const out = placeLabels(items, { width: 640, height: 480 });
  const boxes = items.map((i) => out.get(i.id).box);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) assert.equal(touch(boxes[i], boxes[j]), false, `${items[i].id} / ${items[j].id}`);
    for (const it of items) assert.equal(touch(boxes[i], square(it)), false, `${items[i].id} on ${it.id}`);
  }
});

test("a lone name sits centred below its building, inside the map", () => {
  const out = placeLabels([{ id: "a", x: 300, y: 200, width: 90, height: 14 }], { width: 640, height: 480 });
  assert.deepEqual([out.get("a").dy, out.get("a").anchor], [32, "middle"]);
  const near = placeLabels([{ id: "a", x: 20, y: 200, width: 90, height: 14 }], { width: 640, height: 480 }).get("a").box;
  assert.ok(near.x0 >= 0, "a name by the left edge slides right");
  assert.deepEqual(labelBox({ x: 0, y: 0, width: 10, height: 4 }, { dy: 32, anchor: "start" }).x0, -17);
});
