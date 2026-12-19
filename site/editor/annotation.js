"use strict";

const SCHEMA = "agrovision-field-annotations-v1";
const PREDICTION_WORKFLOW = "model_draft";
const LEGACY_SIZE = [300, 300];
const MIN_SUBMIT_COVERAGE = 90;
const frameSize = item => item?.width && item?.height ? [item.width, item.height] : LEGACY_SIZE;
const LABELS = {
  field: ["Поле", "#f3d39a"], uncertain: ["Неясно", "#efb58a"],
  uncultivated_field: ["Необрабатываемое поле", "#e2b9e7"], cloud: ["Облако", "#eef2fa"],
  cloud_shadow: ["Тень облака", "#b1a2df"], trees: ["Лес", "#92ceb9"], meadow: ["Луг / поляна", "#bbdb7c"],
  mountain: ["Гора / возвышенность (архив)", "#c7946a"], water: ["Вода", "#92c9f6"],
  road: ["Дорога / железная дорога", "#c9b7ed"], railway: ["Дорога / железная дорога", "#c9b7ed"], buildings: ["Застройка", "#edaeae"],
};
const REVIEW_COLOR = "#ff8b7f";
const SELECTION_COLOR = "#c0d7ff";
const LINE_SCALE = 0.8;
const UNDO_LIMIT = 40;
const ROAD_VERTEX_LIMIT = 96;
const geometry = typeof document === "undefined" ? require("./geometry.js") : annotationGeometry;
const masksVisibility = label => label === "cloud" || label === "cloud_shadow";
const displayLabel = label => label === "railway" ? "road" : label;
const usesDefaultMarker = label => label === "road" || label === "railway";
const isMarkerLabel = label => usesDefaultMarker(label) || label === "water";
const validPoint = (point, size) => Array.isArray(point) && point.length === 2 &&
  point.every((value, axis) => Number.isFinite(value) && value >= 0 && value <= size[axis]);

function validPolygon(points, size = LEGACY_SIZE) {
  if (!Array.isArray(points) || points.length < 3 || points.length > 3000) return false;
  if (!points.every(point => validPoint(point, size))) return false;
  if (new Set(points.map(p => p.join(","))).size !== points.length) return false;
  function orientation(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  }
  function onSegment(a, b, p) {
    return p.every((v, i) => v >= Math.min(a[i], b[i]) && v <= Math.max(a[i], b[i]));
  }
  function intersects(a, b, c, d) {
    const values = [orientation(a, b, c), orientation(a, b, d), orientation(c, d, a), orientation(c, d, b)];
    if (values[0] * values[1] < 0 && values[2] * values[3] < 0) return true;
    return (values[0] === 0 && onSegment(a, b, c)) || (values[1] === 0 && onSegment(a, b, d)) ||
           (values[2] === 0 && onSegment(c, d, a)) || (values[3] === 0 && onSegment(c, d, b));
  }
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    twiceArea += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      if (intersects(a, b, points[j], points[(j + 1) % points.length])) return false;
    }
  }
  return Math.abs(twiceArea) >= 0.1;
}

const isField = item => item.label === "field" || item.label === "uncultivated_field";
function qualifies(entry, size) {
  if (entry.no_visible_fields ||
      entry.polygons.some(item => isField(item) || item.label === "uncertain" || masksVisibility(item.label))) return true;
  return entry.polygons.length > 0 && geometry.coverage(entry.polygons, size).percent >= MIN_SUBMIT_COVERAGE;
}

function validContour(item, size = LEGACY_SIZE) {
  if (!item || !Object.hasOwn(LABELS, item.label) || typeof item.clipped !== "boolean") return false;
  if (Object.hasOwn(item, "holes")) {
    if (Object.hasOwn(item, "stroke_width") || !Array.isArray(item.holes) ||
        item.holes.length < 1 || item.holes.length > 50 || !validPolygon(item.points, size) ||
        !item.holes.every(ring => validPolygon(ring, size)) ||
        item.holes.reduce((total, ring) => total + ring.length, item.points.length) > 3000) return false;
    return geometry.validHoles(item.points, item.holes);
  }
  if (!Object.hasOwn(item, "stroke_width")) return validPolygon(item.points, size);
  const { points, stroke_width: width } = item;
  return isMarkerLabel(item.label) && Number.isFinite(width) && width >= 1 && width <= 30 &&
    Array.isArray(points) && points.length >= 2 && points.length <= 3000 &&
    points.every((point, index) => validPoint(point, size) &&
      (index === 0 || point.some((value, axis) => value !== points[index - 1][axis])));
}

function validReview(review, ready) {
  return review && ["accepted", "changes_requested"].includes(review.status) &&
    typeof review.note === "string" && review.note.length <= 1000 &&
    (review.status === "accepted" ? ready : Boolean(review.note.trim()));
}

function readAnnotations(data, pack, validIds) {
  if (!data || data.schema !== SCHEMA || data.package_id !== pack || !Array.isArray(data.images) ||
      data.images.length < 1 || data.images.length > validIds.size) {
    throw new Error("Этот JSON относится к другому набору снимков или повреждён.");
  }
  const result = new Map();
  for (const image of data.images) {
    if (!image || !validIds.has(image.id) || result.has(image.id) || typeof image.reviewed !== "boolean" ||
        typeof image.no_visible_fields !== "boolean" || !Array.isArray(image.polygons) || image.polygons.length > 1500) {
      throw new Error("Проверьте список снимков и статусы в JSON.");
    }
    const size = frameSize(validIds.get?.(image.id));
    if (!image.polygons.every(contour => validContour(contour, size))) throw new Error("В JSON есть контур с неверными координатами.");
    if (image.no_visible_fields && image.polygons.some(isField)) {
      throw new Error("На снимке уже есть поля. Уберите отметку «Нет видимых полей».");
    }
    if (image.reviewed && !qualifies(image, size)) throw new Error("На снимке без полей нужно покрыть не менее 90% кадра или отметить, что полей не видно.");
    if ((Object.hasOwn(image, "model_draft") && typeof image.model_draft !== "boolean") ||
        (image.model_draft && image.reviewed)) throw new Error("В JSON неверно указан статус черновика модели.");
    if (image.qa_review !== undefined && !validReview(image.qa_review, image.reviewed)) {
      throw new Error("В JSON есть неверная отметка проверки.");
    }
    if (image.feedback_note !== undefined && (typeof image.feedback_note !== "string" || image.feedback_note.length > 1000)) {
      throw new Error("В JSON есть неверное замечание к разметке.");
    }
    if (image.review_marks !== undefined && (!Array.isArray(image.review_marks) || image.review_marks.length > 200 ||
        !image.review_marks.every(mark => Array.isArray(mark) && mark.length >= 1 && mark.length <= 3000 &&
          mark.every(point => validPoint(point, size))))) {
      throw new Error("В JSON есть повреждённая пометка проверяющего.");
    }
    if (image.review_mark_widths !== undefined && (!Array.isArray(image.review_mark_widths) ||
        image.review_mark_widths.length !== image.review_marks?.length ||
        !image.review_mark_widths.every(width => Number.isInteger(width) && width >= 1 && width <= 8))) {
      throw new Error("В JSON есть неверная толщина пометки.");
    }
    if (image.review_mark_kinds !== undefined && (!Array.isArray(image.review_mark_kinds) ||
        image.review_mark_kinds.length !== image.review_marks?.length ||
        !image.review_mark_kinds.every((kind, index) => kind === "line" ||
          (kind === "arrow" && image.review_marks[index].length === 2 &&
            distance(...image.review_marks[index]) > 0)))) {
      throw new Error("В JSON есть повреждённая стрелка или неверный тип пометки.");
    }
    if (image.review_text_notes !== undefined && (!Array.isArray(image.review_text_notes) ||
        image.review_text_notes.length > 100 || !image.review_text_notes.every(note => note && validPoint(note.point, size) &&
          typeof note.text === "string" && note.text.trim() && note.text.length <= 80 && !/[\r\n]/.test(note.text)))) {
      throw new Error("В JSON есть повреждённая текстовая пометка.");
    }
    result.set(image.id, image);
  }
  return result;
}

function mergeModelDraft(data, pack, validIds, state) {
  if (data?.workflow !== PREDICTION_WORKFLOW || data.review_scope !== "full_image") {
    throw new Error("Выбери JSON с черновыми контурами модели.");
  }
  const imported = readAnnotations(data, pack, validIds);
  const added = new Map();
  let protectedCount = 0;
  for (const [id, entry] of imported) {
    if (entry.reviewed || entry.no_visible_fields || entry.qa_review ||
        (!entry.polygons.length && entry.model_draft !== true) ||
        entry.polygons.some(item => item.label !== "field" || item.stroke_width)) {
      throw new Error("Черновик модели должен содержать только предполагаемые контуры полей.");
    }
    if (state.has(id)) { protectedCount++; continue; }
    added.set(id, { id, polygons: entry.polygons, reviewed: false, no_visible_fields: false, model_draft: true });
  }
  return { added, protectedCount };
}

function projectToSegment(point, first, last) {
  const dx = last[0] - first[0], dy = last[1] - first[1];
  const length = dx * dx + dy * dy;
  if (!length) return first;
  const share = Math.max(0, Math.min(1, ((point[0] - first[0]) * dx + (point[1] - first[1]) * dy) / length));
  return [first[0] + share * dx, first[1] + share * dy];
}

const distance = (first, last) => Math.hypot(first[0] - last[0], first[1] - last[1]);

function simplify(points, tolerance = 0.5, canSkip = () => true) {
  if (points.length < 3) return points.slice();
  const keep = new Set([0, points.length - 1]);
  const ranges = [[0, points.length - 1]];
  while (ranges.length) {
    const [first, last] = ranges.pop();
    if (last - first < 2) continue;
    let furthest = first + 1, largest = -1;
    for (let i = first + 1; i < last; i++) {
      const offset = distance(points[i], projectToSegment(points[i], points[first], points[last]));
      if (offset > largest) { furthest = i; largest = offset; }
    }
    if (largest > tolerance || !canSkip(points[first], points[last])) {
      keep.add(furthest);
      ranges.push([first, furthest], [furthest, last]);
    }
  }
  return points.filter((_, index) => keep.has(index));
}

function simplifyContour(contour, size, neighbors, tolerance) {
  const amount = item => geometry.ringArea(item.points)
    - (item.holes || []).reduce((sum, ring) => sum + geometry.ringArea(ring), 0);
  const originalArea = amount(contour);
  const clear = (a, b) => geometry.clearSegment(a, b, neighbors);
  for (const scale of [1, 0.5]) {
    const reduce = ring => simplify([...ring, ring[0]], tolerance * scale, clear).slice(0, -1);
    const candidate = { ...contour, points: reduce(contour.points) };
    if (contour.holes) candidate.holes = contour.holes.map(reduce);
    if (Math.abs(amount(candidate) - originalArea) <= Math.max(1, originalArea * 0.03)
        && validContour(candidate, size)
        && !neighbors.some(other => geometry.interiorsOverlap(candidate, other))) return candidate;
  }
  return contour;
}

const vertexCount = contour => (contour.holes || []).reduce((total, ring) => total + ring.length, contour.points.length);

function simplifyAlongNeighbors(points, tolerance, clear) {
  const keep = points.map((_, index) => index);
  for (const direction of [1, -1]) {
    for (let index = direction > 0 ? 0 : keep.length - 1;
      index >= 0 && index < keep.length && keep.length > 3; ) {
      const first = keep[(index + keep.length - 1) % keep.length];
      const last = keep[(index + 1) % keep.length];
      const a = points[first], b = points[last];
      let near = true;
      for (let j = (first + 1) % points.length; j !== last; j = (j + 1) % points.length) {
        if (distance(points[j], projectToSegment(points[j], a, b)) > tolerance) {
          near = false;
          break;
        }
      }
      if (near && clear(a, b)) {
        keep.splice(index, 1);
        if (direction < 0 || index === keep.length) index--;
      } else index += direction;
    }
  }
  return keep.map(index => points[index]);
}

