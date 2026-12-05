const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const destination = process.argv[2];
if (!destination) {
  console.error('Usage: node scripts/export_approved.cjs DIRECTORY');
  process.exit(2);
}
const database = path.join(process.env.AGRO_RUNTIME || 'runtime', 'portal.db');
const db = new DatabaseSync(database, { readOnly: true });
try {
  const hasPractice = db.prepare('PRAGMA table_info(groups)').all().some(column => column.name === 'practice');
  const rows = db.prepare(`SELECT id, review FROM groups WHERE status='accepted'${hasPractice ? ' AND practice=0' : ''} ORDER BY id`).all();
  fs.mkdirSync(destination, { recursive: true });
  let added = 0;
  for (const row of rows) {
    if (!/^\d{2,}-\d{2,}$/.test(row.id)) throw Error('Invalid group identifier in database');
    const target = path.join(destination, `agrovision_review_${row.id}.json`);
    if (fs.existsSync(target)) {
      if (fs.readFileSync(target, 'utf8').trim() !== row.review) throw Error('Existing file differs: ' + target);
      continue;
    }
    fs.writeFileSync(target, row.review + '\n', { encoding: 'utf8', flag: 'wx' });
    added++;
  }
  console.log(`${added} new approved groups written, ${rows.length} total approved.`);
} finally { db.close(); }
