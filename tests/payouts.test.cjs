const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createServer } = require('../server/server.cjs');

const password = 'payout-fixture-password';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Wc8AAAAASUVORK5CYII=', 'base64');

test('withdrawals reserve seeds, protect details, settle once and support optional receipts', async () => {
  const { server, store } = createServer({ runtime: '.', database: ':memory:',
    catalog: { groups: [], quick: { frames: {}, tasks: [] } }, course: { lessons: [] }, payoutKey: Buffer.alloc(32, 7) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  function request(route, token, method = 'GET', data) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(base + route, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  }
  async function json(route, token, method = 'GET', data, status = 200) {
    const response = await request(route, token, method, data);
    const payload = await response.json();
    assert.equal(response.status, status, `${method} ${route}: ${payload.error || ''}`);
    return payload;
  }
  async function account(login, role) {
    store.addUser({ login, role, name: login }, password);
    return json('login', '', 'POST', { login, password });
  }
  try {
    const admin = await account('admin', 'admin');
    const otherAdmin = await account('other-admin', 'admin');
    const worker = await account('worker', 'annotator');
    const other = await account('other-worker', 'annotator');
    const reviewer = await account('reviewer', 'reviewer');
    const wallet = `accounts/${worker.user.id}/balance`;
    await json(wallet, admin.token, 'PATCH', { operation: 'set', amount: 650 });
    await json('payouts', '', 'GET', undefined, 401);
    await json('payouts', reviewer.token, 'GET', undefined, 404);

    const phone = { method: 'sbp', recipient: 'Тестовый Получатель', destination: '8 (900) 111-22-33',
      bank: 'Банк для теста', amount: 250, requestKey: randomUUID() };
    await json('payouts', worker.token, 'POST', { ...phone, amount: 199 }, 400);
    await json('payouts', worker.token, 'POST', { ...phone, destination: '111 11' }, 400);
    const first = await json('payouts', worker.token, 'POST', phone, 201);
    assert.deepEqual(await json('payouts', worker.token, 'POST', phone, 201), first);
    const stored = store.db.prepare('SELECT details FROM payout_requests WHERE id=?').get(first.id);
    assert.equal(Buffer.from(stored.details).includes(Buffer.from('9001112233')), false);
    const pending = await json('payouts', worker.token);
    assert.deepEqual([pending.balance, pending.reserved, pending.available], [650, 250, 400]);
    assert.equal(pending.items[0].lastDigits, '2233');
    assert.equal(pending.items[0].recipient, undefined);
    assert.equal((await json('payouts', other.token)).items.length, 0);
    assert.equal((await json('payouts', admin.token)).items[0].owner, 'worker');
    await json('payouts', worker.token, 'POST', { ...phone, amount: 401, requestKey: randomUUID() }, 409);
    await json(wallet, admin.token, 'PATCH', { operation: 'set', amount: 240 }, 409);
    assert.throws(() => store.db.prepare("INSERT INTO balance_entries(owner,delta,kind,actor,created) VALUES(?,-410,'subtract',?,?)")
      .run(worker.user.id, admin.user.id, Date.now()), /Reserved payout balance/);

    const card = { method: 'card', destination: '4111 1111 1111 1111', recipient: 'Тестовый Получатель', amount: 200, requestKey: randomUUID() };
    await json('payouts', worker.token, 'POST', { ...card, destination: '4111 1111 1111 1112' }, 400);
    const second = await json('payouts', worker.token, 'POST', card, 201);
    const firstRoute = 'payouts/' + first.id;
    await json(firstRoute, admin.token, 'GET', undefined, 403);
    await json(firstRoute, worker.token, 'GET', undefined, 403);
    const admins = [admin, otherAdmin];
    const competingClaims = await Promise.all(admins.map(account => request(firstRoute, account.token, 'PATCH', { action: 'claim' })));
    assert.deepEqual(competingClaims.map(response => response.status).sort(), [200, 409]);
    const owner = admins[competingClaims.findIndex(response => response.ok)].token;
    const nonOwner = admins.find(account => account.token !== owner).token;
    await json(firstRoute, nonOwner, 'GET', undefined, 403);
    const details = await json(firstRoute, owner);
    assert.equal(details.number, '+79001112233');
    assert.equal(details.bank, 'Банк для теста');
    assert.equal(details.rubles, 250);
    await json(firstRoute, nonOwner, 'PATCH', { action: 'paid' }, 409);
    await json(firstRoute, owner, 'PATCH', { action: 'paid', receipt: { type: 'image/png', data: 'aGVsbG8=' } }, 400);
    assert.equal((await json('session', worker.token)).balance, 650);
    await json(firstRoute, owner, 'PATCH', { action: 'paid' });
    await json(firstRoute, owner, 'PATCH', { action: 'paid' }, 409);
    assert.equal((await json('session', worker.token)).balance, 400);
    assert.equal(store.db.prepare('SELECT details FROM payout_requests WHERE id=?').get(first.id).details, null);
    assert.equal(store.db.prepare('SELECT e.delta FROM payout_requests p JOIN balance_entries e ON e.id=p.ledger_entry WHERE p.id=?')
      .get(first.id).delta, -250);
    await json(firstRoute + '/receipt', worker.token, 'GET', undefined, 404);

    await json(firstRoute, owner, 'PATCH', { action: 'attach', receipt: { type: 'image/png', data: png.toString('base64') } });
    const receipt = await request(firstRoute + '/receipt', worker.token);
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers.get('content-disposition'), /^attachment;/);
    assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), png);
    await json(firstRoute + '/receipt', other.token, 'GET', undefined, 404);
    const secondRoute = 'payouts/' + second.id;
    await json(secondRoute, owner, 'PATCH', { action: 'claim' });
    assert.equal((await json(secondRoute, owner)).number, '4111111111111111');
    await json(secondRoute, owner, 'PATCH', { action: 'rejected', reason: 'Уточни реквизиты.' });
    const settled = await json('payouts', worker.token);
    assert.deepEqual([settled.balance, settled.reserved, settled.available], [400, 0, 400]);
    assert.equal(settled.items.find(item => item.id === second.id).reason, 'Уточни реквизиты.');
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.db.close();
  }
});
