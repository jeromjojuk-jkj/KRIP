// Delivery hand-off: a seller (or the shop) adds who carries the order, e.g. a Rapido driver, with their mobile and the
// app's live tracking link. The customer can call them and open the link; the shop's own riders share live location.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 7)]).toString('base64');
const RAPIDO = { via: 'rapido', name: 'Suresh', phone: '98400 11111', link: 'https://rapido.bike/track/abc123' };

let s;
let oilId;
test.before(async () => {
  s = await startServer();
  let r = await s.call('POST', '/api/seller/signup', { shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '9123400000', username: 'ravi', password: 'ravi-pass-1', agree: true }, { as: 'ravi' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await s.login('owner');
  await s.post('/api/staff/sellers/ravi/size', { size: 'small' }, { as: 'owner' });
  const { payment } = (await s.post('/api/seller/fee/pay', {}, { as: 'ravi' })).data;
  const signed = (await s.post('/api/mock/pay', { orderId: payment.orderId }, { site: 'vendor' })).data;
  assert.equal((await s.post('/api/seller/fee/verify', signed, { as: 'ravi' })).status, 200);
  r = await s.post('/api/seller/products', { name: 'Groundnut Oil 1L', dept: 'staples', price: 180, mrp: 200, size: '1 L', image: WEBP, type: 'image/webp' }, { as: 'ravi' });
  oilId = r.data.product.id;
  await s.login('owner');
  await s.post('/api/staff/sellers/ravi/status', { status: 'approved' }, { as: 'owner' });
  for (const p of (await s.get('/api/staff/listings/review', { as: 'owner' })).data.products) {
    await s.post(`/api/staff/products/${p.id}/review`, { decision: 'approved' }, { as: 'owner' });
  }
});
test.after(() => s.close());

async function order(items) {
  const r = await s.post('/api/orders', orderBody({ items }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { ...r.data.order, token: r.data.token };
}
const track = o => s.get(`/api/orders/${o.id}?token=${o.token}`).then(r => r.data.order);

test('a seller sends their own order with Rapido: the customer can call and track it live', async () => {
  const o = await order([{ id: oilId, qty: 1 }]);
  const mine = (await s.get('/api/seller/orders', { as: 'ravi' })).data.orders.find(x => x.id === o.id);
  assert.equal(mine.soleSeller, true);
  assert.equal(mine.customer.name, 'Asha Kumar');
  assert.equal(mine.toCollect, o.total, 'cash on delivery: the seller knows what the customer pays');

  let r = await s.put(`/api/seller/orders/${o.id}/delivery`, { ...RAPIDO, phone: '' }, { as: 'ravi' });
  assert.equal(r.status, 400, 'the mobile number is needed');
  r = await s.put(`/api/seller/orders/${o.id}/delivery`, { ...RAPIDO, link: 'javascript:alert(1)' }, { as: 'ravi' });
  assert.equal(r.status, 400, 'only web links');
  r = await s.put(`/api/seller/orders/${o.id}/delivery`, RAPIDO, { as: 'ravi' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'rider_assigned', 'booked: the partner is on the way to the store');
  assert.equal(r.data.order.mode, 'partner');
  assert.equal(r.data.order.delivery.phone, '9840011111');
  assert.equal((await track(o)).status, 'rider_assigned');

  r = await s.post(`/api/seller/orders/${o.id}/picked-up`, {}, { as: 'ravi' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'picked_up');
  let t = await track(o);
  assert.equal(t.status, 'picked_up');
  assert.deepEqual(t.deliveries, [{ from: '', name: 'Suresh', phone: '9840011111', via: 'Rapido', link: 'https://rapido.bike/track/abc123' }]);
  assert.deepEqual(t.rider, { name: 'Suresh', phone: '9840011111' });

  // a link without https:// is fixed; the seller can change the person later
  r = await s.put(`/api/seller/orders/${o.id}/delivery`, { ...RAPIDO, name: '', link: 'rapido.bike/track/xyz' }, { as: 'ravi' });
  assert.equal(r.status, 200);
  t = await track(o);
  assert.equal(t.deliveries[0].link, 'https://rapido.bike/track/xyz');

  // the admin sees it on the order
  const staff = (await s.get(`/api/staff/orders/${o.id}`, { as: 'owner' })).data.order;
  assert.equal(staff.handoffs[0].from, 'ravi');
  assert.equal(staff.handoffs[0].viaLabel, 'Rapido');

  r = await s.post(`/api/seller/orders/${o.id}/delivered`, {}, { as: 'ravi' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await track(o)).status, 'delivered');
  assert.equal((await s.put(`/api/seller/orders/${o.id}/delivery`, RAPIDO, { as: 'ravi' })).status, 409, 'finished');
});

test('an order with the shop\'s items too: the seller sends their part, the shop the rest', async () => {
  const o = await order([{ id: oilId, qty: 1 }, { id: PICKLE.id, qty: 1 }]);
  let r = await s.put(`/api/seller/orders/${o.id}/delivery`, RAPIDO, { as: 'ravi' });
  assert.equal(r.status, 200);
  assert.equal(r.data.order.status, 'placed', 'still waiting for the other part');
  assert.equal(r.data.order.soleSeller, false);
  assert.equal((await s.post(`/api/seller/orders/${o.id}/delivered`, {}, { as: 'ravi' })).status, 403);
  await s.login('shop');
  assert.equal((await s.put(`/api/seller/orders/${o.id}/delivery`, RAPIDO, { as: 'shop' })).status, 403, 'shop staff use their own route');

  // the shop sends the whole order with Porter
  r = await s.put(`/api/staff/orders/${o.id}/delivery`, { from: 'shop', via: 'porter', phone: '9840022222', link: 'https://porter.in/t/1' }, { as: 'shop' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'rider_assigned', 'the seller\'s partner has not collected yet');
  r = await s.post(`/api/seller/orders/${o.id}/picked-up`, {}, { as: 'ravi' });
  assert.equal(r.data.order.status, 'picked_up');
  const t = await track(o);
  assert.equal(t.deliveries.length, 2);
  assert.deepEqual(t.deliveries.map(d => [d.from, d.via]), [['Ravi Stores', 'Rapido'], ['Kripfresh', 'Porter']]);
  assert.equal(t.rider, null, 'two people: listed separately');
});

test('the shop\'s "Out for delivery" also takes how it goes and a tracking link', async () => {
  const o = await order([{ id: PICKLE.id, qty: 1 }]);
  const r = await s.post(`/api/staff/orders/${o.id}/out-for-delivery`, { riderName: 'Mani', riderPhone: '9840033333', via: 'rapido', link: 'https://rapido.bike/x' }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = await track(o);
  assert.deepEqual(t.deliveries[0], { from: '', name: 'Mani', phone: '9840033333', via: 'Rapido', link: 'https://rapido.bike/x' });
});

test('own riders share their live location; the customer sees it while the order is on the way', async () => {
  await s.post('/api/staff/riders', { username: 'kumar', password: 'rider-pass-1', name: 'Kumar', phone: '9840012345' }, { as: 'owner' });
  await s.call('POST', '/api/staff/login', { username: 'kumar', password: 'rider-pass-1' }, { as: 'kumar', site: 'rider' });
  const R = { as: 'kumar', site: 'rider' };
  const o = await order([{ id: PICKLE.id, qty: 1 }]);
  assert.equal((await s.post(`/api/rider/jobs/${o.id}/take`, {}, R)).status, 200);
  assert.equal((await s.post('/api/rider/location', { lat: 51.5, lon: -0.1 }, R)).status, 400, 'outside India');
  const r = await s.post('/api/rider/location', { lat: 13.0412345, lon: 80.1712345, acc: 12 }, R);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.orders, 1);
  const t = await track(o);
  assert.equal(t.live.lat, 13.04123);
  assert.equal(t.live.lon, 80.17123);
  await s.post(`/api/rider/jobs/${o.id}/delivered`, { cash: true }, R);
  assert.equal((await track(o)).live, null, 'not after delivery');
});
