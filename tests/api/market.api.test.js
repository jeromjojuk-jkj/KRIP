'use strict';
// Many supermarkets, one list of products: stores map their price and stock to a product already listed, each
// customer gets every product from the nearest store in the delivery radius that has it, and orders are split.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody } = require('./helpers');

const MANAPAKKAM = 'node/294073596'; // 13.014753, 80.174494
const ADYAR = 'node/249497711'; // about 10 km away
const area = id => ({ headers: { cookie: `krip_area=${encodeURIComponent(id)}` } });
const rowsOf = text => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).products;

async function seller(s, user, shopName, location) {
  const r = await s.call('POST', '/api/seller/signup', { shopName, name: shopName, phone: '9123400001', username: user, password: `${user}-pass-1`, agree: true }, { as: user });
  assert.equal(r.status, 201);
  await s.post(`/api/staff/sellers/${user}/status`, { status: 'approved' }, { as: 'owner' });
  await s.post(`/api/staff/sellers/${user}/fee`, { status: 'waived' }, { as: 'owner' });
  const loc = await s.put('/api/seller/profile', { location }, { as: user });
  assert.equal(loc.status, 200, JSON.stringify(loc.data));
}

test('stores share one product list; customers get the nearest store; orders split; the radius is the owner\'s', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  await seller(s, 'freshmart', 'Fresh Mart', '13.014753, 80.174494'); // in Manapakkam
  await seller(s, 'vista', 'Vista Supermarket', 'https://www.google.com/maps/place/x/@13.03,80.18,17z'); // ~2.3 road km away
  assert.deepEqual((await s.app.store.getStaff('vista')).geo, { lat: 13.03, lon: 80.18 });
  assert.equal((await s.put('/api/seller/profile', { location: 'somewhere nice' }, { as: 'vista' })).status, 400);

  // Fresh Mart lists apples (approved), and Vista its own guava.
  const base = { dept: 'fruits', size: '1 kg', mrp: 220, img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' };
  await s.app.store.putProduct({ ...base, id: 'papple', seller: 'freshmart', sellerName: 'Fresh Mart', name: 'Apple Shimla', price: 200 });
  await s.app.store.putProduct({ ...base, id: 'pguava', seller: 'vista', sellerName: 'Vista Supermarket', name: 'Guava', price: 60, mrp: 60 });
  await s.post('/api/staff/sellers/vista/status', { status: 'approved' }, { as: 'owner' }); // (refreshes the shop's product list)

  // Vista types "apple", finds Kripfresh's listing and sells it too, with its own price. It cannot add it again.
  const found = await s.get('/api/seller/catalogue?q=appl', { as: 'vista' });
  const card = found.data.products.find(p => p.name === 'Apple Shimla');
  assert.ok(card);
  assert.equal(card.mine, false);
  const again = await s.post('/api/seller/products', { name: 'apple shimla', dept: 'fruits', price: 150 }, { as: 'vista' });
  assert.equal(again.status, 409);
  assert.equal(again.data.existing, 'papple');
  const mapped = await s.post('/api/seller/products/map', { key: card.key, price: 180, mrp: 220 }, { as: 'vista' });
  assert.equal(mapped.status, 201, JSON.stringify(mapped.data));
  const vApple = mapped.data.product;
  assert.equal(vApple.master, 'papple');
  assert.equal(vApple.name, 'Apple Shimla');
  assert.equal((await s.post('/api/seller/products/map', { key: card.key, price: 170 }, { as: 'vista' })).status, 409, 'once per store');
  // a mapped product: the store changes its price and stock, not Kripfresh's listing
  const edit = await s.put(`/api/seller/products/${vApple.id}`, { name: 'My Apple', price: 175, mrp: 220 }, { as: 'vista' });
  assert.equal(edit.status, 200);
  assert.deepEqual([edit.data.product.name, edit.data.product.price], ['Apple Shimla', 175]);

  // A customer in Manapakkam sees one Apple Shimla, from the nearest store (Fresh Mart, ₹200), and Vista's guava.
  let rows = rowsOf((await s.get('/data/products.js', area(MANAPAKKAM))).text);
  const apples = rows.filter(r => r[1] === 'Apple Shimla');
  assert.equal(apples.length, 1);
  assert.deepEqual([apples[0][0], apples[0][3]], ['papple', 200]);
  assert.ok(rows.some(r => r[1] === 'Guava'));
  const cov = await s.get(`/api/coverage?areaId=${encodeURIComponent(MANAPAKKAM)}`);
  assert.match(cov.data.storeKey, /freshmart/);
  assert.match(cov.data.storeKey, /vista/);

  // The order is split: apple from Fresh Mart, guava from Vista; the delivery is from the farther of the two.
  const body = orderBody({ address: { areaId: MANAPAKKAM, line: '12, 2nd Cross Street', pin: '600125' }, items: [{ id: 'papple', qty: 1 }, { id: 'pguava', qty: 2 }] });
  const r = await s.post('/api/orders', body);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const o = await s.app.store.getOrder(r.data.order.id);
  assert.deepEqual(o.items.map(i => [i.name, i.seller, i.price]), [['Apple Shimla', 'freshmart', 200], ['Guava', 'vista', 60]]);
  assert.deepEqual(o.delivery.stores.map(x => x.user).sort(), ['freshmart', 'vista']);
  assert.ok(o.delivery.km > 2 && o.delivery.km < 3, `km ${o.delivery.km}`);
  // each store sees its own part of the order
  assert.ok((await s.get('/api/seller/orders', { as: 'vista' })).data.orders.some(x => x.id === o.id));

  // Fresh Mart runs out: the apple now comes from Vista (₹175).
  await s.put('/api/staff/stock', { id: 'papple', inStock: false }, { as: 'owner' });
  rows = rowsOf((await s.get('/data/products.js', area(MANAPAKKAM))).text);
  assert.deepEqual(rows.filter(x => x[1] === 'Apple Shimla').map(x => x[3]), [175]);
  assert.deepEqual((await s.get('/api/stock', area(MANAPAKKAM))).data.outOfStock.includes('papple'), false);
  const r2 = await s.post('/api/orders', { ...body, items: [{ id: 'papple', qty: 1 }] });
  assert.equal(r2.status, 201, JSON.stringify(r2.data));
  assert.equal((await s.app.store.getOrder(r2.data.order.id)).items[0].seller, 'vista');
  await s.put('/api/staff/stock', { id: 'papple', inStock: true }, { as: 'owner' });

  // 10 km away (Adyar) no store is in range: those products are not shown and cannot be ordered.
  rows = rowsOf((await s.get('/data/products.js', area(ADYAR))).text);
  assert.equal(rows.some(x => x[1] === 'Apple Shimla' || x[1] === 'Guava'), false);
  const far = await s.post('/api/orders', { ...body, address: { areaId: ADYAR, line: '4, Gandhi Nagar 1st Main Road', pin: '600020' } });
  assert.equal(far.status, 409);
  assert.match(far.data.error, /not delivered to Adyar/);

  // The owner sets the radius: at 1 km, only Fresh Mart (0 km) serves Manapakkam.
  assert.equal((await s.put('/api/staff/settings', { radiusKm: 100 }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/settings', { radiusKm: 1 }, { as: 'owner' })).status, 200);
  rows = rowsOf((await s.get('/data/products.js', area(MANAPAKKAM))).text);
  assert.equal(rows.some(x => x[1] === 'Guava'), false);
  assert.ok(rows.some(x => x[1] === 'Apple Shimla'));

  // The owner can set a store's location too.
  const loc = await s.put('/api/staff/sellers/vista/location', { location: '13.0148, 80.1745' }, { as: 'owner' });
  assert.equal(loc.status, 200);
  assert.deepEqual(loc.data.users.find(u => u.user === 'vista').geo, { lat: 13.0148, lon: 80.1745 });
  rows = rowsOf((await s.get('/data/products.js', area(MANAPAKKAM))).text);
  assert.ok(rows.some(x => x[1] === 'Guava'));
});
