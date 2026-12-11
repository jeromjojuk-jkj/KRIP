'use strict';
// Invite friends (referral credit), store discounts, delivery ratings, the daily report.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

async function deliver(s, id) {
  const o = await s.app.store.getOrder(id);
  o.status = 'picked_up';
  o.rider = { name: 'Kumar', phone: '9840000000' };
  await s.app.store.putOrder(o);
  const r = await s.post(`/api/staff/orders/${id}/delivered`, {}, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

test('referral: both get wallet credit after the friend\'s first order is delivered', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const mine = (await s.post('/api/orders', orderBody())).data;
  const proofs = [{ id: mine.order.id, token: mine.token }];
  assert.equal((await s.post('/api/referral', { proofs })).data.on, false, 'off until the admin sets amounts');
  assert.equal((await s.put('/api/staff/settings', { referral: { friend: 9999, referrer: 0 } }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/settings', { referral: { friend: 50, referrer: 30 } }, { as: 'owner' })).status, 200);
  assert.deepEqual((await s.get('/api/config')).data.referral, { friend: 50, referrer: 30 });
  const me = (await s.post('/api/referral', { proofs })).data;
  assert.match(me.code, /^KF[A-Z2-9]{5}$/);
  assert.equal((await s.post('/api/referral', { proofs })).data.code, me.code, 'same code every time');

  // Own code: ignored. A friend's first order: recorded and paid on delivery.
  const self = (await s.post('/api/orders', orderBody({ referral: me.code }))).data;
  assert.equal((await s.app.store.getOrder(self.order.id)).referral, undefined);
  const friend = orderBody({ customer: { phone: '9000000001', name: 'Priya S' }, referral: me.code.toLowerCase() });
  const f = (await s.post('/api/orders', friend)).data;
  assert.equal((await s.app.store.getOrder(f.order.id)).referral.by, '9876543210');
  await deliver(s, f.order.id);
  assert.equal((await s.post('/api/wallet', { proofs })).data.balance, 30);
  assert.equal((await s.post('/api/wallet', { proofs: [{ id: f.order.id, token: f.token }] })).data.balance, 50);
  const stats = (await s.post('/api/referral', { proofs })).data;
  assert.deepEqual([stats.invited, stats.joined, stats.earned], [1, 1, 30]);
  // A second order by the friend does not count again.
  const again = (await s.post('/api/orders', friend)).data;
  assert.equal((await s.app.store.getOrder(again.order.id)).referral, undefined);
});

test('store discount: the store asks, the admin approves, the shop price drops', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.call('POST', '/api/seller/signup', { shopName: 'Fresh Mart', name: 'Fresh Mart', phone: '9123400001', username: 'freshmart', password: 'freshmart-pass-1', agree: true }, { as: 'freshmart' });
  await s.app.store.putProducts([{ id: 'fm1', name: 'Fresh Mart Apples 1kg', seller: 'freshmart', sellerName: 'Fresh Mart', dept: 'fruits', size: '1 kg', price: 200, mrp: 220, stock: 10, img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' }]);
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const ask = b => s.post('/api/seller/promos', { pct: 10, from: today, to: today, all: true, ...b }, { as: 'freshmart' });
  assert.equal((await ask({})).status, 403, 'not before the shop is approved');
  await s.post('/api/staff/sellers/freshmart/status', { status: 'approved' }, { as: 'owner' });
  assert.equal((await ask({ pct: 80 })).status, 400);
  assert.equal((await ask({ all: false, ids: ['not-mine', PICKLE.id] })).status, 400, 'only own products');
  const made = await ask({ all: false, ids: ['fm1'] });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.promo.status, 'pending');
  const price = async () => (await s.get('/api/products/fm1')).data.product;
  assert.equal((await price()).price, 200, 'no change before approval');
  const bell = (await s.get('/api/staff/notifications', { as: 'owner' })).data.items;
  assert.ok(bell.some(n => n.id.startsWith('promos-')));
  assert.equal((await s.post(`/api/staff/promos/${made.data.promo.id}/decide`, { status: 'approved' }, { as: 'owner' })).status, 200);
  assert.deepEqual([(await price()).price, (await price()).mrp], [180, 220]);
  assert.equal((await s.get('/api/seller/promos', { as: 'freshmart' })).data.promos[0].live, true);
  const bought = await s.post('/api/orders', orderBody({ items: [{ id: 'fm1', qty: 1 }] }));
  assert.equal(bought.status, 201, JSON.stringify(bought.data));
  assert.equal(bought.data.order.items[0].total, 180, 'the order is charged the discounted price');
  assert.equal((await s.post(`/api/seller/promos/${made.data.promo.id}/stop`, {}, { as: 'freshmart' })).status, 200);
  assert.equal((await price()).price, 200);
});

test('delivery rating and the daily report', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const o = (await s.post('/api/orders', orderBody())).data;
  await deliver(s, o.order.id);
  assert.equal((await s.post(`/api/orders/${o.order.id}/rate`, { token: o.token, stars: 5, riderStars: 9 })).status, 400);
  const r = await s.post(`/api/orders/${o.order.id}/rate`, { token: o.token, stars: 5, riderStars: 4 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await s.app.store.getOrder(o.order.id)).rating.rider, 4);

  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const rep = (await s.get(`/api/staff/reports/daily?day=${today}`, { as: 'owner' })).data.report;
  assert.equal(rep.orders, 1);
  assert.equal(rep.delivered, 1);
  assert.equal(rep.newCustomers, 1);
  assert.equal(rep.stores[0].name, 'Asha Stores');
  assert.equal(rep.riders[0].name, 'Kumar');
  const csv = await s.get(`/api/staff/reports/daily.csv?day=${today}`, { as: 'owner' });
  assert.match(csv.text, /Kripfresh daily report/);
  assert.equal((await s.get('/api/staff/reports/daily?day=bad', { as: 'owner' })).status, 400);
});
