'use strict';
// Madhuram Pazhamudhir Solai's product feed, against a stand-in for their API.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer } = require('./helpers');

const KEY = 'test-feed-key';
const IMG = id => `https://madhurampazhamudhirsolai.com/img/p/p${id}.webp`;
const item = (id, name, key, price, mrp, extra = {}) => ({
  id, sku: String(id), barcodes: [], name, section: { key, name: key }, unit: 'piece', price, regular_price: price, mrp,
  stock: { in_stock: true, qty: null, unit: 'piece', counted: false }, image: IMG(id), updated_at: '2026-12-08T10:00:00+05:30', ...extra,
});

async function startFeed() {
  const feed = {
    products: [
      item(1, 'Indulekha 100ml', 'hair', 506, 513, { stock: { in_stock: true, qty: 2, unit: 'piece', counted: true } }),
      item(2, 'Tomato', 'veg', 28, null, { unit: 'kg' }), // Kripfresh already sells "Tomato"
      item(3, 'Carrot Ooty', 'veg', 80, null, { unit: 'kg' }),
      item(4, 'No Photo Thing', 'staples', 50, 55, { image: null }),
      item(5, 'Sunfeast Marie 250g', 'biscuits', 42, 45, { barcodes: [{ code: '8901725000001', qty: 1 }] }), // same barcode as a Kripfresh product
      item(6, 'Odd Price Ghee 200ml', 'dairy', 120, 100),
      item(7, 'Some Unknown Section', 'nosuchsection', 10, 10),
    ],
    status: 200, requests: [],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    feed.requests.push(url.pathname + url.search);
    if (req.headers['x-api-key'] !== KEY) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"ok":false,"error":"bad key"}'); }
    if (feed.status !== 200) { res.writeHead(feed.status, { 'content-type': 'application/json' }); return res.end('{"ok":false,"error":"down"}'); }
    let list = feed.products;
    if (url.pathname.endsWith('/products') && url.searchParams.get('in_stock') === '1') list = list.filter(p => p.stock.in_stock);
    if (url.pathname.endsWith('/stock')) list = list.map(p => ({ id: p.id, unit: p.unit, price: p.price, mrp: p.mrp, stock: p.stock }));
    const body = JSON.stringify({ ok: true, total: list.length, products: list });
    const etag = `"${require('node:crypto').createHash('sha1').update(body).digest('hex')}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json', etag });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  feed.url = `http://127.0.0.1:${server.address().port}/api/v1`;
  feed.close = () => new Promise(r => server.close(r));
  return feed;
}

