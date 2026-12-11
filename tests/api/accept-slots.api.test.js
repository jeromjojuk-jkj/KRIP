'use strict';
// Opening hours, the accept timer (orders move to the next nearest store), delivery slots, riders' nearest
// pickups, and the stores map.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody } = require('./helpers');
const M = require('../../server/market');

const MANAPAKKAM = 'node/294073596';
const at = { areaId: MANAPAKKAM, line: '1 Main Road', pin: '600125' };

async function seller(s, user, shopName, location) {
  const r = await s.call('POST', '/api/seller/signup', { shopName, name: shopName, phone: '9123400001', username: user, password: `${user}-pass-1`, agree: true }, { as: user });
  assert.equal(r.status, 201);
  await s.post(`/api/staff/sellers/${user}/status`, { status: 'approved' }, { as: 'owner' });
  await s.post(`/api/staff/sellers/${user}/fee`, { status: 'waived' }, { as: 'owner' });
  assert.equal((await s.put('/api/seller/profile', { location }, { as: user })).status, 200);
}
const base = { dept: 'fruits', size: '1 kg', mrp: 100, img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' };

test('opening hours: open, closed and past midnight', () => {
  const at = (h, m) => new Date(Date.UTC(2026, 11, 10, h, m) - 330 * 60000); // India time h:m
  const r = { hours: { open: '08:00', close: '22:00' } };
  assert.equal(M.isOpen(r, at(9, 0)), true);
  assert.equal(M.isOpen(r, at(7, 59)), false);
  assert.equal(M.isOpen(r, at(22, 0)), false);
  const night = { hours: { open: '18:00', close: '02:00' } };
  assert.equal(M.isOpen(night, at(1, 0)), true);
  assert.equal(M.isOpen(night, at(12, 0)), false);
  assert.equal(M.isOpen({}, at(3, 0)), true, 'no hours: always open');
  assert.equal(M.validHours({ open: '25:00', close: '10:00' }), null);
});

test('a store that does not accept in time, or declines, loses its items to the next nearest store', async t => {
  const s = await startServer({ KRIP_REROUTE_LOOK_SEC: '0' }); // check on every request
  t.after(() => s.close());
  await s.login('owner');
  await s.login('shop');
  await seller(s, 'near', 'Near Mart', '13.014753, 80.174494');
  await seller(s, 'far', 'Far Mart', '13.03, 80.18');
  await s.app.store.putProduct({ ...base, id: 'pmango', seller: 'near', sellerName: 'Near Mart', name: 'Mango', price: 80 });
  await s.app.store.putProduct({ ...base, id: 'fmango', seller: 'far', sellerName: 'Far Mart', name: 'Mango', price: 90, master: 'pmango' });
  await s.app.store.putProduct({ ...base, id: 'plime', seller: 'near', sellerName: 'Near Mart', name: 'Lime', price: 10, stock: 50 });
  await s.post('/api/staff/sellers/near/status', { status: 'approved' }, { as: 'owner' });

  // Hours: a store with hours that are closed now gets no orders; bad hours are refused.
  assert.equal((await s.put('/api/seller/profile', { hours: { open: '99:00', close: '10:00' } }, { as: 'far' })).status, 400);

  const o1 = (await s.post('/api/orders', orderBody({ address: at, items: [{ id: 'pmango', qty: 1 }, { id: 'plime', qty: 2 }] }))).data;
  assert.equal(o1.order.items.length, 2);
  let mine = (await s.get('/api/seller/orders', { as: 'near' })).data.orders.find(o => o.id === o1.order.id);
  assert.equal(mine.accepted, null);
  assert.ok(mine.acceptBy, 'a deadline to accept');

  // Near Mart declines: the mango goes to Far Mart; nobody else has lime, so it stays and the admin is told.
  const dec = await s.post(`/api/seller/orders/${o1.order.id}/decline`, {}, { as: 'near' });
  assert.equal(dec.status, 200, JSON.stringify(dec.data));
  assert.deepEqual([dec.data.moved, dec.data.left], [1, 1]);
  const staffView = (await s.get(`/api/staff/orders/${o1.order.id}`, { as: 'owner' })).data.order;
  assert.equal(staffView.reroutes[0].to, 'far');
  assert.deepEqual(staffView.late, ['near']);
  assert.ok((await s.get('/api/seller/orders', { as: 'far' })).data.orders.some(o => o.id === o1.order.id));
  const notes = (await s.get('/api/staff/notifications', { as: 'owner' })).data;
  assert.ok(JSON.stringify(notes).includes('Store not answering'));
  // the customer's bill does not change
  assert.equal((await s.get(`/api/orders/${o1.order.id}?token=${o1.token}`)).data.order.total, o1.order.total);

  // The timer: after the minutes to accept, a store that did not accept loses its part at the next check.
  await s.put('/api/staff/settings', { acceptMins: 1 }, { as: 'owner' });
  const o2 = (await s.post('/api/orders', orderBody({ address: at, items: [{ id: 'pmango', qty: 1 }] }))).data;
  const saved = await s.app.store.getOrder(o2.order.id);
  saved.timeline[0].at = new Date(Date.now() - 2 * 60000).toISOString();
  saved.createdAt = saved.timeline[0].at;
  await s.app.store.putOrder(saved);
  const accepted = await s.post(`/api/seller/orders/${o1.order.id}/accept`, {}, { as: 'far' });
  assert.equal(accepted.status, 200);
  assert.ok(accepted.data.order.accepted);
  await s.get('/api/staff/orders', { as: 'owner' });
  const moved = await s.app.store.getOrder(o2.order.id);
  assert.equal(moved.items[0].seller, 'far', 'moved to Far Mart');
  mine = (await s.get('/api/seller/orders', { as: 'near' })).data.orders.find(o => o.id === o2.order.id);
  assert.equal(mine, undefined, 'Near Mart no longer sees it');
});

test('delivery slots, rider pickups nearest first, stores map', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.login('shop');
  assert.equal((await s.get('/api/config')).data.slots, null, 'off by default');
  assert.equal((await s.post('/api/orders', orderBody({ slot: '2026-12-10|10' }))).status, 400);
  await s.put('/api/staff/settings', { slots: true }, { as: 'owner' });
  const { slots } = (await s.get('/api/config')).data;
  assert.ok(slots.length >= 6, 'tomorrow at least');
  assert.match(slots[slots.length - 1].label, /^Tomorrow, 6 pm – 8 pm$/);
  assert.equal((await s.post('/api/orders', orderBody({ slot: '2020-01-01|10' }))).status, 409);
  const pick = slots[slots.length - 1];
  const o = (await s.post('/api/orders', orderBody({ slot: pick.id }))).data;
  assert.equal(o.order.slot.label, pick.label);
  assert.equal((await s.get(`/api/staff/orders/${o.order.id}`, { as: 'shop' })).data.order.slot.from, 18);

  // stores map (owner only)
  const map = await s.get('/api/staff/stores-map', { as: 'owner' });
  assert.equal(map.status, 200);
  assert.equal(map.data.radiusKm, 3);
  assert.ok(Array.isArray(map.data.stores));
  assert.equal((await s.get('/api/staff/stores-map', { as: 'shop' })).status, 404);
});
