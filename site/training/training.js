"use strict";

window.annotationTraining = (() => {
  const { id, lessons } = ANNOTATION_COURSE;
  const $ = name => document.getElementById(name);
  const storageKey = (window.agroWeb?.storagePrefix || "") + id + "-progress";
  let progress;
  try { progress = JSON.parse(localStorage.getItem(storageKey)); } catch (_) { /* A new course can start without storage. */ }
  progress = { passed: progress?.passed || {} };
  let api, current;
  const routeButtons = [];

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
    const complete = count === lessons.length;
    const accepted = Boolean(progress.passed[current?.id]);
    $("courseProgress").max = lessons.length;
    $("courseProgress").value = count;
    $("courseCount").textContent = `Принято заданий: ${count} из ${lessons.length}`;
    $("checkLesson").hidden = accepted;
    $("nextLesson").hidden = !accepted || complete;
    $("finishCourse").hidden = !complete || !window.agroWeb.finishCourse;
    routeButtons.forEach((button, index) => {
      const lesson = lessons[index];
      const passed = Boolean(progress.passed[lesson.id]);
      button.classList.toggle("passed", passed);
      if (current === lesson) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
      button.setAttribute("aria-label", `${index + 1}. ${lesson.title}${passed ? ", принято" : ""}`);
      button.firstChild.textContent = passed ? "✓" : String(index + 1);
    });
  }

  function openLesson(index) {
    const picker = $("image");
    picker.value = String(index);
    picker.dispatchEvent(new Event("change"));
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
      $("lessonNumber").textContent = lesson === lessons.at(-1) ? "Итоговое задание" : `Урок ${lessons.indexOf(lesson) + 1} из ${lessons.length - 1}`;
      $("lessonTitle").textContent = lesson.title;
      $("lessonTask").textContent = lesson.task;
      $("lessonInstructions").replaceChildren(...lesson.steps.map(step => element("li", step)));
      $("lessonSteps").open = !progress.passed[entry.id];
      $("lessonEmpty").hidden = !lesson.noVisibleFields;
      $("lessonReady").hidden = !lesson.ready;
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
    try { result = await window.agroWeb.checkLesson(checked.id, entry); }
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
    $("lessonRoute").append(...lessons.map((lesson, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const mark = element("span", String(index + 1));
      mark.className = "lesson-mark";
      mark.setAttribute("aria-hidden", "true");
      button.type = "button";
      button.append(mark, element("span", lesson.title));
      button.onclick = () => openLesson(index);
      routeButtons.push(button);
      item.append(button);
      return item;
    }));
    const viewport = $("map").parentElement;
    const fitImage = () => {
      const top = viewport.getBoundingClientRect().top + window.scrollY;
      const available = Math.max(205, Math.min(900, Math.floor(window.innerHeight - top - 36)));
      document.body.style.setProperty("--training-frame-height", available + "px");
    };
    const observer = new ResizeObserver(fitImage);
    for (const block of document.querySelectorAll(".academy-header, .academy-route, .academy-lesson, main section > .row")) observer.observe(block);
    window.addEventListener("resize", fitImage);
    $("openGuide").onclick = () => $("trainingGuide").showModal();
    $("trainingGuide").addEventListener("keydown", event => event.stopPropagation());
    $("checkLesson").onclick = checkLesson;
    $("nextLesson").onclick = () => {
      const firstPending = lessons.findIndex(lesson => !progress.passed[lesson.id]);
      const nextPending = lessons.findIndex((lesson, index) => index > lessons.indexOf(current) && !progress.passed[lesson.id]);
      openLesson(nextPending < 0 ? firstPending : nextPending);
    };
    $("finishCourse").onclick = async () => {
      const finish = $("finishCourse");
      if (finish.disabled) return;
      finish.disabled = true;
      try { await window.agroWeb.finishCourse(window.portalTrainingSnapshot()); }
      catch (error) { showResult("Не удалось завершить обучение", [error.message], "retry"); }
      finally { finish.disabled = false; }
    };
    $("restartLesson").onclick = () => {
      if (!confirm("Начать этот урок заново? Контуры и отметка приёмки текущего снимка будут сброшены.")) return;
      delete progress.passed[current.id];
      saveProgress();
      api.reset();
      showResult("Урок начат заново");
    };
  }

  function initial(sceneId) {
    const lesson = lessons.find(item => item.id === sceneId);
    if (!lesson) return null;
    return { id: sceneId, polygons: (lesson.seed || []).map(contour => ({ clipped: false, ...contour })),
      reviewed: false, no_visible_fields: false };
  }

  window.portalTrainingSnapshot = () => ({
    annotations: Object.fromEntries(lessons.map(lesson => [lesson.id, api.read(lesson.id)])),
  });
  const resumeScene = () => (lessons.find(lesson => !progress.passed[lesson.id]) || lessons.at(-1)).id;
  return { connect, initial, resumeScene, sceneChanged };
})();
