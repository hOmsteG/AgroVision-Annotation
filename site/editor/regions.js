"use strict";

const annotationRegions = (() => {
  function flood(pixels, width, height, seed, excluded, tolerance) {
    const count = width * height;
    const selected = new Uint8Array(count);
    const seen = new Uint8Array(count);
    const queue = new Int32Array(count);
    let next = 0, length = 0;
    const source = seed * 4;
    const maxDistance = 3 * tolerance ** 2;
    function add(index) {
      if (seen[index]) return;
      seen[index] = 1;
      const offset = index * 4;
      if (excluded[index] || !pixels[offset + 3]) return;
      const red = pixels[offset] - pixels[source];
      const green = pixels[offset + 1] - pixels[source + 1];
      const blue = pixels[offset + 2] - pixels[source + 2];
      if (red * red + green * green + blue * blue > maxDistance) return;
      selected[index] = 1;
      queue[length++] = index;
    }
    add(seed);
    while (next < length) {
      const index = queue[next++], x = index % width;
      if (x) add(index - 1);
      if (x < width - 1) add(index + 1);
      if (index >= width) add(index - width);
      if (index < count - width) add(index + width);
    }
    return selected;
  }

  return { flood };
})();
if (typeof module !== "undefined") module.exports = annotationRegions;
