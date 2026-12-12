"use strict";

const annotationGeometry = (() => {
  const clip = typeof module === "undefined" ? globalThis.polygonClipping : require("./vendor/polygon-clipping.umd.min.js");
  const EPSILON = 1e-8;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const turn = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const equal = (a, b) => distance(a, b) <= EPSILON;
  const between = (a, b, p) => Math.abs(turn(a, b, p)) <= EPSILON &&
    p.every((v, i) => v >= Math.min(a[i], b[i]) - EPSILON && v <= Math.max(a[i], b[i]) + EPSILON);

  function fraction(point, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    return ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy);
  }

  const interpolate = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const project = (p, a, b) => equal(a, b) ? a : interpolate(a, b, Math.max(0, Math.min(1, fraction(p, a, b))));
  const edgeDistance = (p, a, b) => distance(p, project(p, a, b));

  function crossing(a, b, c, d) {
    const sided = (first, second) => Math.abs(first) > EPSILON && Math.abs(second) > EPSILON && first * second < 0;
    return sided(turn(a, b, c), turn(a, b, d)) && sided(turn(c, d, a), turn(c, d, b));
  }

  function segmentsTouch(a, b, c, d) {
    return crossing(a, b, c, d) || between(a, b, c) || between(a, b, d) || between(c, d, a) || between(c, d, b);
  }

  function segmentDistance(a, b, c, d) {
    if (segmentsTouch(a, b, c, d)) return 0;
    return Math.min(edgeDistance(a, c, d), edgeDistance(b, c, d), edgeDistance(c, a, b), edgeDistance(d, a, b));
  }

  function edges(points, closed = true) {
    return points.slice(0, closed ? points.length : -1).map((p, i) => [p, points[(i + 1) % points.length]]);
  }

  function locate(point, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j], b = ring[i];
      if (between(a, b, point)) return 0;
      if ((a[1] > point[1]) !== (b[1] > point[1]) &&
          point[0] < a[0] + (point[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) inside = !inside;
    }
    return inside ? 1 : -1;
  }

  function contains(contour, point) {
    if (contour.stroke_width) {
      return edges(contour.points, false).some(([a, b]) => edgeDistance(point, a, b) <= contour.stroke_width / 2);
    }
    return locate(point, contour.points) === 1 && !(contour.holes || []).some(ring => locate(point, ring) >= 0);
  }

  function validHoles(points, holes) {
    const outline = edges(points);
    return holes.every((ring, index) => {
      if (ring.some(p => locate(p, points) !== 1)) return false;
      const rim = edges(ring);
      if (rim.some(([a, b]) => outline.some(([c, d]) => segmentsTouch(a, b, c, d)))) return false;
      return holes.slice(0, index).every(other =>
        locate(ring[0], other) === -1 && locate(other[0], ring) === -1 &&
        !rim.some(([a, b]) => edges(other).some(([c, d]) => segmentsTouch(a, b, c, d))));
    });
  }

  function boundary(contour) {
    return [contour.points, ...(contour.holes || [])].flatMap((ring, index) => {
      const rim = edges(ring);
      const area = rim.reduce((sum, [a, b]) => sum + a[0] * b[1] - a[1] * b[0], 0);
      return rim.map(([a, b]) => ({ a, b, side: Math.sign(area) * (index ? -1 : 1), cuts: [0, 1] }));
    });
  }

  function addCuts(edge, a, b) {
    for (const p of [a, b]) {
      if (between(edge.a, edge.b, p)) edge.cuts.push(Math.max(0, Math.min(1, fraction(p, edge.a, edge.b))));
    }
  }

  function insideAfterCut(boundaryEdges, other) {
    return boundaryEdges.some(({ a, b, cuts }) => {
      cuts.sort((x, y) => x - y);
      return cuts.some((t, index) => index > 0 && t - cuts[index - 1] > EPSILON &&
        contains(other, interpolate(a, b, (t + cuts[index - 1]) / 2)));
    });
  }

  function bounds(contour) {
    const result = [Infinity, Infinity, -Infinity, -Infinity];
    const radius = (contour.stroke_width || 0) / 2;
    for (const [x, y] of contour.points) {
      result[0] = Math.min(result[0], x - radius);
      result[1] = Math.min(result[1], y - radius);
      result[2] = Math.max(result[2], x + radius);
      result[3] = Math.max(result[3], y + radius);
    }
    return result;
  }

  const barrierCache = new WeakMap();
  function barrier(contour) {
    let cached = barrierCache.get(contour);
    if (!cached) {
      const rings = [contour.points, ...(contour.holes || [])];
      cached = { box: bounds(contour), rim: rings.flatMap(ring => edges(ring, !contour.stroke_width)) };
      barrierCache.set(contour, cached);
    }
    return cached;
  }

  function meetsBox(a, b, box, padding) {
    return ![0, 1].some(axis => Math.max(a[axis], b[axis]) < box[axis] - padding ||
      Math.min(a[axis], b[axis]) > box[axis + 2] + padding);
  }

  function blockedAt(point, contours, padding = 0) {
    return contours.some(contour => {
      const { box, rim } = barrier(contour);
      if (!meetsBox(point, point, box, padding)) return false;
      const radius = padding + (contour.stroke_width || 0) / 2;
      return (!contour.stroke_width && contains(contour, point)) ||
        (radius > 0 && rim.some(([a, b]) => edgeDistance(point, a, b) < radius - EPSILON));
    });
  }

  function firstEntry(a, b, contour, padding) {
    const { box, rim } = barrier(contour);
    if (!meetsBox(a, b, box, padding)) return 1;
    if (!contour.stroke_width && contains(contour, a)) return 0;
    const radius = padding + (contour.stroke_width || 0) / 2;
    if (radius > 0) {
      let safe = 0, blocked = 1;
      const touches = end => rim.some(([c, d]) => segmentDistance(a, end, c, d) < radius - EPSILON);
      if (!touches(b)) return 1;
      // A longer prefix cannot lose an existing intersection with the buffered edge.
      for (let step = 0; step < 20; step++) {
        const middle = (safe + blocked) / 2;
        if (touches(interpolate(a, b, middle))) blocked = middle;
        else safe = middle;
      }
      return safe;
    }
    const edge = { a, b, cuts: [0, 1] };
    for (const [c, d] of rim) {
      if (crossing(a, b, c, d)) {
        const side = turn(c, d, a);
        edge.cuts.push(side / (side - turn(c, d, b)));
      } else {
        addCuts(edge, c, d);
      }
    }
    edge.cuts.sort((x, y) => x - y);
    for (let i = 1; i < edge.cuts.length; i++) {
      const from = edge.cuts[i - 1], to = edge.cuts[i];
      if (to - from > EPSILON && contains(contour, interpolate(a, b, (from + to) / 2))) return from;
    }
    return 1;
  }

  function clearSegment(a, b, contours, padding = 0) {
    return equal(a, b) ? !blockedAt(a, contours, padding)
      : contours.every(contour => firstEntry(a, b, contour, padding) === 1);
  }

  function limitSegment(a, b, contours, padding = 0) {
    const length = distance(a, b);
    if (length <= EPSILON) return b;
    const limit = contours.reduce((current, contour) => Math.min(current, firstEntry(a, b, contour, padding)), 1);
    // Leave a small gap in image coordinates when stopping at a crossing.
    return limit === 1 ? b : interpolate(a, b, Math.max(0, limit - 0.03 / length));
  }

  function interiorsOverlap(first, second) {
    const aabb = bounds(first), babb = bounds(second);
    if ([0, 1].some(axis => Math.min(aabb[axis + 2], babb[axis + 2]) -
        Math.max(aabb[axis], babb[axis]) <= EPSILON)) return false;
    if (first.stroke_width || second.stroke_width) {
      const [road, other] = first.stroke_width ? [first, second] : [second, first];
      const radius = (road.stroke_width + (other.stroke_width || 0)) / 2;
      const otherEdges = other.stroke_width ? edges(other.points, false) : boundary(other).map(e => [e.a, e.b]);
      return (!other.stroke_width && road.points.some(p => contains(other, p))) ||
        edges(road.points, false).some(([a, b]) =>
          otherEdges.some(([c, d]) => segmentDistance(a, b, c, d) < radius - EPSILON));
    }
    const firstEdges = boundary(first), secondEdges = boundary(second);
    for (const edge of firstEdges) {
      const { a, b } = edge;
      for (const other of secondEdges) {
        const { a: c, b: d } = other;
        if (!segmentsTouch(a, b, c, d)) continue;
        if (crossing(a, b, c, d)) return true;
        addCuts(edge, c, d);
        addCuts(other, a, b);
        if (Math.abs(turn(a, b, c)) <= EPSILON && Math.abs(turn(a, b, d)) <= EPSILON) {
          // A shared edge is allowed when the two filled sides face away from each other.
          const [from, to] = [fraction(c, a, b), fraction(d, a, b)];
          const shared = Math.min(1, Math.max(from, to)) - Math.max(0, Math.min(from, to));
          if (shared > EPSILON && edge.side === other.side * Math.sign(to - from)) return true;
        }
      }
    }
    // Cutting edges at contact points also catches overlaps where no edges cross strictly.
    return insideAfterCut(firstEdges, second) || insideAfterCut(secondEdges, first);
  }

  function strokeBuffer(contour, conservative = false) {
    const steps = conservative ? 12 : 24;
    // Circumscribe the circular stroke so the trimmed polygon also clears the exact road width.
    const radius = conservative ? (contour.stroke_width / 2 + 0.00001) / Math.cos(Math.PI / (2 * steps))
      : contour.stroke_width / 2;
    const caps = edges(contour.points, false).map(([a, b]) => {
      const direction = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const arc = (center, start) => Array.from({ length: steps + 1 }, (_, index) => {
        const angle = start + index * Math.PI / steps;
        return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
      });
      return [[...arc(a, direction + Math.PI / 2), ...arc(b, direction - Math.PI / 2)]];
    });
    return caps.length ? clip.union(...caps) : [];
  }

  const rings = item => [item.points, ...(item.holes || [])];
  const ringArea = ring => Math.abs(edges(ring).reduce((sum, [a, b]) => sum + a[0] * b[1] - a[1] * b[0], 0)) / 2;
  const area = polygons => polygons.reduce((sum, [outline, ...holes]) =>
    sum + ringArea(outline) - holes.reduce((excluded, ring) => excluded + ringArea(ring), 0), 0);
  const rectangle = (x, y, right, bottom) => [[[x, y], [right, y], [right, bottom], [x, bottom]]];
  const union = polygons => polygons.length ? clip.union(...polygons) : [];

  function coverage(contours, [width, height]) {
    const frame = rectangle(0, 0, width, height);
    const groups = new Map();
    for (const contour of contours) {
      if (!groups.has(contour.label)) groups.set(contour.label, []);
      groups.get(contour.label).push(contour.stroke_width ? strokeBuffer(contour) : rings(contour));
    }
    const classes = [...groups].map(([label, shapes]) => [label, clip.intersection(union(shapes), frame)]);
    const covered = union(classes.map(([, shape]) => shape));
    const unmarked = clip.difference(frame, covered);
    const coveredArea = area(covered), total = width * height;
    const shares = Object.fromEntries(classes.map(([label, shape]) => [label, area(shape)]));
    let assigned = Object.values(shares).reduce((sum, value) => sum + value, 0);
    if (assigned > coveredArea + EPSILON) {
      classes.forEach(([label, shape], index) => {
        const others = classes.filter((_, other) => other !== index).map(([, value]) => value);
        shares[label] = area(clip.difference(shape, ...others));
      });
      assigned = Object.values(shares).reduce((sum, value) => sum + value, 0);
    }
    for (const label of Object.keys(shares)) shares[label] = 100 * shares[label] / total;
    return { percent: Math.min(100, 100 * coveredArea / total), shares, unmarked,
      overlap: Math.max(0, 100 * (coveredArea - assigned) / total) };
  }

  function polygonsFromMask(mask, width, height, [frameWidth, frameHeight]) {
    const rectangles = [];
    let previous = new Map();
    for (let y = 0; y < height; y++) {
      const row = new Map();
      for (let x = 0; x < width;) {
        if (!mask[y * width + x]) { x++; continue; }
        const start = x++;
        while (x < width && mask[y * width + x]) x++;
        const key = start * (width + 1) + x;
        const existing = previous.get(key);
        const box = existing || [start, y, x, y];
        box[3] = y + 1;
        row.set(key, box);
        if (!existing) rectangles.push(box);
      }
      previous = row;
    }
    if (rectangles.length > 12000) return [];
    return union(rectangles.map(([x, y, right, bottom]) => rectangle(
      x * frameWidth / width, y * frameHeight / height, right * frameWidth / width, bottom * frameHeight / height)));
  }

  function subtractOccupied(contour, neighbors) {
    const obstacles = neighbors.filter(other => interiorsOverlap(contour, other));
    if (!obstacles.length) return [contour];
    const difference = clip.difference(rings(contour), ...obstacles.map(
      item => item.stroke_width ? strokeBuffer(item, true) : rings(item)));
    return difference.map(([outline, ...holes]) => {
      const result = { ...contour, points: outline.slice(0, -1) };
      delete result.holes;
      if (holes.length) result.holes = holes.map(ring => ring.slice(0, -1));
      return result;
    });
  }

  function insideHole(contour, ring) {
    const shape = { points: ring };
    const outer = bounds(shape), inner = bounds(contour);
    if ([0, 1].some(axis => inner[axis] < outer[axis] - EPSILON ||
        inner[axis + 2] > outer[axis + 2] + EPSILON)) return false;
    if (contour.stroke_width) {
      const rim = edges(ring), radius = contour.stroke_width / 2;
      return contour.points.every(point => locate(point, ring) >= 0) &&
        edges(contour.points, false).every(([a, b]) =>
          rim.every(([c, d]) => segmentDistance(a, b, c, d) >= radius - EPSILON));
    }
    return area(clip.difference(rings(contour), [ring])) <= EPSILON;
  }

  function holeAt(contours, point) {
    const holes = contours.flatMap(item => item.holes || []).filter(ring => locate(point, ring) === 1);
    return holes.reduce((smallest, ring) => !smallest || ringArea(ring) < ringArea(smallest) ? ring : smallest, null);
  }

  function enclosedRegion(contours, [width, height], point, label) {
    if (!contours.length || blockedAt(point, contours)) return null;
    const frame = { label, clipped: false, points: rectangle(0, 0, width, height)[0] };
    const parts = subtractOccupied(frame, contours);
    // A region that surrounds isolated contours is still open along the whole image border.
    return parts.find(part => contains(part, point) && !frame.points.every(corner =>
      part.points.some(vertex => distance(vertex, corner) <= EPSILON))) || null;
  }

  return { distance, edges, contains, edgeDistance, interiorsOverlap, project, segmentsTouch, validHoles,
    blockedAt, clearSegment, limitSegment, subtractOccupied, holeAt, coverage, polygonsFromMask,
    enclosedRegion, ringArea, insideHole };
})();
if (typeof module !== "undefined") module.exports = annotationGeometry;