test('the feed lists in-stock products under their seller account, mapped to products already listed', async t => {
  const feed = await startFeed();
  const s = await startServer({ MPS_API_KEY: KEY, MPS_API_URL: feed.url });
  t.after(async () => { await s.close(); await feed.close(); });
  await s.app.store.putProduct({ id: 'pmarie', seller: 'asha-stores', sellerName: 'Asha Stores', name: 'Marie Biscuits', dept: 'biscuits', price: 40, mrp: 45,
    size: '250 g', img: 'assets/brand/mark-192.png', barcodes: ['8901725000001'], createdAt: '2026-12-01T00:00:00.000Z' });

  const js = await s.get('/data/products.js');
  assert.equal(js.status, 200);
  assert.match(js.text, /Indulekha 100ml/);
  assert.match(js.text, /Carrot Ooty/);
  assert.doesNotMatch(js.text, /No Photo Thing|Sunfeast Marie|Some Unknown Section/);
  assert.equal(js.text.match(/"Tomato"/g).length, 1, 'Tomato is listed once (Kripfresh already sells it)');
  // ...because their Tomato and Marie are mapped to the products already listed (one listing, two stores)
  assert.equal((await s.app.store.getProduct('mps2')).master, '107');
  assert.equal((await s.app.store.getProduct('mps5')).master, 'pmarie');

  const seller = await s.app.store.getStaff('madhuram');
  assert.equal(seller.role, 'seller');
  assert.equal(seller.status, 'approved');
  assert.equal(seller.shopName, 'Madhuram Pazhamudhir Solai');
  const p1 = await s.app.store.getProduct('mps1');
  assert.equal(p1.seller, 'madhuram');
  assert.deepEqual([p1.price, p1.mrp, p1.stock, p1.kg], [506, 513, 2, false]);
  assert.match(p1.img, /^api\/mps-photos\/1\?v=/);
  const p3 = await s.app.store.getProduct('mps3');
  assert.deepEqual([p3.price, p3.mrp, p3.stock, p3.kg, p3.size], [80, 80, null, true, 'per kg']);
  assert.deepEqual([(await s.app.store.getProduct('mps6')).price, (await s.app.store.getProduct('mps6')).mrp], [100, 100], 'never above MRP');
  assert.equal(await s.app.store.getProduct('mps4'), null);
  assert.ok(feed.requests.every(r => r.startsWith('/api/v1/products?in_stock=1')));

  // The admin sees how it went, and can sync at once: a product that left the feed is taken off, a new price shows.
  await s.login('owner');
  let st = await s.get('/api/staff/mps', { as: 'owner' });
  assert.equal(st.data.on, true);
  assert.equal(st.data.counts.listed, 5);
  assert.equal(st.data.counts.duplicates, 2);
  assert.equal(st.data.counts.noPhoto, 1);
  feed.products = feed.products.filter(p => p.id !== 3);
  feed.products[0] = { ...feed.products[0], price: 480 };
  const synced = await s.post('/api/staff/mps/sync', {}, { as: 'owner' });
  assert.equal(synced.status, 200);
  assert.equal(synced.data.error, '');
  assert.equal(await s.app.store.getProduct('mps3'), null);
  assert.equal((await s.app.store.getProduct('mps1')).price, 480);
  assert.doesNotMatch((await s.get('/data/products.js')).text, /Carrot Ooty/);
  const health = await s.get('/api/staff/health', { as: 'owner' });
  assert.ok(health.data.checks.some(c => c.name === 'Madhuram Pazhamudhir Solai products' && c.ok));

  // Stock and prices between full syncs: sold out → off the shop; a new count is saved.
  const state = await s.app.store.kvGet('mps:state');
  await s.app.store.kvSet('mps:state', { ...state, stockAt: '2026-01-01T00:00:00.000Z' });
  feed.products[0] = { ...feed.products[0], stock: { in_stock: true, qty: 7, unit: 'piece', counted: true } };
  feed.products = feed.products.map(p => (p.id === 6 ? { ...p, stock: { in_stock: false, qty: 0, unit: 'piece', counted: true } } : p));
  await s.app.mps.run();
  assert.ok(feed.requests.some(r => r.startsWith('/api/v1/stock')));
  assert.equal((await s.app.store.getProduct('mps1')).stock, 7);
  assert.equal(await s.app.store.getProduct('mps6'), null);

  // A fault on their side never empties the shop.
  feed.status = 500;
  const failed = await s.post('/api/staff/mps/sync', {}, { as: 'owner' });
  assert.equal(failed.status, 200);
  assert.notEqual(failed.data.error, '');
  assert.ok(await s.app.store.getProduct('mps1'));
  feed.status = 200;
  const saved = feed.products;
  feed.products = [];
  const empty = await s.post('/api/staff/mps/sync', {}, { as: 'owner' });
  assert.match(empty.data.error, /no products/);
  assert.ok(await s.app.store.getProduct('mps1'));
  feed.products = saved;

  // The owner gives Madhuram Pazhamudhir Solai a password; they sign in to the seller portal like any seller.
  // Products from their billing system cannot be edited or deleted there (the next sync would undo it),
  // but they can mark one out of stock.
  assert.equal((await s.post('/api/staff/password', { user: 'madhuram', password: 'madhuram-pass-1' }, { as: 'owner' })).status, 200);
  await s.login('madhuram', 'madhuram-pass-1');
  const mineList = await s.get('/api/seller/products', { as: 'madhuram' });
  assert.ok(mineList.data.products.some(p => p.id === 'mps1' && p.feedId === 1));
  const edit = await s.call('PUT', '/api/seller/products/mps1', { price: 1 }, { as: 'madhuram' });
  assert.equal(edit.status, 400);
  assert.match(edit.data.error, /billing system/);
  assert.equal((await s.call('DELETE', '/api/seller/products/mps1', undefined, { as: 'madhuram' })).status, 400);
  await s.post('/api/seller/products/delete', { ids: ['mps1'] }, { as: 'madhuram' });
  assert.ok(await s.app.store.getProduct('mps1'));
  const sellers = await s.get('/api/staff/users', { as: 'owner' });
  assert.equal(sellers.data.users.find(u => u.user === 'madhuram').feed, true);

  // Photos come only from their own website; anything else is a 404.
  assert.equal((await s.get('/api/mps-photos/999')).status, 404);
  assert.equal((await s.get('/api/mps-photos/abc')).status, 404);
});

