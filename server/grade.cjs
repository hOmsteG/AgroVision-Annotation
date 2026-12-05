"use strict";

const trainingGrade = (() => {
  const geometry = typeof module === "undefined" ? annotationGeometry : require("../site/editor/geometry.js");
  const clip = typeof module === "undefined" ? polygonClipping : require("../site/editor/vendor/polygon-clipping.umd.min.js");
  const labels = {
    field: "Поле", uncultivated_field: "Необрабатываемое поле", cloud: "Облако",
    trees: "Лес", water: "Вода или канал", road: "Дорога",
  };

  const shape = contour => [contour.points, ...(contour.holes || [])];
  const area = polygons => polygons.reduce((sum, [outline, ...holes]) =>
    sum + geometry.ringArea(outline) - holes.reduce((total, hole) => total + geometry.ringArea(hole), 0), 0);

  function overlap(first, second) {
    return area(clip.intersection(first, second)) / area(clip.union(first, second));
  }

  function routeMatch(source, target, tolerance) {
    const targetEdges = geometry.edges(target, false);
    let within = 0, length = 0;
    for (const [a, b] of geometry.edges(source, false)) {
      const distance = geometry.distance(a, b);
      const samples = Math.max(1, Math.ceil(distance / 2));
      for (let index = 0; index < samples; index++) {
        const t = (index + 0.5) / samples;
        const point = a.map((value, axis) => value + t * (b[axis] - value));
        if (targetEdges.some(([p, q]) => geometry.edgeDistance(point, p, q) <= tolerance)) within += distance / samples;
      }
      length += distance;
    }
    return within / length;
  }

  function geometryProblems(expected, actual) {
    const title = labels[expected.label];
    if (Boolean(actual.stroke_width) !== Boolean(expected.stroke_width)) {
      return [expected.stroke_width ? `«${title}» проведи маркером по центру.` : `Для «${title}» нужен замкнутый контур.`];
    }
    if (expected.stroke_width) {
      const feedback = [];
      const tolerance = Math.max(4, expected.stroke_width * 0.65);
      if (routeMatch(expected.points, actual.points, tolerance) < 0.86 ||
          routeMatch(actual.points, expected.points, tolerance) < 0.86) {
        feedback.push(`«${title}» проведи по центру от начала до конца видимого участка.`);
      }
      if (Math.abs(actual.stroke_width - expected.stroke_width) > expected.stroke_width * 0.36) {
        feedback.push(`Подстрой толщину «${title}» по ширине объекта на снимке.`);
      }
      return feedback;
    }
    const feedback = [];
    const holes = expected.holes || [];
    const actualHoles = actual.holes || [];
    if (actualHoles.length !== holes.length || holes.some(hole =>
      !actualHoles.some(other => overlap([hole], [other]) >= 0.73))) {
      feedback.push(expected.label === "field" && holes.length
        ? "В поле нужен один просвет по границе облака. Проверь форму и размер выреза."
        : `Проверь просветы внутри объекта «${title}».`);
    }
    if (overlap([expected.points], [actual.points]) < (expected.label === "cloud" ? 0.73 : 0.84)) {
      feedback.push(`Поправь границу «${title}». Контур заметно отличается от объекта на снимке.`);
    }
    if (Boolean(expected.clipped) !== actual.clipped) {
      feedback.push(expected.clipped ? `Отметь, что «${title}» уходит за край снимка.`
        : `Для «${title}» сними отметку выхода за край снимка.`);
    }
    return feedback;
  }

  function check(lesson, entry, roundTrip = {}) {
    const expected = [...lesson.expected, ...(lesson.referenceSeed || lesson.saveRoundTrip ? lesson.seed : [])];
    const polygons = entry.polygons;
    const feedback = [];
    for (const object of expected) {
      const matching = polygons.filter(contour => contour.label === object.label);
      if (matching.length === 1) feedback.push(...geometryProblems(object, matching[0]));
      else feedback.push(matching.length ? `Оставь один правильный контур класса «${labels[object.label]}».`
        : `Добавь объект класса «${labels[object.label]}».`);
    }
    if (polygons.some(contour => !expected.some(object => object.label === contour.label))) {
      feedback.push("Удали лишние объекты или поправь их класс.");
    }
    if (polygons.some((contour, index) => polygons.slice(0, index).some(other => geometry.interiorsOverlap(contour, other)))) {
      feedback.push("Исправь перекрытие контуров. Общие границы допустимы.");
    }
    if (lesson.saveRoundTrip) {
      if (!entry.no_visible_fields) feedback.push("Отметь, что на снимке нет видимых полей.");
      if (roundTrip.saved !== fingerprint(entry)) feedback.push("Сохрани готовую разметку через «Сохранить JSON».");
      else if (roundTrip.opened !== roundTrip.saved) feedback.push("Открой только что сохранённый JSON и подтверди замену.");
    }
    if ((lesson.ready || lesson.saveRoundTrip) && !entry.reviewed) feedback.push("Проверь весь кадр и нажми «Разметка готова».");
    return { accepted: feedback.length === 0, feedback };
  }

  function fingerprint(entry) {
    return JSON.stringify([entry.reviewed, entry.no_visible_fields, entry.polygons.map(contour =>
      [contour.label, contour.clipped, contour.points, contour.holes, contour.stroke_width])]);
  }

  return { check, fingerprint };
})();

if (typeof module !== "undefined") module.exports = trainingGrade;
