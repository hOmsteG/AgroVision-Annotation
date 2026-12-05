const assert = require('node:assert/strict');
const test = require('node:test');
const { flood, extendToBoundaries } = require('../site/editor/regions.js');

test('fill crosses natural color variation while keeping strong boundaries and neighboring contours', () => {
  const width = 20, height = 16;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const excluded = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const brightness = x < 7 ? 45 : x < 14 ? 79 : 190;
      const shade = brightness + (x + y) % 5;
      pixels.set([shade, shade + 12, shade + 2, 255], (y * width + x) * 4);
      if (x === 14) excluded[y * width + x] = 1;
    }
  }
  // A bright speck in the field should not turn into a separate hole.
  pixels.set([225, 225, 225, 255], (8 * width + 8) * 4);
  const mask = flood(pixels, width, height, 2 + 8 * width, excluded, 24);
  assert.equal(mask[8 * width + 12], 1);
  assert.equal(mask[8 * width + 8], 1);
  assert.equal(mask[8 * width + 14], 0);
  assert.equal(mask[8 * width + 16], 0);
  const extended = extendToBoundaries(mask, excluded, width, height);
  assert.equal(extended[8 * width + 14], 1);
  assert.equal(extended[8 * width + 15], 0);
});
