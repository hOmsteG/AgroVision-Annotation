"use strict";

function snapContour(contour, neighbors, distanceLimit) {
  const geometry = typeof module === "undefined" ? annotationGeometry : require("./geometry.js");
  const rings = neighbors.filter(item => !item.stroke_width).flatMap(item => [item.points, ...(item.holes || [])]);
  const boundaries = rings.flatMap(ring => geometry.edges(ring));
  const corners = rings.flat();
  const epsilon = 0.001;

  function nearest(point) {
    let closest = point, distance = distanceLimit, edge = [];
    for (const [a, b] of boundaries) {
      const projected = geometry.project(point, a, b);
      const gap = geometry.distance(point, projected);
      if (gap < distance) { closest = projected; distance = gap; edge = [a, b]; }
    }
    const corner = edge.find(endpoint => geometry.distance(endpoint, closest) < distanceLimit / 10 &&
      geometry.distance(endpoint, point) <= distanceLimit);
    return corner ?? closest;
  }

  const points = [];
  const append = point => {
    if (!points.length || geometry.distance(points.at(-1), point) > epsilon) points.push(point);
  };
  for (const [a, b] of geometry.edges(contour.points)) {
    const start = nearest(a), end = nearest(b);
    append(start);
    if (start === a || end === b) continue;
    const extra = [];
    for (const corner of corners) {
      const projected = geometry.project(corner, a, b);
      const along = geometry.distance(a, projected);
      if (along <= epsilon || geometry.distance(b, projected) <= epsilon ||
        geometry.distance(corner, projected) > distanceLimit) continue;
      if (geometry.distance(corner, geometry.project(corner, start, end)) > distanceLimit) continue;
      extra.push({ corner, along });
    }
    extra.sort((first, second) => first.along - second.along).forEach(item => append(item.corner));
  }
  if (points.length && geometry.distance(points[0], points.at(-1)) <= epsilon) points.pop();
  return { ...contour, points };
}

if (typeof module !== "undefined") module.exports = snapContour;
