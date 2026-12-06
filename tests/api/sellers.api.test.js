// Sellers: free sign-up, their own products (with a photo), stock, and only their part of each order.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { startServer, orderBody, PICKLE, SEED } = require('./helpers');

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 7)]).toString('base64');
const signup = over => ({ shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '98765 43210', username: 'ravi', password: 'ravi-pass-1', ...over });
const oil = over => ({ name: 'Groundnut Oil 1L', dept: 'staples', price: 180, mrp: 200, size: '1 L', image: WEBP, type: 'image/webp', ...over });
const shopCatalog = async s => {
  const sandbox = { window: {} };
  vm.runInNewContext((await s.get('/data/products.js')).text, sandbox);
  return JSON.parse(JSON.stringify(sandbox.window.KRIP_CATALOG.products));
};

test('a seller signs up free, lists a product with a photo and it appears in the shop', async t => {
  const s = await startServer();
  t.after(() => s.close());

  const bad = async (over, status, msg) => {
    const r = await s.call('POST', '/api/seller/signup', signup(over), { as: 'nobody' });
    assert.equal(r.status, status, JSON.stringify(over));
    assert.match(r.data.error, msg);
  };
  await bad({ shopName: 'x' }, 400, /shop name/);
  await bad({ phone: '12345' }, 400, /mobile/);
  await bad({ password: 'short' }, 400, /8 characters/);
  await bad({ username: 'shop' }, 409, /taken/);
  assert.equal((await s.call('POST', '/api/seller/signup', signup(), { site: 'shop' })).status, 404, 'sign-up is on the seller portal');

  const r = await s.call('POST', '/api/seller/signup', signup(), { as: 'ravi' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.shopName, 'Ravi Stores');
  assert.equal((await s.get('/api/staff/me', { as: 'ravi' })).data.role, 'seller', 'signed in straight away');
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, { site: 'admin' })).status, 401);

  // A photo is required.
  const noPhoto = await s.post('/api/seller/products', oil({ image: undefined }), { as: 'ravi' });
  assert.equal(noPhoto.status, 400);
  assert.match(noPhoto.data.error, /photo/);
  assert.equal((await s.post('/api/seller/products', oil({ mrp: 100 }), { as: 'ravi' })).status, 400, 'MRP below price');
  assert.equal((await s.post('/api/seller/products', oil({ dept: 'nope' }), { as: 'ravi' })).status, 400);

  const made = await s.post('/api/seller/products', oil(), { as: 'ravi' });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const id = made.data.product.id;
  const listed = (await shopCatalog(s)).find(p => p[0] === id);
  assert.deepEqual(listed.slice(1, 6), ['Groundnut Oil 1L', listed[2], 180, 200, '1 L']);
  assert.match(listed[6], new RegExp(`^api/photos/${id}\\?v=[0-9a-f]{8}$`));
  assert.equal(listed[8], 'Ravi Stores');
  assert.equal((await s.call('GET', '/' + listed[6])).status, 200, 'the photo is served');

  // Edit, stock, then delete.
  const edited = await s.put(`/api/seller/products/${id}`, { price: 170 }, { as: 'ravi' });
  assert.equal(edited.data.product.price, 170);
  assert.equal(edited.data.product.photo, made.data.product.photo, 'photo kept when not sent');
  assert.equal((await s.put('/api/staff/stock', { id, inStock: false }, { as: 'ravi' })).status, 200);
  assert.deepEqual((await s.get('/api/stock')).data.outOfStock, [id]);
  assert.equal((await s.put('/api/staff/stock', { id: PICKLE.id, inStock: false }, { as: 'ravi' })).status, 404, "not another seller's product");
  assert.equal((await s.del(`/api/seller/products/${PICKLE.id}`, { as: 'ravi' })).status, 404);
  assert.equal((await s.del(`/api/seller/products/${id}`, { as: 'ravi' })).status, 200);
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false);
});

