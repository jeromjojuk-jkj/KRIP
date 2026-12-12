'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 7)]).toString('base64');
const oil = { name: 'Groundnut Oil 1L', dept: 'staples', price: 180, mrp: 200, size: '1 L', image: WEBP, type: 'image/webp' };

async function seller(s) {
  const r = await s.call('POST', '/api/seller/signup', { shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '98765 43210', username: 'ravi', password: 'ravi-pass-1', agree: true }, { as: 'ravi' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await s.login('owner');
  await s.post('/api/staff/sellers/ravi/fee', { status: 'waived' }, { as: 'owner' });
  await s.post('/api/staff/sellers/ravi/status', { status: 'approved' }, { as: 'owner' });
  const { id } = (await s.post('/api/seller/products', { ...oil, stock: 10 }, { as: 'ravi' })).data.product;
  for (const p of (await s.get('/api/staff/listings/review', { as: 'owner' })).data.products) {
    await s.post(`/api/staff/products/${p.id}/review`, { decision: 'approved' }, { as: 'owner' });
  }
  return id;
}

/** Marks an order delivered at a given time. */
async function deliver(s, id, at) {
  const o = await s.app.store.getOrder(id);
  o.status = 'delivered';
  o.timeline.push({ status: 'delivered', at });
  await s.app.store.putOrder(o);
}

test('payout requests: money is withdrawable 24 working hours after delivery; the owner pays or declines', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const id = await seller(s);
  const a = (await s.post('/api/orders', orderBody({ items: [{ id, qty: 2 }] }))).data.order; // ₹360
  const b = (await s.post('/api/orders', orderBody({ items: [{ id, qty: 1 }] }))).data.order; // ₹180
  await deliver(s, a.id, new Date(Date.now() - 4 * 864e5).toISOString()); // long ago: ready
  await deliver(s, b.id, new Date().toISOString()); // just now: on hold

  let e = (await s.get('/api/seller/earnings', { as: 'ravi' })).data;
  assert.deepEqual([e.money.earned, e.money.available, e.money.onHold], [540, 360, 180]);

  // No payout details yet.
  assert.match((await s.post('/api/seller/payout-requests', {}, { as: 'ravi' })).data.error, /UPI ID or bank/);
  await s.put('/api/seller/profile', { payout: { upi: 'ravi@okaxis' } }, { as: 'ravi' });
  assert.match((await s.post('/api/seller/payout-requests', { amount: 500 }, { as: 'ravi' })).data.error, /up to ₹360/);

  let r = await s.post('/api/seller/payout-requests', { amount: 200 }, { as: 'ravi' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.money.requested, r.data.money.available], [200, 160]);
  const first = r.data.requests[0].id;
  r = await s.post('/api/seller/payout-requests', {}, { as: 'ravi' }); // the rest
  assert.equal(r.data.requests[0].amount, 160);
  const second = r.data.requests[0].id;
  assert.equal(r.data.money.available, 0);

  // The owner sees both, and the bell says so.
  const list = (await s.get('/api/staff/payout-requests', { as: 'owner' })).data.requests;
  assert.equal(list.filter(q => q.status === 'pending').length, 2);
  assert.equal(list[0].payout.upi, 'ravi@okaxis');
  assert.ok((await s.get('/api/staff/notifications', { as: 'owner' })).data.items.some(n => /Payout requested/.test(n.title)));
  assert.equal((await s.get('/api/staff/payout-requests', { as: 'ravi' })).status, 404, 'owner only');

  // Paid needs a reference; it is then a recorded payout.
  assert.equal((await s.post(`/api/staff/payout-requests/ravi/${first}`, { action: 'paid' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post(`/api/staff/payout-requests/ravi/${first}`, { action: 'paid', ref: 'UPI 7788' }, { as: 'owner' })).status, 200);
  assert.equal((await s.post(`/api/staff/payout-requests/ravi/${first}`, { action: 'paid', ref: 'UPI 7788' }, { as: 'owner' })).status, 409, 'only once');
  assert.equal((await s.post(`/api/staff/payout-requests/ravi/${second}`, { action: 'reject', note: 'Bank details do not match' }, { as: 'owner' })).status, 200);

  e = (await s.get('/api/seller/earnings', { as: 'ravi' })).data;
  assert.deepEqual([e.money.paidOut, e.money.requested, e.money.available, e.money.balance], [200, 0, 160, 340]);
  assert.deepEqual(e.requests.map(q => q.status), ['rejected', 'paid']);
  assert.equal(e.payouts[0].ref, 'UPI 7788');

  // A waiting request can be cancelled by the store.
  const q = (await s.post('/api/seller/payout-requests', { amount: 50 }, { as: 'ravi' })).data.requests[0].id;
  assert.equal((await s.call('DELETE', `/api/seller/payout-requests/${q}`, undefined, { as: 'ravi' })).status, 200);
  assert.equal((await s.get('/api/seller/earnings', { as: 'ravi' })).data.money.available, 160);
});

test('refund policy: the owner sets the window and where refunds go; no-returns reasons only after delivery', async t => {
  const s = await startServer();
  t.after(() => s.close());
  assert.deepEqual((await s.get('/api/config')).data.refunds, { hours: 48, to: 'original' });
  await s.login('owner');
  assert.equal((await s.put('/api/staff/settings', { refunds: { hours: 500 } }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/settings', { refunds: { hours: 24, to: 'wallet' } }, { as: 'owner' })).status, 200);
  assert.deepEqual((await s.get('/api/config')).data.refunds, { hours: 24, to: 'wallet' });

  const o = (await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 1 }] }))).data;
  await deliver(s, o.order.id, new Date(Date.now() - 30 * 3600e3).toISOString());
  const late = await s.post(`/api/orders/${o.order.id}/problem`, { token: o.token, type: 'not_received' });
  assert.equal(late.status, 409);
  assert.match(late.data.error, /24 hours/);

  const o2 = (await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 1 }] }))).data;
  await deliver(s, o2.order.id, new Date().toISOString());
  const ok = await s.post(`/api/orders/${o2.order.id}/problem`, { token: o2.token, type: 'not_received' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.order.problem.label, "Order didn't reach me");
});

test('tracking: the order page carries map points for the store and home, never the store name', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const o = (await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 1 }] }))).data;
  const v = (await s.get(`/api/orders/${o.order.id}?token=${o.token}`)).data.order;
  assert.ok(Array.isArray(v.stores));
  for (const p of v.stores) assert.deepEqual(Object.keys(p).sort(), ['lat', 'lon']);
  assert.ok(v.home && Number.isFinite(v.home.lat));
  assert.equal(v.acceptedAt, null);
});
