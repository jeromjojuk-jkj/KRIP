'use strict';
// Back-in-stock call lists, weekly payout reminders, rider duty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

test('a product back in stock shows a call list until the owner marks it done', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.put('/api/staff/stock', { id: PICKLE.id, inStock: false }, { as: 'owner' });
  await s.post('/api/wants', { id: PICKLE.id, phone: '9840011111' });
  const bell = async () => (await s.get('/api/staff/notifications', { as: 'owner' })).data.items;
  assert.ok(!(await bell()).some(n => n.id.startsWith('back-')), 'not while still out');
  await s.put('/api/staff/stock', { id: PICKLE.id, inStock: true }, { as: 'owner' });
  const back = (await bell()).find(n => n.id.startsWith('back-'));
  assert.ok(back, 'bell shows it');
  assert.match(back.detail, /9840011111/);
  const w = (await s.get('/api/staff/wants', { as: 'owner' })).data.wants[0];
  assert.equal(w.inStockNow, true);
  const after = await s.post('/api/staff/wants/done', { key: w.key }, { as: 'owner' });
  assert.equal(after.data.wants.length, 0);
  assert.ok(!(await bell()).some(n => n.id.startsWith('back-')));
});

test('weekly payout reminder lists stores with a balance until the round is done', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  const o = (await s.post('/api/orders', orderBody())).data;
  await s.post(`/api/staff/orders/${o.order.id}/status`, { status: 'delivered' }, { as: 'owner' });
  const stored = await s.app.store.getOrder(o.order.id);
  if (stored.status !== 'delivered') { stored.status = 'delivered'; stored.timeline.push({ status: 'delivered', at: new Date().toISOString() }); await s.app.store.putOrder(stored); }
  const due = (await s.get('/api/staff/payouts/due', { as: 'owner' })).data;
  assert.equal(due.stores[0].user, 'asha-stores');
  assert.ok(due.total > 0);
  assert.equal(due.reminder, true);
  const bell = async () => (await s.get('/api/staff/notifications', { as: 'owner' })).data.items;
  assert.ok((await bell()).some(n => n.id.startsWith('payouts-')));
  const done = (await s.post('/api/staff/payouts/round', {}, { as: 'owner' })).data;
  assert.equal(done.reminder, false);
  assert.ok(!(await bell()).some(n => n.id.startsWith('payouts-')));
});

test('riders off duty see no orders to pick up and cannot take one', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.post('/api/staff/riders', { username: 'ravi', password: 'ravi-pass-1', name: 'Ravi', phone: '9840012345' }, { as: 'owner' });
  const R = { as: 'ravi', site: 'rider' };
  await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, R);
  const o = (await s.post('/api/orders', orderBody())).data;
  assert.equal((await s.get('/api/rider/jobs', R)).data.ready.length, 1);
  assert.equal((await s.put('/api/rider/duty', { on: false }, R)).data.onDuty, false);
  const jobs = (await s.get('/api/rider/jobs', R)).data;
  assert.equal(jobs.onDuty, false);
  assert.equal(jobs.ready.length, 0);
  assert.equal((await s.post(`/api/rider/jobs/${o.order.id}/take`, {}, R)).status, 409);
  assert.equal((await s.get('/api/staff/riders', { as: 'owner' })).data.riders.find(r => r.user === 'ravi').onDuty, false);
  await s.put('/api/rider/duty', { on: true }, R);
  assert.equal((await s.post(`/api/rider/jobs/${o.order.id}/take`, {}, R)).status, 200);
});
