const fs = require('node:fs');
const path = require('node:path');
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { Problem } = require('./store.cjs');

const minimum = 200;
const rate = 1;
const maxReceiptBytes = 4 * 1024 * 1024;
const receiptTypes = {
  'application/pdf': ['pdf', Buffer.from('%PDF-')],
  'image/png': ['png', Buffer.from('89504e470d0a1a0a', 'hex')],
  'image/jpeg': ['jpg', Buffer.from('ffd8ff', 'hex')],
};

function payoutDetails({ method, destination, recipient, bank }) {
  if (typeof destination !== 'string' || destination.length > 32 || !/^[+0-9() -]+$/.test(destination)) {
    throw new Problem(400, 'Проверь номер для перевода.');
  }
  const digits = destination.replace(/\D/g, '');
  let number;
  if (method === 'sbp') {
    if (digits.length === 10) number = '+7' + digits;
    else if (/^[78]\d{10}$/.test(digits)) number = '+7' + digits.slice(1);
    else throw new Problem(400, 'Введи номер телефона в формате +7 XXX XXX-XX-XX.');
  } else if (method === 'card') {
    const checksum = [...digits].reverse().reduce((sum, digit, index) => {
      const value = Number(digit) * (index % 2 ? 2 : 1);
      return sum + (value > 9 ? value - 9 : value);
    }, 0);
    if (digits.length < 13 || digits.length > 19 || !checksum || checksum % 10 || destination.includes('+')) {
      throw new Problem(400, 'Проверь номер банковской карты.');
    }
    number = digits;
  } else throw new Problem(400, 'Выбери способ выплаты.');
  const name = typeof recipient === 'string' ? recipient.trim() : '';
  if (!name || name.length > 120 || /[\r\n]/.test(name)) throw new Problem(400, 'Укажи ФИО получателя.');
  const bankName = method === 'sbp' && typeof bank === 'string' ? bank.trim() : '';
  if (bankName.length > 100 || /[\r\n]/.test(bankName)) throw new Problem(400, 'Проверь название банка.');
  return { recipient: name, number, bank: bankName };
}

function checkedReceipt(value) {
  if (value === undefined) return;
  const type = typeof value?.type === 'string' && Object.hasOwn(receiptTypes, value.type) ? value.type : null;
  if (!type || typeof value.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) {
    throw new Problem(400, 'Чек должен быть в формате PDF, PNG или JPEG.');
  }
  const file = Buffer.from(value.data, 'base64');
  if (file.length > maxReceiptBytes) throw new Problem(413, 'Чек должен быть не больше 4 МБ.');
  const [, signature] = receiptTypes[type];
  if (!file.subarray(0, signature.length).equals(signature)) throw new Problem(400, 'Формат файла чека не совпадает с расширением.');
  return { type, file };
}

