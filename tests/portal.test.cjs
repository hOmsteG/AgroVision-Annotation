const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, annotationBundle } = require('../server/server.cjs');

const contour = { label: 'field', clipped: false, points: [[10, 10], [190, 10], [190, 190], [10, 190]] };
const entry = id => ({ id, reviewed: true, no_visible_fields: false, polygons: [structuredClone(contour)] });
const coveredEntry = (id, right = 300) => ({ ...entry(id), polygons: [
  { label: 'field', clipped: true, points: [[0, 0], [right, 0], [right, 300], [0, 300]] }
] });
const meta = (id, image) => ({ id, name: `Группа ${id}`, package: 'pack', images: [{ id: image, width: 300, height: 300 }] });
const practice = { ...meta('test-01', 'TEST01'), name: 'Тестовая группа', package: 'practice', practice: true };
const workGroup = meta('01-02', 'S011');
workGroup.images.push({ id: 'S012', width: 300, height: 300 });
const capPool = Array.from({ length: 6 }, (_, index) => meta('02-0' + (index + 1), 'CAP' + (index + 1)));
const partialGroup = meta('03-01', 'PART1');
partialGroup.images.push({ id: 'PART2', width: 300, height: 300 });
const retired = { ...meta('00-01', 'OLD01'), package: 'retired', retired: true };
const groups = [meta('01-01', 'S001'), workGroup, meta('01-03', 'S021'), meta('01-04', 'S031'), practice, ...capPool, partialGroup, retired];
const catalog = { groups, quick: { id: 'beta', frames: {}, tasks: [{ id: 'q1', scene: 'X', kind: 'cover', box: [1, 1, 10, 10] }] } };
const course = { id: 'course', lessons: [{ id: 'T01', title: 'Поле', expected: [contour] }] };
const password = 'test-portal-passphrase';

