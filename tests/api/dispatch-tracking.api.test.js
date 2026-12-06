// Delivery tests: staff sign-in and roles, packing, sending an order out with the shop's own rider,
// customer tracking, delivered, cash collection and delivery economics.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PRIVATE_KEYS } = require('./helpers');

let s;
test.before(async () => {
  s = await startServer();
  await s.login('shop');
  await s.login('owner');
});
test.after(() => s.close());

const newCodOrder = async () => (await s.post('/api/orders', orderBody())).data;
const track = async ({ order, token }) => (await s.get(`/api/orders/${order.id}?token=${token}`)).data.order;

test('staff must sign in; the vendor portal has no owner settings', async () => {
  assert.equal((await s.get('/api/staff/orders', { site: 'vendor' })).status, 401);
  assert.equal((await s.post('/api/staff/login', { username: 'shop', password: 'wrong' }, { site: 'vendor' })).status, 401);
  assert.equal((await s.get('/api/staff/orders', { as: 'shop' })).status, 200);
  assert.equal((await s.get('/api/staff/settings', { as: 'shop' })).status, 404);
  assert.equal((await s.get('/api/staff/settings', { as: 'owner' })).status, 200);
});

test('Out for delivery: packed, then sent out with the rider; the customer sees the rider and can call', async () => {
  const created = await newCodOrder();
  const id = created.order.id;
  const list = (await s.get('/api/staff/orders', { as: 'shop' })).data.orders;
  assert.ok(list.some(o => o.id === id), 'new order appears for the shopkeeper');

  assert.equal((await s.post(`/api/staff/orders/${id}/delivered`, {}, { as: 'shop' })).status, 409, 'not delivered before it goes out');
  assert.equal((await s.post(`/api/staff/orders/${id}/pack`, {}, { as: 'shop' })).data.order.status, 'packed');
  assert.equal((await track(created)).statusLabel, 'Packed');

  const bad = await s.post(`/api/staff/orders/${id}/out-for-delivery`, { riderName: 'Ravi', riderPhone: '12345' }, { as: 'shop' });
  assert.equal(bad.status, 400, 'a wrong phone number is refused');
  const r = await s.post(`/api/staff/orders/${id}/out-for-delivery`, { riderName: '  Ravi  Kumar ', riderPhone: '+91 98400 12345' }, { as: 'shop' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'picked_up');
  assert.deepEqual(r.data.order.rider, { name: 'Ravi Kumar', phone: '9840012345' });
  assert.equal(r.data.order.economics, undefined, 'the shopkeeper does not see delivery economics');
  assert.equal((await s.post(`/api/staff/orders/${id}/out-for-delivery`, {}, { as: 'shop' })).status, 409, 'cannot send out twice');

  const owner = (await s.get(`/api/staff/orders/${id}`, { as: 'owner' })).data.order;
  assert.equal(owner.economics.deliveryCharge, 30.9);
  assert.equal(owner.economics.deliveryCost, 10.9);
  assert.equal(owner.economics.contribution, 20);

  const customer = await track(created);
  assert.equal(customer.status, 'picked_up');
  assert.equal(customer.statusLabel, 'On the way to you');
  assert.deepEqual(customer.rider, { name: 'Ravi Kumar', phone: '9840012345' });
  assert.doesNotMatch(JSON.stringify(customer), PRIVATE_KEYS);
});

test('sent out without a rider name, then delivered; cash is collected', async () => {
  const created = await newCodOrder();
  const id = created.order.id;
  const out = await s.post(`/api/staff/orders/${id}/out-for-delivery`, {}, { as: 'shop' });
  assert.equal(out.data.order.status, 'picked_up', 'straight from placed is fine');
  assert.equal((await track(created)).rider, null);

  assert.equal((await s.post(`/api/staff/orders/${id}/delivered`, {}, { as: 'shop' })).data.order.status, 'delivered');
  const done = await track(created);
  assert.deepEqual(done.timeline.map(t => t.status), ['placed', 'picked_up', 'delivered']);
  assert.equal(done.payment.status, 'cod_due');

  const cash = await s.post(`/api/staff/orders/${id}/cash-collected`, {}, { as: 'shop' });
  assert.equal(cash.data.order.payment.status, 'cod_collected');
  assert.equal((await track(created)).payment.status, 'cod_collected');
});

test('an order out for delivery can still be cancelled; the courier routes are gone', async () => {
  const created = await newCodOrder();
  const id = created.order.id;
  await s.post(`/api/staff/orders/${id}/out-for-delivery`, { riderName: 'Ravi' }, { as: 'shop' });
  const r = await s.post(`/api/staff/orders/${id}/cancel`, { reason: 'Customer called' }, { as: 'shop' });
  assert.equal(r.data.order.status, 'cancelled');
  for (const path of [`/api/staff/orders/${id}/courier-quote`, `/api/staff/orders/${id}/dispatch`, `/api/staff/orders/${id}/track`]) {
    assert.equal((await s.post(path, {}, { as: 'shop' })).status, 404, path);
  }
  assert.equal((await s.post('/api/webhooks/shiprocket', {})).status, 404);
});

test("owner's delivery report adds up charges, delivery costs and cash still to collect", async () => {
  const r = await s.get('/api/staff/report?days=1', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.ok(r.data.orders >= 2);
  assert.equal(r.data.deliveryCharges, Math.round(r.data.orders * 30.9 * 100) / 100);
  assert.equal(r.data.deliveryCosts, Math.round(r.data.orders * 10.9 * 100) / 100);
  assert.ok(r.data.cashToCollect >= 98.9);
  assert.equal((await s.get('/api/staff/report', { as: 'shop' })).status, 404);
});
