const trainingGrade = { fingerprint(entry) {
    return JSON.stringify([entry.reviewed, entry.no_visible_fields, entry.polygons.map(contour =>
      [contour.label, contour.clipped, contour.points, contour.holes, contour.stroke_width])]);
} };
