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


def sync(checkout, root):
    sys.path.insert(0, str(checkout))
    from tools.annotation.training.package_training import stage_data

    editor = checkout / 'tools/annotation'
    target = root / 'site/editor'
    target.mkdir(parents=True, exist_ok=True)
    training = root / 'site/training'
    quick = root / 'site/quick'
    quick.mkdir(exist_ok=True)
    for name in ('geometry.js', 'regions.js'):
        shutil.copyfile(editor / name, target / name)
    shutil.copytree(editor / 'vendor', target / 'vendor', dirs_exist_ok=True)
    src = (editor / 'annotation.js').read_text(encoding='utf-8')
    src = change(src, [
        ('function start(catalog, role, training = null) {', 'function start(catalog, role, training = null, web = null) {'),
        ('const reviewing = role === "review";', 'const reviewing = role === "review";\n  const canReview = reviewing || Boolean(web?.review);'),
        ('const storageKey = "agrovision-labels-" + catalog.id;',
         'const storageKey = (web?.storagePrefix || "") + "agrovision-labels-" + catalog.id;'),
        ('function persist() {\n    try {', 'function persist() {\n    if (web?.save) { web.save(bundle([...state.values()], canReview)); return; }\n    try {'),
        ('$("reviewPanel").hidden = !reviewing || !activeId();', '$("reviewPanel").hidden = !canReview || !activeId();'),
        ('$("reviewed").hidden = reviewing;', '$("reviewed").hidden = canReview;'),
        ('$("export").textContent = reviewing ? "Сохранить проверку"', '$("export").textContent = canReview ? "Сохранить проверку"'),
        ('function review(verdict) {\n    if (!reviewing', 'function review(verdict) {\n    if (!canReview'),
        ('    if (!reviewing || !imageLoaded || !canNavigate()) return;\n    marking = !marking;',
         '    if (!canReview || !imageLoaded || !canNavigate()) return;\n    marking = !marking;'),
        ('    if (!reviewing || !canNavigate()) return;\n    const entry = active();\n    if (!entry.review_marks',
         '    if (!canReview || !canNavigate()) return;\n    const entry = active();\n    if (!entry.review_marks'),
        ('const feedback = entry.qa_review ? entry.qa_review.note : entry.feedback_note;',
         'const feedback = entry.qa_review ? entry.qa_review.note : entry.feedback_note || web?.feedback?.get(entry.id)?.feedback_note;'),
        ('const marks = active().review_marks || [];',
         'const marks = active().review_marks || web?.feedback?.get(activeId())?.review_marks || [];'),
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
        ('setTimeout(() => URL.revokeObjectURL(url), 1000);\n    message(reviewing ?',
         'setTimeout(() => URL.revokeObjectURL(url), 1000);\n    if (web?.browserDownload) training?.exportFinished(true);\n    message(reviewing ?'),
        ('if (data.workflow !== "independent_review") delete entry.qa_review;',
         'if (web?.save || data.workflow !== "independent_review") delete entry.qa_review;'),
        ('state = restore(reviewing ? storageKey + "-qa" : storageKey);', '''state = web?.save ? new Map((web.annotations?.images || []).map(item => [item.id, item]))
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
    ])
    write(target / 'index.html', outer)

    with TemporaryDirectory() as directory:
        stage_data(Path(directory))
        shutil.copytree(Path(directory) / 'data', training, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('manifest.json', 'annotation.js', 'vendor', 'geometry.js', 'regions.js', 'Разметка.html'))
        html = (Path(directory) / 'data/Разметка.html').read_text(encoding='utf-8')
        html = change(html, [(f'src="{name}"', f'src="../editor/{name}"') for name in
                             ('vendor/polygon-clipping.umd.min.js', 'geometry.js', 'regions.js', 'annotation.js')]
                      + [('<script src="catalog.js"></script>', '<script src="../load-training.js"></script>\n  <script src="catalog.js"></script>')])
        write(training / 'index.html', html)
    training_js = (training / 'training.js').read_text(encoding='utf-8')
    training_js = change(training_js, [
        ('const storageKey = id + "-progress";', 'const storageKey = (window.agroWeb?.storagePrefix || "") + id + "-progress";'),
        ('return { connect, initial, sceneChanged, exportStarted, exportFinished, imported };', '''window.portalTrainingSnapshot = () => ({
    annotations: Object.fromEntries(lessons.map(lesson => [lesson.id, api.read(lesson.id)])),
    roundTrip: progress.roundTrip,
  });
  return { connect, initial, sceneChanged, exportStarted, exportFinished, imported };'''),
        ('    setTimeout(() => URL.revokeObjectURL(url), 1000);',
         '    setTimeout(() => URL.revokeObjectURL(url), 1000);\n    if (window.agroWeb?.browserDownload) exportFinished(true);'),
        ('function checkLesson() {', 'async function checkLesson() {'),
        ('const result = trainingGrade.check(current, entry, progress.roundTrip);', '''const checked = current;
    $("checkLesson").disabled = true;
    let result;
    try { result = await window.agroWeb.checkLesson(checked.id, entry, progress.roundTrip); }
    catch (error) { showResult("Проверка недоступна", [error.message], "retry"); return; }
    finally { $("checkLesson").disabled = false; }
    if (current !== checked || trainingGrade.fingerprint(entry) !== trainingGrade.fingerprint(api.read())) return;'''),
    ])
    write(training / 'training.js', training_js)
    guard = training / 'grade.js'
    checker = guard.read_text(encoding='utf-8').replace('require("../', 'require("../site/editor/')
    write(root / 'server/grade.cjs', checker)
    fingerprint = checker.split('  function fingerprint(entry) {', 1)[1].split('\n  }', 1)[0]
    write(guard, 'const trainingGrade = { fingerprint(entry) {' + fingerprint + '\n} };\n')
    course_source = editor / 'training/course.json'
    private_runtime = root / 'runtime'
    private_runtime.mkdir(exist_ok=True)
    shutil.copyfile(course_source, private_runtime / 'course.json')
    course = json.loads(course_source.read_text(encoding='utf-8'))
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