test('a seller sees only their own lines of an order, never the customer; the shop sees who sold what', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.call('POST', '/api/seller/signup', signup(), { as: 'ravi' });
  const { id } = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product;
  const order = await s.post('/api/orders', orderBody({ items: [{ id, qty: 1 }, { id: PICKLE.id, qty: 2 }] }));
  assert.equal(order.status, 201, JSON.stringify(order.data));

  for (const path of ['/api/staff/orders', `/api/staff/orders/${order.data.order.id}`, '/api/staff/users', '/api/staff/products']) {
    const r = await s.get(path, { as: 'ravi' });
    assert.ok([403, 404].includes(r.status), `${path} → ${r.status}`);
  }
  const mine = (await s.get('/api/seller/orders', { as: 'ravi' })).data.orders;
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].items.map(i => i.name), ['Groundnut Oil 1L']);
  assert.equal(mine[0].total, 180);
  assert.equal(JSON.stringify(mine).includes('9876543210'), false, 'no customer phone');
  assert.equal(JSON.stringify(mine).includes('Cross Street'), false, 'no customer address');

  const ready = await s.post(`/api/seller/orders/${order.data.order.id}/ready`, {}, { as: 'ravi' });
  assert.equal(ready.status, 200);
  assert.ok(ready.data.order.ready);

  await s.login('owner');
  const staffView = (await s.get(`/api/staff/orders/${order.data.order.id}`, { as: 'owner' })).data.order;
  assert.deepEqual(staffView.items.map(i => [i.sellerName, i.ready]), [['Ravi Stores', true], ['Asha Stores', false]]);

  // The admin sees every seller, and removing one takes their products off the shop.
  const users = (await s.get('/api/staff/users', { as: 'owner' })).data.users;
  assert.deepEqual(users.find(u => u.user === 'ravi'), { user: 'ravi', portal: 'vendor', seller: true, createdAt: users.find(u => u.user === 'ravi').createdAt,
    shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '9876543210', products: 1 });
  assert.equal((await s.del('/api/staff/users/ravi', { as: 'owner' })).status, 200);
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false);
  assert.equal((await s.get('/api/seller/orders', { as: 'ravi' })).status, 401, 'signed out');
});

test('stock quantity: orders take it off, cancelling puts it back, and nobody can buy more than is left', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.call('POST', '/api/seller/signup', signup(), { as: 'ravi' });
  const { id } = (await s.post('/api/seller/products', oil({ stock: 3 }), { as: 'ravi' })).data.product;
  assert.equal((await shopCatalog(s)).find(p => p[0] === id)[9], 3, 'the shop knows how many are left');

  const tooMany = await s.post('/api/orders', orderBody({ items: [{ id, qty: 4 }] }));
  assert.equal(tooMany.status, 409);
  assert.match(tooMany.data.error, /only 3 of Groundnut Oil 1L left/);
  const order = await s.post('/api/orders', orderBody({ items: [{ id, qty: 3 }] }));
  assert.equal(order.status, 201, JSON.stringify(order.data));
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].stock, 0);
  assert.ok((await s.get('/api/stock')).data.outOfStock.includes(id), 'sold out');

  const cancel = await s.post(`/api/orders/${order.data.order.id}/cancel`, { token: order.data.token });
  assert.equal(cancel.status, 200);
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].stock, 3, 'back in stock');
  assert.equal((await s.put(`/api/seller/products/${id}`, { stock: '' }, { as: 'ravi' })).data.product.stock, null, 'empty = not counted');
  assert.equal((await s.put(`/api/seller/products/${id}`, { stock: -1 }, { as: 'ravi' })).status, 400);
});

test("the admin adds shop products and can change any seller's price, size and stock", async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.call('POST', '/api/seller/signup', signup(), { as: 'ravi' });
  const { id } = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product;
  await s.login('owner');
  const r = await s.put(`/api/staff/products/${id}`, { price: 175, mrp: 199, size: '1 litre', stock: 12 }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.product.price, r.data.product.mrp, r.data.product.size, r.data.product.stock, r.data.product.seller], [175, 199, '1 litre', 12, 'ravi']);
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].price, 175, 'the seller sees the change');

  const own = await s.post('/api/staff/products', oil({ name: 'Eageto Ghee 500ml', dept: 'dairy', price: 320, mrp: 350 }), { as: 'owner' });
  assert.equal(own.status, 201, JSON.stringify(own.data));
  assert.equal(own.data.product.sellerName, 'Eageto');
  assert.equal((await s.put(`/api/staff/products/${id}`, { price: 1 }, { as: 'ravi' })).status, 404, 'admin route is not on the seller portal');
  assert.equal((await s.put(`/api/seller/products/${own.data.product.id}`, { price: 1 }, { as: 'ravi' })).status, 404, "a seller can't change others' products");
  assert.equal((await s.get('/api/staff/products', { as: 'owner' })).data.products.length, SEED.length + 2, 'seeded + 2 new');
});

test('a new shop starts with the demo products, once', async t => {
  const s = await startServer({ KRIP_DEMO_PRODUCTS: '1' });
  t.after(() => s.close());
  const list = await shopCatalog(s);
  const demo = require('../../data/demo-products.json').products;
  assert.equal(list.length, demo.length + SEED.length); // + the test seller's products
  const first = list.find(p => p[0] === demo[0].id);
  assert.deepEqual([first[1], first[6], first[8]], [demo[0].name, demo[0].img, 'Eageto']);
  await s.login('owner');
  assert.equal((await s.del(`/api/staff/products/${demo[0].id}`, { as: 'owner' })).status, 200);
  assert.equal((await shopCatalog(s)).some(p => p[0] === demo[0].id), false, 'the admin can remove a demo product');
});
