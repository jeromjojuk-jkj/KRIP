'use strict';
// Customer wallet (store credit for refunds), store quality score, the seller's "yesterday" summary.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

const PHONE = '9876543210';

test('wallet: admin credit, spend with proof, return on cancel, refund to wallet', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const first = (await s.post('/api/orders', orderBody())).data;
  const proofs = [{ id: first.order.id, token: first.token }];
  const url = `/api/staff/customers/${PHONE}/wallet`;
  assert.equal((await s.post(url, { amount: 50 }, { as: 'owner' })).status, 400, 'a reason is needed');
  assert.equal((await s.post(url, { amount: -10, why: 'x' }, { as: 'owner' })).status, 409, 'never below zero');
  const add = await s.post(url, { amount: 50, why: 'Sorry for the late delivery' }, { as: 'owner' });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal(add.data.wallet.balance, 50);

  const mine = (await s.post('/api/wallet', { proofs })).data;
  assert.equal(mine.phone, PHONE);
  assert.equal(mine.balance, 50);
  assert.equal((await s.post('/api/wallet', { proofs: [{ id: first.order.id, token: 'bad' }] })).data.balance, 0, 'no proof, no wallet');

  // Spending needs proof of the phone.
  assert.equal((await s.post('/api/orders', orderBody({ useWallet: true }))).status, 403);
  const paid = await s.post('/api/orders', orderBody({ useWallet: true, proofs }));
  assert.equal(paid.status, 201, JSON.stringify(paid.data));
  const o = await s.app.store.getOrder(paid.data.order.id);
  assert.equal(o.walletUsed, 50);
  assert.equal(paid.data.order.walletUsed, 50);
  assert.equal((await s.post('/api/wallet', { proofs })).data.balance, 0);

  // Cancelling gives the wallet amount back.
  assert.equal((await s.post(`/api/orders/${o.id}/cancel`, { token: paid.data.token })).status, 200);
  assert.equal((await s.post('/api/wallet', { proofs })).data.balance, 50);

  // A big enough wallet pays the whole order.
  await s.post(url, { amount: 500, why: 'Goodwill' }, { as: 'owner' });
  const free = await s.post('/api/orders', orderBody({ useWallet: true, proofs }));
  assert.equal(free.status, 201, JSON.stringify(free.data));
  const fo = await s.app.store.getOrder(free.data.order.id);
  assert.equal(fo.total, 0, "nothing left to pay");
  assert.ok(fo.walletUsed > 0);
  assert.equal(fo.payment.wallet, true);

  const detail = (await s.get(`/api/staff/customers/${PHONE}`, { as: 'owner' })).data;
  assert.ok(detail.wallet.log.length >= 4);
});

test('refund and problem credit go to the wallet', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const o = (await s.post('/api/orders', orderBody())).data;
  const proofs = [{ id: o.order.id, token: o.token }];
  // Mark it paid online, cancel it: a refund is due.
  const stored = await s.app.store.getOrder(o.order.id);
  stored.payment = { method: 'online', status: 'paid' };
  await s.app.store.putOrder(stored);
  assert.equal((await s.post(`/api/staff/orders/${o.order.id}/cancel`, { reason: 'Out of stock' }, { as: 'owner' })).status, 200);
  const r = await s.post(`/api/staff/orders/${o.order.id}/refunded`, { wallet: true }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const bal = (await s.post('/api/wallet', { proofs })).data.balance;
  assert.equal(bal, stored.total);

  // Problem sorted with wallet credit.
  const d = (await s.post('/api/orders', orderBody())).data;
  const dd = await s.app.store.getOrder(d.order.id);
  dd.status = 'delivered';
  dd.deliveredAt = new Date().toISOString();
  await s.app.store.putOrder(dd);
  assert.equal((await s.post(`/api/orders/${d.order.id}/problem`, { token: d.token, type: 'damaged', items: [PICKLE.id] })).status, 200);
  assert.equal((await s.post(`/api/staff/orders/${d.order.id}/problem/resolve`, { credit: 999999 }, { as: 'owner' })).status, 400, 'not more than the order');
  const fix = await s.post(`/api/staff/orders/${d.order.id}/problem/resolve`, { credit: 20 }, { as: 'owner' });
  assert.equal(fix.status, 200, JSON.stringify(fix.data));
  const after = await s.get(`/api/orders/${d.order.id}?token=${d.token}`);
  assert.match(after.data.order.problem.resolution, /₹20 to your Kripfresh wallet/);
  assert.equal((await s.post('/api/wallet', { proofs })).data.balance, bal + 20);
});

test('store quality score and the seller\'s yesterday summary', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await s.post('/api/orders', orderBody())).data.order.id);
  await s.post(`/api/staff/orders/${ids[0]}/cancel`, { reason: 'Test' }, { as: 'owner' });
  const users = (await s.get('/api/staff/users', { as: 'owner' })).data.users;
  const asha = users.find(u => u.user === 'asha-stores');
  assert.equal(asha.perf.orders, 5);
  assert.equal(asha.perf.score, 80, JSON.stringify(asha.perf));

  await s.call('POST', '/api/seller/signup', { shopName: 'Fresh Mart', name: 'Fresh Mart', phone: '9123400001', username: 'freshmart', password: 'freshmart-pass-1', agree: true }, { as: 'freshmart' });
  const home = (await s.get('/api/seller/dashboard', { as: 'freshmart' })).data;
  assert.deepEqual(Object.keys(home.yesterday).sort(), ['cancelled', 'day', 'lowStock', 'orders', 'outOfStock', 'problems', 'sales']);
  assert.equal(home.yesterday.orders, 0);
  assert.equal(home.quality, null);
});
