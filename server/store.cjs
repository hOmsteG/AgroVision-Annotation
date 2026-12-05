const { DatabaseSync } = require('node:sqlite');
const { createHash, randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const ROLES = ['admin', 'reviewer', 'annotator'];
const MAX_ACTIVE_GROUPS = 5;
const SESSION_MS = 8 * 60 * 60 * 1000;
const hashToken = token => createHash('sha256').update(token).digest('hex');
const passwordOptions = { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 };

function encodePassword(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64, passwordOptions).toString('hex');
}

function verifyPassword(password, hash) {
  const candidate = encodePassword(password, hash.split(':')[0]);
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(hash));
}

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function openStore(path, catalog) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
      active INTEGER NOT NULL, password TEXT NOT NULL, change_password INTEGER NOT NULL,
      trained INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, user_id INTEGER REFERENCES users, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY, owner INTEGER REFERENCES users, status TEXT NOT NULL DEFAULT 'available',
      revision INTEGER NOT NULL DEFAULT 0, draft TEXT, review TEXT, note TEXT NOT NULL DEFAULT '', updated INTEGER,
      past_submission INTEGER NOT NULL DEFAULT 0 CHECK (past_submission IN (0,1)),
      rework_started INTEGER NOT NULL DEFAULT 0 CHECK (rework_started IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, group_id TEXT REFERENCES groups, actor INTEGER REFERENCES users,
      kind TEXT NOT NULL, data TEXT, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY, receiver INTEGER REFERENCES users, kind TEXT NOT NULL,
      group_id TEXT REFERENCES groups, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS quick_answers (
      user_id INTEGER REFERENCES users, question TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(user_id, question)
    );
    CREATE TABLE IF NOT EXISTS scene_work_time (
      group_id TEXT REFERENCES groups, owner INTEGER REFERENCES users, scene_id TEXT NOT NULL,
      run TEXT NOT NULL, ms INTEGER NOT NULL, PRIMARY KEY(group_id,owner,scene_id,run)
    );
    CREATE TABLE IF NOT EXISTS balance_entries (
      id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, delta INTEGER NOT NULL,
      kind TEXT NOT NULL, group_id TEXT REFERENCES groups, scene_id TEXT, actor INTEGER REFERENCES users, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS balance_by_owner ON balance_entries(owner);
    CREATE UNIQUE INDEX IF NOT EXISTS one_scene_reward ON balance_entries(owner,group_id,scene_id) WHERE kind='reward';
    CREATE TABLE IF NOT EXISTS payout_requests (
      id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, amount INTEGER NOT NULL CHECK(amount > 0),
      method TEXT NOT NULL CHECK(method IN ('sbp','card')), last_digits TEXT NOT NULL, details BLOB,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','paid','rejected')),
      processor INTEGER REFERENCES users, ledger_entry INTEGER UNIQUE REFERENCES balance_entries, reason TEXT NOT NULL DEFAULT '',
      receipt BLOB, receipt_type TEXT, request_key TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      UNIQUE(owner, request_key)
    );
    CREATE INDEX IF NOT EXISTS payout_by_owner_and_status ON payout_requests(owner,status);
    CREATE TRIGGER IF NOT EXISTS protect_pending_payouts BEFORE INSERT ON balance_entries
    WHEN NEW.delta < 0 AND NEW.kind <> 'payout' AND
      (SELECT coalesce(sum(delta),0) FROM balance_entries WHERE owner=NEW.owner) + NEW.delta <
      (SELECT coalesce(sum(amount),0) FROM payout_requests WHERE owner=NEW.owner AND status IN ('pending','processing'))
    BEGIN SELECT RAISE(ABORT, 'Reserved payout balance'); END;
  `);
  if (!db.prepare('PRAGMA table_info(groups)').all().some(column => column.name === 'practice')) {
    db.exec('ALTER TABLE groups ADD COLUMN practice INTEGER NOT NULL DEFAULT 0 CHECK (practice IN (0,1))');
  }
  transaction(() => {
    if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'deleted_at')) {
      db.exec('ALTER TABLE users ADD COLUMN deleted_at INTEGER');
    }
    if (!db.prepare('PRAGMA table_info(groups)').all().some(column => column.name === 'past_submission')) {
      db.exec('ALTER TABLE groups ADD COLUMN past_submission INTEGER NOT NULL DEFAULT 0 CHECK (past_submission IN (0,1))');
    }
    if (!db.prepare('PRAGMA table_info(groups)').all().some(column => column.name === 'rework_started')) {
      db.exec(`ALTER TABLE groups ADD COLUMN rework_started INTEGER NOT NULL DEFAULT 0 CHECK (rework_started IN (0,1));
        UPDATE groups SET rework_started=1 WHERE status='returned' AND owner IN (
          SELECT id FROM users WHERE trained=1 AND change_password=0
        );`);
    }
    // Keep the previous index name so older servers can still open databases with multiple active groups.
    const oldIndex = db.prepare('PRAGMA index_list(groups)').all().find(index => index.name === 'one_active_group');
    if (oldIndex?.unique) db.exec('DROP INDEX one_active_group');
    db.exec(`CREATE INDEX IF NOT EXISTS one_active_group ON groups(owner)
      WHERE status IN ('working','submitted','returned');`);
  });
  const insert = db.prepare('INSERT OR IGNORE INTO groups(id,practice) VALUES (?,?)');
  catalog.groups.forEach(group => insert.run(group.id, Number(Boolean(group.practice))));
  const publicUser = 'id, login, name, role, active, trained, change_password';
  const missingHash = '0'.repeat(32) + ':' + '0'.repeat(128);
  const balance = owner => db.prepare('SELECT coalesce(sum(delta), 0) AS value FROM balance_entries WHERE owner=?').get(owner).value;
  const reservedBalance = owner => db.prepare("SELECT coalesce(sum(amount), 0) AS value FROM payout_requests WHERE owner=? AND status IN ('pending','processing')").get(owner).value;
  const getUser = id => {
    const user = db.prepare(`SELECT ${publicUser} FROM users WHERE id=? AND deleted_at IS NULL`).get(id);
    if (user?.role === 'annotator') user.balance = balance(id);
    return user;
  };
  const group = id => db.prepare('SELECT * FROM groups WHERE id=?').get(id);
  const requiredText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = action(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function addUser({ login, name, role }, permanent) {
    if (typeof login !== 'string' || !/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(login) ||
        !requiredText(name, 120) || !ROLES.includes(role)) throw new Problem(400, 'Проверь логин, имя и роль.');
    if (db.prepare('SELECT 1 FROM users WHERE login=?').get(login)) throw new Problem(409, 'Этот логин уже есть.');
    const temporary = permanent || randomBytes(18).toString('base64url');
    if (typeof temporary !== 'string' || temporary.length < 12 || temporary.length > 128) {
      throw new Problem(400, 'Пароль должен содержать от 12 до 128 символов.');
    }
    const result = db.prepare('INSERT INTO users(login,name,role,active,password,change_password) VALUES(?,?,?,1,?,?)')
      .run(login, name.trim(), role, encodePassword(temporary), permanent ? 0 : 1);
    return { user: getUser(result.lastInsertRowid), temporary };
  }

  function login(name, password) {
    if (typeof name !== 'string' || name.length > 32 || typeof password !== 'string' || password.length > 128) {
      throw new Problem(401, 'Неверный логин или пароль.');
    }
    const user = db.prepare('SELECT * FROM users WHERE login=?').get(name.toLowerCase());
    if (!verifyPassword(password, user?.password ?? missingHash) || !user?.active) throw new Problem(401, 'Неверный логин или пароль.');
    db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hashToken(token), user.id, Date.now() + SESSION_MS);
    return { token, user: getUser(user.id) };
  }

  function session(token) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) return;
    const id = db.prepare('SELECT user_id FROM sessions WHERE digest=? AND expires>?').get(hashToken(token), Date.now())?.user_id;
    const user = id && getUser(id);
    if (user?.active) return user;
  }

  function replacePassword(id, password, temporary, currentToken) {
    if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
      throw new Problem(400, 'Пароль должен содержать от 12 до 128 символов.');
    }
    db.prepare('UPDATE users SET password=?, change_password=? WHERE id=?').run(encodePassword(password), Number(temporary), id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND digest<>?').run(id, currentToken ? hashToken(currentToken) : '');
  }

  function accountUpdate(actor, id, change) {
    const current = getUser(id);
    if (!current) throw new Problem(404, 'Аккаунт не найден.');
    const { name = current.name, role = current.role, active = Boolean(current.active), reset = false } = change;
    if (!requiredText(name, 120) || !ROLES.includes(role) || typeof active !== 'boolean' || typeof reset !== 'boolean') {
      throw new Problem(400, 'Проверь настройки аккаунта.');
    }
    if (actor.id === id && (!active || role !== 'admin' || reset)) throw new Problem(409, 'Свой админ-доступ можно менять в настройках входа.');
    if (role !== current.role && db.prepare("SELECT 1 FROM groups WHERE owner=? AND status IN ('working','submitted','returned')").get(id)) {
      throw new Problem(409, 'Сначала заверши или освободи активную группу этого пользователя.');
    }
    return transaction(() => {
      if ((role !== current.role && reservedBalance(id)) || ((!active || role !== 'admin') && processingPayout(id))) {
        throw new Problem(409, 'Сначала заверши обработку активных заявок на вывод.');
      }
      db.prepare('UPDATE users SET name=?, role=?, active=? WHERE id=?').run(name.trim(), role, Number(active), id);
      if (!active || role !== current.role) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      const temporary = reset ? randomBytes(18).toString('base64url') : null;
      if (temporary) replacePassword(id, temporary, true);
      return { user: getUser(id), temporary };
    });
  }

  function processingPayout(id) {
    return db.prepare("SELECT 1 FROM payout_requests WHERE processor=? AND status='processing' LIMIT 1").get(id);
  }

  function deleteAccount(actor, id, login) {
    return transaction(() => {
      const current = getUser(id);
      if (!current) throw new Problem(404, 'Аккаунт не найден.');
      if (actor.id === id) throw new Problem(409, 'Нельзя удалить аккаунт, из которого ты сейчас вошёл.');
      if (login !== current.login) throw new Problem(400, 'Введи точный логин аккаунта.');
      if (db.prepare("SELECT 1 FROM groups WHERE owner=? AND status IN ('working','submitted','returned')").get(id)) {
        throw new Problem(409, 'Сначала заверши проверку или освободи активные группы этого разметчика.');
      }
      if (reservedBalance(id) || processingPayout(id)) throw new Problem(409, 'Сначала заверши обработку активных заявок на вывод.');
      db.prepare('UPDATE users SET login=?, active=0, password=?, deleted_at=? WHERE id=?').run(`deleted/${id}`, missingHash, Date.now(), id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    });
  }

  function changeBalance(actor, id, { operation, amount }) {
    return transaction(() => {
      if (getUser(id)?.role !== 'annotator') throw new Problem(404, 'Разметчик не найден.');
      if (!['add', 'subtract', 'set'].includes(operation) || !Number.isInteger(amount) || amount < (operation === 'set' ? 0 : 1) || amount > 1_000_000_000) {
        throw new Problem(400, 'Введите целое число в допустимом диапазоне.');
      }
      const current = balance(id);
      const next = operation === 'set' ? amount : current + (operation === 'add' ? amount : -amount);
      if (next < 0) throw new Problem(400, 'На балансе недостаточно семян.');
      if (next < reservedBalance(id)) throw new Problem(409, 'Часть семян зарезервирована для выплат.');
      if (next > 1_000_000_000) throw new Problem(400, 'Баланс превышает допустимый максимум.');
      if (current !== next) db.prepare('INSERT INTO balance_entries(owner,delta,kind,actor,created) VALUES(?,?,?,?,?)')
        .run(id, next - current, operation, actor.id, Date.now());
      return { balance: next };
    });
  }

  function claim(actor, id, draft = null) {
    return transaction(() => {
      const { count } = db.prepare("SELECT count(*) AS count FROM groups WHERE owner=? AND status IN ('working','submitted','returned')").get(actor.id);
      if (count >= MAX_ACTIVE_GROUPS) {
        throw new Problem(409, `У тебя уже ${MAX_ACTIVE_GROUPS} активных групп. Дождись приёмки одной из них.`);
      }
      const result = db.prepare("UPDATE groups SET owner=?, status='working', draft=?, revision=revision+1, updated=? WHERE id=? AND status='available'")
        .run(actor.id, draft, Date.now(), id);
      if (!result.changes) throw new Problem(409, 'Эту группу уже взяли. Обнови список.');
      event(id, actor.id, 'claimed');
      return group(id);
    });
  }

  function event(id, actor, kind, data = null) {
    db.prepare('INSERT INTO events(group_id,actor,kind,data,created) VALUES(?,?,?,?,?)').run(id, actor, kind, data, Date.now());
  }

  function notify(id, owner, kind) {
    if (kind === 'submitted') {
      db.prepare("INSERT INTO notifications(receiver,kind,group_id,created) SELECT id,?,?,? FROM users WHERE active=1 AND role IN ('reviewer','admin')")
        .run(kind, id, Date.now());
    } else {
      db.prepare('INSERT INTO notifications(receiver,kind,group_id,created) VALUES(?,?,?,?)').run(owner, kind, id, Date.now());
    }
  }

  function writeGroup(current, actor, change) {
    return transaction(() => {
      const { status = current.status, draft = current.draft, review = current.review, note = current.note, kind } = change;
      const result = db.prepare(`UPDATE groups SET status=?, draft=?, review=?, note=?, revision=revision+1, updated=?,
        rework_started=CASE WHEN ?='returned' THEN 0 WHEN status='returned' AND ?='annotator' THEN 1 ELSE rework_started END
        WHERE id=? AND revision=?`).run(status, draft, review, note, Date.now(), kind ?? '', actor.role, current.id, current.revision);
      if (!result.changes) throw new Problem(409, 'Группа изменилась в другом окне. Обнови её перед сохранением.');
      if (kind) {
        event(current.id, actor.id, kind, kind === 'submitted' ? draft : review);
        notify(current.id, current.owner, kind);
      }
      if (!current.practice && change.rewardScenes?.length) {
        const reward = db.prepare(`INSERT INTO balance_entries(owner,delta,kind,group_id,scene_id,actor,created)
          VALUES(?,20,'reward',?,?,?,?) ON CONFLICT(owner,group_id,scene_id) WHERE kind='reward' DO NOTHING`);
        for (const id of change.rewardScenes) reward.run(current.owner, current.id, id, actor.id, Date.now());
      }
      return group(current.id);
    });
  }

  function startRework(id, owner) {
    db.prepare("UPDATE groups SET rework_started=1 WHERE id=? AND owner=? AND status='returned' AND rework_started=0").run(id, owner);
  }

  function writeFeedback(current, actor, review, note) {
    return transaction(() => {
      const result = db.prepare(`UPDATE groups SET review=?,note=?,revision=revision+1,updated=?
        WHERE id=? AND revision=? AND status='returned' AND rework_started=0`)
        .run(review, note, Date.now(), current.id, current.revision);
      if (!result.changes) throw new Problem(409, 'Группа изменилась или разметчик начал доработку. Обнови список.');
      event(current.id, actor.id, 'feedback_updated', review);
      return group(current.id);
    });
  }

  function release(current, actor, ownerName) {
    if (!['working', 'returned'].includes(current.status)) throw new Problem(409, 'Освободить можно группу в работе или на доработке.');
    transaction(() => {
      const owner = getUser(current.owner);
      if (!owner || owner.name !== ownerName) throw new Problem(400, 'Введи точное имя разметчика.');
      const updated = db.prepare("UPDATE groups SET owner=NULL,status='available',draft=NULL,review=NULL,note='',past_submission=0,rework_started=0,revision=revision+1,updated=? WHERE id=? AND revision=?")
        .run(Date.now(), current.id, current.revision);
      if (!updated.changes) throw new Problem(409, 'Группа изменилась. Обнови список.');
      db.prepare('DELETE FROM scene_work_time WHERE group_id=?').run(current.id);
      event(current.id, actor.id, 'released', current.draft);
      notify(current.id, current.owner, 'released');
    });
  }

  function receivePastWork(adminLogin, entries) {
    return transaction(() => {
      const author = db.prepare("SELECT id FROM users WHERE login=? AND active=1 AND role='annotator'");
      const admin = db.prepare("SELECT id FROM users WHERE login=? AND active=1 AND role='admin'").get(adminLogin);
      if (!admin) throw new Problem(403, 'Укажи действующий аккаунт администратора.');
      return entries.map(({ id, login, annotations, emptyReservation }) => {
        const owner = author.get(login);
        if (!owner) throw new Problem(400, `Аккаунт разметчика ${login} недоступен.`);
        const current = group(id);
        if (current?.status !== 'available') {
          const previous = emptyReservation && author.get(emptyReservation);
          if (!previous || current?.owner !== previous.id || current.status !== 'working' || current.draft || current.review) {
            throw new Problem(409, `Группа ${id} уже занята или содержит работу.`);
          }
          event(id, admin.id, 'released');
        }
        db.prepare("UPDATE groups SET owner=?, status='submitted', draft=?, review=NULL, note='', past_submission=1, revision=revision+1, updated=? WHERE id=?")
          .run(owner.id, JSON.stringify(annotations), Date.now(), id);
        event(id, admin.id, 'submitted', JSON.stringify({ owner: owner.id, prior_work: true }));
        notify(id, owner.id, 'submitted');
        return { id, login, reviewed: annotations.images.filter(item => item.reviewed).length };
      });
    });
  }

  return { db, group, addUser, login, session, replacePassword, accountUpdate, deleteAccount, balance, reservedBalance, changeBalance,
    claim, writeGroup, startRework, writeFeedback, release, receivePastWork, transaction, hashToken };
}

module.exports = { openStore, Problem, MAX_ACTIVE_GROUPS };
