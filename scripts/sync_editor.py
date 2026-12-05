"""Refresh the browser tools from a local AgroVision checkout without importing work data."""

import argparse
import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory


def write(path, text):
    path.write_text(text, encoding='utf-8', newline='\n')


def change(text, pairs):
    for old, new in pairs:
        if text.count(old) != 1:
            raise ValueError(f'Check compatibility with the current annotation editor: {old}')
        text = text.replace(old, new)
    return text


def editor_controls(html, prefix):
    html = change(html, [
        ('</head>', f'  <link rel="stylesheet" href="{prefix}interactions.css">\n</head>'),
        ('<option value="200">200%</option></select>',
         '<option value="200">200%</option><option value="300">300%</option><option value="400">400%</option><option value="500">500%</option></select>'),
        (f'  <script src="{prefix}annotation.js"></script>',
         f'  <script src="{prefix}interactions.js"></script>\n  <script src="{prefix}annotation.js"></script>'),
    ])
    for slider, label in [('width', 'маркера'), ('pencilWidth', 'карандаша')]:
        marker = f'<input id="{slider}"'
        html = change(html, [(marker, f'<button type="button" class="width-step" data-range="{slider}" data-step="-1" aria-label="Уменьшить толщину {label}">−</button>\n        {marker}')])
        closing = f'<output id="{slider}Value"'
        html = change(html, [(closing, f'<button type="button" class="width-step" data-range="{slider}" data-step="1" aria-label="Увеличить толщину {label}">+</button>\n        {closing}')])
    return html


