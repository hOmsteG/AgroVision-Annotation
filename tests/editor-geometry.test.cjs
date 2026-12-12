const assert = require("node:assert/strict");
const test = require("node:test");
const { contoursInHole, simplifyEditedContour, validContour } = require("../site/editor/annotation.js");
const geometry = require("../site/editor/geometry.js");

const contour = (points, extra = {}) => ({ label: "field", clipped: false, points, ...extra });
const rectangle = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

test("simplification removes dense pixel stairs even beside the same staircase", () => {
  const stairs = [[10, 10]];
  for (let step = 1; step <= 60; step++) stairs.push([10 + step, 9 + step], [10 + step, 10 + step]);
  const shape = contour([...stairs, [10, 70]]);
  const neighbor = contour([...stairs, [70, 10]], { label: "trees" });
  const result = simplifyEditedContour(shape, [100, 100], [neighbor]);
  assert.ok(result.points.length < shape.points.length / 4);
  assert.ok(validContour(result, [100, 100]));
  assert.equal(geometry.interiorsOverlap(result, neighbor), false);
  assert.ok(Math.abs(geometry.ringArea(result.points) - geometry.ringArea(shape.points)) <=
    0.03 * geometry.ringArea(shape.points));
});

test("simplification includes hole vertices while retaining closed holes and nearby contours", () => {
  const ring = [];
  for (let x = 10; x < 40; x++) ring.push([x, 10]);
  ring.push([40, 10], [40, 40], [10, 40]);
  const parent = contour(rectangle(0, 0, 70, 70), { holes: [ring] });
  const interior = contour(rectangle(12, 12, 25, 25), { label: "water" });
  const simplified = simplifyEditedContour(parent, [100, 100], [interior]);
  assert.equal(simplified.holes[0].length, 4);
  assert.ok(validContour(simplified, [100, 100]));
  assert.equal(geometry.interiorsOverlap(simplified, interior), false);
});

test("closing one hole removes contained polygons and strokes without touching adjacent holes or crossing shapes", () => {
  const hole = rectangle(10, 10, 35, 35);
  const otherHole = rectangle(50, 10, 13, 13);
  const fill = contour(hole, { label: "water" });
  const stroke = contour([[16, 22], [19, 25]], { label: "road", stroke_width: 2 });
  const crossing = contour(rectangle(35, 20, 12, 10));
  const other = contour(rectangle(52, 12, 2, 2));
  const touching = contour([[9, 20], [9, 25]], { label: "road", stroke_width: 2 });
  const parent = contour(rectangle(0, 0, 70, 70), { holes: [hole, otherHole] });
  assert.deepEqual(contoursInHole([stroke, parent, fill, crossing, other, touching], 1, hole), [0, 2]);
});
