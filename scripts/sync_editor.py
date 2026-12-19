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
        ('<option value="trees">Лес или лесополоса</option>',
         '<option value="trees">Лес или лесополоса</option><option value="meadow">Луг / поляна</option>'
         '<option value="mountain" hidden disabled>Гора / возвышенность (архив)</option>'),
        ('<option value="road">Дорога</option>', '<option value="road">Дорога / железная дорога</option>'),
        ('</head>', f'  <link rel="stylesheet" href="{prefix}interactions.css">\n</head>'),
        ('<option value="200">200%</option></select>',
         '<option value="200">200%</option><option value="300">300%</option><option value="400">400%</option><option value="500">500%</option></select>'),
        (f'  <script src="{prefix}annotation.js"></script>',
         f'  <script src="{prefix}interactions.js"></script>\n  <script src="{prefix}snap-contour.js"></script>\n  <script src="{prefix}annotation.js"></script>'),
        ('        <button id="showOriginal"', '''        <div class="row history-actions" aria-label="История правок">
          <button type="button" id="undoAction" aria-label="Отменить последнее действие" title="Отменить последнее действие (Ctrl+Z)">↶</button>
          <button type="button" id="redoAction" aria-label="Повторить отменённое действие" title="Повторить отменённое действие (Ctrl+Shift+Z)">↷</button>
        </div>
        <button id="showOriginal"'''),
        ('<button id="simplifyEdit" hidden>Упростить вершины</button>',
         '<button id="simplifyEdit" hidden>Упростить вершины</button>\n        <button id="snapEdit">Прильнуть к границам</button>'),
        ('        <button id="addHole"', '''        <button type="button" id="modeDelete" aria-pressed="false" aria-controls="deleteTools">Удаление</button>
        <button id="addHole"'''),
        ('      <div class="viewport"><canvas', '''      <div class="row delete-tools annotation-only" id="deleteTools" hidden>
        <button type="button" id="selectMultiple" aria-pressed="false">Выделить несколько</button>
        <span class="hint"><kbd>Shift</kbd> + клик левой кнопкой меняет выбор контура.</span>
        <button type="button" id="deleteSelected" disabled>Удалить (0)</button>
      </div>
      <div class="viewport"><canvas'''),
        (f'  <script src="{prefix}annotation.js"></script>', '''  <dialog id="deleteConfirm" class="delete-confirm" aria-labelledby="deleteTitle">
    <form method="dialog">
      <h2 id="deleteTitle">Удалить выбранные контуры?</h2>
      <p>Удаление можно отменить через историю правок.</p>
      <div class="row">
        <button value="cancel" autofocus>Отмена</button>
        <button value="delete" class="danger">Подтвердить удаление</button>
      </div>
    </form>
  </dialog>
''' + f'  <script src="{prefix}annotation.js"></script>'),
        ('      <ul id="objects"', '''      <div id="holeFillControls" class="stack separator" hidden>
        <label class="check"><input id="fillHoleNow" type="checkbox"> Сразу разметить просвет</label>
        <label for="holeFillKind" id="holeFillLabel" hidden>Что внутри</label>
        <select id="holeFillKind" hidden></select>
      </div>
      <ul id="objects"'''),
    ])
    for slider, label in [('width', 'маркера'), ('pencilWidth', 'карандаша'), ('reviewMarkWidth', 'пометки')]:
        marker = f'<input id="{slider}"'
        if marker not in html:
            continue
        html = change(html, [(marker, f'<button type="button" class="width-step" data-range="{slider}" data-step="-1" aria-label="Уменьшить толщину {label}">−</button>\n        {marker}')])
        closing = f'<output id="{slider}Value"'
        html = change(html, [(closing, f'<button type="button" class="width-step" data-range="{slider}" data-step="1" aria-label="Увеличить толщину {label}">+</button>\n        {closing}')])
    return html


