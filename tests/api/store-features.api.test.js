'use strict';
// Store pause, the customer's choice for a missing item, ratings, store performance, and requests from areas
// that no store covers yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody } = require('./helpers');

const MANAPAKKAM = 'node/294073596';
const ADYAR = 'node/249497711'; // about 10 km from Manapakkam
const area = id => ({ headers: { cookie: `krip_area=${encodeURIComponent(id)}` } });
const rowsOf = text => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).products;

test('a store pauses its orders; customers get the next store; the owner can pause or restart it', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const r = await s.call('POST', '/api/seller/signup', { shopName: 'Fresh Mart', name: 'Fresh Mart', phone: '9123400001', username: 'freshmart', password: 'freshmart-pass-1', agree: true }, { as: 'freshmart' });
  assert.equal(r.status, 201);
  await s.post('/api/staff/sellers/freshmart/status', { status: 'approved' }, { as: 'owner' });
  await s.post('/api/staff/sellers/freshmart/fee', { status: 'waived' }, { as: 'owner' });
  await s.put('/api/seller/profile', { location: '13.014753, 80.174494' }, { as: 'freshmart' });
  await s.app.store.putProduct({ id: 'pkiwi', seller: 'freshmart', sellerName: 'Fresh Mart', name: 'Kiwi', dept: 'fruits', size: '3 pcs',
    price: 90, mrp: 100, img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' });
  await s.post('/api/staff/sellers/freshmart/status', { status: 'approved' }, { as: 'owner' }); // refreshes the product list

  const kiwi = async () => rowsOf((await s.get('/data/products.js', area(MANAPAKKAM))).text).some(x => x[1] === 'Kiwi');
  assert.equal(await kiwi(), true);

  const paused = await s.put('/api/seller/pause', { paused: true }, { as: 'freshmart' });
  assert.equal(paused.status, 200);
  assert.equal(paused.data.account.paused, true);
  assert.equal(await kiwi(), false, 'a paused store gets no orders');
  const placed = await s.post('/api/orders', orderBody({ address: { areaId: MANAPAKKAM, line: '1 Main Road', pin: '600125' }, items: [{ id: 'pkiwi', qty: 1 }] }));
  assert.equal(placed.status, 409);

  const users = (await s.put('/api/staff/sellers/freshmart/pause', { paused: false }, { as: 'owner' })).data.users;
  assert.equal(users.find(u => u.user === 'freshmart').paused, false);
  assert.equal(await kiwi(), true);
  assert.equal((await s.put('/api/staff/sellers/freshmart/pause', { paused: true }, { as: 'shop' })).status, 404, 'owner only');
});

test('missing-item choice, rating a delivered order, store performance', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.login('shop');

  assert.equal((await s.post('/api/orders', orderBody({ ifMissing: 'maybe' }))).status, 400);
  const created = (await s.post('/api/orders', orderBody({ ifMissing: 'similar' }))).data;
  const id = created.order.id;
  assert.equal(created.order.prefs.ifMissing, 'Send a similar item');
  const staffView = (await s.get(`/api/staff/orders/${id}`, { as: 'shop' })).data.order;
  assert.equal(staffView.prefs.ifMissing, 'Send a similar item');

  const rate = body => s.post(`/api/orders/${id}/rate`, { token: created.token, ...body });
  assert.equal((await rate({ stars: 5 })).status, 409, 'only once delivered');
  await s.post(`/api/staff/orders/${id}/out-for-delivery`, {}, { as: 'shop' });
  await s.post(`/api/staff/orders/${id}/delivered`, {}, { as: 'shop' });
  assert.equal((await rate({ stars: 6 })).status, 400);
  assert.equal((await s.post(`/api/orders/${id}/rate`, { token: 'wrong', stars: 4 })).status, 404);
  const rated = await rate({ stars: 4, comment: '  Fresh and   on time ' });
  assert.equal(rated.status, 200, JSON.stringify(rated.data));
  assert.deepEqual([rated.data.order.rating.stars, rated.data.order.rating.comment], [4, 'Fresh and on time']);
  assert.equal((await rate({ stars: 5 })).data.order.rating.stars, 5, 'can be changed');
  assert.equal((await s.get(`/api/staff/orders/${id}`, { as: 'owner' })).data.order.rating.stars, 5);

  // the product's seller sees it in the Sellers list (last 30 days)
  const { users } = (await s.get('/api/staff/users', { as: 'owner' })).data;
  const sold = users.find(u => u.seller && u.perf);
  assert.ok(sold, 'a seller with performance');
  assert.equal(sold.perf.orders, 1);
  assert.equal(sold.perf.delivered, 1);
  assert.equal(sold.perf.rating, 5);
});

test('customers in an area without a store ask to be told; the owner sees the areas', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  assert.equal((await s.post('/api/demand', { areaId: 'nowhere' })).status, 400);
  assert.equal((await s.post('/api/demand', { areaId: ADYAR, phone: '12345' })).status, 400);
  assert.equal((await s.post('/api/demand', { areaId: ADYAR, phone: '98400 12345' })).status, 200);
  assert.equal((await s.post('/api/demand', { areaId: ADYAR })).status, 200);
  assert.equal((await s.get('/api/staff/demand', { as: 'shop' })).status, 404, 'owner only');
  const { areas } = (await s.get('/api/staff/demand', { as: 'owner' })).data;
  assert.equal(areas.length, 1);
  assert.equal(areas[0].areaId, ADYAR);
  assert.equal(areas[0].asks, 2);
  assert.deepEqual(areas[0].phones, ['9840012345']);
  assert.equal(typeof areas[0].stores, 'number');
});
