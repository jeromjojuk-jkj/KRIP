'use strict';
// Back-in-stock requests, commission for one store, statements for stores and riders.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

test('customers ask for an out-of-stock product; the admin sees who asked', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  assert.equal((await s.post('/api/wants', { id: 'no-such-product' })).status, 404);
  assert.equal((await s.post('/api/wants', { id: PICKLE.id, phone: '12345' })).status, 400);
  await s.put('/api/staff/stock', { id: PICKLE.id, inStock: false }, { as: 'owner' });
  assert.equal((await s.post('/api/wants', { id: PICKLE.id, phone: '98400 11111' })).status, 200);
  assert.equal((await s.post('/api/wants', { id: PICKLE.id })).status, 200);
  const { wants } = (await s.get('/api/staff/wants', { as: 'owner' })).data;
  const w = wants.find(x => x.name.includes('Pickle'));
  assert.equal(w.asks, 2);
  assert.deepEqual(w.phones, ['9840011111']);
  assert.equal(w.inStockNow, false);
  assert.notEqual((await s.get('/api/staff/wants')).status, 200, 'not for customers');
});

test('one store can have its own commission; the shared rate comes back with { shared }', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  assert.equal((await s.put('/api/staff/sellers/asha-stores/commission', { lowPct: 80, limit: 500, highPct: 5 }, { as: 'owner' })).status, 400);
  const set = await s.put('/api/staff/sellers/asha-stores/commission', { lowPct: 12, limit: 1000, highPct: 12 }, { as: 'owner' });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.match(set.data.users.find(u => u.user === 'asha-stores').commission.rule, /12%/);
  const o = (await s.post('/api/orders', orderBody())).data;
  const item = (await s.app.store.getOrder(o.order.id)).items.find(i => i.id === PICKLE.id);
  assert.equal(item.commissionPct, 12);
  const back = await s.put('/api/staff/sellers/asha-stores/commission', { shared: true }, { as: 'owner' });
  assert.equal(back.data.users.find(u => u.user === 'asha-stores').commission, null);
});

test('store statement and rider pay CSV', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.post('/api/staff/riders', { username: 'ravi', password: 'ravi-pass-1', name: 'Ravi', phone: '9840012345' }, { as: 'owner' });
  const R = { as: 'ravi', site: 'rider' };
  await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, R);
  const o = (await s.post('/api/orders', orderBody())).data;
  await s.post(`/api/rider/jobs/${o.order.id}/take`, {}, R);
  assert.equal((await s.post(`/api/rider/jobs/${o.order.id}/delivered`, { cash: true }, R)).status, 200);

  const st = await s.get('/api/staff/sellers/asha-stores/statement.csv', { as: 'owner' });
  assert.equal(st.status, 200);
  assert.match(st.headers.get('content-type'), /text\/csv/);
  assert.match(st.text, /Commission/);
  assert.ok(st.text.includes(o.order.id));
  assert.match(st.text, /Balance due/);

  const pay = await s.get('/api/staff/riders/ravi/pay.csv', { as: 'owner' });
  assert.equal(pay.status, 200);
  assert.ok(pay.text.includes(o.order.id));
  assert.match(pay.text, /1 deliveries/);
  const mine = await s.get('/api/rider/pay.csv', R);
  assert.equal(mine.status, 200);
  assert.ok(mine.text.includes(o.order.id));
  assert.equal((await s.get('/api/staff/riders/ravi/pay.csv', { as: 'shop' })).status, 404, 'owner only');
});
