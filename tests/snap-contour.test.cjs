const assert = require('node:assert/strict');
const test = require('node:test');
const snapContour = require('../site/editor/snap-contour.js');
const geometry = require('../site/editor/geometry.js');

test('snapping copies a nearby shared edge and its corners without crossing', () => {
  const field = { label: 'field', clipped: false, points: [[10, 10], [99, 10], [99, 88], [10, 88]] };
  const forest = { label: 'trees', clipped: false, points: [[102, 10], [170, 10], [170, 88], [102, 88], [101, 50]] };
  const snapped = snapContour(field, [forest], 4);
  assert.deepEqual(snapped.points, [[10, 10], [102, 10], [101, 50], [102, 88], [10, 88]]);
  assert.equal(geometry.interiorsOverlap(snapped, forest), false);
  assert.deepEqual(snapContour(field, [forest], 1), field);
});