def deletion_tools(src):
    return change(src, [
        ('  let marking = false, mode = "select", selected = -1, holeFor = -1;', '''  let marking = false, mode = "select", selected = -1, holeFor = -1;
  const canDeleteContours = !reviewing && !readOnly && !web?.feedbackOnly;
  const deletionSelection = new Set();
  let selectMultiple = false;
  const deleteConfirm = $("deleteConfirm");'''),
        ('''  function removeContour(at) {
    if (!canNavigate() || !confirm("Удалить контур " + (at + 1) + "?")) return;
    const entry = active();
    const updated = { ...entry, polygons: entry.polygons.filter((_, index) => index !== at) };
    if (selected === at) selected = -1;
    else if (selected > at) selected--;
    message("Контур удалён.");
    changed(updated);
    refreshList(); draw();
  }''', '''  function removeContours(indices) {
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
  }'''),
        ('      name.onclick = () => pick(at, mode === "edit" && !reviewing);', '''      name.onclick = event => {
        if (mode === "delete") toggleDeletion(at, event.shiftKey);
        else pick(at, mode === "edit" && !reviewing);
      };'''),
        ('''  function highlightList(scroll = false) {
    const list = $("objects");
    [...list.children].forEach((row, at) => {
      row.classList.toggle("selected", at === selected);
      row.firstElementChild.setAttribute("aria-pressed", String(at === selected));
    });
    if (!scroll || selected < 0 || !list.children[selected]) return;
    const item = list.children[selected];''', '''  function highlightList(scroll = false, focus = selected) {
    const list = $("objects"), deleting = mode === "delete";
    list.classList.toggle("deleting", deleting);
    [...list.children].forEach((row, at) => {
      const pressed = deleting ? deletionSelection.has(at) : at === selected;
      row.classList.toggle("selected", pressed);
      row.firstElementChild.setAttribute("aria-pressed", String(pressed));
    });
    if (!scroll || focus < 0 || !list.children[focus]) return;
    const item = list.children[focus];'''),
        ('    $("modeEdit").setAttribute("aria-pressed", String(mode === "edit"));', '''    $("modeEdit").setAttribute("aria-pressed", String(mode === "edit"));
    const deleting = mode === "delete", count = deletionSelection.size;
    $("modeDelete").setAttribute("aria-pressed", String(deleting));
    $("deleteTools").hidden = !deleting;
    $("selectMultiple").setAttribute("aria-pressed", String(selectMultiple));
    $("deleteSelected").textContent = "Удалить (" + count + ")";
    $("deleteSelected").disabled = !count || original || !imageLoaded;'''),
        ('$("addHole").disabled = Boolean(drag)', '$("addHole").disabled = deleting || Boolean(drag)'),
        ('$("copyHole").disabled = Boolean(drag)', '$("copyHole").disabled = deleting || Boolean(drag)'),
        ('      : reviewing ? "Нажми на контур, чтобы найти его в списке."', '''      : deleting ? "Щёлкни по контуру на снимке или в списке. Повторный клик снимает выделение."
      : reviewing ? "Нажми на контур, чтобы найти его в списке."'''),
        ('''      const highlighted = activeCategory === item.label;
      trace(item.points, highlighted ? "#ffdb70" : LABELS[item.label][1], !item.stroke_width,
        item.stroke_width, false, item.holes, highlighted);''', '''      const queued = deletionSelection.has(at);
      const highlighted = activeCategory === item.label;
      const color = queued ? "#ff8277" : highlighted ? "#ffdb70" : LABELS[item.label][1];
      trace(item.points, color, !item.stroke_width, item.stroke_width, false, item.holes, queued || highlighted);'''),
        ('    web?.trackScene?.();\n    pendingReviewText = "";', '''    web?.trackScene?.();
    deletionSelection.clear();
    selectMultiple = false;
    pendingReviewText = "";'''),
        ('    edit = null;\n    selected = holeFor = -1;', '''    edit = null;
    deletionSelection.clear();
    selected = holeFor = -1;'''),
        ('    if (!imageLoaded || original || reviewing || drag || marking || suggestion', '    if (!imageLoaded || original || reviewing || mode === "delete" || drag || marking || suggestion'),
        ('    const point = canvasPoint(event);\n    if (movingReviewText) {', '''    const point = canvasPoint(event);
    if (mode === "delete") {
      toggleDeletion(hitContour(point), event.shiftKey);
      return;
    }
    if (movingReviewText) {'''),
        ('    controls.observe($("mapActions"));', '    controls.observe($("mapActions"));\n    controls.observe($("deleteTools"));'),
        ('    mode = next;\n    marking = movingReviewText = false;', '''    if (mode === "delete" || next === "delete") {
      deletionSelection.clear();
      selectMultiple = false;
      selected = -1;
      if (next === "delete") original = false;
    }
    mode = next;
    highlightList();
    marking = movingReviewText = false;'''),
        ('  $("modeEdit").onclick = () => setMode("edit");', '''  $("modeEdit").onclick = () => setMode("edit");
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
  });'''),
        ('    if (event.key === "Delete" && edit) { event.preventDefault(); removeVertex(); }', '''    if (event.key === "Delete" && event.shiftKey && edit) {
      event.preventDefault();
      if (!event.repeat) removeVertex();
    }'''),
        ('''  document.addEventListener("keydown", event => {
    if ((event.code === "Space"''', '''  document.addEventListener("keydown", event => {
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
    if ((event.code === "Space"'''),
        ('  function activateReviewTool() {\n    copyingHole = false;', '''  function activateReviewTool() {
    if (mode === "delete") {
      mode = "select";
      deletionSelection.clear();
      selectMultiple = false;
      highlightList();
    }
    copyingHole = false;'''),
    ])


