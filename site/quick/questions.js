"use strict";

const OPTIONS = {
  cover: { field: "Поле", uncultivated_field: "Необрабатываемое поле", trees: "Лес", water: "Вода", road: "Дорога", buildings: "Застройка",
    cloud: "Облако / тень", other: "Другое", uncertain: "Неясно" },
  boundary: { boundary: "Видна межа", no_boundary: "Межи нет", same_field: "Одно поле", non_field: "Есть участок вне поля", uncertain: "Неясно" },
};

const COVER_LABELS = Object.keys(OPTIONS.cover).filter(label => label !== "uncertain");
const SCHEMA = "agrovision-quick-labels-v1";
const MULTI = { present: "Отметь всё, что есть в рамке", absent: "Отметь всё, чего нет в рамке" };
const isMulti = kind => Object.hasOwn(MULTI, kind);

function questionTasks(tasks, mode = "main") {
  const scenes = new Map();
  for (const task of tasks) {
    if (!scenes.has(task.scene)) scenes.set(task.scene, { cover: [], boundary: [] });
    scenes.get(task.scene)[task.kind].push(task);
  }
  return [...scenes.values()].flatMap(({ cover, boundary }) => mode === "main"
    ? [...cover, ...boundary]
    : cover.map(task => ({ ...task, id: task.id + "-" + mode, kind: mode })));
}

function validShares(shares) {
  if (!Array.isArray(shares) || shares.length < 2 || shares.length > COVER_LABELS.length) return false;
  const labels = new Set();
  let total = 0;
  for (const share of shares) {
    if (!COVER_LABELS.includes(share?.label) || labels.has(share.label)
        || !Number.isInteger(share.percent) || share.percent < 1 || share.percent > 99) return false;
    labels.add(share.label);
    total += share.percent;
  }
  return total === 100;
}

function restoreAnswers(data, catalog) {
  const tasks = new Map(["main", ...Object.keys(MULTI)]
    .flatMap(mode => questionTasks(catalog.tasks, mode)).map(task => [task.id, task]));
  if (data?.schema !== SCHEMA || data.package_id !== catalog.id
      || data.pack !== 5 || !Array.isArray(data.answers)) throw new Error("Другой набор ответов.");
  const restored = new Map();
  for (const row of data.answers) {
    const task = tasks.get(row?.id);
    if (!task || restored.has(task.id) || row.scene !== task.scene || row.kind !== task.kind
        || !Array.isArray(row.box) || row.box.length !== task.box.length
        || !task.box.every((value, index) => value === row.box[index])) throw new Error("Изменён вопрос.");
    if (task.kind === "cover" && row.answer === "mixed" && validShares(row.shares) && !Object.hasOwn(row, "labels")) {
      restored.set(task.id, { answer: row.answer, shares: row.shares.map(({label, percent}) => ({label, percent})) });
    } else if (isMulti(task.kind) && row.answer === "selected" && Array.isArray(row.labels)
        && new Set(row.labels).size === row.labels.length && row.labels.every(label => label !== "other" && COVER_LABELS.includes(label))
        && !Object.hasOwn(row, "shares")) {
      restored.set(task.id, { answer: row.answer, labels: [...row.labels] });
    } else if ((isMulti(task.kind) ? row.answer === "uncertain" : Object.hasOwn(OPTIONS[task.kind], row.answer))
        && !Object.hasOwn(row, "shares") && !Object.hasOwn(row, "labels")) {
      restored.set(task.id, { answer: row.answer });
    } else throw new Error("Неверный ответ.");
  }
  return restored;
}

