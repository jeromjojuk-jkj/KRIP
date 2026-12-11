'use strict';
// Rider pay ledger, monthly accounts, and customer reviews on the store's dashboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody } = require('./helpers');

test('rider pay: earned on delivery, paid by the admin, balance shown to both', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.put('/api/staff/settings', { riderPay: { base: 30, perKm: 0 } }, { as: 'owner' });
  await s.post('/api/staff/riders', { username: 'ravi', password: 'ravi-pass-1', name: 'Ravi', phone: '9840012345' }, { as: 'owner' });
  const R = { as: 'ravi', site: 'rider' };
  await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, R);
  for (let i = 0; i < 2; i++) {
    const o = (await s.post('/api/orders', orderBody())).data;
    await s.post(`/api/rider/jobs/${o.order.id}/take`, {}, R);
    assert.equal((await s.post(`/api/rider/jobs/${o.order.id}/delivered`, { cash: true }, R)).status, 200);
  }
  const row = async () => (await s.get('/api/staff/riders', { as: 'owner' })).data.riders.find(r => r.user === 'ravi').pay;
  assert.deepEqual([(await row()).earned, (await row()).balance], [60, 60]);
  const pay = b => s.post('/api/staff/riders/ravi/payouts', b, { as: 'owner' });
  assert.equal((await pay({ amount: 0 })).status, 400);
  assert.equal((await pay({ amount: 40, ref: 'UPI 1234' })).status, 200);
  assert.deepEqual([(await row()).paid, (await row()).balance], [40, 20]);
  const mine = (await s.get('/api/rider/jobs', R)).data.pay;
  assert.deepEqual([mine.balance, mine.payouts[0].ref], [20, 'UPI 1234']);
  assert.equal((await s.post('/api/staff/riders/ravi/payouts', { amount: 5 }, R)).status >= 400, true, 'riders cannot pay themselves');
});

test('monthly accounts add up, with a CSV', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const o = (await s.post('/api/orders', orderBody())).data;
  const order = await s.app.store.getOrder(o.order.id);
  order.status = 'picked_up';
  order.rider = { name: 'Kumar', phone: '9840000000' };
  await s.app.store.putOrder(order);
  await s.post(`/api/staff/orders/${o.order.id}/delivered`, {}, { as: 'owner' });
  const month = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
  assert.equal((await s.get('/api/staff/reports/monthly?month=2026-13', { as: 'owner' })).status, 400);
  const a = (await s.get(`/api/staff/reports/monthly?month=${month}`, { as: 'owner' })).data.accounts;
  assert.equal(a.orders, 1);
  assert.equal(a.delivered, 1);
  assert.equal(a.itemSales, order.items.reduce((n, i) => n + i.total, 0));
  assert.equal(a.collectedCash, order.total);
  assert.equal(a.kripfresh, Math.round((a.commission + a.delivery - a.discounts - a.riderPay) * 100) / 100);
  const csv = await s.get(`/api/staff/reports/monthly.csv?month=${month}`, { as: 'owner' });
  assert.equal(csv.status, 200);
  assert.match(String(csv.data), /Item sales/);
  assert.equal((await s.get(`/api/staff/reports/monthly?month=${month}`, { site: 'admin' })).status, 401);
});

test('store dashboard shows customer reviews of orders with its products', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.call('POST', '/api/seller/signup', { shopName: 'Fresh Mart', name: 'Fresh Mart', phone: '9123400001', username: 'freshmart', password: 'freshmart-pass-1', agree: true }, { as: 'freshmart' });
  await s.app.store.putProducts([{ id: 'fm1', name: 'Fresh Mart Apples 1kg', seller: 'freshmart', sellerName: 'Fresh Mart', dept: 'fruits', size: '1 kg', price: 200, mrp: 220, stock: 10, img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' }]);
  await s.post('/api/staff/sellers/freshmart/status', { status: 'approved' }, { as: 'owner' });
  const o = (await s.post('/api/orders', orderBody({ items: [{ id: 'fm1', qty: 1 }] }))).data;
  assert.ok(o.order, JSON.stringify(o));
  const order = await s.app.store.getOrder(o.order.id);
  order.status = 'delivered';
  order.deliveredAt = new Date().toISOString();
  await s.app.store.putOrder(order);
  const rated = await s.post(`/api/orders/${o.order.id}/rate`, { token: o.token, stars: 4, comment: 'Apples were crisp' });
  assert.equal(rated.status, 200, JSON.stringify(rated.data));
  const rv = (await s.get('/api/seller/dashboard', { as: 'freshmart' })).data.reviews;
  assert.deepEqual([rv.count, rv.avg, rv.list[0].comment], [1, 4, 'Apples were crisp']);
  assert.doesNotMatch(JSON.stringify(rv), /9876543210/, 'no customer phone');
});
