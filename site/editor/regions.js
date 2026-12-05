"use strict";

const annotationRegions = (() => {
  function neighbors(index, width, count, visit) {
    if (index % width) visit(index - 1);
    if (index % width < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < count - width) visit(index + width);
  }

  function colorDistance(colors, first, second) {
    const a = 4 * first, b = 4 * second;
    return (colors[a] - colors[b]) ** 2 + (colors[a + 1] - colors[b + 1]) ** 2 + (colors[a + 2] - colors[b + 2]) ** 2;
  }

  function smooth(pixels, width, height, excluded, tolerance) {
    const filtered = pixels.slice();
    const edge = 3 * (tolerance * 1.8) ** 2;
    for (let index = 0; index < width * height; index++) {
      if (excluded[index] || !pixels[index * 4 + 3]) continue;
      const x = index % width, y = Math.floor(index / width), offset = index * 4;
      let samples = 0, red = 0, green = 0, blue = 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
          const nearby = yy * width + xx, base = nearby * 4;
          if (excluded[nearby] || !pixels[base + 3] || colorDistance(pixels, index, nearby) > edge) continue;
          samples++;
          red += pixels[base]; green += pixels[base + 1]; blue += pixels[base + 2];
        }
      }
      filtered[offset] = red / samples;
      filtered[offset + 1] = green / samples;
      filtered[offset + 2] = blue / samples;
    }
    return filtered;
  }

  function fillTinyHoles(selected, pixels, width, height, excluded) {
    const count = width * height, seen = new Uint8Array(count), queue = new Int32Array(count);
    const limit = Math.max(4, Math.min(60, Math.round(count * 0.0007)));
    for (let root = 0; root < count; root++) {
      if (selected[root] || excluded[root] || seen[root] || !pixels[root * 4 + 3]) continue;
      let size = 1, bounded = true;
      queue[0] = root;
      seen[root] = 1;
      for (let cursor = 0; cursor < size; cursor++) {
        const index = queue[cursor], x = index % width;
        if (!x || x === width - 1 || index < width || index >= count - width) bounded = false;
        neighbors(index, width, count, next => {
          if (excluded[next] || !pixels[next * 4 + 3]) { bounded = false; return; }
          if (seen[next] || selected[next]) return;
          seen[next] = 1;
          queue[size++] = next;
        });
      }
      if (bounded && size <= limit) for (let index = 0; index < size; index++) selected[queue[index]] = 1;
    }
  }

  function flood(pixels, width, height, seed, excluded, tolerance) {
    const count = width * height;
    const selected = new Uint8Array(count);
    if (excluded[seed] || !pixels[seed * 4 + 3]) return selected;
    const colors = smooth(pixels, width, height, excluded, tolerance);
    const queue = new Int32Array(count);
    const strong = 3 * tolerance ** 2, reachable = 3 * (1.8 * tolerance) ** 2, local = 3 * (0.8 * tolerance) ** 2;
    queue[0] = seed;
    selected[seed] = 1;
    let length = 1;
    for (let cursor = 0; cursor < length; cursor++) {
      const previous = queue[cursor];
      neighbors(previous, width, count, next => {
        if (selected[next] || excluded[next] || !pixels[next * 4 + 3]) return;
        const anchor = colorDistance(colors, next, seed);
        const step = colorDistance(colors, next, previous);
        if (anchor > reachable || (anchor > strong && step > local) || step > reachable) return;
        selected[next] = 1;
        queue[length++] = next;
      });
    }
    fillTinyHoles(selected, pixels, width, height, excluded);
    return selected;
  }

  function extendToBoundaries(selected, excluded, width, height) {
    const extended = selected.slice();
    for (let index = 0; index < selected.length; index++) {
      if (!selected[index]) continue;
      const x = index % width, y = Math.floor(index / width);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
          const next = yy * width + xx;
          if (excluded[next]) extended[next] = 1;
        }
      }
    }
    return extended;
  }

  return { flood, extendToBoundaries };
})();
if (typeof module !== "undefined") module.exports = annotationRegions;