def review_tools(src):
    return change(src, [
        ('  let pendingReviewText = "";', '  let pendingReviewText = "";\n  let movingReviewText = false;'),
        ('  function drawReviewText({ point: [x, y], text }) {', '''  function reviewTextLayout({ point: [x, y], text }) {'''),
        ('''    context.font = `600 ${7 * unit}px system-ui`;
    context.textBaseline = "bottom";
    context.lineJoin = "round";
    context.lineWidth = 0.85 * unit;
    context.strokeStyle = "#080808";
    context.fillStyle = "#ff493d";''', '''    const height = 5.4 * unit;
    const font = `600 ${height}px system-ui`;
    context.font = font;'''),
        ('''    const bottom = Math.max(9 * unit, Math.min(y, size[1] - 2 * unit));
    context.strokeText''', '''    const bottom = Math.max(height + 2 * unit, Math.min(y, size[1] - 2 * unit));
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
    context.strokeText'''),
        ('''  function drawReviewMark(points, width = 4) {
    if (points.length > 1)''', '''  function drawReviewArrow([start, end], width) {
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
    if (points.length > 1)'''),
        ('    const textNotes = active().review_text_notes', '''    const markKinds = active().review_mark_kinds ?? priorFeedback?.review_mark_kinds;
    const textNotes = active().review_text_notes'''),
        ('      $("undoReviewText").disabled = !textNotes.length;', '''      $("undoReviewText").disabled = !textNotes.length || Boolean(drag);
      if (!active().review_text_notes?.length) movingReviewText = false;
      $("moveReviewText").disabled = !active().review_text_notes?.length || Boolean(drag);
      $("moveReviewText").setAttribute("aria-pressed", String(movingReviewText));
      $("markArrow").setAttribute("aria-pressed", String(marking === "arrow"));'''),
        ('''    $("markReview").setAttribute("aria-pressed", String(marking));
    $("markReview").textContent = marking ? "Закончить пометки" : "Пометить на снимке";''',
         '''    $("markReview").setAttribute("aria-pressed", String(marking === "line"));'''),
        ('canvas.style.cursor = original ? "default" : ', '''canvas.style.cursor = original ? "default" : movingReviewText ? (drag?.reviewText ? "grabbing" : "move") : '''),
        ('      : marking ? "Нажми или проведи красным', '''      : movingReviewText ? "Возьми подпись и перетащи её по снимку."
      : marking === "arrow" ? "Протяни от начала стрелки к её острию."
      : marking ? "Нажми или проведи красным'''),
        ('''      marks.forEach((points, index) => drawReviewMark(points, markWidths?.[index]));
      textNotes.forEach(drawReviewText);''', '''      marks.forEach((points, index) => drawReviewMark(points, markWidths?.[index], markKinds?.[index]));
      textNotes.forEach((note, index) => drawReviewText(drag?.reviewText?.index === index
        ? { ...note, point: drag.reviewText.preview } : note));'''),
        ('drawReviewMark(drawing, reviewWidth())', 'drawReviewMark(drawing, reviewWidth(), marking)'),
        ('    web?.trackScene?.();\n    pendingReviewText = "";',
         '    web?.trackScene?.();\n    pendingReviewText = "";\n    movingReviewText = false;'),
        ('    holeFor = -1;\n    marking = false;\n    $("clipped").checked', '''    holeFor = -1;
    marking = movingReviewText = false;
    pendingReviewText = "";
    $("clipped").checked'''),
        ('    if (reviewing || mode === next) return;', '    if (reviewing || (mode === next && !marking && !movingReviewText && !pendingReviewText)) return;'),
        ('    mode = next;\n    if (!hadEdit)', '    mode = next;\n    marking = movingReviewText = false;\n    pendingReviewText = "";\n    if (!hadEdit)'),
        ('    copyingHole = !copyingHole;', '    marking = movingReviewText = false;\n    pendingReviewText = "";\n    copyingHole = !copyingHole;'),
        ('    holeFor = selected;\n    $("fillHoleNow")', '    marking = movingReviewText = false;\n    pendingReviewText = "";\n    holeFor = selected;\n    $("fillHoleNow")'),
        ('|| marking || copyingHole || holeFor >= 0)) {', '|| marking || movingReviewText || pendingReviewText || copyingHole || holeFor >= 0)) {'),
        ('''    const point = canvasPoint(event);
    if (pendingReviewText) {''', '''    const point = canvasPoint(event);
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
    if (pendingReviewText) {'''),
        ('  canvas.onpointermove = event => {', '''  function movedReviewAnchor({ start, anchor, visible }, point) {
    if (distance(start, point) < displayUnit() * 0.5) return anchor;
    return visible.map((coordinate, axis) => Math.max(0,
      Math.min(size[axis], coordinate + point[axis] - start[axis])));
  }

  canvas.onpointermove = event => {'''),
        ('    else if (drag.reviewMark) addPoint(point, 0.65);', '''    else if (drag.reviewText) drag.reviewText.preview = movedReviewAnchor(drag.reviewText, point);
    else if (drag.reviewMark && marking === "arrow") drawing = [drawing[0], point];
    else if (drag.reviewMark) addPoint(point, 0.65);'''),
        ('const { reviewMark, previous, draftPrevious, resumed } = drag;', 'const { reviewText, reviewMark, previous, draftPrevious, resumed } = drag;'),
        ('''    if (reviewMark) {
      addPoint(canvasPoint(event), 0);
      const entry = active();
      const review_marks = [...(entry.review_marks || []), simplify(drawing)];
      drawing = [];
      message("Пометка сохранена.");
      const widths = entry.review_mark_widths ?? (entry.review_marks || []).map(() => 4);
      save({ ...entry, review_marks, review_mark_widths: [...widths, reviewWidth()] }); draw();''', '''    if (reviewText) {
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
      draw();'''),
        ('''  $("markReview").onclick = () => {
    if (!canReview || !imageLoaded || !canNavigate()) return;
    pendingReviewText = "";
    marking = !marking;
    if (marking) $("showReviewMarks").checked = true;
    draw();
  };''', '''  function selectReviewMark(kind) {
    if (!canReview || !imageLoaded || !canNavigate()) return;
    pendingReviewText = "";
    movingReviewText = false;
    marking = marking === kind ? false : kind;
    if (marking) activateReviewTool();
    draw();
  }
  function activateReviewTool() {
    copyingHole = false;
    $("showReviewMarks").checked = true;
    if (original) $("showOriginal").click();
    canvas.focus({ preventScroll: true });
  }
  $("markReview").onclick = () => selectReviewMark("line");
  if ($("markArrow")) $("markArrow").onclick = () => selectReviewMark("arrow");'''),
        ('      review_mark_widths: entry.review_mark_widths?.slice(0, -1) });', '''      review_mark_widths: entry.review_mark_widths?.slice(0, -1),
      review_mark_kinds: entry.review_mark_kinds?.slice(0, -1) });'''),
        ('''      marking = false;
      $("showReviewMarks").checked = true;
      if (original) $("showOriginal").click();
      canvas.focus();
      draw();
    };
    $("undoReviewText")''', '''      marking = movingReviewText = false;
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
    $("undoReviewText")'''),
        ('review_mark_widths: without(entry.review_mark_widths) });',
         'review_mark_widths: without(entry.review_mark_widths), review_mark_kinds: without(entry.review_mark_kinds) });'),
        ('      marking = false;\n      pendingReviewText = "";\n      save({ ...active(), review_marks: [], review_mark_widths: [], review_text_notes: [] });',
         '      marking = movingReviewText = false;\n      pendingReviewText = "";\n      save({ ...active(), review_marks: [], review_mark_widths: [], review_mark_kinds: [], review_text_notes: [] });'),
        ('const { id, review_marks: marks, review_text_notes: notes } = active();',
         'const { id, review_marks: marks, review_mark_kinds: kinds, review_text_notes: notes } = active();'),
        ('"Красная пометка " + (index + 1)', '(kinds?.[index] === "arrow" ? "Стрелка " : "Красная пометка ") + (index + 1)'),
    ])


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
        ('const LEGACY_SIZE = [300, 300];',
         'const LEGACY_SIZE = [300, 300];\nconst MIN_SUBMIT_COVERAGE = 90;'),
        ('''const qualifies = entry => entry.no_visible_fields ||
  entry.polygons.some(item => isField(item) || item.label === "uncertain" || masksVisibility(item.label));''',
         '''function qualifies(entry, size) {
  if (entry.no_visible_fields ||
      entry.polygons.some(item => isField(item) || item.label === "uncertain" || masksVisibility(item.label))) return true;
  return entry.polygons.length > 0 && geometry.coverage(entry.polygons, size).percent >= MIN_SUBMIT_COVERAGE;
}'''),
        ('''if (image.reviewed && !qualifies(image)) throw new Error("В готовой разметке отсутствуют поля и отметки.");''',
         '''if (image.reviewed && !qualifies(image, size)) throw new Error("На снимке без полей нужно покрыть не менее 90% кадра или отметить, что полей не видно.");'''),
        ('''    if (verdict === "accepted" && !qualifies(entry)) {
      message("Разметка пока неполная. Верни снимок разметчику с замечанием.", true); return;''',
         '''    if (verdict === "accepted" && !qualifies(entry, size)) {
      message("На снимке без полей нужно покрыть не менее 90% кадра или отметить, что полей не видно.", true); return;'''),
        ('''    if (!qualifies(entry)) {
      message("Добавь поле, спорную зону или отметь, что полей не видно.", true); return;''',
         '''    if (!qualifies(entry, size)) {
      message("На снимке без полей нужно покрыть не менее 90% кадра или отметить, что полей не видно.", true); return;'''),
        ('trees: ["Лес", "#92ceb9"],', 'trees: ["Лес", "#92ceb9"], meadow: ["Луг / поляна", "#bbdb7c"],\n'
         '  mountain: ["Гора / возвышенность (архив)", "#c7946a"],'),
        ('road: ["Дорога", "#c9b7ed"],', 'road: ["Дорога / железная дорога", "#c9b7ed"], railway: ["Дорога / железная дорога", "#c9b7ed"],'),
        ('const isMarkerLabel = label => label === "road" || label === "water";',
         'const usesDefaultMarker = label => label === "road" || label === "railway";\n'
         'const isMarkerLabel = label => usesDefaultMarker(label) || label === "water";'),
        ('Зажми и проведи по центру дороги или русла. Толщину можно изменить.',
         'Зажми и проведи по центру дороги, железнодорожного пути или русла. Толщину можно изменить.'),
        ('    result.set(image.id, image);', '''    if (image.review_mark_widths !== undefined && (!Array.isArray(image.review_mark_widths) ||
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
          typeof note.text === "string" && note.text.trim() && note.text.length <= 80 && !/[\\r\\n]/.test(note.text)))) {
      throw new Error("В JSON есть повреждённая текстовая пометка.");
    }
    result.set(image.id, image);'''),
        ('function start(catalog, role, training = null) {', 'function start(catalog, role, training = null, web = null) {'),
        ('module.exports = { validPolygon, validContour,', 'module.exports = { MIN_SUBMIT_COVERAGE, frameSize, validPolygon, validContour,'),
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
        ('    polygons[holeFor] = updated;\n    holeFor = -1;', '''    polygons[holeFor] = updated;
    const fill = $("fillHoleNow").checked;
    if (fill) {
      const label = $("holeFillKind").value;
      if (!label) { message("Выбери, что находится внутри просвета.", true); $("holeFillKind").focus(); return; }
      if (polygons.length >= 1500) { message("Слишком много контуров на одном снимке.", true); return; }
      const interior = { label, clipped: false, points: structuredClone(drawing) };
      if (!canSaveContour(interior, { ...entry, polygons })) { draw(); return; }
      polygons.push(interior);
    }
    holeFor = -1;'''),
        ('    message("Просвет сохранён. Участок внутри можно разметить отдельно.");',
         '    message(fill ? "Просвет вырезан и размечен выбранным классом." : "Просвет сохранён. Участок внутри можно разметить отдельно.");'),
        ('    holeFor = selected;', '''    holeFor = selected;
    $("fillHoleNow").checked = false;
    $("holeFillKind").value = "";'''),
        ('  $("simplifyEdit").onclick = () => {', '''  $("snapEdit").onclick = () => {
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
  $("simplifyEdit").onclick = () => {'''),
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
        ('    const previous = history.get(entry.id) || [];',
         '    redoHistory.delete(entry.id);\n    const previous = history.get(entry.id) || [];'),
        ('  const history = new Map();', '  const history = new Map(), redoHistory = new Map();'),
        ('  const draftHistory = [];', '  const draftHistory = [], draftRedo = [];'),
        ('edit = { index: at, contour, vertex: null, history: [], removed: new Set() };',
         'edit = { index: at, contour, vertex: null, history: [], redo: [], removed: new Set() };'),
        ('  function remember(stack, previous) {\n    stack.push(previous);', '''  function remember(stack, previous, newAction = true) {
    if (newAction && stack === draftHistory) draftRedo.length = 0;
    if (newAction && stack === edit?.history) edit.redo.length = 0;
    stack.push(previous);'''),
        ('      drawing.push(point);', '      draftRedo.length = 0;\n      drawing.push(point);'),
        ('''  function undo() {
    if (drag) return;
    if (suggestion) { cancel(); return; }
    if (drawing.length) {
      if (draftHistory.length) drawing = draftHistory.pop();
      else if ($("tool").value === "pencil") drawing = [];
      else drawing.pop();
      draftVertex = null;
      if (!drawing.length) editingDraft = false;
      message("Последнее действие отменено.");
      draw();
      return;
    }
    if (edit?.history.length) {
      Object.assign(edit, edit.history.pop());
      edit.vertex = null;
      $("kind").value = edit.contour.label;
      $("clipped").checked = edit.contour.clipped;
      if (edit.contour.stroke_width) $("width").value = String(edit.contour.stroke_width);
      message("Последняя правка отменена.");
      draw();
      return;
    }
    const id = activeId(), previous = history.get(id);
    if (!previous?.length) { message("На этом снимке пока нечего отменять."); return; }
    const restored = previous.pop();
    if (restored) state.set(id, restored);
    else state.delete(id);
    edit = null;
    selected = holeFor = -1;
    $("clipped").checked = false;
    if (reviewing) $("reviewNote").value = noteDrafts.get(id) ?? restored?.qa_review?.note ?? "";
    message("Последнее действие отменено.");
    persist();
    refreshList(); draw();
  }''', '''  function canRedo() {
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
      $("kind").value = edit.contour.label;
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
    selected = holeFor = -1;
    $("clipped").checked = false;
    if (canReview) $("reviewNote").value = noteDrafts.get(id) ?? restored?.qa_review?.note ?? "";
    message(messageText);
    persist();
    refreshList(); draw();
  }'''),
        ('$("feedback").hidden = reviewing || !(verdict || feedback);', '$("feedback").hidden = (reviewing && !readOnly) || !(verdict || feedback);'),
        ('async function importJson(input, expectingModelDraft = false) {\n',
         'async function importJson(input, expectingModelDraft = false) {\n    if (web?.catalog || training) return;\n'),
        ('$("reviewPanel").hidden = !reviewing || !activeId();', '$("reviewPanel").hidden = !canReview || !activeId();'),
        ('$("reviewed").hidden = reviewing;', '$("reviewed").hidden = canReview;'),
        ('    $("export").textContent = reviewing ? "Сохранить проверку" : "Сохранить JSON";',
         '    if ($("export")) $("export").textContent = canReview ? "Сохранить проверку" : "Сохранить JSON";'),
        ('    $("export").disabled = !activeId();', '    if ($("export")) $("export").disabled = !activeId();'),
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
    context.lineWidth = 0.85 * unit;
    context.strokeStyle = "#080808";
    context.fillStyle = "#ff493d";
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
      rememberEdit();
      edit.contour.label = $("kind").value;
    }
    draw();''', '''    if (edit && edit.contour.label !== $("kind").value) {
      rememberEdit();
      edit.contour.label = $("kind").value;
    } else if (!edit && mode === "draw" && !copyingHole && usesDefaultMarker($("kind").value)) {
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
    $("kind").style.color = LABELS[$("kind").value][1];
    $("undoAction").disabled = Boolean(readOnly || drag || !(suggestion || drawing.length || edit?.history.length || history.get(activeId())?.length));
    $("redoAction").disabled = Boolean(readOnly || drag || suggestion || !canRedo());
    $("snapEdit").disabled = !edit || Boolean(drag || edit.contour.stroke_width);
    $("holeFillControls").hidden = holeFor < 0;
    $("holeFillKind").hidden = $("holeFillLabel").hidden = !$("fillHoleNow").checked;'''),
        ('      imageLoaded = true;\n      draw();', '      imageLoaded = true;\n      web?.trackScene?.(item.id);\n      draw();'),
        ('    $("imageDetails").textContent = item?.series', '''    if ($("reviewDuration") && web?.review) {
      const ms = web.sceneTime?.[item?.id];
      const seconds = ms ? Math.max(1, Math.round(ms / 1000)) : 0;
      const time = seconds < 60 ? `${seconds} с` : `${Math.floor(seconds / 60)} мин ${seconds % 60} с`;
      $("reviewDuration").textContent = seconds ? "Активная разметка · " + time : "Время разметки не записано";
      $("reviewDuration").hidden = false;
    }
    $("imageDetails").textContent = item?.series'''),
        ('''    $("imageDetails").textContent = item?.series ? size.join(" × ") + " пикс. · " + item.series : "";''',
         '''    $("imageDetails").textContent = item?.series ? size.join(" × ") + " пикс. · " + item.series : "";
    const focus = $("annotationFocus");
    if (focus) {
      focus.textContent = item?.annotationFocus || "";
      focus.hidden = !item?.annotationFocus;
    }'''),
        ('''    if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey &&
        (event.code === "KeyZ" || event.key.toLowerCase() === "z")) {
      if (event.target.isContentEditable || event.target.closest?.("textarea, input[type=text]")) return;
      event.preventDefault();
      if (!event.repeat) undo();
      return;
    }''', '''    if ((event.ctrlKey || event.metaKey) && !event.altKey && ["KeyZ", "KeyY"].includes(event.code)) {
      if (event.target.isContentEditable || event.target.closest?.("textarea, input[type=text]")) return;
      event.preventDefault();
      if (!event.repeat) undo(event.shiftKey || event.code === "KeyY");
      return;
    }'''),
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

  function selectVertex(point, insert,'''),
        ('''  zoom.onchange = () => {
    canvas.style.width = training ? `calc(var(--training-map-size) * ${Number(zoom.value) / 100})` : zoom.value + "%";
  };''', '''  function fitMap() {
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
  }
  $("holeFillKind").append(new Option("Выбери класс", ""));
  for (const choice of $("kind").options) {
    choice.textContent = "■ " + choice.textContent;
    choice.style.color = LABELS[choice.value][1];
    $("holeFillKind").append(choice.cloneNode(true));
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
        ('    if (training && !training.exportStarted(entries)) return;', '    if (web?.catalog || training) return;'),
        ('''  $("file").onchange = event => importJson(event.target);
  $("modelDraftFile").onchange = event => importJson(event.target, true);''', '''  $("file")?.addEventListener("change", event => importJson(event.target));
  $("modelDraftFile")?.addEventListener("change", event => importJson(event.target, true));'''),
        ('''  $("export").onclick = download;
  $("import").onclick = () => { if (canNavigate()) $("file").click(); };
  $("importModelDraft").onclick = () => { if (!reviewing && canNavigate()) $("modelDraftFile").click(); };''',
         '''  $("export")?.addEventListener("click", download);
  $("import")?.addEventListener("click", () => { if (canNavigate()) $("file").click(); });
  $("importModelDraft")?.addEventListener("click", () => { if (!reviewing && canNavigate()) $("modelDraftFile").click(); });'''),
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
    src = src.replace('draftHistory.length = 0;', 'draftHistory.length = draftRedo.length = 0;')
    src = src.replace('history.delete(id);', 'history.delete(id); redoHistory.delete(id);')
    src = deletion_tools(review_tools(src))
    src = change(src, [
        ('const masksVisibility = label => label === "cloud" || label === "cloud_shadow";',
         'const masksVisibility = label => label === "cloud" || label === "cloud_shadow";\n'
         'const displayLabel = label => label === "railway" ? "road" : label;'),
        ('sceneCoverage = geometry.coverage(entry.polygons, size);',
         'sceneCoverage = geometry.coverage(entry.polygons.map(item =>\n'
         '        item.label === "railway" ? { ...item, label: "road" } : item), size);'),
        ('if (web?.feedbackOnly) refreshFeedbackPicker();\n    $("kind").style.color',
         'if (web?.feedbackOnly) refreshFeedbackPicker();\n'
         '    if (!edit && $("kind").value === "mountain") $("kind").value = "field";\n    $("kind").style.color'),
        ('activeCategory === item.label', 'activeCategory === displayLabel(item.label)'),
        ('activeCategory === focus.label', 'activeCategory === displayLabel(focus.label)'),
        ('$("kind").value = contour.label;', '$("kind").value = displayLabel(contour.label);'),
        ('$("kind").value = edit.contour.label;', '$("kind").value = displayLabel(edit.contour.label);'),
        ('$("holeFillKind").append(choice.cloneNode(true));', 'if (!choice.disabled) $("holeFillKind").append(choice.cloneNode(true));'),
        ('edit.contour.label !== $("kind").value', 'displayLabel(edit.contour.label) !== $("kind").value'),
    ])
    write(target / 'annotation.js', src)
    outer = (editor / 'Разметка.html').read_text(encoding='utf-8')
    outer = change(outer, [
        ('<script src="catalog.js"></script>', '<script src="../load-editor.js"></script>'),
        ('body[data-role="annotation"] .review-only', 'body[data-role="annotation"]:not(.online-review) .review-only'),
        ('#markReview[aria-pressed="true"] {', '#markReview[aria-pressed="true"], #markArrow[aria-pressed="true"],\n    #placeReviewText[aria-pressed="true"], #moveReviewText[aria-pressed="true"] {'),
        ('<div id="coverageGoal"></div>', '<div id="coverageGoal" hidden></div>'),
        ('<section aria-label="Спутниковый снимок">\n      <div class="row">',
         '<section id="editorStage" aria-label="Спутниковый снимок">\n      <div class="row" id="editorNavigation">'),
        ('aria-label="Действие на снимке">', 'aria-label="Действие на снимке" id="mapActions">'),
        ('Показать оригинал</button>\n      </div>', '''Показать оригинал</button>
        <button type="button" id="toggleEditorTools" aria-controls="editorTools" aria-expanded="true"
          aria-label="Скрыть панель инструментов" title="Скрыть панель инструментов"><span class="tools-panel-icon" aria-hidden="true"></span></button>
      </div>'''),
        ('<aside class="stack" aria-label="Управление разметкой">',
         '<aside class="stack" id="editorTools" aria-label="Управление разметкой">'),
        ('      <p class="hint" id="imageDetails"></p>',
         '      <p class="hint" id="imageDetails"></p>\n      <p class="hint" id="annotationFocus" hidden></p>'),
        ('''        <div class="row"><button id="import">Открыть JSON</button><button id="export">Скачать JSON</button></div>
        <button id="importModelDraft" class="annotation-only">Загрузить черновик модели</button>
        <input id="file" type="file" accept=".json,application/json" hidden>
        <input id="modelDraftFile" type="file" accept=".json,application/json" hidden>
''', ''),
        ('          <p class="hint" id="reviewState"></p>', '''          <p class="hint" id="reviewState"></p>
          <p class="hint" id="reviewDuration" hidden></p>
          <label for="reviewMarkWidth">Толщина пометки</label>
          <div class="row" id="reviewWidthControls"><input id="reviewMarkWidth" type="range" min="1" max="8" value="2">
            <output id="reviewMarkWidthValue" for="reviewMarkWidth">2 пикс.</output></div>'''),
        ('          <label for="reviewNote">Замечание по снимку</label>', '''          <label for="reviewTextInput">Короткая подпись на снимке</label>
          <input id="reviewTextInput" type="text" maxlength="80" autocomplete="off">
          <div class="row"><button id="placeReviewText" aria-pressed="false">Поставить текст</button>
            <button id="moveReviewText" aria-pressed="false">Переместить подпись</button>
            <button id="undoReviewText">Убрать последний текст</button></div>
          <div class="stack" id="feedbackEditControls" hidden>
            <label for="feedbackItems">Пометки на снимке</label><select id="feedbackItems"></select>
            <div class="row"><button id="removeFeedbackItem">Удалить выбранную</button>
              <button id="replaceFeedbackText">Заменить текст выбранной</button></div>
            <button id="clearFeedback">Очистить пометки и замечание снимка</button>
          </div>
          <label for="reviewNote">Замечание по снимку</label>'''),
        ('<button id="markReview" aria-pressed="false">Пометить на снимке</button>', '''<button id="markReview" aria-pressed="false">Пометить на снимке</button>
            <button id="markArrow" aria-pressed="false">↗ Стрелка</button>'''),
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
                             ('На снимке также работает Delete.', 'На снимке также работает Shift + Delete.'),
                             ('Кнопка в строке удаляет весь контур после подтверждения.',
                              'Кнопка в строке и Delete удаляют выбранный контур после подтверждения. В режиме «Удаление» выбери несколько контуров с Shift или кнопкой «Выделить несколько», затем подтверди удаление. Повторный клик снимает выделение с контура.'),
                             ('Проведи центральную линию по дороге, реке или каналу.', 'Проведи центральную линию по дороге, железнодорожному пути, реке или каналу.'),
                             ('Для дороги маркер включается автоматически, для воды его можно выбрать.', 'Для обычной и железной дороги маркер включается автоматически, для воды его можно выбрать. Для обводки по границе переключись на «Точки» и замкни контур.')])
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
    checker = checker.replace('road: "Дорога"', 'road: "Дорога / железная дорога"')
    write(root / 'server/grade.cjs', checker)
    fingerprint = checker.split('  function fingerprint(entry) {', 1)[1].split('\n  }', 1)[0]
    write(guard, 'const trainingGrade = { fingerprint(entry) {' + fingerprint + '\n} };\n')
    course_source = editor / 'training/course.json'
    private_runtime = root / 'runtime'
    private_runtime.mkdir(exist_ok=True)
    course = json.loads(course_source.read_text(encoding='utf-8'))
    for lesson in course['lessons']:
        lesson['steps'] = [step.replace('«Дорога»', '«Дорога / железная дорога»')
                           for step in lesson['steps']]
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
