const http = require('node:http');
const fs = require('node:fs');
const { isIP } = require('node:net');
const path = require('node:path');
const { openStore, Problem, MAX_ACTIVE_GROUPS } = require('./store.cjs');
const { createPayouts, maxReceiptBytes } = require('./payouts.cjs');
const { MIN_SUBMIT_COVERAGE, readAnnotations, frameSize } = require('../site/editor/annotation.js');
const { coverage, interiorsOverlap } = require('../site/editor/geometry.js');
const grade = require('./grade.cjs');
const { restoreAnswers } = require('../site/quick/questions.js');

const root = path.resolve(__dirname, '../site');
const schema = 'agrovision-field-annotations-v1';
const percentFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const media = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function body(request, limit = 1_000_000) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new Problem(415, 'Ожидается JSON.');
  if (Number(request.headers['content-length']) > limit) throw new Problem(413, 'Файл слишком большой.');
  let length = 0;
  const parts = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new Problem(413, 'Файл слишком большой.');
    parts.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(parts).toString('utf-8'));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new Problem(400, 'Не удалось прочитать JSON.'); }
}

function serve(response, filename, cache = 'no-store') {
  if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) throw new Problem(404, 'Файл не найден.');
  const type = media[path.extname(filename)] || 'application/octet-stream';
  response.writeHead(200, { 'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''), 'Cache-Control': cache });
  fs.createReadStream(filename).pipe(response);
}

function annotationBundle(group, images, review = false) {
  const result = { schema, package_id: group.package, review_scope: 'full_image', coordinate_system: 'image pixels, top-left origin', images };
  if (review) result.workflow = 'independent_review';
  return result;
}

function normalize(group, bundle, review, requireReady = false, accepted = new Map()) {
  const byId = new Map(group.images.map(item => [item.id, item]));
  try {
    const records = [...readAnnotations(bundle, group.package, byId).values()];
    for (const record of records) {
      if (!review) {
        delete record.qa_review;
        delete record.review_marks;
        delete record.review_mark_widths;
        delete record.review_mark_kinds;
        delete record.review_text_notes;
        delete record.feedback_note;
      }
      if (requireReady && (!record.reviewed || record.model_draft)) throw new Error(`Отметь снимок ${record.id} готовым.`);
      if ((requireReady || record.qa_review?.status === 'accepted') && record.polygons.some((contour, index) =>
        record.polygons.slice(0, index).some(other => interiorsOverlap(contour, other)))) {
        throw new Error(`На снимке ${record.id} перекрываются контуры.`);
      }
    }
    if (requireReady && records.length !== byId.size) throw new Error('Отметь готовыми все снимки группы.');
    if (requireReady) {
      const missing = [];
      for (const record of records) {
        if (accepted.has(record.id)) continue;
        let percent;
        try { ({ percent } = coverage(record.polygons, frameSize(byId.get(record.id)))); }
        catch { throw new Error(`Не удалось посчитать покрытие снимка ${record.id}. Проверь его контуры.`); }
        if (percent < MIN_SUBMIT_COVERAGE) missing.push(`${record.id} (${percentFormat.format(Math.floor(percent * 10) / 10)}%)`);
      }
      if (missing.length) throw new Error(`Для отправки нужно минимум ${MIN_SUBMIT_COVERAGE}% на каждом снимке. Доработай ${missing.join(', ')}.`);
    }
    return annotationBundle(group, records, review);
  } catch (error) { throw new Problem(400, error.message); }
}

function prepareImport(groups, file) {
  if (!Array.isArray(file?.images) || !file.images.length || file.workflow === 'model_draft') {
    throw new Problem(400, 'Выбери JSON с сохранённой разметкой одной группы.');
  }
  const group = groups.find(item => (item.package === file.package_id || item.legacy && item.legacy === file.package_id) &&
    file.images.every(frame => item.images.some(scene => scene.id === frame?.id)));
  if (!group) throw new Problem(400, 'Снимки из файла должны относиться к одной группе.');
  if (group.package === file.package_id && file.review_scope !== 'full_image') {
    throw new Problem(400, 'В файле нет подтверждения разметки всего кадра.');
  }
  const bundle = group.package === file.package_id ? file : {
    ...file, package_id: group.package, images: file.images.map(item => ({ ...item, reviewed: false, no_visible_fields: false }))
  };
  return { group, annotations: normalize(group, bundle, false) };
}

function gradeLesson(course, lesson, entry) {
  let record;
  try {
    record = readAnnotations({ schema, package_id: course.id, images: [entry] }, course.id, new Set([lesson.id])).get(lesson.id);
  } catch { return { accepted: false, feedback: [`Заверши задание «${lesson.title}».`] }; }
  return grade.check(lesson, record);
}

function updateFeedback(group, previous, draft, edits) {
  if (!Array.isArray(edits) || edits.length > group.images.length) throw new Problem(400, 'Проверь список снимков.');
  const ids = new Set(group.images.map(item => item.id));
  const scenes = new Map((previous?.images ?? []).map(item => [item.id, item]));
  const original = new Map((draft?.images ?? []).map(item => [item.id, item]));
  for (const edit of edits) {
    if (!ids.delete(edit?.id)) throw new Problem(400, 'Проверь список снимков.');
    const item = scenes.get(edit.id) ?? original.get(edit.id) ?? {
      id: edit.id, reviewed: false, no_visible_fields: false, polygons: []
    };
    if (Object.hasOwn(edit, 'review_marks') && !Object.hasOwn(edit, 'review_mark_kinds') &&
        JSON.stringify(edit.review_marks) !== JSON.stringify(item.review_marks)) delete item.review_mark_kinds;
    for (const key of ['review_marks', 'review_mark_widths', 'review_mark_kinds', 'review_text_notes']) {
      if (Object.hasOwn(edit, key)) item[key] = edit[key];
    }
    if (Object.hasOwn(edit, 'comment')) {
      if (typeof edit.comment !== 'string' || edit.comment.length > 1000) throw new Problem(400, 'Замечание по снимку должно быть до 1000 символов.');
      const note = edit.comment.trim();
      delete item.feedback_note;
      if (item.qa_review?.status === 'accepted') item.qa_review = { status: 'accepted', note };
      else if (note) item.qa_review = { status: 'changes_requested', note };
      else delete item.qa_review;
    }
    scenes.set(edit.id, item);
  }
  return normalize(group, annotationBundle(group, [...scenes.values()], true), true);
}

function createServer({ runtime, origins = [], catalog: suppliedCatalog, course: suppliedCourse,
  database = path.join(runtime, 'portal.db'), trustCloudflare = false, payoutKey }) {
  const catalog = suppliedCatalog ?? JSON.parse(fs.readFileSync(path.join(runtime, 'catalog.json'), 'utf8'));
  const practiceFile = path.join(runtime, 'practice-groups.json');
  if (!suppliedCatalog && fs.existsSync(practiceFile)) {
    catalog.groups.push(...JSON.parse(fs.readFileSync(practiceFile, 'utf8')));
  }
  const course = suppliedCourse ?? JSON.parse(fs.readFileSync(path.join(runtime, 'course.json'), 'utf8'));
  const activeGroups = catalog.groups.filter(item => !item.retired);
  const groupMeta = new Map(activeGroups.map(item => [item.id, item]));
  const activeGroupIds = JSON.stringify([...groupMeta.keys()]);
  const quickByScene = new Map(Object.entries(catalog.quick.frames));
  const store = openStore(database, catalog);
  const payouts = createPayouts(store, runtime, payoutKey);
  const { db } = store;
  const attempts = new Map();
  const canReview = user => user.role === 'admin' || user.role === 'reviewer';
  const canEditFeedback = (user, row) => user.role === 'admin' && row.status === 'returned' && !row.rework_started;
  const getMeta = id => {
    if (!groupMeta.has(id)) throw new Problem(404, 'Группа не найдена.');
    return groupMeta.get(id);
  };
  const dataOf = group => JSON.parse(group.draft ?? 'null');
  const reviewOf = group => JSON.parse(group.review ?? 'null');
  const acceptedFrames = row => new Map((reviewOf(row)?.images ?? []).filter(item => item.qa_review?.status === 'accepted')
    .map(item => [item.id, item]));
  function getListItem(row, user) {
    const { name, images, annotationFocus } = getMeta(row.id);
    const sensors = [...new Set(images.flatMap(image => {
      if (image.series?.startsWith('Sentinel-2') || image.series?.startsWith('Copernicus Sentinel-2')) return ['Sentinel-2'];
      if (image.series?.startsWith('WorldView')) return ['WorldView'];
      return [];
    }))];
    return { id: row.id, name, status: row.status, updated: row.updated, size: images.length, practice: Boolean(row.practice),
      range: `${images[0].id}–${images.at(-1).id}`, sensors, annotationFocus, owner: row.owner_name, note: row.note,
      canEditFeedback: canEditFeedback(user, row) };
  }

  function context(user, row, mode = '') {
    const review = canReview(user) && row.status === 'submitted';
    const readOnly = user.role === 'admin' && ['returned', 'accepted'].includes(row.status);
    const own = row.owner === user.id && user.trained;
    if (mode === 'review' && !review) throw new Problem(403, 'Группа недоступна для проверки.');
    if (!review && !own && !readOnly) throw new Problem(403, 'Группа недоступна.');
    const meta = getMeta(row.id);
    const refs = meta.images.map(item => ({ ...item, image: `/api/image/groups/${row.id}/${encodeURIComponent(item.id)}` }));
    const annotations = review || readOnly ? (reviewOf(row) || dataOf(row)) : dataOf(row);
    const rework = own && row.status === 'returned';
    if (rework && annotations) {
      const notes = new Map(reviewOf(row)?.images.map(item => [item.id, item]));
      for (const item of annotations.images) {
        const verdict = notes.get(item.id);
        if (!verdict) continue;
        item.feedback_note = verdict.qa_review?.note || row.note;
        item.review_marks = verdict.review_marks;
        item.review_mark_widths = verdict.review_mark_widths;
        item.review_mark_kinds = verdict.review_mark_kinds;
        item.review_text_notes = verdict.review_text_notes;
      }
    }
    return { catalog: { id: meta.package, previous_id: meta.legacy, images: refs, modelDraft: review || readOnly ? undefined : meta.draft },
      annotations, revision: row.revision, review, readOnly, canEditFeedback: canEditFeedback(user, row), name: meta.name, status: row.status,
      writable: !readOnly && (review || Boolean(own && ['working', 'returned'].includes(row.status))), note: row.note,
      minimumCoverage: own ? MIN_SUBMIT_COVERAGE : undefined,
      rework, acceptedIds: rework ? [...acceptedFrames(row).keys()] : undefined };
  }

  async function route(request, response, url) {
    const method = request.method;
    const parts = url.pathname.split('/').slice(2).map(decodeURIComponent);
    const [section, id, action, asset] = parts;
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (section === 'login' && method === 'POST') {
      const edgeAddress = request.headers['cf-connecting-ip'];
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
      const key = trustCloudflare && loopback && typeof edgeAddress === 'string' && isIP(edgeAddress)
        ? edgeAddress : request.socket.remoteAddress;
      const now = Date.now();
      for (const [address, info] of attempts) if (info.until < now) attempts.delete(address);
      const record = attempts.get(key) ?? { count: 0, until: now + 5 * 60 * 1000 };
      if (record.count >= 10) throw new Problem(429, 'Слишком много попыток. Повтори через несколько минут.');
      const { login, password } = await body(request, 4096);
      record.count++;
      attempts.set(key, record);
      const result = store.login(login, password);
      attempts.delete(key);
      return json(response, result);
    }
    const user = store.session(token);
    if (!user) throw new Problem(401, 'Войди в аккаунт.');
    if (section === 'session' && !id && method === 'GET') {
      response.setHeader('Cache-Control', 'no-store');
      return json(response, user);
    }
    if (section === 'logout' && method === 'POST') {
      db.prepare('DELETE FROM sessions WHERE digest=?').run(store.hashToken(token));
      return json(response, {});
    }
    if (section === 'password' && method === 'POST' && user.change_password) {
      const { password } = await body(request, 4096);
      store.replacePassword(user.id, password, false, token);
      return json(response, store.session(token));
    }
    if (user.change_password) throw new Problem(403, 'Сначала смени временный пароль.');

    if (section === 'training-archive') {
      if (user.role !== 'admin') throw new Problem(403, 'Архив доступен администратору.');
      if (method !== 'GET') throw new Problem(405, 'Метод недоступен.');
      const folder = path.join(runtime, 'training-archive');
      const index = path.join(folder, 'index.json');
      if (!fs.existsSync(index)) {
        if (!id) return json(response, { items: [], total: 0 });
        throw new Problem(404, 'Снимок не найден.');
      }
      const archive = JSON.parse(fs.readFileSync(index, 'utf8'));
      const scenes = archive.scenes;
      if (!id) {
        const query = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 120);
        const role = url.searchParams.get('role') || '';
        const collection = url.searchParams.get('collection') || '';
        if (role && !['train', 'validation', 'test'].includes(role)) throw new Problem(400, 'Неверная роль снимка.');
        const page = Number(url.searchParams.get('page') || 0);
        if (!Number.isSafeInteger(page) || page < 0 || page > 10000) throw new Problem(400, 'Неверная страница архива.');
        const roles = scene => scene.roles ?? ['train'];
        const found = scenes.filter(scene => (!role || roles(scene).includes(role)) && (!collection || scene.collection === collection) &&
          [scene.name, scene.collection, ...scene.runs].some(value => value.toLowerCase().includes(query)));
        const counts = Object.fromEntries(['train', 'validation', 'test'].map(role =>
          [role, new Set(scenes.filter(scene => roles(scene).includes(role)).map(scene => scene.name)).size]));
        counts.scenes = new Set(scenes.map(scene => scene.name)).size;
        if (Number.isSafeInteger(archive.grids)) counts.grids = archive.grids;
        if (Number.isSafeInteger(archive.training_grids)) counts.training_grids = archive.training_grids;
        const collections = [...new Set(scenes.map(scene => scene.collection))].sort();
        return json(response, { items: found.slice(page * 30, (page + 1) * 30), total: found.length, counts, collections });
      }
      if (!/^[a-f0-9]{32}$/.test(id) || !['original', 'annotated', 'thumbnail'].includes(action) || asset ||
          !scenes.some(scene => scene.id === id)) throw new Problem(404, 'Снимок не найден.');
      const image = path.join(folder, id, action + '.jpg');
      return serve(response, action === 'thumbnail' && !fs.existsSync(image) ? path.join(folder, id, 'annotated.jpg') : image);
    }

    if (section === 'payouts' && ['annotator', 'admin'].includes(user.role)) {
      if (!id && method === 'GET') return json(response, payouts.list(user));
      if (!id && method === 'POST' && user.role === 'annotator') {
        const payload = await body(request, 4096);
        const current = store.session(token);
        if (current?.role !== 'annotator' || current.change_password) throw new Problem(403, 'Сессия разметчика изменилась.');
        return json(response, payouts.create(current, payload), 201);
      }
      if (/^[1-9]\d{0,14}$/.test(id)) {
        const payoutId = Number(id);
        if (method === 'GET' && action === 'receipt') {
          const { file, type, extension } = payouts.receipt(user, payoutId);
          response.setHeader('Content-Disposition', `attachment; filename="agrovision-receipt-${payoutId}.${extension}"`);
          response.writeHead(200, { 'Content-Type': type, 'Content-Length': file.length });
          return response.end(file);
        }
        if (method === 'GET' && !action && user.role === 'admin') return json(response, payouts.details(user, payoutId));
        if (method === 'PATCH' && !action && user.role === 'admin') {
          const payload = await body(request, Math.ceil(maxReceiptBytes / 3) * 4 + 4096);
          const current = store.session(token);
          if (current?.role !== 'admin' || current.change_password) throw new Problem(403, 'Сессия администратора изменилась.');
          return json(response, payouts.process(current, payoutId, payload));
        }
      }
      throw new Problem(403, 'Действие с заявкой недоступно.');
    }
    if (section === 'accounts' && user.role === 'admin') {
      if (method === 'GET') {
        const accounts = db.prepare('SELECT id,login,name,role,active,trained FROM users WHERE deleted_at IS NULL ORDER BY id').all();
        return json(response, accounts.map(account => account.role === 'annotator' ? { ...account, balance: store.balance(account.id) } : account));
      }
      if (method === 'POST') return json(response, store.addUser(await body(request, 8192)), 201);
      if (method === 'PATCH' && action === 'balance' && /^\d+$/.test(id)) {
        return json(response, store.changeBalance(user, Number(id), await body(request, 512)));
      }
      if (method === 'PATCH' && /^\d+$/.test(id)) return json(response, store.accountUpdate(user, Number(id), await body(request, 8192)));
      if (method === 'DELETE' && /^\d+$/.test(id)) {
        const { login } = await body(request, 512);
        store.deleteAccount(user, Number(id), login);
        return json(response, {});
      }
    }
    if (section === 'training' && method === 'POST' && user.role === 'annotator') {
      const { entry, annotations } = await body(request);
      if (id) {
        const lesson = course.lessons.find(item => item.id === id);
        if (!lesson) throw new Problem(404, 'Задание не найдено.');
        return json(response, gradeLesson(course, lesson, entry));
      }
      for (const lesson of course.lessons) {
        const result = gradeLesson(course, lesson, annotations?.[lesson.id]);
        if (!result.accepted) throw new Problem(400, `${lesson.title}. ${result.feedback[0]}`);
      }
      db.prepare('UPDATE users SET trained=1 WHERE id=?').run(user.id);
      return json(response, store.session(token));
    }
    if (section === 'notifications') {
      if (method === 'GET') {
        const visible = 'receiver=? AND group_id IN (SELECT value FROM json_each(?))';
        const items = db.prepare(`SELECT id,kind,group_id,created,seen FROM notifications WHERE ${visible} ORDER BY id DESC LIMIT 60`)
          .all(user.id, activeGroupIds)
          .map(item => ({ ...item, group: getMeta(item.group_id).name }));
        if (url.searchParams.get('summary') !== '1') return json(response, items);
        const { unread } = db.prepare(`SELECT count(*) AS unread FROM notifications WHERE ${visible} AND seen=0`).get(user.id, activeGroupIds);
        return json(response, { items, unread, balance: user.balance });
      }
      if (method === 'POST') {
        db.prepare('UPDATE notifications SET seen=1 WHERE receiver=?').run(user.id);
        return json(response, {});
      }
    }
    if (section === 'groups') {
      if (method === 'GET' && !id) {
        response.setHeader('X-Active-Group-Limit', String(MAX_ACTIVE_GROUPS));
        response.setHeader('Access-Control-Expose-Headers', 'X-Active-Group-Limit');
        if (user.role === 'annotator' && !user.trained) return json(response, []);
        const base = 'SELECT g.*,u.name AS owner_name FROM groups g LEFT JOIN users u ON u.id=g.owner';
        const rows = canReview(user) ? db.prepare(base + (user.role === 'admin'
          ? " ORDER BY g.status != 'submitted',g.status = 'available',g.updated DESC,g.id"
          : " WHERE g.status IN ('submitted','accepted') ORDER BY g.status != 'submitted',g.updated DESC")).all()
          : db.prepare(base + " WHERE g.status='available' OR (g.owner=? AND g.status IN ('working','submitted','returned')) ORDER BY g.status='available',g.id").all(user.id);
        return json(response, rows.filter(row => groupMeta.has(row.id)).map(row => getListItem(row, user)));
      }
      if (id === 'import' && method === 'POST' && user.role === 'annotator' && user.trained) {
        const file = await body(request, 12 * 1024 * 1024);
        const target = url.searchParams.get('group');
        const { group, annotations } = prepareImport(activeGroups, file);
        if (target && target !== group.id) throw new Problem(400, 'Этот файл относится к другой группе.');
        const current = store.group(group.id);
        if (current.owner === user.id && ['working', 'returned'].includes(current.status)) {
          const images = new Map((dataOf(current)?.images ?? []).map(item => [item.id, item]));
          const accepted = current.status === 'returned' ? acceptedFrames(current) : new Map();
          for (const item of annotations.images) if (!accepted.has(item.id)) images.set(item.id, item);
          const merged = annotationBundle(group, [...images.values()]);
          store.writeGroup(current, user, { draft: JSON.stringify(merged) });
        } else {
          if (target) throw new Problem(409, 'Эта группа уже закрыта для правок. Обнови список.');
          store.claim(user, group.id, JSON.stringify(annotations));
        }
        return json(response, { id: group.id });
      }
      const meta = getMeta(id);
      if (action === 'claim' && method === 'POST' && user.role === 'annotator' && user.trained) {
        const claimed = store.claim(user, id);
        return json(response, context(user, claimed));
      }
      const current = store.group(id);
      if (action === 'release' && method === 'POST' && user.role === 'admin') {
        const { name } = await body(request, 1024);
        store.release(current, user, name);
        return json(response, {});
      }
      if (action === 'feedback' && method === 'PATCH' && user.role === 'admin') {
        if (!canEditFeedback(user, current)) throw new Problem(409, 'Группа закрыта для правки пометок.');
        const { revision, images, note } = await body(request, 12 * 1024 * 1024);
        if (revision !== current.revision) throw new Problem(409, 'Группа изменилась. Открой её заново.');
        if (typeof note !== 'string' || note.length > 1000) throw new Problem(400, 'Общее замечание должно быть до 1000 символов.');
        const prepared = updateFeedback(meta, reviewOf(current), dataOf(current), images);
        const saved = store.writeFeedback(current, user, JSON.stringify(prepared), note.trim());
        return json(response, { revision: saved.revision });
      }
      const work = context(user, current);
      if (method === 'GET' && !action && (work.writable || work.readOnly || current.status === 'submitted')) {
        if (work.writable && current.status === 'returned' && user.role === 'annotator') {
          store.startRework(id, user.id);
          return json(response, context(user, store.group(id)));
        }
        if (work.review) {
          const rows = db.prepare('SELECT scene_id, sum(ms) AS ms FROM scene_work_time WHERE group_id=? AND owner=? GROUP BY scene_id').all(id, current.owner);
          work.sceneTime = Object.fromEntries(rows.map(row => [row.scene_id, row.ms]));
        }
        return json(response, work);
      }
      if (action === 'time' && method === 'POST') {
        if (user.role !== 'annotator' || !work.writable) throw new Problem(403, 'Группа закрыта для разметки.');
        const { run, frames } = await body(request, 4096);
        if (typeof run !== 'string' || !/^[0-9a-f-]{36}$/.test(run) || !Array.isArray(frames) ||
          frames.length > meta.images.length || frames.some(frame => !meta.images.some(scene => scene.id === frame?.id) ||
            !Number.isInteger(frame.ms) || frame.ms < 1 || frame.ms > 8 * 60 * 60 * 1000)) {
          throw new Problem(400, 'Некорректные данные времени снимка.');
        }
        store.transaction(() => {
          const live = store.group(id);
          if (live.owner !== user.id || !['working', 'returned'].includes(live.status)) {
            throw new Problem(403, 'Группа закрыта для разметки.');
          }
          if (live.status === 'returned' && frames.length) store.startRework(id, user.id);
          const put = db.prepare(`INSERT INTO scene_work_time(group_id,owner,scene_id,run,ms) VALUES(?,?,?,?,?)
            ON CONFLICT(group_id,owner,scene_id,run) DO UPDATE SET ms=max(ms,excluded.ms)`);
          for (const frame of frames) put.run(id, user.id, frame.id, run, frame.ms);
        });
        return json(response, {});
      }
      if (!work.writable) throw new Problem(403, 'Группа закрыта для правок.');
      if (!['draft', 'submit', 'review'].includes(action) || method !== 'PUT') throw new Problem(404, 'Действие не найдено.');
      const input = await body(request, 12 * 1024 * 1024);
      if (input.revision !== current.revision) throw new Problem(409, 'Группа изменилась в другом окне. Открой её заново.');
      if (action === 'submit' && work.review || action === 'review' && !work.review) throw new Problem(403, 'Действие недоступно.');
      if (action === 'review' && !['accepted', 'returned'].includes(input.verdict)) throw new Problem(400, 'Выбери решение по группе.');
      const accepted = work.rework ? acceptedFrames(current) : new Map();
      if (accepted.size && Array.isArray(input.annotations?.images)) {
        input.annotations.images = [...input.annotations.images.filter(item => !accepted.has(item?.id)), ...structuredClone([...accepted.values()])];
      }
      const normalized = input.annotations?.images?.length === 0 && action === 'draft' && !work.review
        ? annotationBundle(meta, []) : normalize(meta, input.annotations, work.review, action === 'submit', accepted);
      const serialized = JSON.stringify(normalized);
      const saved = work.review ? { review: serialized } : { draft: serialized };
      if (action === 'submit') {
        const carriedReview = accepted.size ? JSON.stringify(annotationBundle(meta,
          normalized.images.map(item => accepted.get(item.id) ?? item), true)) : null;
        Object.assign(saved, { status: 'submitted', review: carriedReview, note: '', kind: 'submitted' });
      }
      if (action === 'review') {
        const note = typeof input.note === 'string' ? input.note.trim() : '';
        if (note.length > 1000 || input.verdict === 'returned' && !note) throw new Problem(400, 'Впиши замечание к группе до 1000 символов.');
        const rewardScenes = normalized.images.filter(item => item.qa_review?.status === 'accepted').map(item => item.id);
        const allAccepted = rewardScenes.length === meta.images.length;
        if (input.verdict === 'accepted' && !allAccepted) {
          throw new Problem(400, 'Сначала прими каждый снимок в редакторе проверки.');
        }
        if (input.verdict === 'returned' && allAccepted) throw new Problem(400, 'Все снимки приняты. Нажми «Принять группу».');
        Object.assign(saved, { status: input.verdict, note, kind: input.verdict, rewardScenes });
        if (input.verdict === 'returned') {
          // Keep reviewer corrections when the group reopens for its annotator.
          const returned = structuredClone(normalized);
          for (const item of returned.images) if (item.qa_review?.status !== 'accepted') item.reviewed = false;
          saved.draft = JSON.stringify(normalize(meta, returned, false));
        }
      }
      const updated = store.writeGroup(current, user, saved);
      return json(response, { revision: updated.revision, status: updated.status });
    }
    if (section === 'exports' && canReview(user) && method === 'GET') {
      const row = store.group(id);
      if (!row || row.status !== 'accepted') throw new Problem(404, 'Группа ещё не принята.');
      if (row.practice) throw new Problem(404, 'Учебная группа не входит в рабочую выгрузку.');
      response.setHeader('Content-Disposition', `attachment; filename="agrovision_review_${row.id}.json"`);
      return json(response, reviewOf(row));
    }
    if (section === 'quick') {
      if (user.role === 'annotator' && !user.trained) throw new Problem(403, 'Сначала пройди обучение.');
      if (method === 'GET') {
        return json(response, { catalog: { ...catalog.quick, frames: Object.fromEntries([...quickByScene].map(([scene, frame]) =>
          [scene, { ...frame, image: `/api/image/quick/${encodeURIComponent(scene)}` }])) },
        answers: db.prepare('SELECT data FROM quick_answers WHERE user_id=?').all(user.id).map(row => JSON.parse(row.data)) });
      }
      if (method === 'PUT') {
        const data = await body(request, 8_000_000);
        try { restoreAnswers(data, catalog.quick); } catch (error) { throw new Problem(400, error.message); }
        if (data.answers.length > 30000) throw new Problem(400, 'Слишком много ответов.');
        const insert = db.prepare('INSERT INTO quick_answers VALUES (?,?,?) ON CONFLICT(user_id,question) DO UPDATE SET data=excluded.data');
        store.transaction(() => data.answers.forEach(row => insert.run(user.id, row.id, JSON.stringify(row))));
        return json(response, {});
      }
    }
    if (section === 'image' && method === 'GET') {
      if (id === 'quick' && (canReview(user) || user.trained) && quickByScene.has(action)) return serve(response, path.join(runtime, 'quick', quickByScene.get(action).image));
      if (id === 'groups') {
        const group = getMeta(action);
        context(user, store.group(group.id));
        const frame = group.images.find(item => item.id === asset);
        if (frame) return serve(response, path.join(runtime, 'images', group.id, frame.image));
      }
    }
    throw new Problem(404, 'Действие не найдено.');
  }

  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    try {
      const url = new URL(request.url, 'http://localhost');
      const remoteOrigin = request.headers.origin;
      if (url.pathname.startsWith('/api/')) {
        const same = remoteOrigin && ["http://", "https://"].some(scheme => remoteOrigin === scheme + request.headers.host);
        if (remoteOrigin && !same && !origins.includes(remoteOrigin)) throw new Problem(403, 'Этот адрес сайта не разрешён.');
        if (remoteOrigin) {
          response.setHeader('Vary', 'Origin');
          response.setHeader('Access-Control-Allow-Origin', remoteOrigin);
          response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
          response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        }
        if (request.method === 'OPTIONS') { response.writeHead(204); return response.end(); }
        return await route(request, response, url);
      }
      if (request.method !== 'GET') throw new Problem(405, 'Метод недоступен.');
      if (url.pathname === '/api-config.js') { response.writeHead(200, { 'Content-Type': 'text/javascript' }); return response.end('window.AGRO_API = "";'); }
      const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const target = path.resolve(root, '.' + relative);
      if (!target.startsWith(root + path.sep)) throw new Problem(404, 'Страница не найдена.');
      response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
      return serve(response, target);
    } catch (error) {
      if (error instanceof Problem) return json(response, { error: error.message }, error.status);
      console.error(error);
      return json(response, { error: 'Ошибка сервера. Попробуй ещё раз.' }, 500);
    }
  });
  return { server, store };
}

if (require.main === module) {
  const runtime = path.resolve(process.env.AGRO_RUNTIME || 'runtime');
  const { server, store } = createServer({ runtime, origins: (process.env.AGRO_ORIGINS || '').split(',').filter(Boolean),
    trustCloudflare: process.env.AGRO_TRUST_CF_PROXY === '1' });
  if (process.argv[2] === 'init-admin') {
    if (store.db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) throw Error('The initial administrator already exists.');
    const generated = process.argv[5] === '--generated';
    const password = generated ? undefined : fs.readFileSync(0, 'utf-8').trim();
    if (!generated && !password) throw Error('An initial administrator password is required.');
    const credentials = store.addUser({ login: process.argv[3], name: process.argv[4], role: 'admin' }, password);
    console.log(generated ? credentials.temporary : 'Administrator account created.');
  } else {
    const host = process.env.AGRO_BIND || '127.0.0.1';
    server.listen(Number(process.env.PORT || 8787), host, () => console.log('AgroVision annotation API is ready.'));
  }
}

module.exports = { createServer, annotationBundle, prepareImport };
