const fs = require('node:fs');
const path = require('node:path');
const { prepareImport } = require('../server/server.cjs');
const { openStore } = require('../server/store.cjs');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const runtime = process.env.AGRO_RUNTIME || 'runtime';
const catalog = readJson(path.join(runtime, 'catalog.json'));
const { admin, entries } = readJson(0);
if (typeof admin !== 'string' || !Array.isArray(entries) || !entries.length) {
  throw new Error('Укажи администратора и список работ.');
}
const prepared = entries.map(({ id, login, file, emptyReservation }) => {
  if (typeof id !== 'string' || typeof login !== 'string' || typeof file !== 'string' ||
    emptyReservation !== undefined && typeof emptyReservation !== 'string') throw new Error('Проверь параметры загрузки группы.');
  const { group, annotations } = prepareImport(catalog.groups, readJson(file));
  if (group.id !== id || group.practice) throw new Error(`Файл не соответствует рабочей группе ${id}.`);
  const images = new Map(annotations.images.map(item => [item.id, item]));
  annotations.images = group.images.map(({ id }) => images.get(id) ?? {
    id, reviewed: false, no_visible_fields: false, polygons: []
  });
  return { id, login, annotations, emptyReservation };
});
if (new Set(prepared.map(item => item.id)).size !== prepared.length) throw new Error('Группа встречается в списке дважды.');

const store = openStore(path.join(runtime, 'portal.db'), catalog);
try {
  const results = store.receivePastWork(admin, prepared);
  for (const item of results) {
    const group = catalog.groups.find(group => group.id === item.id);
    console.log(`${group.name} · ${item.login} · На проверке · ${item.reviewed}/${group.images.length} отмечены готовыми`);
  }
} finally { store.db.close(); }
