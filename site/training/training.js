"use strict";

window.annotationTraining = (() => {
  const { id, lessons } = ANNOTATION_COURSE;
  const $ = name => document.getElementById(name);
  const storageKey = (window.agroWeb?.storagePrefix || "") + id + "-progress";
  const savingLesson = lessons.find(lesson => lesson.saveRoundTrip).id;
  let progress;
  try { progress = JSON.parse(localStorage.getItem(storageKey)); } catch (_) { /* A new course can start without storage. */ }
  progress = { passed: {}, roundTrip: {}, ...progress };
  let api, current, pendingDownload;

  function saveProgress() {
    try { localStorage.setItem(storageKey, JSON.stringify(progress)); }
    catch (_) { /* The open session still retains progress. */ }
  }

  function element(tag, content) {
    const node = document.createElement(tag);
    node.textContent = content;
    return node;
  }

  function showResult(title, details = [], mode = "") {
    const result = $("lessonResult");
    result.dataset.result = mode;
    result.replaceChildren(element("p", title));
    if (!details.length) return;
    const list = document.createElement("ul");
    list.append(...details.map(item => element("li", item)));
    result.append(list);
  }

  function renderProgress() {
    const count = lessons.filter(lesson => progress.passed[lesson.id]).length;
    $("courseProgress").max = lessons.length;
    $("courseProgress").value = count;
    $("courseCount").textContent = count === lessons.length ? "Курс пройден" : `Принято ${count} из ${lessons.length}`;
    $("courseReport").disabled = count !== lessons.length || Boolean(pendingDownload);
    $("nextLesson").hidden = !progress.passed[current?.id] || current === lessons.at(-1);
  }

  function sceneChanged(entry) {
    const lesson = lessons.find(item => item.id === entry.id);
    if (!lesson) return;
    const passed = progress.passed[entry.id];
    if (passed && passed.signature !== trainingGrade.fingerprint(entry)) {
      delete progress.passed[entry.id];
      saveProgress();
      showResult("Разметка изменена. Проверь задание снова.");
    }
    if (current !== lesson) {
      current = lesson;
      $("lessonNumber").textContent = lesson.ready ? "Итоговое задание" : `Урок ${lessons.indexOf(lesson) + 1} из ${lessons.length - 1}`;
      $("lessonTitle").textContent = lesson.title;
      $("lessonTask").textContent = lesson.task;
      $("lessonInstructions").replaceChildren(...lesson.steps.map(step => element("li", step)));
      $("lessonSteps").open = false;
      $("lessonResult").replaceChildren();
      if (progress.passed[entry.id]) showResult("Задание принято", [], "accepted");
    }
    renderProgress();
  }

  async function checkLesson() {
    if (api.busy()) {
      showResult("Заверши работу с текущим контуром", ["Сохрани правку, замкни контур или нажми Esc, чтобы отменить действие."], "retry");
      return;
    }
    const entry = api.read();
    const checked = current;
    $("checkLesson").disabled = true;
    let result;
    try { result = await window.agroWeb.checkLesson(checked.id, entry, progress.roundTrip); }
    catch (error) { showResult("Проверка недоступна", [error.message], "retry"); return; }
    finally { $("checkLesson").disabled = false; }
    if (current !== checked || trainingGrade.fingerprint(entry) !== trainingGrade.fingerprint(api.read())) return;
    if (result.accepted) {
      progress.passed[entry.id] = { signature: trainingGrade.fingerprint(entry), acceptedAt: new Date().toISOString() };
      showResult("Задание принято", [], "accepted");
    } else {
      delete progress.passed[entry.id];
      showResult("Нужна правка", result.feedback, "retry");
    }
    saveProgress();
    renderProgress();
  }

  function connect(editor) {
    api = editor;
    // Validate progress against all restored scenes, including changes made in a second window.
    for (const lesson of lessons) {
      const restored = api.read(lesson.id);
      if (progress.passed[lesson.id]?.signature !== trainingGrade.fingerprint(restored)) delete progress.passed[lesson.id];
    }
    saveProgress();
    const viewport = $("map").parentElement;
    const fitImage = () => {
      const top = viewport.getBoundingClientRect().top + window.scrollY;
      const available = Math.max(260, Math.min(900, Math.floor(window.innerHeight - top - 46)));
      document.body.style.setProperty("--training-frame-height", available + "px");
    };
    const observer = new ResizeObserver(fitImage);
    for (const block of document.querySelectorAll(".academy-header, .academy-lesson, main section > .row")) observer.observe(block);
    window.addEventListener("resize", fitImage);
    $("openGuide").onclick = () => $("trainingGuide").showModal();
    $("trainingGuide").addEventListener("keydown", event => event.stopPropagation());
    $("checkLesson").onclick = checkLesson;
    $("nextLesson").onclick = () => $("next").click();
    $("restartLesson").onclick = () => {
      if (!confirm("Начать этот урок заново? Контуры и отметка приёмки текущего снимка будут сброшены.")) return;
      delete progress.passed[current.id];
      if (current.saveRoundTrip) progress.roundTrip = {};
      saveProgress();
      api.reset();
      showResult("Урок начат заново");
    };
    $("courseReport").onclick = downloadReport;
  }

  function initial(sceneId) {
    const lesson = lessons.find(item => item.id === sceneId);
    if (!lesson) return null;
    return { id: sceneId, polygons: (lesson.seed || []).map(contour => ({ clipped: false, ...contour })),
      reviewed: false, no_visible_fields: false };
  }

  function exportStarted(entries) {
    if (pendingDownload) return false;
    const entry = entries.find(item => item.id === savingLesson && item.reviewed);
    pendingDownload = { annotations: true, signature: entry && trainingGrade.fingerprint(entry) };
    renderProgress();
    return true;
  }

  function exportFinished(saved) {
    const finished = pendingDownload;
    pendingDownload = null;
    if (finished?.annotations && finished.signature && saved) {
      if (progress.roundTrip.saved !== finished.signature) progress.roundTrip = { saved: finished.signature };
      saveProgress();
    }
    renderProgress();
  }

  function imported(entries) {
    for (const [sceneId, restored] of entries) {
      if (progress.passed[sceneId]?.signature !== trainingGrade.fingerprint(restored)) delete progress.passed[sceneId];
    }
    const entry = entries.get(savingLesson);
    if (entry?.reviewed && progress.roundTrip.saved === trainingGrade.fingerprint(entry)) {
      progress.roundTrip.opened = progress.roundTrip.saved;
    }
    saveProgress();
    renderProgress();
  }

  function downloadReport() {
    if (pendingDownload || !lessons.every(lesson => progress.passed[lesson.id])) return;
    const report = { schema: "agrovision-annotation-training-report-v1", course: id, result: "passed",
      lessons: lessons.map(lesson => ({ id: lesson.id, title: lesson.title, accepted_at: progress.passed[lesson.id].acceptedAt })) };
    pendingDownload = { annotations: false };
    renderProgress();
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "agrovision_training_result.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (window.agroWeb?.browserDownload) exportFinished(true);
  }

  window.portalTrainingSnapshot = () => ({
    annotations: Object.fromEntries(lessons.map(lesson => [lesson.id, api.read(lesson.id)])),
    roundTrip: progress.roundTrip,
  });
  return { connect, initial, sceneChanged, exportStarted, exportFinished, imported };
})();
