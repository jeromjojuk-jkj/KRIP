'use strict';
// Store stock alerts, the customer's own summary, the rider leaderboard and packing several orders at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

test('store stock alerts use the store\'s own warning level', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.call('POST', '/api/seller/signup', { shopName: 'Fresh Mart', name: 'Fresh Mart', phone: '9123400001', username: 'freshmart', password: 'freshmart-pass-1', agree: true }, { as: 'freshmart' });
  const P = (id, stock) => ({ id, name: `Item ${id}`, seller: 'freshmart', sellerName: 'Fresh Mart', dept: 'fruits', size: '1 kg', price: 50, mrp: 60, stock, img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' });
  await s.app.store.putProducts([P('a1', 3), P('a2', 8), P('a3', 0), P('a4', 40)]);
  await s.post('/api/staff/sellers/freshmart/status', { status: 'approved' }, { as: 'owner' });
  const get = async () => (await s.get('/api/seller/stock-alerts', { as: 'freshmart' })).data;
  let r = await get();
  assert.equal(r.lowAt, 5);
  assert.deepEqual(r.low.map(p => p.id), ['a1']);
  assert.deepEqual(r.out.map(p => p.id), ['a3']);
  assert.equal((await s.put('/api/seller/stock-alerts', { lowAt: -1 }, { as: 'freshmart' })).status, 400);
  assert.equal((await s.put('/api/seller/stock-alerts', { lowAt: 10 }, { as: 'freshmart' })).data.lowAt, 10);
  r = await get();
  assert.deepEqual(r.low.map(p => p.id).sort(), ['a1', 'a2']);
  assert.equal((await s.get('/api/seller/dashboard', { as: 'freshmart' })).data.lowAt, 10);
  assert.equal((await s.put('/api/seller/stock-alerts', { lowAt: null }, { as: 'freshmart' })).data.lowAt, 5, 'back to the shop-wide level');
});

test('customer summary: totals and favourites only from their own orders', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const a = (await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 2 }] }))).data;
  await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 1 }] }));
  await s.post('/api/orders', orderBody({ customer: { phone: '9000000001', name: 'Priya S' } }));
  const r = (await s.post('/api/my/summary', { proofs: [{ id: a.order.id, token: a.token }] })).data;
  assert.equal(r.phone, '9876543210');
  assert.equal(r.orders, 2);
  assert.equal(r.favourites[0].id, PICKLE.id);
  assert.equal(r.favourites[0].qty, 3);
  assert.ok(r.spent > 0);
  assert.equal((await s.post('/api/my/summary', { proofs: [{ id: a.order.id, token: 'wrong' }] })).data.phone, null);
});

test('rider leaderboard and packing several orders at once', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await s.post('/api/orders', orderBody())).data.order.id);
  assert.equal((await s.post('/api/staff/orders/bulk', { action: 'pack', ids: [] }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/orders/bulk', { action: 'explode', ids }, { as: 'owner' })).status, 400);
  const r = (await s.post('/api/staff/orders/bulk', { action: 'pack', ids: [...ids.slice(0, 2), 'KR999999'] }, { as: 'owner' })).data;
  assert.deepEqual([r.done, r.skipped], [ids.slice(0, 2), ['KR999999']]);
  assert.equal((await s.app.store.getOrder(ids[0])).status, 'packed');
  assert.equal((await s.app.store.getOrder(ids[2])).status, 'placed');

  await s.post('/api/staff/riders', { username: 'ravi', password: 'ravi-pass-1', name: 'Ravi', phone: '9840012345' }, { as: 'owner' });
  const R = { as: 'ravi', site: 'rider' };
  await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, R);
  await s.post(`/api/rider/jobs/${ids[0]}/take`, {}, R);
  await s.post(`/api/rider/jobs/${ids[0]}/delivered`, { cash: true }, R);
  const lb = (await s.get('/api/staff/riders/leaderboard?days=7', { as: 'owner' })).data;
  assert.equal(lb.days, 7);
  assert.deepEqual([lb.riders[0].user, lb.riders[0].deliveries], ['ravi', 1]);
  assert.equal(typeof lb.riders[0].avgMins, 'number');
});