function start(catalog, web) {
  const $ = id => document.getElementById(id);
  const scene = $("scene"), crop = $("crop"), target = $("target");
  const key = "agrovision-quick-" + catalog.id;
  const tasksByMode = Object.fromEntries(["main", ...Object.keys(MULTI)]
    .map(mode => [mode, questionTasks(catalog.tasks, mode)]));
  const tasksById = new Map(Object.values(tasksByMode).flat().map(task => [task.id, task]));
  let tasks = tasksByMode.main, sceneQuestions;
  function selectMode(mode) {
    tasks = tasksByMode[mode];
    sceneQuestions = new Map();
    tasks.forEach((task, position) => {
      if (!sceneQuestions.has(task.scene)) sceneQuestions.set(task.scene, []);
      sceneQuestions.get(task.scene).push(position);
    });
  }
  selectMode("main");
  const sceneChoice = $("sceneChoice");
  $("scenePicker").hidden = sceneQuestions.size < 10;
  if (!$("scenePicker").hidden) {
    $("batchName").textContent = sceneQuestions.size + " снимков";
    for (const sceneId of sceneQuestions.keys()) {
      sceneChoice.add(new Option(sceneId + " · " + catalog.frames[sceneId].region, sceneId));
    }
  }
  if (catalog.credit) $("credits").textContent = catalog.credit;
  let answers = new Map(), index = 0, unsaved = false, loadedPath = "";
  try {
    let data = web ? {schema: SCHEMA, package_id: catalog.id, pack: 5, answers: web.answers} : JSON.parse(localStorage.getItem(key));
    if (data?.local === 1) {
      data = { schema: SCHEMA, package_id: catalog.id, pack: 5,
        answers: data.entries.map(([id, answer]) => ({ ...tasksById.get(id), ...answer, id })) };
    }
    if (data) answers = restoreAnswers(data, catalog);
  } catch (_) {}
  function status(text) { $("status").textContent = text; }
  function bundle() {
    return { schema: SCHEMA, package_id: catalog.id, pack: 5,
      answers: [...tasksById.values()].filter(task => answers.has(task.id)).map(task => ({
        id: task.id, scene: task.scene, kind: task.kind, box: task.box, ...answers.get(task.id),
      })) };
  }
  function save(only = null) {
    if (web) {
      const payload = bundle();
      if (only) payload.answers = payload.answers.filter(row => row.id === only);
      web.save(payload, status);
      return;
    }
    try { localStorage.setItem(key, JSON.stringify({ local: 1, entries: [...answers] })); unsaved = false; }
    catch (_) { unsaved = true; }
  }
  function step(next) {
    index = Math.max(0, Math.min(tasks.length - 1, next));
    render();
  }
  function resume() {
    const pending = tasks.findIndex(task => !answers.has(task.id));
    step(pending < 0 ? index : pending);
  }
  function commit(answer) {
    answers.set(tasks[index].id, answer);
    save(tasks[index].id);
    if (!web) status(unsaved ? "Автосохранение недоступно. Сохрани ответы в файл." : "Ответ записан.");
    step(index + 1);
  }
  function readShares() {
    return Array.from($("shareRows").children, row => ({
      label: row.querySelector("select").value,
      percent: row.querySelector("input").valueAsNumber,
    }));
  }
  function updateShares() {
    const shares = readShares();
    const total = shares.reduce((sum, share) => sum + (share.percent || 0), 0);
    const valid = validShares(shares);
    $("shareHint").textContent = total !== 100 ? "Всего " + total + "%. Нужно 100%."
      : valid ? "Всего 100%." : "Выбери разные классы и укажи доли от 1 до 99%.";
    $("saveShares").disabled = !valid;
    $("addShare").disabled = shares.length >= COVER_LABELS.length;
    for (const row of $("shareRows").children) row.querySelector("button").disabled = shares.length <= 2;
  }
  function addShare({ label = "", percent = "" } = {}) {
    const row = document.createElement("div");
    row.className = "share";
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Тип участка");
    select.add(new Option("Выбери класс", ""));
    for (const name of COVER_LABELS) select.add(new Option(OPTIONS.cover[name], name));
    select.value = label;
    select.onchange = updateShares;
    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "99";
    input.value = percent;
    input.setAttribute("aria-label", "Процент площади");
    input.oninput = updateShares;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "Убрать долю");
    remove.onclick = () => { row.remove(); updateShares(); };
    row.append(select, input, remove);
    $("shareRows").append(row);
    return select;
  }
  function openShares() {
    const shares = answers.get(tasks[index].id)?.shares ?? [{ percent: 50 }, { percent: 50 }];
    $("shareRows").replaceChildren();
    for (const share of shares) addShare(share);
    $("mixedForm").hidden = false;
    $("choices").hidden = $("editShares").hidden = true;
    $("prev").disabled = $("next").disabled = $("import").disabled = $("export").disabled = true;
    sceneChoice.disabled = true;
    $("questionMode").disabled = true;
    updateShares();
    $("shareRows").querySelector("select").focus();
  }
  function renderCrop(task) {
    const [x, y, width, height] = task.box;
    crop.width = width;
    crop.height = height;
    crop.getContext("2d").drawImage(scene, x, y, width, height, 0, 0, width, height);
  }
  function render() {
    const task = tasks[index];
    const frame = catalog.frames[task.scene];
    $("progress").textContent = (index + 1) + " из " + tasks.length + " · ответов " + answers.size;
    sceneChoice.disabled = false;
    $("questionMode").disabled = false;
    if (!$("scenePicker").hidden) sceneChoice.value = task.scene;
    $("question").textContent = MULTI[task.kind] || (task.kind === "boundary"
      ? "В рамке видна межа между полями?" : "Что занимает большую часть рамки?");
    $("boundaryHelp").hidden = task.kind !== "boundary";
    $("coverHelp").hidden = task.kind === "boundary";
    $("mixedForm").hidden = true;
    $("choices").hidden = false;
    $("editShares").hidden = task.kind !== "cover";
    const saved = answers.get(task.id);
    $("editShares").textContent = saved?.answer === "mixed"
      ? "Изменить доли (" + saved.shares.map(({ label, percent }) => OPTIONS.cover[label] + " " + percent + "%").join(", ") + ")"
      : "Указать доли";
    const positions = sceneQuestions.get(task.scene);
    $("location").textContent = frame.region + " · " + frame.date + " · вопрос "
      + (positions.indexOf(index) + 1) + " из " + positions.length + " на снимке";
    const [x, y, width, height] = task.box;
    Object.assign(target.style, { left: x / frame.width * 100 + "%", top: y / frame.height * 100 + "%",
      width: width / frame.width * 100 + "%", height: height / frame.height * 100 + "%" });
    if (loadedPath !== frame.image) {
      loadedPath = frame.image;
      scene.onload = () => renderCrop(tasks[index]);
      scene.onerror = () => status("Снимок не открылся. Полностью распакуй ZIP.");
      if (web) {
        web.image(frame.image).then(url => {
          if (loadedPath !== frame.image) { URL.revokeObjectURL(url); return; }
          const previousLoad = scene.onload;
          scene.onload = event => { URL.revokeObjectURL(url); previousLoad(event); };
          scene.src = url;
        }).catch(() => status("Снимок недоступен."));
      } else scene.src = frame.image;
    } else if (scene.complete && scene.naturalWidth) renderCrop(task);
    $("choices").replaceChildren();
    const multiple = isMulti(task.kind);
    const labels = new Set(saved?.labels || []);
    const options = multiple ? OPTIONS.cover : OPTIONS[task.kind];
    $("saveSelection").hidden = !multiple;
    $("saveSelection").textContent = labels.size ? "Сохранить выбор"
      : task.kind === "present" ? "Ничего из списка" : "Все классы из списка есть";
    // The generic category is useful for shares, but it cannot be confidently marked absent.
    for (const [answer, title] of Object.entries(options)) {
      if (multiple && answer === "other") continue;
      if (task.kind === "boundary" && ["same_field", "non_field"].includes(answer) && saved?.answer !== answer) continue;
      const button = document.createElement("button");
      button.textContent = title;
      button.dataset.answer = answer;
      button.setAttribute("aria-pressed", String(multiple && answer !== "uncertain" ? labels.has(answer) : saved?.answer === answer));
      button.onclick = () => {
        if (!multiple || answer === "uncertain") { commit({ answer }); return; }
        if (labels.has(answer)) labels.delete(answer);
        else labels.add(answer);
        button.setAttribute("aria-pressed", String(labels.has(answer)));
        $("saveSelection").textContent = labels.size ? "Сохранить выбор"
          : task.kind === "present" ? "Ничего из списка" : "Все классы из списка есть";
      };
      $("choices").append(button);
    }
    $("saveSelection").onclick = () => commit({ answer: "selected", labels: [...labels] });
    $("prev").disabled = index === 0;
    $("next").disabled = index + 1 === tasks.length;
    $("import").disabled = false;
    $("export").disabled = !answers.size;
  }
  $("prev").onclick = () => step(index - 1);
  $("next").onclick = () => step(index + 1);
  $("questionMode").onchange = event => {
    selectMode(event.target.value);
    index = 0;
    resume();
  };
  sceneChoice.onchange = () => {
    const positions = sceneQuestions.get(sceneChoice.value);
    step(positions.find(position => !answers.has(tasks[position].id)) ?? positions[0]);
  };
  $("editShares").onclick = openShares;
  $("addShare").onclick = () => { addShare().focus(); updateShares(); };
  $("cancelShares").onclick = () => { render(); $("editShares").focus(); };
  $("mixedForm").onsubmit = event => {
    event.preventDefault();
    const shares = readShares();
    if (validShares(shares)) commit({ answer: "mixed", shares });
  };
  $("import").onclick = () => $("answerFile").click();
  $("answerFile").onchange = async event => {
    const input = event.target;
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("Слишком большой файл.");
      const restored = restoreAnswers(JSON.parse(await file.text()), catalog);
      let added = 0;
      for (const [id, answer] of restored) {
        if (answers.has(id)) continue;
        answers.set(id, answer);
        added++;
      }
      save();
      if ($("mixedForm").hidden) resume();
      status("Добавлено ответов: " + added + ". Текущие ответы сохранены."
        + (unsaved ? " Сохрани ответы в файл." : ""));
    } catch (_) {
      status("Не удалось открыть ответы. Выбери сохранённый JSON для этого набора быстрых вопросов.");
    }
  };
  $("export").onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle(), null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "agrovision_quick_05_answers.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  window.annotationHasPendingWork = () => unsaved || !$("mixedForm").hidden;
  window.annotationExportFinished = (saved, cancelled) => {
    if (saved) unsaved = false;
    status(saved ? "Ответы сохранены в JSON." : cancelled ? "Сохранение отменено." : "Не удалось сохранить ответы.");
  };
  resume();
}

if (typeof module !== "undefined") module.exports = { restoreAnswers, questionTasks };
else { const web = window.parent.agroQuick; if (web) start(web.catalog, web); }