test('Madhuram Pazhamudhir Solai registers with their own username and password; the owner gives that account the products', async t => {
  const feed = await startFeed();
  const s = await startServer({ MPS_API_KEY: KEY, MPS_API_URL: feed.url });
  t.after(async () => { await s.close(); await feed.close(); });
  await s.login('owner');
  await s.post('/api/staff/mps/sync', {}, { as: 'owner' });
  assert.ok(await s.app.store.getStaff('madhuram'));

  // They sign up on the seller portal like any seller, with a username and password they choose.
  const up = await s.call('POST', '/api/seller/signup', { shopName: 'Madhuram Pazhamudhir Solai', name: 'Murugan', phone: '9123411111',
    username: 'mps-murugan', password: 'murugan-pass-1', agree: true }, { as: 'murugan' });
  assert.equal(up.status, 201);
  assert.equal((await s.post('/api/staff/mps/seller', { user: 'mps-murugan' }, { as: 'owner' })).status, 400, 'approve first');
  await s.post('/api/staff/sellers/mps-murugan/status', { status: 'approved' }, { as: 'owner' });
  // a product they add by hand stays theirs through every sync
  await s.app.store.putProduct({ id: 'phand', seller: 'mps-murugan', sellerName: 'Madhuram Pazhamudhir Solai', name: 'Fresh Coconut Water', dept: 'drinks',
    price: 50, mrp: 50, size: '1 pc', img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-01T00:00:00.000Z' });

  const linked = await s.post('/api/staff/mps/seller', { user: 'mps-murugan' }, { as: 'owner' });
  assert.equal(linked.status, 200);
  assert.equal(linked.data.moved, 5);
  assert.equal((await s.app.store.getProduct('mps1')).seller, 'mps-murugan');
  assert.equal(await s.app.store.getStaff('madhuram'), null, 'the account the sync made is gone (it never sold anything)');
  assert.equal((await s.app.store.getStaff('mps-murugan')).feed, 'mps');
  assert.equal(linked.data.users.find(u => u.user === 'mps-murugan').feed, true);

  // Later syncs keep the products on their account, and never touch their own products.
  feed.products[0] = { ...feed.products[0], price: 499 };
  const again = await s.post('/api/staff/mps/sync', {}, { as: 'owner' });
  assert.equal(again.data.error, '');
  assert.equal(again.data.seller, 'mps-murugan');
  assert.equal(await s.app.store.getStaff('madhuram'), null);
  const p1 = await s.app.store.getProduct('mps1');
  assert.deepEqual([p1.seller, p1.price], ['mps-murugan', 499]);
  assert.ok(await s.app.store.getProduct('phand'));
  assert.match((await s.get('/data/products.js')).text, /Fresh Coconut Water/);

  // They sign in with their own password and see the products.
  await s.login('mps-murugan', 'murugan-pass-1');
  const mine = await s.get('/api/seller/products', { as: 'mps-murugan' });
  assert.ok(mine.data.products.some(p => p.id === 'mps1'));
});

test('without MPS_API_KEY the feed is off', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  assert.equal((await s.get('/api/staff/mps', { as: 'owner' })).data.on, false);
  assert.equal((await s.post('/api/staff/mps/sync', {}, { as: 'owner' })).status, 400);
  assert.equal(await s.app.store.getStaff('madhuram'), null);
  // the bad key is never sent anywhere: the shop's catalogue still loads
  assert.equal((await s.get('/data/products.js')).status, 200);
});

test('products hidden for a poor photo stay off until their photo changes', () => {
  const { mapItem } = require('../../server/mps-feed');
  const crypto = require('node:crypto');
  const hidden = require('../../data/mps-hidden.json').ids;
  const [id, h] = Object.entries(hidden)[0];
  const deptIndex = new Map([['dairy', 0]]);
  const img = 'https://madhurampazhamudhirsolai.com/img/p/same.webp';
  const key = crypto.createHash('sha1').update(img).digest('hex').slice(0, 10);
  const orig = h.photo, origRemoved = h.removed;
  try {
    h.photo = key;
    delete h.removed;
    assert.equal(mapItem(item(Number(id), h.name, 'dairy', 20, 22, { image: img }), deptIndex).skip, 'hidden');
    assert.equal(mapItem(item(Number(id), h.name, 'dairy', 20, 22, { image: img.replace('same', 'new') }), deptIndex).skip, undefined, 'a new photo brings it back');
    h.removed = true;
    assert.equal(mapItem(item(Number(id), h.name, 'dairy', 20, 22, { image: img.replace('same', 'new') }), deptIndex).skip, 'hidden', 'a removed product stays off even with a new photo');
  } finally { h.photo = orig; if (origRemoved === undefined) delete h.removed; else h.removed = origRemoved; }
});
