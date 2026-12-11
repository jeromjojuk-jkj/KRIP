'use strict';
// Minimum order, which store a product comes from, sellers' bulk price/stock and sales insights, rider pay.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

test('minimum order value', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  assert.equal((await s.put('/api/staff/settings', { minOrder: 99999 }, { as: 'owner' })).status, 400);
  await s.put('/api/staff/settings', { minOrder: 5000 }, { as: 'owner' });
  assert.equal((await s.get('/api/config')).data.minOrder, 5000);
  const r = await s.post('/api/orders', orderBody());
  assert.equal(r.status, 409);
  assert.match(r.data.error, /minimum order is ₹5000/);
  await s.put('/api/staff/settings', { minOrder: 0 }, { as: 'owner' });
  assert.equal((await s.post('/api/orders', orderBody())).status, 201);

  const page = (await s.get(`/api/products/${PICKLE.id}`)).data.product;
  assert.doesNotMatch(JSON.stringify(page), /Asha Stores/, 'the product page does not name the seller');
});

test('sellers download and upload their price list; the home page shows their sales', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.call('POST', '/api/seller/signup', { shopName: 'Fresh Mart', name: 'Fresh Mart', phone: '9123400001', username: 'freshmart', password: 'freshmart-pass-1', agree: true }, { as: 'freshmart' });
  await s.post('/api/staff/sellers/freshmart/status', { status: 'approved' }, { as: 'owner' });
  await s.post('/api/staff/sellers/freshmart/fee', { status: 'waived' }, { as: 'owner' });
  const base = { seller: 'freshmart', sellerName: 'Fresh Mart', dept: 'fruits', size: '1 kg', img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' };
  await s.app.store.putProduct({ ...base, id: 'pa', name: 'Apple, Shimla', price: 200, mrp: 220, stock: 10 });
  await s.app.store.putProduct({ ...base, id: 'pb', name: 'Banana', price: 50, mrp: 60 });
  await s.app.store.putProduct({ ...base, id: 'px', name: 'Guava', price: 40, mrp: 40, seller: 'someone' });

  const csv = await s.get('/api/seller/products.csv', { as: 'freshmart' });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /id,name,price,mrp,stock/);
  assert.match(csv.text, /pa,"Apple, Shimla",200,220,10/);
  assert.doesNotMatch(csv.text, /Guava/, 'only their own products');

  const up = await s.post('/api/seller/products/bulk', { rows: [
    { id: 'pa', price: '190', mrp: '220', stock: '25' },
    { id: 'pb', price: '50', mrp: '60', stock: '' },
    { id: 'px', price: '1' },
    { id: 'pb2', price: '1' },
    { id: 'pa', price: '300', mrp: '220' },
  ] }, { as: 'freshmart' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.updated, 1);
  assert.equal(up.data.unchanged, 1);
  assert.equal(up.data.errors.length, 3, JSON.stringify(up.data.errors));
  const pa = await s.app.store.getProduct('pa');
  assert.deepEqual([pa.price, pa.stock], [190, 25]);
  assert.equal((await s.app.store.getProduct('px')).price, 40, 'another seller\'s product is untouched');

  const home = (await s.get('/api/seller/dashboard', { as: 'freshmart' })).data;
  assert.equal(home.insights.days.length, 7);
  assert.ok(Array.isArray(home.insights.top));
});

test('rider pay per delivery and per km, shown to the rider and the admin, never to the customer', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await s.put('/api/staff/settings', { riderPay: { base: 25, perKm: 5 } }, { as: 'owner' });
  assert.equal((await s.put('/api/staff/settings', { riderPay: { base: 1000 } }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/riders', { username: 'ravi', password: 'ravi-pass-1', name: 'Ravi', phone: '9840012345' }, { as: 'owner' })).status, 201);
  const R = { as: 'ravi', site: 'rider' };
  await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, R);
  const o = (await s.post('/api/orders', orderBody())).data;
  assert.equal((await s.post(`/api/rider/jobs/${o.order.id}/take`, {}, R)).status, 200);
  const done = await s.post(`/api/rider/jobs/${o.order.id}/delivered`, { cash: true }, R);
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const km = (await s.app.store.getOrder(o.order.id)).delivery.km;
  const pay = Math.round((25 + 5 * km) * 100) / 100;
  assert.equal(done.data.job.pay, pay);
  const jobs = (await s.get('/api/rider/jobs', R)).data;
  assert.equal(jobs.earned, pay);
  assert.equal(jobs.week.delivered, 1);
  const riders = (await s.get('/api/staff/riders', { as: 'owner' })).data.riders;
  assert.equal(riders.find(r => r.user === 'ravi').today.earned, pay);
  const customer = (await s.get(`/api/orders/${o.order.id}?token=${o.token}`)).data.order;
  assert.doesNotMatch(JSON.stringify(customer), /riderPay|"pay"/);
});