function simplifyEditedContour(contour, size, neighbors) {
  // Measure simplification in source pixels so it behaves the same at every zoom.
  const padding = (contour.stroke_width || 0) / 2;
  const clear = (a, b) => geometry.clearSegment(a, b, neighbors, padding);
  const valid = candidate => validContour(candidate, size)
    && !neighbors.some(other => geometry.interiorsOverlap(candidate, other));
  if (contour.stroke_width) {
    const candidate = { ...contour, points: simplify(contour.points, Math.max(1.15, padding * 0.3), clear) };
    return candidate.points.length < contour.points.length && valid(candidate) ? candidate : contour;
  }
  let result = contour;
  for (const [ringIndex, ring] of [contour.points, ...(contour.holes || [])].entries()) {
    if (ring.length <= 3) continue;
    const originalArea = geometry.ringArea(ring);
    const candidates = [1.15, 0.75, 0.4].flatMap(tolerance => [
      simplify([...ring, ring[0]], tolerance, clear).slice(0, -1),
      simplifyAlongNeighbors(ring, tolerance, clear),
    ]).filter(points => points.length >= 3 && points.length < ring.length)
      .sort((a, b) => a.length - b.length);
    for (const points of candidates) {
      if (Math.abs(geometry.ringArea(points) - originalArea) > Math.max(1, originalArea * 0.03)) continue;
      const candidate = ringIndex === 0 ? { ...result, points } :
        { ...result, holes: result.holes.map((other, index) => index === ringIndex - 1 ? points : other) };
      if (valid(candidate)) {
        result = candidate;
        break;
      }
    }
  }
  return result;
}

function contoursInHole(polygons, owner, ring) {
  return polygons.flatMap((contour, at) => at !== owner && geometry.insideHole(contour, ring) ? [at] : []);
}

function finishPencilStroke(points, radius, size = LEGACY_SIZE, allowed = () => true) {
  const closes = points.length >= 4 && distance(points[0], points.at(-1)) <= radius;
  const clean = closes ? points.slice(0, -1) : points;
  const candidates = [clean];
  if (closes) {
    // If the Pencil went past the starting point, try discarding that tail.
    let end = clean.length;
    while (end > 3 && distance(points[0], clean[end - 1]) <= radius) end--;
    if (end < clean.length) candidates.push(clean.slice(0, end));
  }
  for (const original of candidates) {
    const reduced = simplify(original, Math.max(0.5, size[0] / 600), allowed);
    if (validPolygon(reduced, size)) return { points: reduced, closes };
    if (validPolygon(original, size)) return { points: original, closes };
  }
  return { points: clean, closes: false };
}