function createPayouts(store, runtime, suppliedKey) {
  const { db, balance, reservedBalance, transaction } = store;
  const keyPath = path.join(runtime, 'payouts.key');
  let key = suppliedKey;
  function privateKey() {
    if (!key) {
      try { key = fs.readFileSync(keyPath); }
      catch (error) {
        if (error.code !== 'ENOENT' || db.prepare('SELECT 1 FROM payout_requests WHERE details IS NOT NULL OR receipt IS NOT NULL LIMIT 1').get()) {
          throw new Problem(503, 'Хранилище реквизитов недоступно.');
        }
        try { fs.writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
        catch (writeError) { if (writeError.code !== 'EEXIST') throw new Problem(503, 'Хранилище реквизитов недоступно.'); }
        key = fs.readFileSync(keyPath);
      }
    }
    if (key.length !== 32) throw new Problem(503, 'Хранилище реквизитов недоступно.');
    return key;
  }

  function seal(value, scope) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', privateKey(), nonce);
    cipher.setAAD(Buffer.from(scope));
    const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  function open(value, scope) {
    const secret = privateKey();
    try {
      const decipher = createDecipheriv('aes-256-gcm', secret, value.subarray(0, 12));
      decipher.setAAD(Buffer.from(scope));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]);
    } catch { throw new Problem(503, 'Хранилище реквизитов недоступно.'); }
  }

  const read = id => db.prepare('SELECT * FROM payout_requests WHERE id=?').get(id);
  const detailScope = row => `details:${row.owner}:${row.request_key}`;
  const isAdmin = user => user.role === 'admin';
  function details(user, id) {
    if (!isAdmin(user)) throw new Problem(403, 'Реквизиты доступны администратору, который взял заявку.');
    const row = read(id);
    if (!row) throw new Problem(404, 'Заявка не найдена.');
    if (row.status !== 'processing' || row.processor !== user.id) {
      throw new Problem(403, 'Реквизиты доступны администратору, который взял заявку.');
    }
    return { ...JSON.parse(open(row.details, detailScope(row))), id, method: row.method, amount: row.amount, rubles: row.amount * rate };
  }

  function list(user) {
    const rows = db.prepare(`SELECT p.id,p.amount,p.method,p.last_digits,p.status,p.processor,p.reason,p.created,p.updated,
      p.receipt IS NOT NULL AS has_receipt,p.receipt_type,u.name AS owner_name FROM payout_requests p JOIN users u ON u.id=p.owner
      ${isAdmin(user) ? '' : 'WHERE p.owner=?'}
      ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'processing' THEN 1 ELSE 2 END,p.id DESC`).all(...(isAdmin(user) ? [] : [user.id]));
    const result = { minimum, rate, maxReceiptBytes, items: rows.map(row => ({
      id: row.id, amount: row.amount, rubles: row.amount * rate, method: row.method, lastDigits: row.last_digits,
      status: row.status, created: row.created, updated: row.updated, reason: row.reason,
      owner: isAdmin(user) ? row.owner_name : undefined, canProcess: isAdmin(user) && row.processor === user.id && row.status === 'processing',
      receiptExtension: row.has_receipt ? receiptTypes[row.receipt_type]?.[0] : undefined,
    })) };
    if (!isAdmin(user)) {
      result.balance = balance(user.id);
      result.reserved = reservedBalance(user.id);
      result.available = result.balance - result.reserved;
    }
    return result;
  }

  function create(user, input) {
    if (user.role !== 'annotator') throw new Problem(403, 'Заявку может подать разметчик.');
    const { amount, method, requestKey } = input;
    if (!Number.isSafeInteger(amount) || amount < minimum || amount > 1_000_000_000) {
      throw new Problem(400, `Минимальная выплата — ${minimum} ₽. Введи целое количество семян.`);
    }
    if (typeof requestKey !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestKey)) {
      throw new Problem(400, 'Обнови страницу и отправь заявку снова.');
    }
    const info = payoutDetails(input);
    return transaction(() => {
      const existing = db.prepare('SELECT id FROM payout_requests WHERE owner=? AND request_key=?').get(user.id, requestKey);
      if (existing) return existing;
      if (amount > balance(user.id) - reservedBalance(user.id)) throw new Problem(409, 'Недостаточно доступных семян.');
      const encrypted = seal(JSON.stringify(info), detailScope({ owner: user.id, request_key: requestKey }));
      const now = Date.now();
      const result = db.prepare(`INSERT INTO payout_requests(owner,amount,method,last_digits,details,request_key,created,updated)
        VALUES(?,?,?,?,?,?,?,?)`).run(user.id, amount, method, info.number.slice(-4), encrypted, requestKey, now, now);
      return { id: Number(result.lastInsertRowid) };
    });
  }

  function process(user, id, { action, reason, receipt }) {
    if (!isAdmin(user)) throw new Problem(403, 'Обработка выплат доступна администратору.');
    const upload = ['paid', 'attach'].includes(action) ? checkedReceipt(receipt) : undefined;
    return transaction(() => {
      const row = read(id);
      if (!row) throw new Problem(404, 'Заявка не найдена.');
      const now = Date.now();
      if (action === 'claim') {
        if (row.status === 'processing' && row.processor === user.id) return {};
        if (row.status !== 'pending') throw new Problem(409, 'Заявку уже взяли или обработали.');
        open(row.details, detailScope(row));
        db.prepare("UPDATE payout_requests SET status='processing',processor=?,updated=? WHERE id=?").run(user.id, now, id);
        return {};
      }
      if (action === 'attach') {
        if (row.status !== 'paid' || row.receipt) throw new Problem(409, 'Чек уже прикреплён или выплата ещё не подтверждена.');
        if (!upload) throw new Problem(400, 'Выбери файл чека.');
        db.prepare('UPDATE payout_requests SET receipt=?,receipt_type=?,updated=? WHERE id=?')
          .run(seal(upload.file, `receipt:${id}`), upload.type, now, id);
        return {};
      }
      if (row.status !== 'processing' || row.processor !== user.id) throw new Problem(409, 'Заявка уже обработана или закреплена за другим администратором.');
      if (action === 'release') {
        db.prepare("UPDATE payout_requests SET status='pending',processor=NULL,updated=? WHERE id=?").run(now, id);
      } else if (action === 'rejected') {
        const note = typeof reason === 'string' ? reason.trim() : '';
        if (note.length > 500) throw new Problem(400, 'Причина должна быть до 500 символов.');
        db.prepare("UPDATE payout_requests SET status='rejected',reason=?,details=NULL,updated=? WHERE id=?").run(note, now, id);
      } else if (action === 'paid') {
        if (balance(row.owner) < reservedBalance(row.owner)) throw new Problem(409, 'Проверь баланс разметчика.');
        const entry = db.prepare("INSERT INTO balance_entries(owner,delta,kind,actor,created) VALUES(?,?,'payout',?,?)")
          .run(row.owner, -row.amount, user.id, now);
        db.prepare("UPDATE payout_requests SET status='paid',details=NULL,ledger_entry=?,receipt=?,receipt_type=?,updated=? WHERE id=?")
          .run(entry.lastInsertRowid, upload ? seal(upload.file, `receipt:${id}`) : null, upload?.type ?? null, now, id);
      } else throw new Problem(400, 'Выбери действие по заявке.');
      return {};
    });
  }

  function receipt(user, id) {
    const row = read(id);
    if (!row?.receipt || row.status !== 'paid' || (!isAdmin(user) && row.owner !== user.id)) {
      throw new Problem(404, 'Чек не найден.');
    }
    return { file: open(row.receipt, `receipt:${id}`), type: row.receipt_type, extension: receiptTypes[row.receipt_type][0] };
  }

  return { list, create, details, process, receipt };
}

module.exports = { createPayouts, maxReceiptBytes };