test('the private training archive returns image pairs and separates training and validation', async () => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'agrovision-archive-test-'));
  const folder = path.join(runtime, 'training-archive');
  const id = 'a'.repeat(32);
  fs.mkdirSync(path.join(folder, id), { recursive: true });
  fs.writeFileSync(path.join(folder, id, 'original.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(folder, id, 'annotated.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(folder, id, 'thumbnail.jpg'), Buffer.from([0xff, 0xd8, 0, 0xff, 0xd9]));
  fs.writeFileSync(path.join(folder, 'index.json'), JSON.stringify({ scenes: [
    { id, name: 'S401', collection: 'manual', runs: ['fit'], roles: ['train'] },
    { id: 'b'.repeat(32), name: 'S402', collection: 'other', runs: ['fit'], roles: ['validation'] },
  ] }));
  const { server, store } = createServer({ runtime, catalog, course, database: ':memory:' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  try {
    store.addUser({ login: 'admin', name: 'Admin', role: 'admin' }, password);
    const login = await fetch(base + 'login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password }) });
    const { token } = await login.json();
    const headers = { Authorization: 'Bearer ' + token };
    const result = await (await fetch(base + 'training-archive?role=validation', { headers })).json();
    assert.equal(result.total, 1);
    assert.deepEqual(result.counts, { scenes: 2, train: 1, validation: 1, test: 0 });
    assert.equal(result.items[0].name, 'S402');
    assert.deepEqual(result.collections, ['manual', 'other']);
    const manual = await (await fetch(base + 'training-archive?collection=manual', { headers })).json();
    assert.equal(manual.total, 1);
    assert.equal(manual.items[0].name, 'S401');
    assert.equal((await fetch(base + 'training-archive/' + id + '/original')).status, 401);
    assert.equal((await fetch(base + 'training-archive/' + id + '/thumbnail')).status, 401);
    const thumbnail = await fetch(base + 'training-archive/' + id + '/thumbnail', { headers });
    assert.equal(thumbnail.status, 200);
    assert.equal((await thumbnail.arrayBuffer()).byteLength, 5);
    for (const kind of ['original', 'annotated']) {
      const response = await fetch(base + 'training-archive/' + id + '/' + kind, { headers });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/jpeg');
      assert.equal((await response.arrayBuffer()).byteLength, 4);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.db.close();
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('training, exclusive groups, drafts and review through the authenticated API', async () => {
  const { server, store } = createServer({ runtime: '.', catalog, course, database: ':memory:', origins: ['https://example.test'] });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, { token, body, method = 'GET', headers = {}, status = 200 } = {}) {
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + '/api/' + path, { method, headers, body: body && JSON.stringify(body) });
    const json = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(json)}`);
    return json;
  }
  const logIn = (login, pass = password) => call('login', { method: 'POST', body: { login, password: pass } });
  const add = (token, login, role) => call('accounts', { token, method: 'POST', body: { login, role, name: login }, status: 201 });
  async function user(token, login, role) {
    const created = await add(token, login, role);
    const session = await logIn(login, created.temporary);
    assert.equal(session.user.change_password, 1);
    assert.equal((await call('session', { token: session.token })).change_password, 1);
    await call('groups', { token: session.token, status: 403 });
    await call('password', { token: session.token, method: 'POST', body: { password } });
    return session.token;
  }
  try {
    store.addUser({ login: 'admin', name: 'Admin', role: 'admin' }, password);
    const admin = (await logIn('admin')).token;
    const worker = await user(admin, 'worker', 'annotator');
    const second = await user(admin, 'second', 'annotator');
    const supervisor = await user(admin, 'reviewer', 'reviewer');
    await call('session', { status: 401 });
    assert.equal((await call('session', { token: admin })).login, 'admin');
    await call('groups', { status: 401 });
    await call('groups', { token: admin, headers: { Origin: 'https://other.test' }, status: 403 });
    await call('accounts', { token: worker, status: 404 });
    await call('training-archive', { status: 401 });
    await call('training-archive', { token: worker, status: 403 });
    await call('training-archive', { token: supervisor, status: 403 });
    assert.deepEqual(await call('training-archive', { token: admin }), { items: [], total: 0 });
    await call('groups/01-01/claim', { token: worker, method: 'POST', status: 403 });
    await call('quick', { token: worker, status: 403 });
    await call('training', { token: worker, method: 'POST', body: { annotations: {} }, status: 400 });
    for (const token of [worker, second]) {
      const result = await call('training', { token, method: 'POST', body: { annotations: { T01: entry('T01') } } });
      assert.equal(result.trained, 1);
    }
    assert(!(await call('groups', { token: worker })).some(group => group.id === retired.id));
    await call(`groups/${retired.id}/claim`, { token: worker, method: 'POST', status: 404 });
    await call('groups/import', { token: worker, method: 'POST', status: 400,
      body: annotationBundle(retired, [entry('OLD01')]) });
    assert.equal(store.group(retired.id).status, 'available');
    const one = await call('groups/01-01/claim', { token: worker, method: 'POST' });
    const firstClock = { run: '5b97c49a-2f5f-43fe-a784-427f38ac9c94', frames: [{ id: 'S001', ms: 2100 }] };
    assert.equal(one.sceneTime, undefined);
    await call('groups/01-01/time', { token: second, method: 'POST', body: firstClock, status: 403 });
    await call('groups/01-01/time', { token: worker, method: 'POST', body: {
      ...firstClock, frames: [{ id: 'S011', ms: 2100 }] }, status: 400 });
    await call('groups/01-01/time', { token: worker, method: 'POST', body: firstClock });
    await call('groups/01-01/time', { token: worker, method: 'POST', body: {
      ...firstClock, frames: [{ id: 'S001', ms: 1100 }] } });
    await call('groups/01-01/claim', { token: second, method: 'POST', status: 409 });
    await call('groups/01-01', { token: second, status: 403 });
    const frameWithLandCover = coveredEntry('S001', 285);
    frameWithLandCover.polygons.push(
      { label: 'meadow', clipped: true, points: [[285, 0], [293, 0], [293, 300], [285, 300]] },
      { label: 'mountain', clipped: true, points: [[293, 0], [296, 0], [296, 300], [293, 300]] },
      { label: 'railway', clipped: true, points: [[298, 0], [298, 300]], stroke_width: 3 }
    );
    const oldJson = annotationBundle(groups[0], [frameWithLandCover]);
    const revised = await call('groups/01-01/draft', { token: worker, method: 'PUT', body: { revision: one.revision, annotations: oldJson } });
    await call('groups/01-01/draft', { token: worker, method: 'PUT', body: { revision: one.revision, annotations: oldJson }, status: 409 });
    const insufficient = await call('groups/01-01/submit', { token: worker, method: 'PUT', body: {
      revision: revised.revision, annotations: annotationBundle(groups[0], [coveredEntry('S001', 269.99)]) }, status: 400 });
    assert.match(insufficient.error, /минимум 90%.*S001 \(89,9%\)/);
    assert.equal(store.group('01-01').status, 'working');
    await call('groups/01-01/submit', { token: worker, method: 'PUT', body: { revision: revised.revision, annotations: oldJson } });
    await call('groups/01-01/draft', { token: worker, method: 'PUT', status: 403 });
    assert.equal((await call('notifications', { token: supervisor }))[0].kind, 'submitted');
    await call('exports/01-01', { token: supervisor, status: 404 });
    let review = await call('groups/01-01', { token: supervisor });
    assert.equal(review.review, true);
    assert.deepEqual(review.sceneTime, { S001: 2100 });
    await call('groups/01-01/time', { token: worker, method: 'POST', body: firstClock, status: 403 });
    const reviewed = structuredClone(oldJson);
    reviewed.images[0].polygons[0].points[1] = [280, 2];
    reviewed.images[0].review_marks = [[[10, 10], [40, 40]]];
    reviewed.images[0].review_mark_widths = [2];
    reviewed.images[0].review_mark_kinds = ['arrow'];
    reviewed.images[0].review_text_notes = [{ point: [40, 40], text: 'Сверь границу' }];
    reviewed.images[0].qa_review = { status: 'changes_requested', note: 'Проверь угол.' };
    await call('groups/01-01/review', { token: supervisor, method: 'PUT', body: {
      revision: review.revision, annotations: reviewed, verdict: 'accepted' }, status: 400 });
    await call('groups/01-01/review', { token: supervisor, method: 'PUT', body: {
      revision: review.revision, annotations: reviewed, verdict: 'returned', note: 'Проверь угол.' } });
    const editable = await call('groups/01-01', { token: admin });
    assert.equal(editable.canEditFeedback, true);
    assert.deepEqual(editable.annotations.images[0].review_mark_kinds, ['arrow']);
    assert.equal(editable.annotations.images[0].polygons[1].label, 'meadow');
    assert.equal(editable.annotations.images[0].polygons[2].label, 'mountain');
    assert.deepEqual(editable.annotations.images[0].polygons[3], frameWithLandCover.polygons[3]);
    const movedNotes = [{ point: [45, 50], text: 'Сверь границу' }];
    const feedback = { revision: editable.revision, note: '', images: [{ id: 'S001', review_marks: [[[10, 10], [30, 60]]],
      review_mark_widths: [3], review_mark_kinds: ['arrow'], review_text_notes: movedNotes, comment: 'Уточни границу.', polygons: [] }] };
    await call('groups/01-01/feedback', { token: supervisor, method: 'PATCH', body: feedback, status: 403 });
    await call('groups/01-01/feedback', { token: admin, method: 'PATCH', body: feedback });
    await call('groups/01-01/feedback', { token: admin, method: 'PATCH', body: feedback, status: 409 });
    const rework = await call('groups/01-01', { token: worker });
    assert.equal(rework.status, 'returned');
    assert.equal(rework.annotations.images[0].reviewed, false);
    assert.equal(rework.annotations.images[0].feedback_note, 'Уточни границу.');
    assert.deepEqual(rework.annotations.images[0].review_mark_widths, [3]);
    assert.deepEqual(rework.annotations.images[0].review_mark_kinds, ['arrow']);
    assert.deepEqual(rework.annotations.images[0].review_marks, [[[10, 10], [30, 60]]]);
    assert.deepEqual(rework.annotations.images[0].review_text_notes, movedNotes);
    assert.equal(rework.sceneTime, undefined);
    assert.deepEqual(rework.annotations.images[0].polygons[0].points[1], [280, 2]);
    const returnedView = await call('groups/01-01', { token: admin });
    assert.equal(returnedView.readOnly, true);
    assert.equal(returnedView.canEditFeedback, false);
    assert.equal(returnedView.sceneTime, undefined);
    assert.equal(returnedView.writable, false);
    assert.equal(returnedView.note, '');
    assert.deepEqual(returnedView.annotations.images[0].polygons, reviewed.images[0].polygons);
    await call('groups/01-01/feedback', { token: admin, method: 'PATCH', body: { ...feedback, revision: returnedView.revision }, status: 409 });
    for (const action of ['draft', 'submit', 'review']) await call('groups/01-01/' + action, { token: admin, method: 'PUT', status: 403 });
    await call('groups/01-01', { token: second, status: 403 });
    await call('groups/01-01/time', { token: worker, method: 'POST', body: {
      ...firstClock, run: '7bc202cb-89e6-4fce-af86-3a469ba1f13d', frames: [{ id: 'S001', ms: 1250 }] } });
    rework.annotations.images[0].reviewed = true;
    await call('groups/01-01/submit', { token: worker, method: 'PUT', body: { revision: rework.revision, annotations: rework.annotations } });
    review = await call('groups/01-01', { token: supervisor });
    assert.deepEqual(review.sceneTime, { S001: 3350 });
    assert.equal(review.annotations.images[0].review_mark_kinds, undefined);
    reviewed.images[0].qa_review = { status: 'accepted', note: '' };
    await call('groups/01-01/review', { token: supervisor, method: 'PUT', body: { revision: review.revision, annotations: reviewed, verdict: 'accepted' } });
    assert(!(await call('groups', { token: worker })).some(group => group.id === '01-01'));
    const exported = await call('exports/01-01', { token: admin });
    assert.equal(exported.workflow, 'independent_review');
    assert.equal(exported.images[0].qa_review.status, 'accepted');
    assert.equal(exported.images[0].polygons[2].label, 'mountain');
    assert.deepEqual(exported.images[0].polygons[3], frameWithLandCover.polygons[3]);
    assert.equal(exported.sceneTime, undefined);
    const acceptedView = await call('groups/01-01', { token: admin });
    assert.equal(acceptedView.readOnly, true);
    assert.equal(acceptedView.writable, false);
    assert.deepEqual(acceptedView.annotations, exported);
    await call('groups/01-01/draft', { token: admin, method: 'PUT', status: 403 });
    await call('groups/01-01', { token: worker, status: 403 });
    assert.equal((await call('notifications', { token: worker }))[0].kind, 'accepted');
    const uploaded = await call('groups/import', { token: worker, method: 'POST', body: annotationBundle(groups[1], [entry('S011')]) });
    assert.equal(uploaded.id, '01-02');
    assert.equal((await call('groups/01-02', { token: worker })).annotations.images[0].id, 'S011');
    const newFrame = annotationBundle(groups[1], [entry('S012')]);
    await call('groups/import?group=01-03', { token: worker, method: 'POST', body: newFrame, status: 400 });
    await call('groups/import?group=01-02', { token: second, method: 'POST', body: newFrame, status: 409 });
    await call('groups/import?group=01-02', { token: worker, method: 'POST', body: newFrame });
    assert.deepEqual((await call('groups/01-02', { token: worker })).annotations.images.map(item => item.id), ['S011', 'S012']);
    const answers = { schema: 'agrovision-quick-labels-v1', package_id: catalog.quick.id, pack: 5,
      answers: [{ ...catalog.quick.tasks[0], answer: 'field' }] };
    await call('quick', { token: worker, method: 'PUT', body: answers });
    assert.deepEqual((await call('quick', { token: worker })).answers, answers.answers);

    const testGroup = (await call('groups', { token: second })).find(group => group.id === practice.id);
    assert.equal(testGroup.status, 'available');
    assert.equal(testGroup.practice, true);
    const testDraft = await call('groups/test-01/claim', { token: second, method: 'POST' });
    const testAnnotations = annotationBundle(practice, [coveredEntry('TEST01')]);
    await call('groups/test-01/submit', { token: second, method: 'PUT', body: { revision: testDraft.revision, annotations: testAnnotations } });
    const testReview = await call('groups/test-01', { token: supervisor });
    testAnnotations.images[0].qa_review = { status: 'accepted', note: '' };
    await call('groups/test-01/review', { token: supervisor, method: 'PUT', body: {
      revision: testReview.revision, annotations: testAnnotations, verdict: 'accepted' } });
    assert(!(await call('groups', { token: second })).some(group => group.id === practice.id));
    await call('exports/test-01', { token: admin, status: 404 });
    const notifications = await call('notifications?summary=1', { token: worker });
    assert.equal(notifications.unread, 2);
    assert.deepEqual(notifications.items.map(item => item.kind), ['accepted', 'returned']);
    await call('notifications', { token: worker, method: 'POST' });
    assert.equal((await call('notifications?summary=1', { token: worker })).unread, 0);

    await add(admin, 'offline', 'annotator');
    await call('groups/01-03/claim', { token: second, method: 'POST' });
    const previousWork = [
      { id: '01-04', login: 'offline', annotations: annotationBundle(groups[3], [entry('S031')]) },
      { id: '01-03', login: 'offline', annotations: annotationBundle(groups[2], [
        { id: 'S021', reviewed: false, no_visible_fields: false, polygons: [] }
      ]) },
    ];
    assert.throws(() => store.receivePastWork('admin', previousWork), { status: 409 });
    assert.equal(store.group('01-04').status, 'available');
    previousWork[1].emptyReservation = 'second';
    store.receivePastWork('admin', previousWork);
    assert(!(await call('groups', { token: second })).some(group => ['01-03', '01-04'].includes(group.id)));
    for (const id of ['01-03', '01-04']) {
      const item = (await call('groups', { token: supervisor })).find(group => group.id === id);
      assert.equal(item.status, 'submitted');
      assert.equal(item.owner, 'offline');
    }
    const incomplete = await call('groups/01-03', { token: supervisor });
    assert.deepEqual(incomplete.sceneTime, {});
    assert.equal(incomplete.annotations.images[0].reviewed, false);
    await call('groups/01-03/review', { token: supervisor, method: 'PUT', body: {
      revision: incomplete.revision, annotations: incomplete.annotations, verdict: 'accepted' }, status: 400 });
    assert.deepEqual((await call('notifications', { token: supervisor })).slice(0, 2).map(item => item.group_id), ['01-03', '01-04']);
    const removable = await user(admin, 'removable', 'annotator');
    const { id } = await call('session', { token: removable });
    await call('accounts/' + id, { token: worker, method: 'DELETE', body: { login: 'removable' }, status: 404 });
    await call('accounts/' + id, { token: admin, method: 'DELETE', body: { login: 'wrong' }, status: 400 });
    const adminAccount = await call('session', { token: admin });
    await call('accounts/' + adminAccount.id, { token: admin, method: 'DELETE', body: { login: 'admin' }, status: 409 });
    const workerAccount = await call('session', { token: worker });
    await call('accounts/' + workerAccount.id, { token: admin, method: 'DELETE', body: { login: 'worker' }, status: 409 });
    await call('groups/01-02/time', { token: worker, method: 'POST', body: { ...firstClock, frames: [{ id: 'S011', ms: 3200 }] } });
    await call('groups/01-02/release', { token: admin, method: 'POST', body: { name: 'wrong' }, status: 400 });
    assert.equal(store.group('01-02').status, 'working');
    await call('groups/01-02/release', { token: admin, method: 'POST', body: { name: workerAccount.name } });
    assert.equal(store.group('01-02').status, 'available');
    assert.equal(store.db.prepare("SELECT count(*) AS count FROM scene_work_time WHERE group_id='01-02'").get().count, 0);
    const claims = await Promise.all(capPool.map(group => fetch(`${base}/api/groups/${group.id}/claim`, {
      method: 'POST', headers: { Authorization: `Bearer ${worker}` }
    })));
    assert.deepEqual(claims.map(result => result.status).sort(), [200, 200, 200, 200, 200, 409]);
    const owned = capPool.filter((_, index) => claims[index].ok);
    const blocked = capPool.find((_, index) => !claims[index].ok);
    assert.equal((await call('groups', { token: worker })).filter(group => group.status === 'working').length, 5);
    const first = owned[0];
    const exact = annotationBundle(first, [coveredEntry(first.images[0].id, 270)]);
    await call('groups/' + first.id + '/submit', { token: worker, method: 'PUT', body: {
      revision: store.group(first.id).revision, annotations: exact } });
    await call('groups/' + blocked.id + '/claim', { token: worker, method: 'POST', status: 409 });
    await call('groups/' + owned[1].id + '/release', { token: admin, method: 'POST', body: { name: workerAccount.name } });
    await call('groups/' + blocked.id + '/claim', { token: worker, method: 'POST' });

    const partialPath = 'groups/' + partialGroup.id;
    const secondAccount = await call('session', { token: second });
    assert.equal(secondAccount.balance, 0, 'Practice must not award seeds');
    const partialClaim = await call(partialPath + '/claim', { token: second, method: 'POST' });
    const meadow = coveredEntry('PART1', 277);
    meadow.polygons[0].label = 'meadow';
    const belowMinimum = coveredEntry('PART1', 269);
    belowMinimum.polygons[0].label = 'meadow';
    const twoScenes = annotationBundle(partialGroup, [meadow, coveredEntry('PART2')]);
    await call(partialPath + '/submit', { token: second, method: 'PUT', body: {
      revision: partialClaim.revision, annotations: annotationBundle(partialGroup, [belowMinimum, coveredEntry('PART2')]) }, status: 400 });
    await call(partialPath + '/submit', { token: second, method: 'PUT', body: { revision: partialClaim.revision, annotations: twoScenes } });
    const firstReview = await call(partialPath, { token: supervisor });
    const decisions = structuredClone(firstReview.annotations);
    decisions.images[0].qa_review = { status: 'accepted', note: '' };
    decisions.images[1].qa_review = { status: 'changes_requested', note: 'Уточни поле.' };
    await call(partialPath + '/review', { token: supervisor, method: 'PUT', body: {
      revision: firstReview.revision, annotations: decisions, verdict: 'returned', note: 'Доработай второй снимок.' } });
    assert.equal((await call('session', { token: second })).balance, 20);
    const partialRework = await call(partialPath, { token: second });
    assert.deepEqual(partialRework.acceptedIds, ['PART1']);
    assert.equal(partialRework.annotations.images.find(item => item.id === 'PART2').reviewed, false);
    const corrected = annotationBundle(partialGroup, [entry('PART1'), coveredEntry('PART2')]);
    await call(partialPath + '/submit', { token: second, method: 'PUT', body: { revision: partialRework.revision, annotations: corrected } });
    const finalReview = await call(partialPath, { token: supervisor });
    const firstScene = finalReview.annotations.images.find(item => item.id === 'PART1');
    assert.deepEqual(firstScene.polygons, meadow.polygons);
    assert.equal(firstScene.no_visible_fields, false);
    assert.equal(firstScene.qa_review.status, 'accepted');
    finalReview.annotations.images.find(item => item.id === 'PART2').qa_review = { status: 'accepted', note: '' };
    await call(partialPath + '/review', { token: supervisor, method: 'PUT', body: {
      revision: finalReview.revision, annotations: finalReview.annotations, verdict: 'accepted', note: '' } });
    assert.equal((await call('session', { token: second })).balance, 40);
    const wallet = 'accounts/' + secondAccount.id + '/balance';
    assert.equal((await call(wallet, { token: admin, method: 'PATCH', body: { operation: 'add', amount: 5 } })).balance, 45);
    assert.equal((await call(wallet, { token: admin, method: 'PATCH', body: { operation: 'subtract', amount: 20 } })).balance, 25);
    await call(wallet, { token: admin, method: 'PATCH', body: { operation: 'subtract', amount: 26 }, status: 400 });
    assert.equal((await call(wallet, { token: admin, method: 'PATCH', body: { operation: 'set', amount: 60 } })).balance, 60);
    assert.equal((await call('notifications?summary=1', { token: second })).balance, 60);
    await call('accounts/' + id, { token: admin, method: 'DELETE', body: { login: 'removable' } });
    assert(!(await call('accounts', { token: admin })).some(account => account.id === id));
    await call('session', { token: removable, status: 401 });
    assert.notEqual((await add(admin, 'removable', 'annotator')).user.id, id);
    await call('logout', { token: admin, method: 'POST' });
    await call('session', { token: admin, status: 401 });
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.db.close();
  }
});