function start(catalog, role, training = null, web = null) {
  const $ = id => document.getElementById(id);
  const canvas = $("map"), context = canvas.getContext("2d");
  const viewport = canvas.parentElement, zoom = $("zoom");
  const byId = new Map(catalog.images.map(item => [item.id, item]));
  const names = { RU: "Россия", KZ: "Казахстан", BY: "Беларусь", DE: "Германия", NL: "Нидерланды", US: "США" };
  const storageKey = (web?.storagePrefix || "") + "agrovision-labels-" + catalog.id;
  const reviewing = role === "review";
  const readOnly = Boolean(web?.readOnly);
  const canReview = !readOnly && (reviewing || Boolean(web?.review));
  const modelDrafts = !reviewing && catalog.modelDraft
    ? mergeModelDraft(catalog.modelDraft, catalog.id, byId, new Map()).added : new Map();
  let state = new Map();
  const history = new Map(), redoHistory = new Map();
  let group = 0, index = 0, drawing = [], currentImage = null, imageLoaded = false;
  let edit = null, drag = null, localSaveFailed = false;
  let marking = false, mode = "select", selected = -1, holeFor = -1;
  const canDeleteContours = !reviewing && !readOnly && !web?.feedbackOnly;
  const deletionSelection = new Set();
  let selectMultiple = false;
  const deleteConfirm = $("deleteConfirm");
  let original = false, copyingHole = false, editingDraft = false, draftVertex = null;
  let sceneCoverage = null, coverageSource = null, activeCategory = null, showUnmarked = false;
  let suggestion = null, regionRequest = null, imagePixels = null;
  const draftHistory = [], draftRedo = [];
  let noteDrafts = new Map();
  let pendingReviewText = "";
  let movingReviewText = false;
  const reviewWidth = () => Number($("reviewMarkWidth")?.value || 4);
  let size = LEGACY_SIZE;
  const displayUnit = () => size[0] / LEGACY_SIZE[0];
  const markerTool = () => holeFor < 0 && isMarkerLabel($("kind").value) && $("tool").value === "marker";
  const fillTool = () => holeFor < 0 && !markerTool() && $("tool").value === "fill";
  const contourTool = () => holeFor < 0 && !markerTool() && $("tool").value === "contour";
  const formatPercent = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

  const acceptedIds = new Set(web?.acceptedIds);
  const groups = () => [...Array(Math.ceil(catalog.images.length / 10)).keys()].filter(slot => groupImages(slot).length);
  function groupImages(slot = group) {
    const images = catalog.images.slice(slot * 10, slot * 10 + 10);
    if (reviewing && !web) return images.filter(item => state.has(item.id));
    return web?.rework ? images.filter(item => !acceptedIds.has(item.id)) : images;
  }
  const activeId = () => groupImages()[index]?.id;
  const record = id => state.get(id) || modelDrafts.get(id) || training?.initial(id) || {
    id, reviewed: false, no_visible_fields: false, polygons: [],
  };
  const active = () => record(activeId());

  function message(text, error = false) {
    $("status").textContent = text;
    $("status").className = error ? "error" : "";
  }

  function bundle(images, forReview = false) {
    const result = { schema: SCHEMA, package_id: catalog.id, review_scope: "full_image",
      coordinate_system: "image pixels, top-left origin", images };
    if (forReview) result.workflow = "independent_review";
    return result;
  }

  function persist() {
    if (readOnly) return;
    if (web?.save) { web.save(bundle([...state.values()], canReview)); return; }
    try {
      const key = reviewing ? storageKey + "-qa" : storageKey;
      localStorage.setItem(key, JSON.stringify(bundle([...state.values()], reviewing)));
      localSaveFailed = false;
    } catch (_) {
      localSaveFailed = true;
      message("Автосохранение недоступно. Скачайте JSON перед закрытием.", true);
    }
  }

  function restore(key) {
    try {
      const saved = localStorage.getItem(key);
      return saved ? readAnnotations(JSON.parse(saved), catalog.id, byId) : new Map();
    } catch (_) {
      return new Map();
    }
  }

  function save(entry) {
    if (readOnly) return;
    redoHistory.delete(entry.id);
    const previous = history.get(entry.id) || [];
    remember(previous, state.get(entry.id));
    history.set(entry.id, previous);
    state.set(entry.id, entry);
    persist();
  }

  function remember(stack, previous, newAction = true) {
    if (newAction && stack === draftHistory) draftRedo.length = 0;
    if (newAction && stack === edit?.history) edit.redo.length = 0;
    stack.push(previous);
    if (stack.length > UNDO_LIMIT) stack.shift();
  }

  function rememberEdit(contour = structuredClone(edit.contour)) {
    remember(edit.history, { contour, removed: edit.removed });
  }

  function changed(entry) {
    entry.reviewed = false;
    if (!reviewing && entry.qa_review?.status === "changes_requested") entry.feedback_note = entry.qa_review.note;
    delete entry.qa_review;
    if (entry.polygons.some(isField)) entry.no_visible_fields = false;
    save(entry);
  }

  function option(select, value, title) {
    const element = document.createElement("option");
    element.value = value;
    element.textContent = title;
    select.append(element);
  }

  function refreshGroups() {
    $("group").replaceChildren();
    for (const slot of groups()) {
      const images = groupImages(slot);
      const range = images[0].id + "–" + images.at(-1).id;
      option($("group"), slot, images[0].series ? images[0].series + " · " + range : String(slot + 1) + " · " + range);
    }
    $("group").value = String(group);
    if ($("export")) $("export").textContent = canReview ? "Сохранить проверку" : "Сохранить JSON";
    $("group").disabled = !groups().length;
  }

  function removeContours(indices) {
    const entry = active();
    const polygons = entry.polygons.filter((_, index) => !indices.has(index));
    const removed = entry.polygons.length - polygons.length;
    if (!removed) return;
    if (edit) {
      edit = null;
      $("clipped").checked = false;
    }
    selected = indices.has(selected) ? -1 : selected - [...indices].filter(at => at < selected).length;
    deletionSelection.clear();
    changed({ ...entry, polygons });
    refreshList();
    draw();
    message(removed === 1 ? "Контур удалён." : "Удалено контуров: " + removed + ".");
  }

  function removeContour(at) {
    const contour = active().polygons[at];
    if (!canDeleteContours || !contour || drag) return;
    if (edit?.index !== at) {
      if (!canNavigate()) return;
      at = active().polygons.indexOf(contour);
      if (at < 0) return;
    }
    if (confirm("Удалить контур " + (at + 1) + "?")) removeContours(new Set([at]));
  }

  function toggleDeletion(at, extend) {
    if (!imageLoaded || original || at < 0) return;
    if (!deletionSelection.delete(at)) {
      if (!extend && !selectMultiple) deletionSelection.clear();
      deletionSelection.add(at);
    }
    highlightList(true, at);
    draw();
  }

  function refreshList() {
    const entry = active();
    training?.sceneChanged(entry);
    $("draftNotice").hidden = !entry.model_draft && (reviewing || !entry.id || entry.polygons.length > 0);
    $("draftNotice").textContent = !entry.model_draft ? "На снимке сейчас нет контуров."
      : entry.polygons.length
      ? "Черновик модели. Проверь границы, удали лишнее и добавь пропущенное."
      : "Черновик модели без контуров. Проверь снимок и добавь видимые объекты.";
    refreshCoverage(entry);
    $("image").replaceChildren();
    groupImages().forEach((item, slot) => {
      const value = state.get(item.id);
      const status = value?.qa_review?.status;
      const mark = reviewing || web?.review ? (status === "accepted" ? " ✓" : status === "changes_requested" ? " ×" : " ○")
        : value?.reviewed ? " ✓" : web?.rework ? " ×" : "";
      option($("image"), slot, item.id + mark);
    });
    $("image").value = String(index);
    $("prev").disabled = index === 0;
    $("next").disabled = index >= groupImages().length - 1;
    $("image").disabled = !activeId();
    if ($("export")) $("export").disabled = !activeId();
    $("empty").checked = entry.no_visible_fields;
    $("empty").disabled = entry.polygons.some(isField);
    $("reviewed").hidden = canReview;
    $("reviewed").textContent = entry.reviewed ? "Разметка готова ✓" : "Разметка готова";
    $("reviewed").disabled = entry.reviewed;
    $("reviewPanel").hidden = !canReview || !activeId();
    const verdict = entry.qa_review?.status;
    $("reviewState").textContent = verdict === "accepted" ? "Принято" :
      verdict === "changes_requested" ? "На доработку" :
      (entry.reviewed ? "Разметка готова, ждёт проверки" : "Разметчик не завершил снимок");
    $("reviewState").className = verdict === "changes_requested" ? "hint review-returned" : "hint";
    const feedback = entry.qa_review ? entry.qa_review.note : entry.feedback_note || web?.feedback?.get(entry.id)?.feedback_note;
    $("feedback").hidden = (reviewing && !readOnly) || !(verdict || feedback);
    const needsWork = verdict === "changes_requested" || (!verdict && entry.feedback_note);
    $("feedback").className = needsWork ? "hint review-returned" : "hint";
    const feedbackTitle = verdict === "accepted" ? "Принято" : verdict === "changes_requested" ? "На доработку" : "Замечание проверки";
    $("feedback").textContent = feedback ? feedbackTitle + " · " + feedback : feedbackTitle;
    if (reviewing || web?.review) {
      const accepted = [...state.values()].filter(item => item.qa_review?.status === "accepted").length;
      $("progress").textContent = state.size ? "Принято " + accepted + " из " + state.size + "." : "";
    } else {
      const ready = groupImages().filter(item => state.get(item.id)?.reviewed).length;
      $("progress").textContent = "В группе готово " + ready + " из " + groupImages().length + ".";
    }
    $("objects").replaceChildren();
    entry.polygons.forEach((item, at) => {
      const row = document.createElement("li"), name = document.createElement("button");
      name.type = "button";
      name.className = "pick";
      name.textContent = String(at + 1) + ". " + LABELS[item.label][0];
      name.style.color = LABELS[item.label][1];
      name.onclick = event => {
        if (mode === "delete") toggleDeletion(at, event.shiftKey);
        else pick(at, mode === "edit" && !reviewing);
      };
      row.append(name);
      if (!reviewing) {
        const remove = document.createElement("button");
        remove.textContent = "Удалить";
        remove.setAttribute("aria-label", "Удалить контур " + (at + 1));
        remove.onclick = () => removeContour(at);
        row.append(remove);
      }
      $("objects").append(row);
    });
    highlightList();
  }

  function refreshCoverage(entry) {
    if (coverageSource === entry.polygons) return;
    coverageSource = entry.polygons;
    const rows = $("classAreas");
    rows.replaceChildren();
    try {
      sceneCoverage = geometry.coverage(entry.polygons.map(item =>
        item.label === "railway" ? { ...item, label: "road" } : item), size);
    } catch (_) {
      sceneCoverage = null;
    }
    const percent = sceneCoverage?.percent;
    const target = web?.minimumCoverage;
    const shown = target && percent < target ? Math.floor(percent * 10) / 10 : percent;
    $("coverageValue").textContent = sceneCoverage ? formatPercent.format(shown) + "%" : "—";
    $("coverageBar").value = percent || 0;
    if (target) {
      $("coverageGoal").hidden = false;
      $("coverageGoal").textContent = `Для отправки нужно не менее ${target}%`;
    } else {
      $("coverageGoal").textContent = entry.model_draft ? "Черновик модели · цель 95%"
        : percent >= 95 ? "Цель 95% достигнута" : "Цель разметки — 95%";
    }
    $("showUnmarked").disabled = !entry.id || !sceneCoverage;
    if (!sceneCoverage) return;
    for (const [label, [name, color]] of Object.entries(LABELS)) {
      if (!Object.hasOwn(sceneCoverage.shares, label)) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.label = label;
      button.setAttribute("aria-pressed", String(label === activeCategory));
      const title = document.createElement("span"), share = document.createElement("span");
      title.textContent = name;
      title.style.color = color;
      share.textContent = formatPercent.format(sceneCoverage.shares[label]) + "%";
      button.append(title, share);
      button.onclick = () => {
        activeCategory = activeCategory === label ? null : label;
        original = false;
        for (const row of rows.querySelectorAll("button")) {
          row.setAttribute("aria-pressed", String(row.dataset.label === activeCategory));
        }
        draw();
      };
      rows.append(button);
    }
    if (sceneCoverage.overlap > 0.005) {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = "Перекрытие классов " + formatPercent.format(sceneCoverage.overlap) + "%";
      rows.append(note);
    }
  }

  function pathLine(target, points) {
    target.moveTo(...points[0]);
    for (const point of points.slice(1)) target.lineTo(...point);
  }

  function paintAreas(target, polygons, shade) {
    target.beginPath();
    for (const polygon of polygons) for (const ring of polygon) {
      pathLine(target, ring);
      target.closePath();
    }
    target.fillStyle = shade;
    target.fill("evenodd");
  }

  function highlightList(scroll = false, focus = selected) {
    const list = $("objects"), deleting = mode === "delete";
    list.classList.toggle("deleting", deleting);
    [...list.children].forEach((row, at) => {
      const pressed = deleting ? deletionSelection.has(at) : at === selected;
      row.classList.toggle("selected", pressed);
      row.firstElementChild.setAttribute("aria-pressed", String(pressed));
    });
    if (!scroll || focus < 0 || !list.children[focus]) return;
    const item = list.children[focus];
    const row = item.getBoundingClientRect(), viewport = list.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top;
    if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }

  function trace(points, shade, closed, width, handles = false, holes = [], emphasized = false) {
    if (!points.length) return;
    context.beginPath();
    points.forEach(([x, y], at) => at ? context.lineTo(x, y) : context.moveTo(x, y));
    if (closed) {
      context.closePath();
      for (const hole of holes) {
        hole.forEach(([x, y], at) => at ? context.lineTo(x, y) : context.moveTo(x, y));
        context.closePath();
      }
      context.fillStyle = shade + (emphasized ? "39" : "1C");
      context.fill("evenodd");
    }
    context.lineCap = "round";
    context.lineJoin = "round";
    const unit = displayUnit();
    const lineWidth = width || (emphasized ? 1.55 : 1.05) * unit;
    context.strokeStyle = "#171a29";
    context.lineWidth = LINE_SCALE * (lineWidth + 0.9 * unit);
    context.stroke();
    context.strokeStyle = width && !emphasized ? shade + "C9" : shade;
    context.lineWidth = LINE_SCALE * lineWidth;
    context.stroke();
    const handleScale = size[0] / canvas.getBoundingClientRect().width;
    if (handles) [points, ...holes].forEach((ring, ringIndex) => {
      let previous = null;
      ring.forEach(([x, y], at) => {
      const vertex = edit?.vertex || draftVertex;
      const selectedHandle = vertex?.ring === ringIndex && vertex.index === at;
      if (edit && !selectedHandle && previous && distance(previous, [x, y]) < 8 * handleScale) return;
      previous = [x, y];
      context.fillStyle = selectedHandle ? "#ffffff" : shade;
      context.beginPath();
      context.arc(x, y, edit ? 3.4 * handleScale : 1.25 * unit, 0, 2 * Math.PI);
      context.fill();
      context.strokeStyle = "#171a29";
      context.lineWidth = LINE_SCALE * 0.55 * unit;
      context.stroke();
      });
    });
  }

  const snapRadius = () => Math.max(2, 11 * size[0] / canvas.getBoundingClientRect().width);

  function drawPencilGuide(shade) {
    if (!drawing.length) return;
    if (drawing.length >= 3 && !drag &&
        geometry.clearSegment(drawing.at(-1), drawing[0], neighboringContours(holeFor))) {
      context.setLineDash([2 * displayUnit(), 2 * displayUnit()]);
      trace([drawing.at(-1), drawing[0]], shade, false);
      context.setLineDash([]);
    }
    context.beginPath();
    context.arc(...drawing[0], snapRadius(), 0, 2 * Math.PI);
    context.lineWidth = LINE_SCALE * 0.8 * displayUnit();
    context.strokeStyle = "#ffffff";
    context.stroke();
    if (!drag && drawing.length > 1 && distance(drawing[0], drawing.at(-1)) > snapRadius()) {
      context.beginPath();
      context.arc(...drawing.at(-1), snapRadius() / 2, 0, 2 * Math.PI);
      context.stroke();
    }
  }

  function reviewTextLayout({ point: [x, y], text }) {
    const unit = displayUnit();
    context.save();
    const height = 5.4 * unit;
    const font = `600 ${height}px system-ui`;
    context.font = font;
    const width = Math.min(context.measureText(text).width, size[0] - 4 * unit);
    const left = Math.max(2 * unit, Math.min(x, size[0] - width - 2 * unit));
    const bottom = Math.max(height + 2 * unit, Math.min(y, size[1] - 2 * unit));
    context.restore();
    return { left, bottom, width, height, font };
  }

  function drawReviewText(note) {
    const { left, bottom, width, font } = reviewTextLayout(note);
    const { text } = note;
    context.save();
    context.font = font;
    context.textBaseline = "bottom";
    context.lineJoin = "round";
    context.lineWidth = 0.75 * displayUnit();
    context.strokeStyle = "#080808";
    context.fillStyle = "#ff493d";
    context.strokeText(text, left, bottom, width);
    context.fillText(text, left, bottom, width);
    context.restore();
  }

  function drawReviewArrow([start, end], width) {
    if (!end) return;
    const length = distance(start, end);
    if (!length) return;
    const unit = displayUnit(), thickness = width * unit;
    const ux = (end[0] - start[0]) / length, uy = (end[1] - start[1]) / length;
    const head = Math.min(length * 0.65, (6 + 2 * width) * unit);
    const flank = head * 0.48;
    const baseX = end[0] - ux * head, baseY = end[1] - uy * head;
    const shaftX = end[0] - ux * head * 0.55, shaftY = end[1] - uy * head * 0.55;
    context.save();
    context.lineCap = context.lineJoin = "round";
    context.strokeStyle = "#161415";
    context.lineWidth = thickness + 1.6 * unit;
    context.beginPath();
    context.moveTo(...start);
    context.lineTo(shaftX, shaftY);
    context.stroke();
    context.strokeStyle = REVIEW_COLOR;
    context.lineWidth = thickness;
    context.stroke();
    context.beginPath();
    context.moveTo(...end);
    context.lineTo(baseX - uy * flank, baseY + ux * flank);
    context.lineTo(baseX + uy * flank, baseY - ux * flank);
    context.closePath();
    context.strokeStyle = "#161415";
    context.lineWidth = 1.6 * unit;
    context.stroke();
    context.fillStyle = REVIEW_COLOR;
    context.fill();
    context.restore();
  }

  function drawReviewMark(points, width = 4, kind) {
    if (kind === "arrow") { drawReviewArrow(points, width); return; }
    if (points.length > 1) trace(points, REVIEW_COLOR, false, width * displayUnit());
    if (points.length === 1) {
      context.beginPath();
      context.arc(...points[0], (width / 2 + 1.1) * displayUnit(), 0, 2 * Math.PI);
      context.strokeStyle = REVIEW_COLOR;
      context.lineWidth = LINE_SCALE * 1.1 * displayUnit();
      context.stroke();
    }
  }

  let lastFeedback;
  function refreshFeedbackPicker() {
    const { id, review_marks: marks, review_mark_kinds: kinds, review_text_notes: notes } = active();
    if (lastFeedback && lastFeedback.id === id && lastFeedback.marks === marks && lastFeedback.notes === notes) return;
    lastFeedback = { id, marks, notes };
    const picker = $("feedbackItems");
    picker.replaceChildren();
    (marks ?? []).forEach((_, index) => option(picker, "mark:" + index, (kinds?.[index] === "arrow" ? "Стрелка " : "Красная пометка ") + (index + 1)));
    (notes ?? []).forEach((note, index) => option(picker, "text:" + index, note.text));
    picker.disabled = $("removeFeedbackItem").disabled = !picker.options.length;
    $("replaceFeedbackText").disabled = !picker.value.startsWith("text:");
  }

  function draw() {
    if (web?.feedbackOnly) refreshFeedbackPicker();
    if (!edit && $("kind").value === "mountain") $("kind").value = "field";
    $("kind").style.color = LABELS[$("kind").value][1];
    $("undoAction").disabled = Boolean(readOnly || drag || !(suggestion || drawing.length || edit?.history.length || history.get(activeId())?.length));
    $("redoAction").disabled = Boolean(readOnly || drag || suggestion || !canRedo());
    $("snapEdit").disabled = !edit || Boolean(drag || edit.contour.stroke_width);
    $("holeFillControls").hidden = holeFor < 0;
    $("holeFillKind").hidden = $("holeFillLabel").hidden = !$("fillHoleNow").checked;
    context.setTransform(canvas.width / size[0], 0, 0, canvas.height / size[1], 0, 0);
    context.clearRect(0, 0, ...size);
    const priorFeedback = web?.feedback?.get(activeId());
    const marks = active().review_marks ?? priorFeedback?.review_marks ?? [];
    const markWidths = active().review_mark_widths ?? priorFeedback?.review_mark_widths;
    const markKinds = active().review_mark_kinds ?? priorFeedback?.review_mark_kinds;
    const textNotes = active().review_text_notes ?? priorFeedback?.review_text_notes ?? [];
    const drawingMode = mode === "draw" || holeFor >= 0;
    const markerAvailable = holeFor < 0 && isMarkerLabel($("kind").value);
    if (drawingMode && !markerAvailable && $("tool").value === "marker") $("tool").value = "points";
    const marker = edit ? Boolean(edit.contour.stroke_width) : markerTool();
    const pencil = drawingMode && !marker && !edit && $("tool").value === "pencil";
    const fill = drawingMode && !edit && fillTool();
    const contour = drawingMode && !edit && contourTool();
    $("markerOption").hidden = !markerAvailable;
    $("drawingTool").hidden = !drawingMode || Boolean(edit) || editingDraft;
    $("pencilTool").hidden = !pencil || editingDraft;
    $("colorTool").hidden = !fill;
    $("colorToleranceValue").textContent = $("colorTolerance").value;
    $("roadTool").hidden = !(drawingMode || edit) || !marker;
    $("reviewMarksLayer").hidden = !marks.length && !textNotes.length;
    if ($("placeReviewText")) {
      $("placeReviewText").setAttribute("aria-pressed", String(Boolean(pendingReviewText)));
      $("reviewMarkWidthValue").textContent = reviewWidth() + " пикс.";
      $("undoReviewText").disabled = !textNotes.length || Boolean(drag);
      if (!active().review_text_notes?.length) movingReviewText = false;
      $("moveReviewText").disabled = !active().review_text_notes?.length || Boolean(drag);
      $("moveReviewText").setAttribute("aria-pressed", String(movingReviewText));
      $("markArrow").setAttribute("aria-pressed", String(marking === "arrow"));
    }
    $("markReview").setAttribute("aria-pressed", String(marking === "line"));
    $("undoReviewMark").disabled = !marks.length || Boolean(drag);
    $("widthValue").textContent = $("width").value + " пикс.";
    $("pencilWidthValue").textContent = $("pencilWidth").value + " пикс.";
    $("kindLabel").hidden = $("kind").hidden = !(drawingMode || edit || copyingHole);
    $("kind").disabled = drawing.length > 0 || Boolean(suggestion) || holeFor >= 0 || Boolean(edit?.contour.stroke_width);
    $("tool").disabled = $("drawingTool").hidden || Boolean(drag) || drawing.length > 0;
    $("clippedLabel").hidden = holeFor >= 0 || !(drawingMode || edit);
    $("drawingActions").hidden = !drawingMode || marker || Boolean(edit);
    $("editActions").hidden = !edit;
    $("closePolygon").disabled = drawing.length < 3 || Boolean(drag);
    $("closePolygon").hidden = $("undoPoint").hidden = fill || contour;
    $("acceptSuggestion").hidden = !suggestion;
    $("undoPoint").disabled = !drawing.length || Boolean(drag);
    $("undoPoint").textContent = editingDraft && draftVertex ? "Убрать вершину" : "Убрать точку";
    $("cancelPolygon").disabled = !suggestion && !drawing.length && holeFor < 0;
    $("editDraft").hidden = !pencil || !drawing.length;
    $("editDraft").disabled = Boolean(drag);
    $("editDraft").textContent = editingDraft ? "Продолжить карандашом" : "Править линию";
    $("removeVertex").disabled = !edit?.vertex || editRing(edit.vertex.ring).length <= (edit.contour.stroke_width ? 2 : 3);
    $("removeHole").hidden = !edit?.vertex?.ring;
    $("simplifyEdit").hidden = !edit || vertexCount(edit.contour) < 8;
    [...$("objects").children].forEach((row, at) => { row.hidden = edit?.removed.has(at) ?? false; });
    $("modeSelect").setAttribute("aria-pressed", String(mode === "select"));
    $("modeDraw").setAttribute("aria-pressed", String(mode === "draw"));
    $("modeEdit").setAttribute("aria-pressed", String(mode === "edit"));
    const deleting = mode === "delete", count = deletionSelection.size;
    $("modeDelete").setAttribute("aria-pressed", String(deleting));
    $("deleteTools").hidden = !deleting;
    $("selectMultiple").setAttribute("aria-pressed", String(selectMultiple));
    $("deleteSelected").textContent = "Удалить (" + count + ")";
    $("deleteSelected").disabled = !count || original || !imageLoaded;
    $("addHole").disabled = deleting || Boolean(drag) || holeFor >= 0;
    $("copyHole").disabled = deleting || Boolean(drag) || holeFor >= 0 || drawing.length > 0;
    $("copyHole").setAttribute("aria-pressed", String(copyingHole));
    $("showOriginal").setAttribute("aria-pressed", String(original));
    $("showOriginal").textContent = original ? "Показать разметку" : "Показать оригинал";
    $("showUnmarked").setAttribute("aria-pressed", String(showUnmarked && !original));
    canvas.style.cursor = original ? "default" : movingReviewText ? (drag?.reviewText ? "grabbing" : "move") : marking || pendingReviewText || drawingMode || copyingHole ? "crosshair" : "pointer";
    $("drawingHint").textContent = pendingReviewText ? "Щёлкни на снимке, чтобы поставить подпись."
      : movingReviewText ? "Возьми подпись и перетащи её по снимку."
      : marking === "arrow" ? "Протяни от начала стрелки к её острию."
      : marking ? "Нажми или проведи красным по месту, которое нужно проверить."
      : deleting ? "Щёлкни по контуру на снимке или в списке. Повторный клик снимает выделение."
      : reviewing ? "Нажми на контур, чтобы найти его в списке."
      : copyingHole ? "Выбери метку справа и щёлкни внутри просвета."
      : editingDraft ? "Перетащи вершину линии или щёлкни по отрезку, чтобы добавить вершину."
      : holeFor >= 0 ? "Обведи просвет внутри контура и замкни его."
      : edit ? "Щёлкни ребро, чтобы добавить вершину. Перетащи её, выбери другой контур для сохранения или нажми Esc для отмены."
      : mode === "edit" ? "Нажми на область или границу, чтобы начать правку."
      : mode === "select" ? "Нажми на контур, чтобы найти его в списке."
      : marker ? "Зажми и проведи по центру дороги, железнодорожного пути или русла. Толщину можно изменить."
      : contour ? "Щёлкни в свободной области между контурами. Проверь форму перед сохранением."
      : fill ? "Щёлкни внутри объекта. Проверь предложенный контур перед сохранением."
      : pencil ? "Обведи участок и отпусти у белого кружка. Открытую линию можно завершить кнопкой «Замкнуть контур»."
      : "Нажимай на вершины по порядку, затем замкни контур.";
    if (!imageLoaded) return;
    context.imageSmoothingEnabled = false;
    context.drawImage(currentImage, 0, 0, ...size);
    if (original) return;
    if (showUnmarked && sceneCoverage) paintAreas(context, sceneCoverage.unmarked, "#ff39b587");
    active().polygons.forEach((item, at) => {
      if (at === selected || edit?.removed.has(at)) return;
      const queued = deletionSelection.has(at);
      const highlighted = activeCategory === displayLabel(item.label);
      const color = queued ? "#ff8277" : highlighted ? "#ffdb70" : LABELS[item.label][1];
      trace(item.points, color, !item.stroke_width, item.stroke_width, false, item.holes, queued || highlighted);
    });
    const focus = edit?.contour || active().polygons[selected];
    if (focus) trace(focus.points, activeCategory === displayLabel(focus.label) ? "#ffdb70" : SELECTION_COLOR,
      !focus.stroke_width, focus.stroke_width, Boolean(edit), focus.holes, true);
    if ($("showReviewMarks").checked) {
      marks.forEach((points, index) => drawReviewMark(points, markWidths?.[index], markKinds?.[index]));
      textNotes.forEach((note, index) => drawReviewText(drag?.reviewText?.index === index
        ? { ...note, point: drag.reviewText.preview } : note));
    }
    if (marking) { drawReviewMark(drawing, reviewWidth(), marking); return; }
    const shade = holeFor >= 0 ? SELECTION_COLOR : LABELS[$("kind").value][1];
    const width = marker ? Number($("width").value) : pencil ? Number($("pencilWidth").value) * displayUnit() : 0;
    trace(drawing, shade, false, editingDraft ? 0 : width, editingDraft || (!marker && !pencil && !fill));
    if (suggestion) trace(suggestion.points, "#91f1be", true, 0, false, suggestion.holes, true);
    if (pencil) drawPencilGuide(shade);
  }

  function openImage() {
    web?.trackScene?.();
    deletionSelection.clear();
    selectMultiple = false;
    pendingReviewText = "";
    movingReviewText = false;
    if ($("reviewTextInput")) $("reviewTextInput").value = "";
    interactions?.reset();
    imageLoaded = false;
    currentImage = null;
    imagePixels = suggestion = regionRequest = coverageSource = activeCategory = null;
    drawing = [];
    editingDraft = copyingHole = false;
    draftVertex = null;
    draftHistory.length = draftRedo.length = 0;
    edit = drag = null;
    marking = false;
    selected = holeFor = -1;
    $("clipped").checked = false;
    const item = groupImages()[index];
    size = frameSize(item);
    const scale = Math.max(1, 900 / Math.max(...size));
    canvas.width = Math.round(size[0] * scale);
    canvas.height = Math.round(size[1] * scale);
    fitMap();
    $("imageTitle").textContent = item ? item.id + " · " + (names[item.country] || item.country) : "Открой JSON от разметчика";
    if ($("reviewDuration") && web?.review) {
      const ms = web.sceneTime?.[item?.id];
      const seconds = ms ? Math.max(1, Math.round(ms / 1000)) : 0;
      const time = seconds < 60 ? `${seconds} с` : `${Math.floor(seconds / 60)} мин ${seconds % 60} с`;
      $("reviewDuration").textContent = seconds ? "Активная разметка · " + time : "Время разметки не записано";
      $("reviewDuration").hidden = false;
    }
    $("imageDetails").textContent = item?.series ? size.join(" × ") + " пикс. · " + item.series : "";
    const focus = $("annotationFocus");
    if (focus) {
      focus.textContent = item?.annotationFocus || "";
      focus.hidden = !item?.annotationFocus;
    }
    $("reviewNote").value = noteDrafts.get(item?.id) ?? active().qa_review?.note ?? active().feedback_note ?? "";
    refreshList(); draw();
    if (!item) return;
    const picture = new Image();
    currentImage = picture;
    picture.onload = () => {
      if (currentImage !== picture) return;
      if (picture.naturalWidth !== size[0] || picture.naturalHeight !== size[1]) {
        message("Размер файла отличается от данных набора. Распакуйте исходный ZIP.", true);
        return;
      }
      imageLoaded = true;
      web?.trackScene?.(item.id);
      draw();
    };
    picture.onerror = () => { if (currentImage === picture) message("Снимок не открылся. Полностью распакуйте ZIP.", true); };
    if (web?.image) {
      const release = handler => event => { URL.revokeObjectURL(picture.src); handler(event); };
      picture.onload = release(picture.onload);
      picture.onerror = release(picture.onerror);
      web.image(item.image).then(url => {
        if (currentImage === picture) picture.src = url;
        else URL.revokeObjectURL(url);
      }).catch(() => { if (currentImage === picture) message("Снимок недоступен. Обнови группу.", true); });
    } else picture.src = item.image || "images/" + item.id + ".png";
  }

  function canNavigate() {
    if (!suggestion && !drawing.length && !edit && !drag && holeFor < 0) return true;
    message("Сохрани или отмени текущий контур.", true);
    return false;
  }

  function locateImage(firstId = null) {
    group = firstId ? Math.floor(catalog.images.findIndex(item => item.id === firstId) / 10) : (groups()[0] ?? 0);
    index = firstId ? groupImages().findIndex(item => item.id === firstId) : 0;
    refreshGroups(); openImage();
  }

  function firstConflict(item, polygons, ignored = -1, removed = null) {
    return polygons.findIndex((other, at) => at !== ignored && !removed?.has(at) && geometry.interiorsOverlap(item, other));
  }

  function neighboringContours(ignored = -1) {
    const contours = active().polygons;
    return contours.filter((_, index) => index !== ignored && !edit?.removed.has(index));
  }

  function checkScene(entry) {
    for (let at = 1; at < entry.polygons.length; at++) {
      const collision = firstConflict(entry.polygons[at], entry.polygons.slice(0, at));
      if (collision < 0) continue;
      selected = at;
      highlightList(true); draw();
      message("Контуры " + (collision + 1) + " и " + (at + 1) + " перекрывают друг друга. " +
        (reviewing ? "Отправь снимок на доработку." : "Поправь контуры. Для участка внутри контура вырежи просвет."), true);
      return false;
    }
    return true;
  }

  function canSaveContour(item, entry, ignored = -1, removed = null) {
    if (!validContour(item, size)) {
      message(holeFor >= 0 ? "Просвет должен лежать внутри выбранного контура и не касаться краёв или других просветов."
        : "Контур не сохранился. Проверь вершины и пересечения.", true);
      return false;
    }
    const collision = firstConflict(item, entry.polygons, ignored, removed);
    if (collision === -1) return true;
    message("Контур перекрывает участок № " + (collision + 1) + ". Общий край разрешён.", true);
    return false;
  }

  function addContour(item, trim = false) {
    const entry = active();
    let parts = [item];
    if (trim && validContour(item, size)) {
      try {
        parts = geometry.subtractOccupied(item, entry.polygons);
      } catch (_) {
        message("Автоматическая обрезка не получилась. Можно поправить линию и попробовать снова.", true);
        return false;
      }
      if (!parts.length) { message("Внутри нового контура уже всё размечено."); return false; }
      for (const part of parts) {
        if (part !== item && part.clipped) part.clipped = part.points.some(point =>
          point.some((value, axis) => value <= 0.25 || value >= size[axis] - 0.25));
      }
    }
    if (!parts.every(part => canSaveContour(part, entry))) return false;
    if (entry.polygons.length + parts.length > 1500) { message("Слишком много контуров на одном снимке.", true); return false; }
    selected = entry.polygons.length;
    drawing = [];
    suggestion = regionRequest = null;
    editingDraft = copyingHole = false;
    draftVertex = null;
    draftHistory.length = draftRedo.length = 0;
    $("clipped").checked = false;
    message(parts.length > 1 ? "После обрезки сохранено частей: " + parts.length + "."
      : parts[0] === item ? "Контур сохранён." : "Контур сохранён с обрезкой по существующей разметке.");
    changed({ ...entry, polygons: [...entry.polygons, ...parts] });
    refreshList(); highlightList(true); draw();
    return true;
  }

  function closePolygon() {
    if (!imageLoaded || drag || marking || drawing.length < 3) return;
    if (holeFor >= 0 && !geometry.clearSegment(drawing.at(-1), drawing[0], neighboringContours(holeFor))) {
      message("Замыкающий отрезок пересекает соседний контур. Добавь точки вдоль его края.");
      draw();
      return;
    }
    if (holeFor < 0) {
      if (!addContour({ label: $("kind").value, clipped: $("clipped").checked, points: drawing }, true)) draw();
      return;
    }
    const entry = active();
    const original = entry.polygons[holeFor];
    const updated = { ...original, holes: [...(original.holes || []), drawing] };
    if (!canSaveContour(updated, entry, holeFor)) { draw(); return; }
    const polygons = entry.polygons.slice();
    polygons[holeFor] = updated;
    const fill = $("fillHoleNow").checked;
    if (fill) {
      const label = $("holeFillKind").value;
      if (!label) { message("Выбери, что находится внутри просвета.", true); $("holeFillKind").focus(); return; }
      if (polygons.length >= 1500) { message("Слишком много контуров на одном снимке.", true); return; }
      const interior = { label, clipped: false, points: structuredClone(drawing) };
      if (!canSaveContour(interior, { ...entry, polygons })) { draw(); return; }
      polygons.push(interior);
    }
    holeFor = -1;
    drawing = [];
    editingDraft = false;
    draftVertex = null;
    draftHistory.length = draftRedo.length = 0;
    changed({ ...entry, polygons });
    message(fill ? "Просвет вырезан и размечен выбранным классом." : "Просвет сохранён. Участок внутри можно разметить отдельно.");
    refreshList(); draw();
  }

  function beginEdit(at) {
    marking = false;
    const entry = active();
    let contour = structuredClone(entry.polygons[at]);
    if (entry.model_draft && contour.label === "field" && contour.points.length >= 24) {
      contour = simplifyContour(contour, size, neighboringContours(at), 0.9);
    }
    edit = { index: at, contour, vertex: null, history: [], redo: [], removed: new Set() };
    $("kind").value = displayLabel(contour.label);
    $("clipped").checked = contour.clipped;
    if (contour.stroke_width) $("width").value = String(contour.stroke_width);
  }

  function pick(at, opening = false) {
    if (!imageLoaded || drawing.length || drag || holeFor >= 0) return false;
    if (edit && edit.index !== at) {
      const target = active().polygons[at];
      if (!saveEdit()) return false;
      at = target ? active().polygons.indexOf(target) : -1;
    }
    selected = at;
    if (opening && at >= 0 && !edit) beginEdit(at);
    highlightList(true);
    message(at < 0 ? "" : "Выбран контур № " + (at + 1) + ".");
    draw();
    return true;
  }

  function saveEdit() {
    if (!edit || drag) return false;
    const entry = active();
    const old = entry.polygons[edit.index];
    if (edit.removed.size || JSON.stringify(old) !== JSON.stringify(edit.contour)) {
      if (!canSaveContour(edit.contour, entry, edit.index, edit.removed)) return false;
      const polygons = entry.polygons.map((item, at) => at === edit.index ? edit.contour : item)
        .filter((_, at) => !edit.removed.has(at));
      selected = polygons.indexOf(edit.contour);
      changed({ ...entry, polygons });
    }
    edit = null;
    $("clipped").checked = false;
    message("Правка сохранена.");
    refreshList(); draw();
    return true;
  }

  const editRing = index => index === 0 ? edit.contour.points : edit.contour.holes[index - 1];

  function removeVertex() {
    if (!edit?.vertex || drag) return;
    const points = editRing(edit.vertex.ring);
    if (points.length <= (edit.contour.stroke_width ? 2 : 3)) return;
    const candidate = structuredClone(edit.contour);
    const ring = edit.vertex.ring ? candidate.holes[edit.vertex.ring - 1] : candidate.points;
    ring.splice(edit.vertex.index, 1);
    if (!validContour(candidate, size) || firstConflict(candidate, active().polygons, edit.index, edit.removed) !== -1) {
      message("Вершина оставлена: без неё контур пересекается или перекрывает соседний участок.", true);
      return;
    }
    rememberEdit();
    edit.contour = candidate;
    edit.vertex = null;
    message("Вершина удалена.");
    draw();
  }

  function cancel() {
    const wasEditing = Boolean(edit);
    const wasDrawing = drawing.length || suggestion || holeFor >= 0;
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
    drawing = [];
    suggestion = regionRequest = null;
    editingDraft = copyingHole = false;
    draftVertex = null;
    draftHistory.length = draftRedo.length = 0;
    edit = drag = null;
    holeFor = -1;
    marking = movingReviewText = false;
    pendingReviewText = "";
    $("clipped").checked = false;
    message(wasEditing ? "Правка отменена." : wasDrawing ? "Контур отменён." : "");
    draw();
  }

  function canRedo() {
    if (drawing.length) return draftRedo.length > 0;
    if (edit?.history.length) return edit.redo.length > 0;
    return Boolean(draftRedo.length || edit?.redo.length || redoHistory.get(activeId())?.length);
  }

  function undo(redo = false) {
    if (readOnly || drag || (redo && !canRedo())) return;
    if (suggestion) { if (!redo) cancel(); return; }
    const messageText = redo ? "Действие восстановлено." : "Последнее действие отменено.";
    if (redo ? draftRedo.length : drawing.length) {
      if (redo) {
        remember(draftHistory, drawing.slice(), false);
        const snapshot = draftRedo.pop();
        drawing = snapshot.points;
        editingDraft = snapshot.editing;
      } else {
        remember(draftRedo, { points: drawing.slice(), editing: editingDraft }, false);
        if (draftHistory.length) drawing = draftHistory.pop();
        else if ($("tool").value === "pencil") drawing = [];
        else drawing = drawing.slice(0, -1);
        if (!drawing.length) editingDraft = false;
      }
      draftVertex = null;
      message(messageText); draw();
      return;
    }
    const fromEdit = redo ? edit?.redo : edit?.history;
    if (fromEdit?.length) {
      remember(redo ? edit.history : edit.redo, { contour: structuredClone(edit.contour), removed: edit.removed }, false);
      Object.assign(edit, fromEdit.pop());
      edit.vertex = null;
      $("kind").value = displayLabel(edit.contour.label);
      $("clipped").checked = edit.contour.clipped;
      if (edit.contour.stroke_width) $("width").value = String(edit.contour.stroke_width);
      message(messageText); draw();
      return;
    }
    const id = activeId(), from = redo ? redoHistory : history, to = redo ? history : redoHistory;
    const stack = from.get(id);
    if (!stack?.length) return;
    const reverse = to.get(id) || [];
    remember(reverse, state.get(id), false);
    to.set(id, reverse);
    const restored = stack.pop();
    if (restored) state.set(id, restored);
    else state.delete(id);
    edit = null;
    deletionSelection.clear();
    selected = holeFor = -1;
    $("clipped").checked = false;
    if (canReview) $("reviewNote").value = noteDrafts.get(id) ?? restored?.qa_review?.note ?? "";
    message(messageText);
    persist();
    refreshList(); draw();
  }

  function canvasPoint(event) {
    const bounds = canvas.getBoundingClientRect();
    const round = (coordinate, limit) => Math.round(Math.max(0, Math.min(limit, coordinate)) * 100) / 100;
    return [round((event.clientX - bounds.left) * size[0] / bounds.width, size[0]),
      round((event.clientY - bounds.top) * size[1] / bounds.height, size[1])];
  }

  function hitContour(point) {
    const polygons = active().polygons;
    let edge = -1, inside = -1;
    let nearest = 6 * size[0] / canvas.getBoundingClientRect().width;
    polygons.forEach((item, index) => {
      if (edit?.removed.has(index)) return;
      if (geometry.contains(item, point)) inside = index;
      for (const [a, b] of [item.points, ...(item.holes || [])].flatMap(ring => geometry.edges(ring, !item.stroke_width))) {
        const offset = geometry.edgeDistance(point, a, b);
        if (offset <= nearest) { edge = index; nearest = offset; }
      }
    });
    return edge >= 0 ? edge : inside;
  }

  function contourMenu(event) {
    if (!imageLoaded || original || reviewing || mode === "delete" || drag || marking || suggestion || drawing.length || holeFor >= 0 || copyingHole) return null;
    const at = event ? hitContour(canvasPoint(event)) : selected;
    const entry = active();
    const contour = entry.polygons[at];
    if (!contour) return null;
    const action = run => () => {
      if (activeId() === entry.id && active().polygons[at] === contour) run();
    };
    const select = next => {
      setMode(next);
      const current = active().polygons.indexOf(contour);
      return mode === next && current >= 0 && pick(current, next === "edit");
    };
    const actions = [
      { label: "Выбрать контур", run: action(() => select("select")) },
      { label: "Править контур", run: action(() => select("edit")) },
    ];
    if (!contour.stroke_width) actions.push({ label: "Вырезать просвет", run: action(() => {
      if (select("select")) $("addHole").click();
    }) });
    actions.push({ label: "Удалить контур", danger: true, run: action(() => {
      if (!edit || saveEdit()) removeContour(active().polygons.indexOf(contour));
    }) });
    return { title: LABELS[contour.label][0] + " · № " + (at + 1), actions };
  }

  function selectVertex(point, insert, rings = [edit.contour.points, ...(edit.contour.holes || [])],
      closed = !edit.contour.stroke_width) {
    const tolerance = 9 * size[0] / canvas.getBoundingClientRect().width;
    let vertex = null, nearest = tolerance;
    rings.forEach((points, ring) => points.forEach((p, index) => {
      const offset = distance(point, p);
      if (offset <= nearest) { vertex = { ring, index }; nearest = offset; }
    }));
    if (vertex || !insert || rings.reduce((total, ring) => total + ring.length, 0) >= 3000) return vertex;
    let snapped = null;
    rings.forEach((points, ring) => geometry.edges(points, closed).forEach(([a, b], index) => {
      const projected = projectToSegment(point, a, b);
      const offset = distance(point, projected);
      if (offset <= nearest) {
        vertex = { ring, index: index + 1 };
        nearest = offset;
        snapped = projected;
      }
    }));
    if (vertex) rings[vertex.ring].splice(vertex.index, 0, snapped);
    return vertex;
  }

  function addPoint(point, minimum) {
    if (drawing.length < 3000 && (!drawing.length || distance(drawing.at(-1), point) > minimum)) {
      draftRedo.length = 0;
      drawing.push(point);
    }
  }

  function markerPadding() {
    return markerTool() ? Number($("width").value) / 2 : 0;
  }

  function extendOutline(point, minimum = 0) {
    const neighbors = neighboringContours(holeFor);
    const padding = markerPadding();
    if (!drawing.length && geometry.blockedAt(point, neighbors, padding)) {
      message("Начни на свободном участке или у края соседнего контура.");
      return;
    }
    const next = drawing.length ? geometry.limitSegment(drawing.at(-1), point, neighbors, padding) : point;
    if (next !== point) message("Линия остановилась у соседнего контура. Продолжи вдоль его края.");
    addPoint(next, next === point ? minimum : 0.01);
  }

  function selectionMask(target, polygons) {
    const { width, height } = target.canvas;
    target.clearRect(0, 0, ...size);
    for (const polygon of polygons) {
      if (!polygon.stroke_width) {
        paintAreas(target, [[polygon.points, ...(polygon.holes || [])]], "#fff");
        continue;
      }
      target.beginPath();
      pathLine(target, polygon.points);
      target.strokeStyle = "#fff";
      target.lineWidth = polygon.stroke_width;
      target.lineCap = target.lineJoin = "round";
      target.stroke();
    }
    const alpha = target.getImageData(0, 0, width, height).data;
    return Uint8Array.from({ length: width * height }, (_, index) => Number(alpha[index * 4 + 3] >= 128));
  }

  function readImagePixels() {
    if (imagePixels) return imagePixels;
    const factor = Math.min(1, 384 / Math.max(...size));
    const surface = document.createElement("canvas");
    const width = surface.width = Math.max(1, Math.round(size[0] * factor));
    const height = surface.height = Math.max(1, Math.round(size[1] * factor));
    const target = surface.getContext("2d", { willReadFrequently: true });
    target.drawImage(currentImage, 0, 0, width, height);
    const pixels = target.getImageData(0, 0, width, height).data;
    target.setTransform(width / size[0], 0, 0, height / size[1], 0, 0);
    imagePixels = { target, pixels, width, height };
    return imagePixels;
  }

  function previewRegion(point) {
    regionRequest = point;
    suggestion = null;
    try {
      const neighbors = active().polygons;
      if (contourTool()) {
        const candidate = geometry.enclosedRegion(neighbors, size, point, $("kind").value);
        if (candidate && validContour(candidate, size)) suggestion = candidate;
        message(suggestion ? "Проверь границу и нажми «Принять контур»."
          : "Свободная область не замкнута. Добавь недостающую границу или используй заливку.");
        draw();
        return;
      }
      const hole = geometry.holeAt(neighbors, point);
      if (hole && !neighbors.some(contour => geometry.contains(contour, point))) {
        const boundary = { label: $("kind").value, clipped: false, points: structuredClone(hole) };
        suggestion = geometry.subtractOccupied(boundary, neighbors).find(part =>
          geometry.contains(part, point) && validContour(part, size)) ?? null;
        if (suggestion) {
          message("Контур повторяет границу вырезанного просвета. Проверь и прими его.");
          draw();
          return;
        }
      }
      const { target, pixels, width, height } = readImagePixels();
      const excluded = selectionMask(target, neighbors);
      const x = Math.min(width - 1, Math.floor(point[0] * width / size[0]));
      const y = Math.min(height - 1, Math.floor(point[1] * height / size[1]));
      const seed = y * width + x;
      if (excluded[seed]) {
        message("Выбери свободное место внутри объекта.");
        draw();
        return;
      }
      const selectedPixels = annotationRegions.flood(pixels, width, height, seed, excluded,
        Number($("colorTolerance").value));
      const padded = annotationRegions.extendToBoundaries(selectedPixels, excluded, width, height);
      const shapes = geometry.polygonsFromMask(padded, width, height, size);
      if (shapes.length === 1) {
        const [outline, ...holes] = shapes[0];
        const candidate = { label: $("kind").value, clipped: false, points: outline.slice(0, -1) };
        if (holes.length) candidate.holes = holes.map(ring => ring.slice(0, -1));
        const smoother = simplifyContour(candidate, size, [], 1.6 * Math.max(size[0] / width, size[1] / height));
        const parts = validContour(smoother, size) ? geometry.subtractOccupied(smoother, neighbors) : [];
        suggestion = parts.find(part => geometry.contains(part, point) && validContour(part, size) &&
          firstConflict(part, neighbors) === -1) ?? null;
      }
    } catch (_) {
      suggestion = null;
    }
    message(suggestion ? "Проверь зелёный контур и нажми «Принять контур»."
      : contourTool() ? "Не удалось построить границу между контурами."
        : "Не удалось выделить связный участок. Попробуй другой допуск цвета.");
    draw();
  }

  function moveVertex(points, index, point, neighbors, padding = 0, closed = false) {
    const previous = points[index];
    const next = geometry.blockedAt(previous, neighbors, padding) ? point
      : geometry.limitSegment(previous, point, neighbors, padding);
    const adjacent = closed ? [points.at(index - 1), points[(index + 1) % points.length]]
      : [points[index - 1], points[index + 1]].filter(Boolean);
    const canMove = adjacent.every(other => geometry.clearSegment(other, next, neighbors, padding));
    if (next !== point || !canMove) {
      message("Соседний контур ограничивает перемещение вершины.");
    }
    if (canMove) points[index] = next;
  }

  canvas.onpointerdown = event => {
    if (!imageLoaded || original || event.button !== 0 || drag) return;
    const point = canvasPoint(event);
    if (mode === "delete") {
      toggleDeletion(hitContour(point), event.shiftKey);
      return;
    }
    if (movingReviewText) {
      const padding = 2 * displayUnit();
      const index = (active().review_text_notes ?? []).findLastIndex(note => {
        const { left, bottom, width, height } = reviewTextLayout(note);
        return point[0] >= left - padding && point[0] <= left + width + padding &&
          point[1] >= bottom - height - padding && point[1] <= bottom + padding;
      });
      if (index < 0) { message("Нажми прямо на подпись, которую хочешь переместить."); return; }
      const anchor = active().review_text_notes[index].point;
      const { left, bottom } = reviewTextLayout(active().review_text_notes[index]);
      drag = { id: event.pointerId, reviewText: { index, start: point, anchor, visible: [left, bottom], preview: anchor } };
      canvas.setPointerCapture(event.pointerId);
      draw();
      return;
    }
    if (pendingReviewText) {
      const entry = active();
      const notes = entry.review_text_notes || [];
      if (notes.length >= 100) { message("Убери лишнюю подпись перед добавлением.", true); return; }
      save({ ...entry, review_text_notes: [...notes, { point, text: pendingReviewText }] });
      $("reviewTextInput").value = pendingReviewText = "";
      message("Подпись сохранена.");
      draw();
      return;
    }
    if (copyingHole) {
      const ring = geometry.holeAt(active().polygons, point);
      if (!ring) { message("Щёлкни внутри готового просвета."); return; }
      addContour({ label: $("kind").value, clipped: false, points: structuredClone(ring) });
      return;
    }
    if (editingDraft) {
      const draftPrevious = drawing.slice();
      draftVertex = selectVertex(point, true, [drawing], false);
      if (!draftVertex) { draw(); return; }
      drag = { id: event.pointerId, draftPrevious };
    } else if (marking) {
      if ((active().review_marks || []).length >= 200) {
        message("Слишком много пометок. Убери лишние перед добавлением.", true); return;
      }
      drawing = [point];
      drag = { id: event.pointerId, reviewMark: true };
      $("showReviewMarks").checked = true;
    } else if (holeFor < 0 && mode !== "draw") {
      if (mode === "select") { pick(hitContour(point)); return; }
      let previous = edit ? structuredClone(edit.contour) : null;
      if (edit) edit.vertex = selectVertex(point, true);
      if (!edit?.vertex) {
        const at = hitContour(point);
        if (at < 0 || !pick(at, true)) { draw(); return; }
        previous = structuredClone(edit.contour);
        edit.vertex = selectVertex(point, false);
      }
      if (!edit.vertex) { draw(); return; }
      drag = { id: event.pointerId, previous };
    } else if (fillTool() || contourTool()) {
      previewRegion(point);
      return;
    } else if (!markerTool() && $("tool").value === "points") {
      extendOutline(point);
      draw();
      return;
    } else {
      if (drawing.length) {
        if (drawing.length >= 3 && distance(point, drawing[0]) <= snapRadius()) { closePolygon(); return; }
        if (distance(point, drawing.at(-1)) > snapRadius()) {
          message("Продолжи от конца линии или нажми «Править линию».");
          return;
        }
        drag = { id: event.pointerId, resumed: drawing.slice() };
      } else {
        extendOutline(point);
        if (!drawing.length) return;
        drag = { id: event.pointerId };
      }
    }
    canvas.setPointerCapture(event.pointerId);
    draw();
  };

  function movedReviewAnchor({ start, anchor, visible }, point) {
    if (distance(start, point) < displayUnit() * 0.5) return anchor;
    return visible.map((coordinate, axis) => Math.max(0,
      Math.min(size[axis], coordinate + point[axis] - start[axis])));
  }

  canvas.onpointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const point = canvasPoint(event);
    if (editingDraft) moveVertex(drawing, draftVertex.index, point, neighboringContours(holeFor));
    else if (edit) moveVertex(editRing(edit.vertex.ring), edit.vertex.index, point, neighboringContours(edit.index),
      (edit.contour.stroke_width || 0) / 2, !edit.contour.stroke_width);
    else if (drag.reviewText) drag.reviewText.preview = movedReviewAnchor(drag.reviewText, point);
    else if (drag.reviewMark && marking === "arrow") drawing = [drawing[0], point];
    else if (drag.reviewMark) addPoint(point, 0.65);
    else extendOutline(point, 0.65);
    draw();
  };

  canvas.onpointerup = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const { reviewText, reviewMark, previous, draftPrevious, resumed } = drag;
    drag = null;
    if (draftPrevious) {
      if (JSON.stringify(drawing) !== JSON.stringify(draftPrevious)) remember(draftHistory, draftPrevious);
      draw();
      return;
    }
    if (edit) {
      if (JSON.stringify(edit.contour) !== JSON.stringify(previous)) rememberEdit(previous);
      draw();
      return;
    }
    if (reviewText) {
      const point = movedReviewAnchor(reviewText, canvasPoint(event));
      if (distance(point, reviewText.anchor) > 0) {
        const entry = active();
        save({ ...entry, review_text_notes: entry.review_text_notes.map((note, index) =>
          index === reviewText.index ? { ...note, point } : note) });
        message("Подпись перемещена.");
      }
      draw();
      return;
    }
    if (reviewMark) {
      const end = canvasPoint(event), arrow = marking === "arrow";
      if (!arrow) addPoint(end, 0);
      const points = arrow ? [drawing[0], end] : simplify(drawing);
      drawing = [];
      if (arrow && distance(...points) < 3 * displayUnit()) { draw(); return; }
      const entry = active(), marks = entry.review_marks ?? [];
      const widths = entry.review_mark_widths ?? marks.map(() => 4);
      const kinds = entry.review_mark_kinds ?? marks.map(() => "line");
      save({ ...entry, review_marks: [...marks, points], review_mark_widths: [...widths, reviewWidth()],
        review_mark_kinds: [...kinds, marking] });
      message(arrow ? "Стрелка сохранена." : "Пометка сохранена.");
      draw();
      return;
    }
    extendOutline(canvasPoint(event));
    const neighbors = neighboringContours(holeFor);
    if (markerTool()) {
      const width = Number($("width").value);
      const safeChord = (a, b) => geometry.clearSegment(a, b, neighbors, width / 2);
      const maxTolerance = Math.max(0.5, width * 0.4);
      let reduced = drawing;
      for (const factor of [0.65, 1.1, 1.6, 2.2]) {
        const tolerance = Math.min(maxTolerance, Math.max(factor * displayUnit(), width * 0.15));
        reduced = simplify(drawing, tolerance, safeChord);
        if (reduced.length <= ROAD_VERTEX_LIMIT) break;
      }
      drawing = reduced;
      if (drawing.length > ROAD_VERTEX_LIMIT) {
        drawing = [];
        message("Штрих слишком сложный. Разметь его более короткими участками.", true);
        draw();
        return;
      }
      if (drawing.length < 2) { drawing = []; message("Проведи маркером вдоль объекта.", true); draw(); return; }
      const touches = drawing.some(point => point.some((value, axis) => value <= width / 2 || value >= size[axis] - width / 2));
      if (!addContour({ label: $("kind").value, clipped: $("clipped").checked || touches, points: drawing, stroke_width: width })) {
        drawing = [];
        draw();
      }
    } else {
      const finished = finishPencilStroke(drawing, snapRadius(), size, (a, b) => geometry.clearSegment(a, b, neighbors));
      drawing = finished.points;
      if (resumed) remember(draftHistory, resumed);
      if (finished.closes) closePolygon();
      else {
        message("Замкни контур, продолжи от конца линии или нажми «Править линию».");
        draw();
      }
    }
  };

  canvas.onpointercancel = event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (edit) { edit.contour = drag.previous; edit.vertex = null; }
    else if (drag.draftPrevious) { drawing = drag.draftPrevious; draftVertex = null; }
    else if (drag.resumed) drawing = drag.resumed;
    else if (drag.reviewMark || markerPadding()) drawing = [];
    drag = null;
    draw();
  };

  function review(verdict) {
    if (!canReview || !imageLoaded || !canNavigate()) return;
    const entry = { ...active() }, note = $("reviewNote").value.trim();
    if (verdict === "accepted" && entry.model_draft) {
      message("Разметчик ещё не подтвердил черновик. Верни снимок на доработку.", true);
      return;
    }
    if (verdict === "accepted" && !qualifies(entry, size)) {
      message("На снимке без полей нужно покрыть не менее 90% кадра или отметить, что полей не видно.", true); return;
    }
    if (verdict === "accepted" && !checkScene(entry)) return;
    if (verdict === "changes_requested" && !note) {
      message("Напиши, что нужно поправить.", true); $("reviewNote").focus(); return;
    }
    if (verdict === "accepted") entry.reviewed = true;
    entry.qa_review = { status: verdict, note };
    delete entry.feedback_note;
    noteDrafts.delete(entry.id);
    message(verdict === "accepted" ? "Снимок принят." : "Замечание сохранено.");
    save(entry); refreshList();
  }

  function download() {
    if (!canNavigate()) return;
    const entries = canReview ? [...state.values()] : groupImages().map(item => state.get(item.id)).filter(Boolean);
    if (!entries.length) { message("В этой группе пока нет разметки.", true); return; }
    if (web?.catalog || training) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle(entries, canReview), null, 2)], { type: "application/json" }));
    const file = document.createElement("a");
    file.href = url;
    const pack = catalog.number ? "_pack_" + String(catalog.number).padStart(2, "0") : "";
    file.download = training ? "agrovision_training_annotations.json" : canReview ? "agrovision_review" + pack + ".json"
      : "agrovision" + pack + "_group_" + String(group + 1).padStart(2, "0") + ".json";
    document.body.append(file); file.click(); file.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message(reviewing ? "Сохраняется файл проверки." : "Сохраняется разметка группы.");
  }

  async function importJson(input, expectingModelDraft = false) {
    if (web?.catalog || training) return;
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error("Файл JSON слишком большой.");
      const data = JSON.parse(await file.text());
      if (!canNavigate()) return;
      if (expectingModelDraft || data?.workflow === PREDICTION_WORKFLOW) {
        if (reviewing) throw new Error("Открой черновик в программе «Разметка».");
        const { added, protectedCount } = mergeModelDraft(data, catalog.id, byId, state);
        if (!added.size) { message("Все снимки из черновика уже имеют разметку."); return; }
        added.forEach((entry, id) => state.set(id, entry));
        locateImage(catalog.images.find(item => added.has(item.id)).id);
        message("Добавлено черновиков: " + added.size + ". Снимков с существующей разметкой пропущено: " + protectedCount + ".");
        persist();
        return;
      }
      const legacy = Boolean(catalog.previous_id && data?.package_id === catalog.previous_id);
      if (!legacy && data?.review_scope !== "full_image") throw new Error("В файле нет подтверждения разметки всего кадра.");
      const imported = readAnnotations(data, legacy ? catalog.previous_id : catalog.id, byId);
      for (const entry of imported.values()) {
        if (legacy) { entry.reviewed = false; entry.no_visible_fields = false; delete entry.qa_review; }
        if (web?.save || data.workflow !== "independent_review") delete entry.qa_review;
      }
      const first = catalog.images.find(item => imported.has(item.id)).id;
      if (reviewing) {
        if (state.size && !confirm("Заменить текущий черновик проверки содержимым файла?")) return;
        state = imported;
        noteDrafts = new Map();
        history.clear();
      } else {
        if ([...imported.keys()].some(id => state.has(id)) && !confirm("Заменить сохранённую разметку этих снимков?")) return;
        imported.forEach((entry, id) => { state.set(id, entry); history.delete(id); redoHistory.delete(id); });
      }
      locateImage(first);
      message(legacy ? "Контуры загружены. Проверь весь кадр: прежняя отметка сброшена."
        : "Загружено снимков: " + imported.size + ".");
      persist();
    } catch (error) { message(error.message, true); }
  }
  $("file")?.addEventListener("change", event => importJson(event.target));
  $("modelDraftFile")?.addEventListener("change", event => importJson(event.target, true));

  $("group").onchange = () => {
    if (!canNavigate()) { $("group").value = String(group); return; }
    group = Number($("group").value); index = 0; openImage(); message("");
  };
  $("image").onchange = () => {
    if (!canNavigate()) { $("image").value = String(index); return; }
    index = Number($("image").value); openImage(); message("");
  };
  function navigate(step) {
    const next = index + step;
    if (next >= 0 && next < groupImages().length && canNavigate()) { index = next; openImage(); message(""); }
  }
  $("prev").onclick = () => navigate(-1);
  $("next").onclick = () => navigate(1);
  function fitMap() {
    if (training) return;
    const bounds = viewport.getBoundingClientRect();
    const stage = $("editorStage");
    const remaining = window.innerHeight - bounds.top - window.scrollY - 34;
    const height = Math.floor(Math.max(180, stage ? remaining : Math.min(0.72 * window.innerHeight, remaining)));
    const width = Math.min(bounds.width - 2, (height - 2) * canvas.width / canvas.height);
    if (width <= 0) return;
    viewport.style.maxHeight = height + "px";
    canvas.style.width = Math.floor(width * Number(zoom.value) / 100) + "px";
    canvas.style.marginInline = "auto";
    if (stage) {
      viewport.style.height = height + "px";
      const layout = stage.parentElement;
      layout.style.setProperty("--tools-top", bounds.top - layout.getBoundingClientRect().top + 8 + "px");
      layout.style.setProperty("--tools-height", Math.max(160, height - 16) + "px");
    }
  }
  zoom.onchange = () => {
    interactions?.reset();
    if (training) canvas.style.width = `calc(var(--training-map-size) * ${Number(zoom.value) / 100})`;
    else fitMap();
  };
  window.addEventListener("resize", fitMap);
  if ($("editorStage")) {
    const controls = new ResizeObserver(fitMap);
    controls.observe($("editorNavigation"));
    controls.observe($("mapActions"));
    controls.observe($("deleteTools"));
  }
  $("holeFillKind").append(new Option("Выбери класс", ""));
  for (const choice of $("kind").options) {
    choice.textContent = "■ " + choice.textContent;
    choice.style.color = LABELS[choice.value][1];
    if (!choice.disabled) $("holeFillKind").append(choice.cloneNode(true));
  }
  $("fillHoleNow").onchange = draw;
  $("holeFillKind").onchange = event => { event.target.style.color = LABELS[event.target.value]?.[1] ?? ""; };
  $("undoAction").onclick = () => undo();
  $("redoAction").onclick = () => undo(true);
  if (readOnly) $("undoAction").parentElement.hidden = true;
  for (const button of document.querySelectorAll(".width-step")) button.onclick = () => {
    const range = $(button.dataset.range);
    const previous = range.value;
    if (Number(button.dataset.step) > 0) range.stepUp();
    else range.stepDown();
    if (range.value === previous) return;
    range.dispatchEvent(new Event("input", { bubbles: true }));
    range.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const interactions = window.annotationEditorInteractions?.({
    canvas, viewport, zoom, isDragging: () => Boolean(drag), menuFor: contourMenu,
  });
  $("kind").onchange = () => {
    regionRequest = null;
    if (edit && displayLabel(edit.contour.label) !== $("kind").value) {
      rememberEdit();
      edit.contour.label = $("kind").value;
    } else if (!edit && mode === "draw" && !copyingHole && usesDefaultMarker($("kind").value)) {
      $("tool").value = "marker";
    }
    draw();
  };
  function setMode(next) {
    if (!reviewing && next === "edit" && drawing.length && $("tool").value === "pencil") {
      if (!drag) { editingDraft = true; draw(); }
      return;
    }
    if (reviewing || (mode === next && !marking && !movingReviewText && !pendingReviewText)) return;
    const hadEdit = Boolean(edit);
    if (next === "edit" && suggestion) cancel();
    if ((edit && !saveEdit()) || !canNavigate()) return;
    copyingHole = false;
    regionRequest = null;
    if (mode === "delete" || next === "delete") {
      deletionSelection.clear();
      selectMultiple = false;
      selected = -1;
      if (next === "delete") original = false;
    }
    mode = next;
    highlightList();
    marking = movingReviewText = false;
    pendingReviewText = "";
    if (!hadEdit) message("");
    draw();
  }
  $("modeSelect").onclick = () => setMode("select");
  $("modeDraw").onclick = () => setMode("draw");
  $("modeEdit").onclick = () => setMode("edit");
  $("modeDelete").hidden = !canDeleteContours;
  $("modeDelete").onclick = () => { if (canDeleteContours) setMode("delete"); };
  $("selectMultiple").onclick = () => {
    selectMultiple = !selectMultiple;
    draw();
  };
  $("deleteSelected").onclick = () => {
    if (!canDeleteContours || mode !== "delete" || !deletionSelection.size || !canNavigate()) return;
    $("deleteTitle").textContent = "Удалить выбранные контуры (" + deletionSelection.size + ")?";
    deleteConfirm.returnValue = "";
    deleteConfirm.showModal();
  };
  deleteConfirm.addEventListener("close", () => {
    if (deleteConfirm.returnValue !== "delete" || mode !== "delete") return;
    removeContours(deletionSelection);
    canvas.focus({ preventScroll: true });
  });
  $("copyHole").onclick = () => {
    if (!imageLoaded || reviewing || (edit && !saveEdit()) || !canNavigate()) return;
    marking = movingReviewText = false;
    pendingReviewText = "";
    copyingHole = !copyingHole;
    if (copyingHole && original) original = false;
    draw();
  };
  $("showOriginal").onclick = () => {
    if (!imageLoaded || drag) return;
    original = !original;
    draw();
  };
  $("showUnmarked").onclick = () => {
    if (!imageLoaded || !sceneCoverage) return;
    showUnmarked = original || !showUnmarked;
    original = false;
    draw();
  };
  $("addHole").onclick = () => {
    if (!imageLoaded || reviewing) return;
    const contour = edit?.contour || active().polygons[selected];
    if (!contour || contour.stroke_width) {
      message("Выбери замкнутый контур в списке справа, например поле или облако.");
      return;
    }
    if (edit && !saveEdit()) return;
    if (!canNavigate()) return;
    copyingHole = false;
    marking = movingReviewText = false;
    pendingReviewText = "";
    holeFor = selected;
    $("fillHoleNow").checked = false;
    $("holeFillKind").value = "";
    if (!["points", "pencil"].includes($("tool").value)) $("tool").value = "points";
    draw();
  };
  $("tool").onchange = () => {
    if (suggestion) message("Инструмент изменён. Черновой контур отменён.");
    suggestion = regionRequest = null;
    draw();
  };
  $("colorTolerance").oninput = () => { $("colorToleranceValue").textContent = $("colorTolerance").value; };
  $("colorTolerance").onchange = () => { if (regionRequest && fillTool()) previewRegion(regionRequest); };
  $("acceptSuggestion").onclick = () => {
    if (!suggestion || original) return;
    const touches = suggestion.points.some(point => point.some((coordinate, axis) =>
      coordinate <= 0.25 || coordinate >= size[axis] - 0.25));
    addContour({ ...suggestion, clipped: $("clipped").checked || touches });
  };
  $("pencilWidth").oninput = draw;
  $("width").oninput = () => {
    if (edit?.contour.stroke_width) {
      edit.beforeWidth ??= structuredClone(edit.contour);
      edit.contour.stroke_width = Number($("width").value);
    }
    draw();
  };
  $("width").onchange = () => {
    if (!edit?.beforeWidth) return;
    if (edit.beforeWidth.stroke_width !== edit.contour.stroke_width) rememberEdit(edit.beforeWidth);
    delete edit.beforeWidth;
  };
  $("clipped").onchange = () => {
    if (!edit || edit.contour.clipped === $("clipped").checked) return;
    rememberEdit();
    edit.contour.clipped = $("clipped").checked;
  };
  $("closePolygon").onclick = closePolygon;
  $("editDraft").onclick = () => {
    editingDraft = !editingDraft;
    draftVertex = null;
    draw();
  };
  $("undoPoint").onclick = () => {
    if (drag || !drawing.length) return;
    remember(draftHistory, drawing.slice());
    drawing.splice(draftVertex?.index ?? drawing.length - 1, 1);
    draftVertex = null;
    if (!drawing.length) editingDraft = false;
    draw();
  };
  $("cancelPolygon").onclick = cancel;
  $("saveEdit").onclick = saveEdit;
  $("cancelEdit").onclick = cancel;
  $("removeVertex").onclick = removeVertex;
  $("removeHole").onclick = () => {
    if (!edit?.vertex?.ring || drag) return;
    const index = edit.vertex.ring - 1;
    const candidate = { ...edit.contour, holes: edit.contour.holes.filter((_, at) => at !== index) };
    if (!candidate.holes.length) delete candidate.holes;
    const entry = active();
    let inside;
    try {
      inside = contoursInHole(entry.polygons, edit.index, edit.contour.holes[index]);
    } catch (_) {
      message("Не удалось проверить контуры внутри просвета. Просвет сохранён.", true);
      return;
    }
    const removed = new Set([...edit.removed, ...inside]);
    if (!canSaveContour(candidate, entry, edit.index, removed)) return;
    rememberEdit();
    edit.contour = candidate;
    edit.removed = removed;
    edit.vertex = null;
    message(inside.length ? "Просвет и вложенные контуры удалятся при сохранении." : "Просвет удалится при сохранении.");
    draw();
  };
  $("snapEdit").onclick = () => {
    if (!edit || drag || edit.contour.stroke_width) return;
    const neighbors = neighboringContours(edit.index);
    let candidate = snapContour(edit.contour, neighbors, 3 * displayUnit());
    if (JSON.stringify(candidate.points) === JSON.stringify(edit.contour.points)) {
      message("Нет соседних границ достаточно близко."); return;
    }
    try {
      if (validContour(candidate, size) && firstConflict(candidate, neighbors) !== -1) {
        const parts = geometry.subtractOccupied(candidate, neighbors);
        candidate = parts.length === 1 ? parts[0] : null;
      }
    } catch (_) { candidate = null; }
    if (!candidate || !canSaveContour(candidate, active(), edit.index, edit.removed)) {
      message("Подгонка изменила бы форму или создала пересечение. Контур сохранён как был.", true);
      return;
    }
    rememberEdit();
    edit.contour = candidate;
    edit.vertex = null;
    message("Контур подогнан к соседним границам.");
    draw();
  };
  $("simplifyEdit").onclick = () => {
    if (!edit || drag) return;
    const item = edit.contour;
    const candidate = simplifyEditedContour(item, size, neighboringContours(edit.index));
    if (candidate === item) {
      message("Дополнительные вершины нужны, чтобы сохранить границу.");
      return;
    }
    rememberEdit();
    edit.contour = candidate;
    edit.vertex = null;
    message("Вершин было " + vertexCount(item) + ", осталось " + vertexCount(candidate) + ".");
    draw();
  };
  canvas.onkeydown = event => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (edit) saveEdit();
      else if (suggestion) $("acceptSuggestion").click();
      else if (drawing.length && !fillTool() && !contourTool()) closePolygon();
    }
    if (event.key === "Delete" && event.shiftKey && edit) {
      event.preventDefault();
      if (!event.repeat) removeVertex();
    }
    if (event.key === "Backspace") { event.preventDefault(); $("undoPoint").click(); }
  };
  document.addEventListener("keydown", event => {
    if (deleteConfirm.open) return;
    if (event.key === "Delete" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !event.repeat && canDeleteContours && imageLoaded && !original && mode !== "delete" &&
        !marking && !pendingReviewText && !movingReviewText && !copyingHole && selected >= 0 &&
        !event.target.isContentEditable && !event.target.closest?.("input, textarea, select, dialog, [role=menu]")) {
      event.preventDefault();
      removeContour(selected);
      return;
    }
    if (event.key === "Escape" && mode === "delete" && deletionSelection.size) {
      event.preventDefault();
      deletionSelection.clear();
      highlightList();
      draw();
      return;
    }
    if ((event.code === "Space" || event.key === " ") && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !event.target.isContentEditable && !event.target.closest?.("input, textarea, select")) {
      event.preventDefault();
      if (!event.repeat) $("showOriginal").click();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ["KeyZ", "KeyY"].includes(event.code)) {
      if (event.target.isContentEditable || event.target.closest?.("textarea, input[type=text]")) return;
      event.preventDefault();
      if (!event.repeat) undo(event.shiftKey || event.code === "KeyY");
      return;
    }
    if (event.key === "Escape" && pendingReviewText) {
      pendingReviewText = "";
      draw();
      return;
    }
    if (event.key === "Escape" && (suggestion || edit || drag || drawing.length || marking || movingReviewText || pendingReviewText || copyingHole || holeFor >= 0)) {
      event.preventDefault();
      cancel();
    }
  });
  $("empty").onchange = () => {
    if (!canNavigate()) { $("empty").checked = active().no_visible_fields; return; }
    changed({ ...active(), no_visible_fields: $("empty").checked });
    refreshList();
  };
  $("reviewed").onclick = () => {
    if (!imageLoaded || !canNavigate()) return;
    const entry = active();
    if (!qualifies(entry, size)) {
      message("На снимке без полей нужно покрыть не менее 90% кадра или отметить, что полей не видно.", true); return;
    }
    if (!checkScene(entry)) return;
    message("Разметка отмечена готовой.");
    const ready = { ...entry, reviewed: true };
    if (ready.model_draft) {
      delete ready.model_draft;
      ready.model_assisted = true;
    }
    save(ready); refreshList();
  };
  $("reviewNote").oninput = () => {
    const value = $("reviewNote").value;
    noteDrafts.set(activeId(), value);
    web?.setComment?.(activeId(), value);
  };
  if (web?.feedbackOnly) {
    $("reviewVerdictActions").hidden = true;
    $("feedbackEditControls").hidden = false;
    $("feedbackItems").onchange = () => {
      const [type, index] = $("feedbackItems").value.split(":");
      if (type === "text") $("reviewTextInput").value = active().review_text_notes[index].text;
      $("replaceFeedbackText").disabled = type !== "text";
    };
    $("removeFeedbackItem").onclick = () => {
      const [type, index] = $("feedbackItems").value.split(":");
      const entry = active();
      const without = items => items?.filter((_, slot) => slot !== Number(index));
      if (type === "mark") save({ ...entry, review_marks: without(entry.review_marks),
        review_mark_widths: without(entry.review_mark_widths), review_mark_kinds: without(entry.review_mark_kinds) });
      if (type === "text") save({ ...entry, review_text_notes: without(entry.review_text_notes) });
      draw();
    };
    $("replaceFeedbackText").onclick = () => {
      const [type, index] = $("feedbackItems").value.split(":");
      const text = $("reviewTextInput").value.trim();
      if (type !== "text" || !text) return;
      const entry = active();
      save({ ...entry, review_text_notes: entry.review_text_notes.map((note, slot) =>
        slot === Number(index) ? { ...note, text } : note) });
      draw();
    };
    $("clearFeedback").onclick = () => {
      marking = movingReviewText = false;
      pendingReviewText = "";
      save({ ...active(), review_marks: [], review_mark_widths: [], review_mark_kinds: [], review_text_notes: [] });
      $("reviewNote").value = "";
      $("reviewNote").oninput();
      draw();
    };
  }
  $("showReviewMarks").onchange = draw;
  function selectReviewMark(kind) {
    if (!canReview || !imageLoaded || !canNavigate()) return;
    pendingReviewText = "";
    movingReviewText = false;
    marking = marking === kind ? false : kind;
    if (marking) activateReviewTool();
    draw();
  }
  function activateReviewTool() {
    if (mode === "delete") {
      mode = "select";
      deletionSelection.clear();
      selectMultiple = false;
      highlightList();
    }
    copyingHole = false;
    $("showReviewMarks").checked = true;
    if (original) $("showOriginal").click();
    canvas.focus({ preventScroll: true });
  }
  $("markReview").onclick = () => selectReviewMark("line");
  if ($("markArrow")) $("markArrow").onclick = () => selectReviewMark("arrow");
  $("undoReviewMark").onclick = () => {
    if (!canReview || !canNavigate()) return;
    const entry = active();
    if (!entry.review_marks?.length) return;
    save({ ...entry, review_marks: entry.review_marks.slice(0, -1),
      review_mark_widths: entry.review_mark_widths?.slice(0, -1),
      review_mark_kinds: entry.review_mark_kinds?.slice(0, -1) }); draw();
  };
  if ($("placeReviewText")) {
    $("reviewMarkWidth").oninput = draw;
    $("placeReviewText").onclick = () => {
      if (!canReview || !imageLoaded || !canNavigate()) return;
      const input = $("reviewTextInput");
      pendingReviewText = input.value.trim();
      if (!pendingReviewText) { input.focus(); return; }
      marking = movingReviewText = false;
      activateReviewTool();
      draw();
    };
    $("moveReviewText").onclick = () => {
      if (!canReview || !imageLoaded || !canNavigate() || !active().review_text_notes?.length) return;
      movingReviewText = !movingReviewText;
      pendingReviewText = "";
      marking = false;
      if (movingReviewText) activateReviewTool();
      draw();
    };
    $("undoReviewText").onclick = () => {
      if (!canReview || !canNavigate()) return;
      const entry = active();
      if (!entry.review_text_notes?.length) return;
      save({ ...entry, review_text_notes: entry.review_text_notes.slice(0, -1) });
      draw();
    };
  }
  $("accept").onclick = () => review("accepted");
  $("returnReview").onclick = () => review("changes_requested");
  $("export")?.addEventListener("click", download);
  $("import")?.addEventListener("click", () => { if (canNavigate()) $("file").click(); });
  $("importModelDraft")?.addEventListener("click", () => { if (!reviewing && canNavigate()) $("modelDraftFile").click(); });
  window.annotationHasPendingWork = () => Boolean(suggestion || drawing.length || edit || drag || holeFor >= 0 ||
    localSaveFailed || (!web?.feedbackOnly && noteDrafts.size));
  window.annotationExportFinished = (saved, cancelled) => {
    message(saved ? "JSON сохранён." : cancelled ? "Сохранение отменено." : "Не удалось сохранить JSON.", !saved && !cancelled);
  };
  window.addEventListener("beforeunload", event => {
    if (window.annotationHasPendingWork()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  if (reviewing) {
    const title = readOnly ? "Просмотр разметки" : "Проверка разметки";
    document.title = "AgroVision · " + title;
    $("pageTitle").textContent = title;
    canvas.setAttribute("aria-label", "Снимок для проверки");
  }
  state = (web?.save || readOnly) ? new Map((web.annotations?.images || []).map(item => [item.id, item]))
    : restore(reviewing ? storageKey + "-qa" : storageKey);
  if (web?.save) {
    web.collect = () => {
      if (!canNavigate()) throw new Error("Сначала заверши текущий контур или нажми Esc.");
      return bundle([...state.values()], canReview);
    };
    web.setMessage = message;
  }
  training?.connect({
    read: (id = activeId()) => record(id),
    busy: () => Boolean(drawing.length || edit || drag || suggestion || holeFor >= 0 || copyingHole),
    reset: () => {
      const id = activeId();
      state.delete(id);
      history.delete(id); redoHistory.delete(id);
      persist();
      original = false;
      openImage();
    },
  });
  locateImage();
}

if (typeof document === "undefined") {
  module.exports = { MIN_SUBMIT_COVERAGE, frameSize, validPolygon, validContour, readAnnotations, simplify, simplifyContour, finishPencilStroke, mergeModelDraft,
    simplifyEditedContour, contoursInHole };
} else {
  const web = window.agroWeb;
  if (web?.catalog || typeof ANNOTATION_CATALOG !== "undefined") {
    start(web?.catalog || ANNOTATION_CATALOG, document.body.dataset.role, window.annotationTraining, web);
  }
}