def sync(checkout, root):
    sys.path.insert(0, str(checkout))
    from tools.annotation.training.package_training import stage_data

    editor = checkout / 'tools/annotation'
    target = root / 'site/editor'
    target.mkdir(parents=True, exist_ok=True)
    training = root / 'site/training'
    quick = root / 'site/quick'
    quick.mkdir(exist_ok=True)
    shutil.copyfile(editor / 'geometry.js', target / 'geometry.js')
    shutil.copytree(editor / 'vendor', target / 'vendor', dirs_exist_ok=True)
    src = (editor / 'annotation.js').read_text(encoding='utf-8')
    src = change(src, [
        ('    result.set(image.id, image);', '''    if (image.review_mark_widths !== undefined && (!Array.isArray(image.review_mark_widths) ||
        image.review_mark_widths.length !== image.review_marks?.length ||
        !image.review_mark_widths.every(width => Number.isInteger(width) && width >= 1 && width <= 8))) {
      throw new Error("В JSON есть неверная толщина пометки.");
    }
    if (image.review_text_notes !== undefined && (!Array.isArray(image.review_text_notes) ||
        image.review_text_notes.length > 100 || !image.review_text_notes.every(note => note && validPoint(note.point, size) &&
          typeof note.text === "string" && note.text.trim() && note.text.length <= 80 && !/[\\r\\n]/.test(note.text)))) {
      throw new Error("В JSON есть повреждённая текстовая пометка.");
    }
    result.set(image.id, image);'''),
        ('function start(catalog, role, training = null) {', 'function start(catalog, role, training = null, web = null) {'),
        ('module.exports = { validPolygon, validContour,', 'module.exports = { frameSize, validPolygon, validContour,'),
        ('''    $("coverageValue").textContent = sceneCoverage ? formatPercent.format(sceneCoverage.percent) + "%" : "—";
    $("coverageBar").value = sceneCoverage?.percent || 0;
    $("coverageGoal").textContent = entry.model_draft ? "Черновик модели · цель 95%"
      : sceneCoverage?.percent >= 95 ? "Цель 95% достигнута" : "Цель разметки — 95%";''', '''    const percent = sceneCoverage?.percent;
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
    }'''),
        ('const reviewing = role === "review";', 'const reviewing = role === "review";\n  const readOnly = Boolean(web?.readOnly);\n  const canReview = !readOnly && (reviewing || Boolean(web?.review));'),
        ('return reviewing ? images.filter(item => state.has(item.id)) : images;',
         '''if (reviewing && !web) return images.filter(item => state.has(item.id));
    return web?.rework ? images.filter(item => !acceptedIds.has(item.id)) : images;'''),
        ('  const groups = () =>', '  const acceptedIds = new Set(web?.acceptedIds);\n  const groups = () =>'),
        ('''const mark = reviewing ? (status === "accepted" ? " ✓" : status === "changes_requested" ? " ↺" : " ○")
        : value?.reviewed ? " ✓" : "";''', '''const mark = reviewing || web?.review ? (status === "accepted" ? " ✓" : status === "changes_requested" ? " ×" : " ○")
        : value?.reviewed ? " ✓" : web?.rework ? " ×" : "";'''),
        ('    if (reviewing) {\n      const accepted', '    if (reviewing || web?.review) {\n      const accepted'),
        ('    canvas.height = Math.round(size[1] * scale);', '    canvas.height = Math.round(size[1] * scale);\n    fitMap();'),
        ('      const { target, pixels, width, height } = readImagePixels();', '''      const hole = geometry.holeAt(neighbors, point);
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
      const { target, pixels, width, height } = readImagePixels();'''),
        ('      const shapes = geometry.polygonsFromMask(selectedPixels, width, height, size);',
         '      const padded = annotationRegions.extendToBoundaries(selectedPixels, excluded, width, height);\n      const shapes = geometry.polygonsFromMask(padded, width, height, size);'),
        ('''        const simpler = simplifyContour(candidate, size, neighbors, 1.25 * Math.max(size[0] / width, size[1] / height));
        const parts = validContour(simpler, size) ? geometry.subtractOccupied(simpler, neighbors) : [];
        if (parts.length === 1 && validContour(parts[0], size) && firstConflict(parts[0], neighbors) === -1) {
          suggestion = parts[0];
        }''', '''        const smoother = simplifyContour(candidate, size, [], 1.6 * Math.max(size[0] / width, size[1] / height));
        const parts = validContour(smoother, size) ? geometry.subtractOccupied(smoother, neighbors) : [];
        suggestion = parts.find(part => geometry.contains(part, point) && validContour(part, size) &&
          firstConflict(part, neighbors) === -1) ?? null;'''),
        ('const storageKey = "agrovision-labels-" + catalog.id;',
         'const storageKey = (web?.storagePrefix || "") + "agrovision-labels-" + catalog.id;'),
        ('function persist() {\n    try {', 'function persist() {\n    if (readOnly) return;\n    if (web?.save) { web.save(bundle([...state.values()], canReview)); return; }\n    try {'),
        ('function save(entry) {\n', 'function save(entry) {\n    if (readOnly) return;\n'),
        ('$("feedback").hidden = reviewing || !(verdict || feedback);', '$("feedback").hidden = (reviewing && !readOnly) || !(verdict || feedback);'),
        ('async function importJson(input, expectingModelDraft = false) {\n',
         'async function importJson(input, expectingModelDraft = false) {\n    if (readOnly || training) return;\n'),
        ('$("reviewPanel").hidden = !reviewing || !activeId();', '$("reviewPanel").hidden = !canReview || !activeId();'),
        ('$("reviewed").hidden = reviewing;', '$("reviewed").hidden = canReview;'),
        ('$("export").textContent = reviewing ? "Сохранить проверку"', '$("export").textContent = canReview ? "Сохранить проверку"'),
        ('function review(verdict) {\n    if (!reviewing', 'function review(verdict) {\n    if (!canReview'),
        ('    if (!reviewing || !imageLoaded || !canNavigate()) return;\n    marking = !marking;',
         '    if (!canReview || !imageLoaded || !canNavigate()) return;\n    pendingReviewText = "";\n    marking = !marking;'),
        ('    if (!reviewing || !canNavigate()) return;\n    const entry = active();\n    if (!entry.review_marks',
         '    if (!canReview || !canNavigate()) return;\n    const entry = active();\n    if (!entry.review_marks'),
        ('const feedback = entry.qa_review ? entry.qa_review.note : entry.feedback_note;',
         'const feedback = entry.qa_review ? entry.qa_review.note : entry.feedback_note || web?.feedback?.get(entry.id)?.feedback_note;'),
        ('const marks = active().review_marks || [];',
         '''const priorFeedback = web?.feedback?.get(activeId());
    const marks = active().review_marks ?? priorFeedback?.review_marks ?? [];
    const markWidths = active().review_mark_widths ?? priorFeedback?.review_mark_widths;
    const textNotes = active().review_text_notes ?? priorFeedback?.review_text_notes ?? [];'''),
        ('  let noteDrafts = new Map();', '''  let noteDrafts = new Map();
  let pendingReviewText = "";
  const reviewWidth = () => Number($("reviewMarkWidth")?.value || 4);'''),
        ('''  function drawReviewMark(points) {
    if (points.length > 1) trace(points, REVIEW_COLOR, false, 4 * displayUnit());''', '''  function drawReviewText({ point: [x, y], text }) {
    const unit = displayUnit();
    context.save();
    context.font = `600 ${7 * unit}px system-ui`;
    context.textBaseline = "bottom";
    context.lineJoin = "round";
    context.lineWidth = 1.4 * unit;
    context.strokeStyle = "#152029";
    context.fillStyle = "#fff4df";
    const width = Math.min(context.measureText(text).width, size[0] - 4 * unit);
    const left = Math.max(2 * unit, Math.min(x, size[0] - width - 2 * unit));
    const bottom = Math.max(9 * unit, Math.min(y, size[1] - 2 * unit));
    context.strokeText(text, left, bottom, width);
    context.fillText(text, left, bottom, width);
    context.restore();
  }

  function drawReviewMark(points, width = 4) {
    if (points.length > 1) trace(points, REVIEW_COLOR, false, width * displayUnit());'''),
        ('context.arc(...points[0], 3.1 * displayUnit(), 0, 2 * Math.PI);',
         'context.arc(...points[0], (width / 2 + 1.1) * displayUnit(), 0, 2 * Math.PI);'),
        ('$("reviewMarksLayer").hidden = !marks.length;', '''$("reviewMarksLayer").hidden = !marks.length && !textNotes.length;
    if ($("placeReviewText")) {
      $("placeReviewText").setAttribute("aria-pressed", String(Boolean(pendingReviewText)));
      $("reviewMarkWidthValue").textContent = reviewWidth() + " пикс.";
      $("undoReviewText").disabled = !textNotes.length;
    }'''),
        ('canvas.style.cursor = original ? "default" : marking || drawingMode || copyingHole ? "crosshair" : "pointer";',
         'canvas.style.cursor = original ? "default" : marking || pendingReviewText || drawingMode || copyingHole ? "crosshair" : "pointer";'),
        ('$("drawingHint").textContent = marking ?',
         '$("drawingHint").textContent = pendingReviewText ? "Щёлкни на снимке, чтобы поставить подпись."\n      : marking ?'),
        ('''    if ($("showReviewMarks").checked) marks.forEach(drawReviewMark);
    if (marking) { drawReviewMark(drawing); return; }''', '''    if ($("showReviewMarks").checked) {
      marks.forEach((points, index) => drawReviewMark(points, markWidths?.[index]));
      textNotes.forEach(drawReviewText);
    }
    if (marking) { drawReviewMark(drawing, reviewWidth()); return; }'''),
        ('    const point = canvasPoint(event);\n    if (copyingHole) {', '''    const point = canvasPoint(event);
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
    if (copyingHole) {'''),
        ('      save({ ...entry, review_marks }); draw();', '''      const widths = entry.review_mark_widths ?? (entry.review_marks || []).map(() => 4);
      save({ ...entry, review_marks, review_mark_widths: [...widths, reviewWidth()] }); draw();'''),
        ('    save({ ...entry, review_marks: entry.review_marks.slice(0, -1) }); draw();',
         '    save({ ...entry, review_marks: entry.review_marks.slice(0, -1),\n      review_mark_widths: entry.review_mark_widths?.slice(0, -1) }); draw();'),
        ('  $("accept").onclick = () => review("accepted");', '''  if ($("placeReviewText")) {
    $("reviewMarkWidth").oninput = draw;
    $("placeReviewText").onclick = () => {
      if (!canReview || !imageLoaded || !canNavigate()) return;
      const input = $("reviewTextInput");
      pendingReviewText = input.value.trim();
      if (!pendingReviewText) { input.focus(); return; }
      marking = false;
      $("showReviewMarks").checked = true;
      if (original) $("showOriginal").click();
      canvas.focus();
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
  $("accept").onclick = () => review("accepted");'''),
        ('  $("reviewNote").oninput = () => noteDrafts.set(activeId(), $("reviewNote").value);', '''  $("reviewNote").oninput = () => {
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
        review_mark_widths: without(entry.review_mark_widths) });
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
      marking = false;
      pendingReviewText = "";
      save({ ...active(), review_marks: [], review_mark_widths: [], review_text_notes: [] });
      $("reviewNote").value = "";
      $("reviewNote").oninput();
      draw();
    };
  }'''),
        ('''  const markerTool = () => holeFor < 0 && ($("kind").value === "road" ||
    ($("kind").value === "water" && $("tool").value === "marker"));''',
         '  const markerTool = () => holeFor < 0 && isMarkerLabel($("kind").value) && $("tool").value === "marker";'),
        ('''    const road = holeFor < 0 && $("kind").value === "road";
    const markerAvailable = holeFor < 0 && (road || $("kind").value === "water");
    if (drawingMode && road) $("tool").value = "marker";''',
         '    const markerAvailable = holeFor < 0 && isMarkerLabel($("kind").value);'),
        (' || Boolean(drag) || road || drawing.length > 0;', ' || Boolean(drag) || drawing.length > 0;'),
        ('''    if (edit && edit.contour.label !== $("kind").value) {
      remember(edit.history, structuredClone(edit.contour));
      edit.contour.label = $("kind").value;
    }
    draw();''', '''    if (edit && edit.contour.label !== $("kind").value) {
      remember(edit.history, structuredClone(edit.contour));
      edit.contour.label = $("kind").value;
    } else if (!edit && mode === "draw" && !copyingHole && $("kind").value === "road") {
      $("tool").value = "marker";
    }
    draw();'''),
        ('''        remove.onclick = () => {
          if (!canNavigate() || !confirm("Удалить контур " + (at + 1) + "?")) return;
          const entry = active();
          const updated = { ...entry, polygons: entry.polygons.filter((_, index) => index !== at) };
          if (selected === at) selected = -1;
          else if (selected > at) selected--;
          message("Контур удалён.");
          changed(updated);
          refreshList(); draw();
        };''', '        remove.onclick = () => removeContour(at);'),
        ('  function refreshList() {', '''  function removeContour(at) {
    if (!canNavigate() || !confirm("Удалить контур " + (at + 1) + "?")) return;
    const entry = active();
    const updated = { ...entry, polygons: entry.polygons.filter((_, index) => index !== at) };
    if (selected === at) selected = -1;
    else if (selected > at) selected--;
    message("Контур удалён.");
    changed(updated);
    refreshList(); draw();
  }

  function refreshList() {'''),
        ('  function openImage() {', '''  function openImage() {
    web?.trackScene?.();
    pendingReviewText = "";
    if ($("reviewTextInput")) $("reviewTextInput").value = "";
    interactions?.reset();'''),
        ('    $("reviewNote").value = noteDrafts.get(item?.id) ?? active().qa_review?.note ?? "";',
         '    $("reviewNote").value = noteDrafts.get(item?.id) ?? active().qa_review?.note ?? active().feedback_note ?? "";'),
        ('  function draw() {', '''  let lastFeedback;
  function refreshFeedbackPicker() {
    const { id, review_marks: marks, review_text_notes: notes } = active();
    if (lastFeedback && lastFeedback.id === id && lastFeedback.marks === marks && lastFeedback.notes === notes) return;
    lastFeedback = { id, marks, notes };
    const picker = $("feedbackItems");
    picker.replaceChildren();
    (marks ?? []).forEach((_, index) => option(picker, "mark:" + index, "Красная пометка " + (index + 1)));
    (notes ?? []).forEach((note, index) => option(picker, "text:" + index, note.text));
    picker.disabled = $("removeFeedbackItem").disabled = !picker.options.length;
    $("replaceFeedbackText").disabled = !picker.value.startsWith("text:");
  }

  function draw() {
    if (web?.feedbackOnly) refreshFeedbackPicker();
    $("kind").style.color = LABELS[$("kind").value][1];'''),
        ('      imageLoaded = true;\n      draw();', '      imageLoaded = true;\n      web?.trackScene?.(item.id);\n      draw();'),
        ('    $("imageDetails").textContent = item?.series', '''    if ($("reviewDuration") && web?.review) {
      const ms = web.sceneTime?.[item?.id];
      const seconds = ms ? Math.max(1, Math.round(ms / 1000)) : 0;
      const time = seconds < 60 ? `${seconds} с` : `${Math.floor(seconds / 60)} мин ${seconds % 60} с`;
      $("reviewDuration").textContent = seconds ? "Активная разметка · " + time : "Время разметки не записано";
      $("reviewDuration").hidden = false;
    }
    $("imageDetails").textContent = item?.series'''),
        ('    if (event.key === "Escape" && (suggestion', '''    if (event.key === "Escape" && pendingReviewText) {
      pendingReviewText = "";
      draw();
      return;
    }
    if (event.key === "Escape" && (suggestion'''),
        ('localSaveFailed || noteDrafts.size);', 'localSaveFailed || (!web?.feedbackOnly && noteDrafts.size));'),
        ('  function selectVertex(point, insert,', '''  function contourMenu(event) {
    if (!imageLoaded || original || reviewing || drag || marking || suggestion || drawing.length || holeFor >= 0 || copyingHole) return null;
    const at = event ? hitContour(canvasPoint(event)) : selected;
    const entry = active();
    const contour = entry.polygons[at];
    if (!contour) return null;
    const action = run => () => {
      if (activeId() === entry.id && active().polygons[at] === contour) run();
    };
    const select = next => {
      setMode(next);
      return mode === next && pick(at, next === "edit");
    };
    const actions = [
      { label: "Выбрать контур", run: action(() => select("select")) },
      { label: "Править контур", run: action(() => select("edit")) },
    ];
    if (!contour.stroke_width) actions.push({ label: "Вырезать просвет", run: action(() => {
      if (select("select")) $("addHole").click();
    }) });
    actions.push({ label: "Удалить контур", danger: true, run: action(() => {
      if (!edit || saveEdit()) removeContour(at);
    }) });
    return { title: LABELS[contour.label][0] + " · № " + (at + 1), actions };
  }

  function selectVertex(point, insert,'''),
        ('''  zoom.onchange = () => {
    canvas.style.width = training ? `calc(var(--training-map-size) * ${Number(zoom.value) / 100})` : zoom.value + "%";
  };''', '''  function fitMap() {
    if (training) return;
    const bounds = viewport.getBoundingClientRect();
    const height = Math.max(180, Math.min(0.72 * window.innerHeight, window.innerHeight - bounds.top - window.scrollY - 16));
    const width = Math.min(bounds.width - 2, (height - 2) * canvas.width / canvas.height);
    if (width <= 0) return;
    viewport.style.maxHeight = Math.floor(height) + "px";
    canvas.style.width = Math.floor(width * Number(zoom.value) / 100) + "px";
    canvas.style.marginInline = "auto";
  }
  zoom.onchange = () => {
    interactions?.reset();
    if (training) canvas.style.width = `calc(var(--training-map-size) * ${Number(zoom.value) / 100})`;
    else fitMap();
  };
  window.addEventListener("resize", fitMap);
  for (const choice of $("kind").options) {
    choice.textContent = "■ " + choice.textContent;
    choice.style.color = LABELS[choice.value][1];
  }
  for (const button of document.querySelectorAll(".width-step")) button.onclick = () => {
    const range = $(button.dataset.range);
    if (Number(button.dataset.step) > 0) range.stepUp();
    else range.stepDown();
    range.dispatchEvent(new Event("input", { bubbles: true }));
  };'''),
        ('''  viewport.addEventListener("wheel", event => {
    if (event.ctrlKey) {
      event.preventDefault();
      if (drag || !event.deltaY) return;
      const index = Math.max(0, Math.min(zoom.options.length - 1,
        zoom.selectedIndex - Math.sign(event.deltaY)));
      if (zoom.selectedIndex === index) return;
      const before = canvas.getBoundingClientRect();
      const x = (event.clientX - before.left) / before.width;
      const y = (event.clientY - before.top) / before.height;
      zoom.selectedIndex = index;
      zoom.onchange();
      const after = canvas.getBoundingClientRect();
      viewport.scrollLeft += after.left + x * after.width - event.clientX;
      viewport.scrollTop += after.top + y * after.height - event.clientY;
    } else if (event.shiftKey) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1;
      viewport.scrollLeft += (event.deltaX || event.deltaY) * unit;
    }
  }, { passive: false });''', '''  const interactions = window.annotationEditorInteractions?.({
    canvas, viewport, zoom, isDragging: () => Boolean(drag), menuFor: contourMenu,
  });'''),
        ('picture.src = item.image || "images/" + item.id + ".png";', '''if (web?.image) {
      const release = handler => event => { URL.revokeObjectURL(picture.src); handler(event); };
      picture.onload = release(picture.onload);
      picture.onerror = release(picture.onerror);
      web.image(item.image).then(url => {
        if (currentImage === picture) picture.src = url;
        else URL.revokeObjectURL(url);
      }).catch(() => { if (currentImage === picture) message("Снимок недоступен. Обнови группу.", true); });
    } else picture.src = item.image || "images/" + item.id + ".png";'''),
        ('const entries = reviewing ? [...state.values()] : groupImages()', 'const entries = canReview ? [...state.values()] : groupImages()'),
        ('JSON.stringify(bundle(entries, reviewing), null, 2)', 'JSON.stringify(bundle(entries, canReview), null, 2)'),
        (' : reviewing ? "agrovision_review"', ' : canReview ? "agrovision_review"'),
        ('    if (training && !training.exportStarted(entries)) return;', '    if (training) return;'),
        ('      training?.imported(imported);\n', ''),
        ('    training?.exportFinished(saved);\n', ''),
        ('if (data.workflow !== "independent_review") delete entry.qa_review;',
         'if (web?.save || data.workflow !== "independent_review") delete entry.qa_review;'),
        ('    document.title = "AgroVision · Проверка разметки";\n    $("pageTitle").textContent = "Проверка разметки";',
         '    const title = readOnly ? "Просмотр разметки" : "Проверка разметки";\n    document.title = "AgroVision · " + title;\n    $("pageTitle").textContent = title;'),
        ('state = restore(reviewing ? storageKey + "-qa" : storageKey);', '''state = (web?.save || readOnly) ? new Map((web.annotations?.images || []).map(item => [item.id, item]))
    : restore(reviewing ? storageKey + "-qa" : storageKey);
  if (web?.save) {
    web.collect = () => {
      if (!canNavigate()) throw new Error("Сначала заверши текущий контур или нажми Esc.");
      return bundle([...state.values()], canReview);
    };
    web.setMessage = message;
  }'''),
        ('  start(ANNOTATION_CATALOG, document.body.dataset.role, window.annotationTraining);',
         '  const web = window.agroWeb;\n  if (web?.catalog || typeof ANNOTATION_CATALOG !== "undefined") {\n    start(web?.catalog || ANNOTATION_CATALOG, document.body.dataset.role, window.annotationTraining, web);\n  }'),
    ])
    write(target / 'annotation.js', src)
    outer = (editor / 'Разметка.html').read_text(encoding='utf-8')
    outer = change(outer, [
        ('<script src="catalog.js"></script>', '<script src="../load-editor.js"></script>'),
        ('body[data-role="annotation"] .review-only', 'body[data-role="annotation"]:not(.online-review) .review-only'),
        ('<div id="coverageGoal"></div>', '<div id="coverageGoal" hidden></div>'),
        ('          <p class="hint" id="reviewState"></p>', '''          <p class="hint" id="reviewState"></p>
          <p class="hint" id="reviewDuration" hidden></p>
          <label for="reviewMarkWidth">Толщина пометки</label>
          <div class="row"><input id="reviewMarkWidth" type="range" min="1" max="8" value="2">
            <output id="reviewMarkWidthValue" for="reviewMarkWidth">2 пикс.</output></div>'''),
        ('          <label for="reviewNote">Замечание по снимку</label>', '''          <label for="reviewTextInput">Короткая подпись на снимке</label>
          <input id="reviewTextInput" type="text" maxlength="80" autocomplete="off">
          <div class="row"><button id="placeReviewText" aria-pressed="false">Поставить текст</button>
            <button id="undoReviewText">Убрать последний текст</button></div>
          <div class="stack" id="feedbackEditControls" hidden>
            <label for="feedbackItems">Пометки на снимке</label><select id="feedbackItems"></select>
            <div class="row"><button id="removeFeedbackItem">Удалить выбранную</button>
              <button id="replaceFeedbackText">Заменить текст выбранной</button></div>
            <button id="clearFeedback">Очистить пометки и замечание снимка</button>
          </div>
          <label for="reviewNote">Замечание по снимку</label>'''),
        ('          <div class="row"><button id="accept"', '          <div class="row" id="reviewVerdictActions"><button id="accept"'),
    ])
    write(target / 'index.html', editor_controls(outer, ''))

    with TemporaryDirectory() as directory:
        stage_data(Path(directory))
        shutil.copytree(Path(directory) / 'data', training, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('manifest.json', 'annotation.js', 'vendor', 'geometry.js', 'regions.js', 'Разметка.html', 'training.js'))
        html = (Path(directory) / 'data/Разметка.html').read_text(encoding='utf-8')
        html = change(html, [(f'src="{name}"', f'src="../editor/{name}"') for name in
                             ('vendor/polygon-clipping.umd.min.js', 'geometry.js', 'regions.js', 'annotation.js')]
                      + [('<script src="catalog.js"></script>', '<script src="../load-training.js"></script>\n  <script src="catalog.js"></script>')])
        html = change(html, [('Выбери 100%, 150% или 200%.', 'Выбери масштаб от 100% до 500%.'),
                             ('Нажатие на строку подсвечивает объект на снимке.', 'Нажатие на строку подсвечивает объект на снимке. Правый клик по контуру открывает меню выбора, правки, просвета и удаления.'),
                             ('Для дороги маркер включается автоматически, для воды его можно выбрать.', 'Для дороги маркер включается автоматически, для воды его можно выбрать. Если удобнее обвести дорогу или реку по границе, переключись на «Точки» и замкни контур.')])
        html = change(html, [
            ('<summary>Завершение, файлы и проверка</summary>', '<summary>Завершение и проверка</summary>'),
            ('<div class="row"><button id="import">Открыть JSON</button><button id="export">Скачать JSON</button></div>',
             '<div hidden><button id="import"></button><button id="export"></button></div>'),
            ('<dt>Пометки проверяющего</dt><dd>В рабочем наборе красные отметки появляются после открытия JSON с проверкой. Галочка показывает или скрывает их. В «Проверка.exe» проверяющий может поставить или убрать пометку, принять снимок или вернуть его с замечанием, затем сохранить проверку.</dd>',
             '<dt>Пометки проверяющего</dt><dd>После возврата группы на доработку замечания видны на странице снимка. Галочка показывает или скрывает пометки на карте.</dd>'),
        ])
        removed = ('id="courseReport"', '<dt>Сохранить JSON</dt>', '<dt>Открыть JSON</dt>',
                   '<dt>Загрузить черновик модели</dt>', '<dt>Сохранить итог</dt>')
        html = ''.join(line for line in html.splitlines(keepends=True) if not any(item in line for item in removed))
        write(training / 'index.html', editor_controls(html, '../editor/'))
    guard = training / 'grade.js'
    checker = guard.read_text(encoding='utf-8').replace('require("../', 'require("../site/editor/')
    checker = change(checker, [
        ('function check(lesson, entry, roundTrip = {})', 'function check(lesson, entry)'),
        ('''    if (lesson.saveRoundTrip) {
      if (!entry.no_visible_fields) feedback.push("Отметь, что на снимке нет видимых полей.");
      if (roundTrip.saved !== fingerprint(entry)) feedback.push("Сохрани готовую разметку через «Сохранить JSON».");
      else if (roundTrip.opened !== roundTrip.saved) feedback.push("Открой только что сохранённый JSON и подтверди замену.");
    }''', '''    if ((lesson.noVisibleFields || lesson.saveRoundTrip) && !entry.no_visible_fields) {
      feedback.push("Отметь, что на снимке нет видимых полей.");
    }'''),
    ])
    write(root / 'server/grade.cjs', checker)
    fingerprint = checker.split('  function fingerprint(entry) {', 1)[1].split('\n  }', 1)[0]
    write(guard, 'const trainingGrade = { fingerprint(entry) {' + fingerprint + '\n} };\n')
    course_source = editor / 'training/course.json'
    private_runtime = root / 'runtime'
    private_runtime.mkdir(exist_ok=True)
    course = json.loads(course_source.read_text(encoding='utf-8'))
    scene_without_fields = next(lesson for lesson in course['lessons'] if lesson['id'] == 'T06')
    scene_without_fields.pop('saveRoundTrip', None)
    scene_without_fields.update(title='Снимок без видимых полей',
                                task='Проверь весь снимок и отметь, что на нём нет видимых полей.',
                                steps=scene_without_fields['steps'][:2], ready=True, referenceSeed=True, noVisibleFields=True)
    write(private_runtime / 'course.json', json.dumps(course, ensure_ascii=False, indent=2) + '\n')
    for lesson in course['lessons']:
        lesson.pop('expected')
    write(training / 'course.js', 'const ANNOTATION_COURSE = ' + json.dumps(course, ensure_ascii=False) + ';\n')

    source = (editor / 'quick/questions.js').read_text(encoding='utf-8')
    source = change(source, [
        ('function start(catalog) {', 'function start(catalog, web) {'),
        ('let data = JSON.parse(localStorage.getItem(key));',
         'let data = web ? {schema: SCHEMA, package_id: catalog.id, pack: 5, answers: web.answers} : JSON.parse(localStorage.getItem(key));'),
        ('function save() {\n    try',
         'function save(only = null) {\n    if (web) {\n      const payload = bundle();\n      if (only) payload.answers = payload.answers.filter(row => row.id === only);\n      web.save(payload, status);\n      return;\n    }\n    try'),
        ('    save();\n    status(unsaved ?', '    save(tasks[index].id);\n    if (!web) status(unsaved ?'),
        ('      scene.src = frame.image;', '''      if (web) {
        web.image(frame.image).then(url => {
          if (loadedPath !== frame.image) { URL.revokeObjectURL(url); return; }
          const previousLoad = scene.onload;
          scene.onload = event => { URL.revokeObjectURL(url); previousLoad(event); };
          scene.src = url;
        }).catch(() => status("Снимок недоступен."));
      } else scene.src = frame.image;'''),
        ('else start(QUICK_CATALOG);', 'else { const web = window.parent.agroQuick; if (web) start(web.catalog, web); }'),
    ])
    write(quick / 'questions.js', source)
    html = (editor / 'quick/Вопросы.html').read_text(encoding='utf-8')
    html = change(html, [('  <script src="catalog.js"></script>\n', ''),
                         ('    .credit {', '    .quick-label { display: inline-block; margin-bottom: 2px; padding: 2px 5px; border-radius: 4px; background: #804315; color: #fff0dc; font-size: 12px; font-weight: 750; line-height: 1.15; }\n    .credit {'),
                         ('<header><h1>Быстрые вопросы</h1>', '<header><div><span class="quick-label">БЕТА · НЕ ОПЛАЧИВАЕТСЯ</span><h1>Быстрые вопросы</h1></div>')])
    write(quick / 'index.html', html)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('agrovision_checkout', type=Path)
    sync(cli.parse_args().agrovision_checkout.resolve(), Path(__file__).resolve().parents[1])
