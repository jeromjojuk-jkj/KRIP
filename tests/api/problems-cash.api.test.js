'use strict';
// Customers report a problem with a delivered order; riders hand in cash.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

async function riderDelivers(s, cash = true) {
  await s.post('/api/staff/riders', { username: 'ravi', password: 'ravi-pass-1', name: 'Ravi', phone: '9840012345' }, { as: 'owner' });
  const R = { as: 'ravi', site: 'rider' };
  await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, R);
  const o = (await s.post('/api/orders', orderBody())).data;
  await s.post(`/api/rider/jobs/${o.order.id}/take`, {}, R);
  assert.equal((await s.post(`/api/rider/jobs/${o.order.id}/delivered`, { cash }, R)).status, 200);
  return { o, R };
}

test('a customer reports a problem; the store and the admin see it; the admin sorts it', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const fresh = (await s.post('/api/orders', orderBody())).data;
  assert.equal((await s.post(`/api/orders/${fresh.order.id}/problem`, { token: fresh.token, type: 'missing', items: [PICKLE.id] })).status, 409, 'not before delivery');
  const { o } = await riderDelivers(s);
  const send = b => s.post(`/api/orders/${o.order.id}/problem`, { token: o.token, ...b });
  assert.equal((await send({ type: 'nope' })).status, 400);
  assert.equal((await send({ type: 'missing', items: [] })).status, 400, 'items needed');
  assert.equal((await s.post(`/api/orders/${o.order.id}/problem`, { token: 'bad', type: 'late' })).status >= 400, true);
  const r = await send({ type: 'damaged', items: [PICKLE.id, 'not-in-order'], note: 'Packet torn' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.order.problem.items, [PICKLE.id]);
  assert.equal(r.data.order.problem.status, 'open');

  const bell = (await s.get('/api/staff/notifications', { as: 'owner' })).data.items;
  assert.ok(bell.some(n => n.id === `problem-${o.order.id}`));
  const list = (await s.get('/api/staff/problems', { as: 'owner' })).data.problems;
  assert.equal(list[0].id, o.order.id);
  assert.deepEqual(list[0].stores, ['Asha Stores']);

  assert.equal((await s.post(`/api/staff/orders/${o.order.id}/problem/resolve`, {}, { as: 'owner' })).status, 400);
  const fixed = await s.post(`/api/staff/orders/${o.order.id}/problem/resolve`, { resolution: 'Refunded ₹34 to your UPI' }, { as: 'owner' });
  assert.equal(fixed.status, 200);
  const mine = (await s.get(`/api/orders/${o.order.id}?token=${o.token}`)).data.order;
  assert.equal(mine.problem.status, 'resolved');
  assert.equal(mine.problem.resolution, 'Refunded ₹34 to your UPI');
  assert.equal((await send({ type: 'late' })).status, 409, 'one report per order once sorted');
});

test('cash a rider collected is shown until the admin records it', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const { o, R } = await riderDelivers(s);
  const total = (await s.app.store.getOrder(o.order.id)).total;
  assert.deepEqual((await s.get('/api/rider/jobs', R)).data.cashDue, { amount: total, orders: 1 });
  const rider = async () => (await s.get('/api/staff/riders', { as: 'owner' })).data.riders.find(r => r.user === 'ravi');
  assert.deepEqual((await rider()).cashDue, { amount: total, orders: 1 });

  const url = '/api/staff/riders/ravi/cash-received';
  assert.equal((await s.post(url, { amount: total - 10 }, { as: 'owner' })).status, 400, 'short needs a reason');
  assert.equal((await s.post(url, { amount: total + 100 }, { as: 'owner' })).status, 400);
  const ok = await s.post(url, { amount: total - 10, note: 'Gave change from his own' }, { as: 'owner' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const after = await rider();
  assert.deepEqual(after.cashDue, { amount: 0, orders: 0 });
  assert.equal(after.cashLog[0].short, 10);
  assert.equal((await s.post(url, {}, { as: 'owner' })).status, 409, 'nothing left');
  assert.equal((await s.get('/api/rider/jobs', R)).data.cashDue.orders, 0);
});
