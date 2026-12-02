// Dispatch and tracking tests: staff sign-in and roles, "Dispatch with Shiprocket Quick", rider progress,
// Shiprocket webhooks, cash collection and delivery economics.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PRIVATE_KEYS } = require('./helpers');
const { stageFor } = require('../../server/couriers');

let s;
test.before(async () => {
  s = await startServer({ SHIPROCKET_WEBHOOK_TOKEN: 'hook-secret-123' });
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

test('Dispatch with Shiprocket Quick: rider quotes, booking, AWB, then status "rider booked"', async () => {
  const created = await newCodOrder();
  const id = created.order.id;
  const list = (await s.get('/api/staff/orders', { as: 'shop' })).data.orders;
  assert.ok(list.some(o => o.id === id), 'new order appears for the shopkeeper');

  const quotes = await s.post(`/api/staff/orders/${id}/courier-quote`, {}, { as: 'shop' });
  assert.equal(quotes.status, 200);
  assert.ok(quotes.data.couriers.length >= 1);
  const cheapest = quotes.data.best;

  const r = await s.post(`/api/staff/orders/${id}/dispatch`, { courierId: cheapest.id }, { as: 'shop' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'dispatched');
  assert.match(r.data.order.courier.awb, /^MOCK\d+/);
  assert.equal(r.data.order.courier.fare, cheapest.rate);
  assert.equal(r.data.order.economics, undefined, 'the shopkeeper does not see delivery economics');

  const again = await s.post(`/api/staff/orders/${id}/dispatch`, {}, { as: 'shop' });
  assert.equal(again.status, 409, 'cannot dispatch twice');

  const owner = (await s.get(`/api/staff/orders/${id}`, { as: 'owner' })).data.order;
  assert.equal(owner.economics.deliveryCharge, 30.9);
  assert.equal(owner.economics.courierActual, cheapest.rate);
  assert.equal(owner.economics.contribution, Math.round((30.9 - cheapest.rate) * 100) / 100);

  const customer = await track(created);
  assert.equal(customer.status, 'dispatched');
  assert.equal(customer.courier.awb, r.data.order.courier.awb);
  assert.doesNotMatch(JSON.stringify(customer), PRIVATE_KEYS);
});

test('customer tracking follows the rider until delivery, then cash is collected', async () => {
  const created = await newCodOrder();
  const id = created.order.id;
  const { data } = await s.post(`/api/staff/orders/${id}/dispatch`, {}, { as: 'shop' });
  const awb = data.order.courier.awb;

  const seen = [];
  for (let i = 0; i < 4; i++) {
    await s.post('/api/mock/courier/advance', { awb });
    seen.push((await track(created)).status);
  }
  assert.deepEqual(seen, ['rider_assigned', 'picked_up', 'picked_up', 'delivered']);
  const done = await track(created);
  assert.deepEqual(done.timeline.map(t => t.status), ['placed', 'dispatched', 'rider_assigned', 'picked_up', 'delivered']);
  assert.equal(done.courier.rider.name, 'Test Rider');
  assert.equal(done.payment.status, 'cod_due');

  const cash = await s.post(`/api/staff/orders/${id}/cash-collected`, {}, { as: 'shop' });
  assert.equal(cash.data.order.payment.status, 'cod_collected');
  assert.equal((await track(created)).payment.status, 'cod_collected');
});

test('Shiprocket webhook updates the order; a wrong token is rejected; status never goes backwards', async () => {
  const created = await newCodOrder();
  const { data } = await s.post(`/api/staff/orders/${created.order.id}/dispatch`, {}, { as: 'shop' });
  const awb = data.order.courier.awb;
  const hook = (body, token) => s.call('POST', '/api/webhooks/shiprocket', body, { headers: { 'x-api-key': token } });

  assert.equal((await hook({ awb, current_status: 'DELIVERED' }, 'wrong-token-xyz')).status, 401);
  assert.equal((await hook({ awb, current_status: 'PICKED UP' }, 'hook-secret-123')).data.status, 'picked_up');
  assert.equal((await hook({ awb, current_status: 'OUT FOR PICKUP' }, 'hook-secret-123')).data.status, 'picked_up', 'no step backwards');
  assert.equal((await hook({ awb: 'UNKNOWN1', current_status: 'DELIVERED' }, 'hook-secret-123')).data.matched, false);
  assert.equal((await hook({ awb, current_status: 'DELIVERED' }, 'hook-secret-123')).data.status, 'delivered');
});

test('cancelling a dispatched order cancels the rider booking too', async () => {
  const created = await newCodOrder();
  const { data } = await s.post(`/api/staff/orders/${created.order.id}/dispatch`, {}, { as: 'shop' });
  const r = await s.post(`/api/staff/orders/${created.order.id}/cancel`, { reason: 'Customer called' }, { as: 'shop' });
  assert.equal(r.data.order.status, 'cancelled');
  assert.ok(r.data.order.courier.cancelledAt);
  const t = await s.app.courier.track(data.order.courier);
  assert.equal(t.rawStatus, 'CANCELED');
});

test("owner's delivery report adds up charges, courier costs and cash still to collect", async () => {
  const r = await s.get('/api/staff/report?days=1', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.ok(r.data.orders >= 3);
  assert.equal(r.data.deliveryCharges, Math.round(r.data.orders * 30.9 * 100) / 100);
  assert.ok(r.data.courierCosts > 0);
  assert.ok(r.data.cashToCollect >= 98.9);
  assert.equal((await s.get('/api/staff/report', { as: 'shop' })).status, 404);
});

test('courier status text maps to delivery stages', () => {
  const cases = {
    'AWB ASSIGNED': 'booked', 'PICKUP SCHEDULED': 'booked', 'RIDER ASSIGNED': 'rider_assigned', 'OUT FOR PICKUP': 'rider_assigned',
    'PICKED UP': 'picked_up', 'OUT FOR DELIVERY': 'picked_up', 'In Transit': 'picked_up', DELIVERED: 'delivered',
    UNDELIVERED: 'issue', 'RTO INITIATED': 'issue', CANCELED: 'cancelled', 'Cancelled': 'cancelled', '': null, 'SOMETHING ELSE': null,
  };
  for (const [raw, stage] of Object.entries(cases)) assert.equal(stageFor(raw), stage, raw);
});
