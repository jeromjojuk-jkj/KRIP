'use strict';
// Starts a KRIP server (shop, admin portal and vendor portal, each on a random port) with an in-memory database.
// With KRIP_TEST_STORE=redis (npm run test:redis) the data goes to a local stand-in for Upstash Redis instead,
// the way it does on Vercel.
const http = require('node:http');
const assert = require('node:assert/strict');
const { loadConfig } = require('../../server/config');
const { createApp } = require('../../server/app');
const { startFakeUpstash } = require('./fake-upstash');

// Cash on delivery is paused on the live shop; the tests check the admin's switch, so they run with it unpaused.
if (process.env.KRIP_COD_PAUSED === undefined) process.env.KRIP_COD_PAUSED = '0';
if (process.env.KRIP_RATE_CARD === undefined) process.env.KRIP_RATE_CARD = '0'; // tests use the fixed km rules unless a test saves the rate card

const PASSWORDS = { owner: 'owner-pass-1', shop: 'shop-pass-1' };
const MUGALIVAKKAM = 'node/294073614'; // 1.09 road km from the shop → ₹10.90 delivery cost + ₹20 store fee = ₹30.90
const PICKLE = { id: '9779', price: 34 }; // "E-Pickle Powder 100g"

// The shop starts with no products: sellers list them. Tests start with a few listed by one seller.
const SEED = [
  { id: '9779', name: 'E-Pickle Powder 100g', dept: 'breakfast', price: 34, mrp: 35, size: '100 g' },
  { id: '52', name: 'Banana Flower', dept: 'veg', price: 35, mrp: 35, size: '1 pc' },
  { id: '53', name: 'Banana Leaf', dept: 'veg', price: 8, mrp: 8, size: '1 pc' },
  { id: '9', name: 'Avarai Big', dept: 'veg', price: 145, mrp: 145, size: 'per kg', kg: true },
  { id: '101', name: 'Good Day Cashew Biscuits 75g', dept: 'biscuits', price: 30, mrp: 35, size: '75 g' },
  { id: '102', name: 'Bru Instant Coffee 50g', dept: 'tea', price: 95, mrp: 110, size: '50 g' },
  { id: '103', name: 'Dove Soap 100g', dept: 'bath', price: 62, mrp: 70, size: '100 g' },
  { id: '104', name: 'Lux Soap 150g', dept: 'bath', price: 45, mrp: 45, size: '150 g' },
  { id: '105', name: 'Head & Shoulders Shampoo 180ml', dept: 'hair', price: 180, mrp: 210, size: '180 ml' },
  { id: '106', name: 'Amul Butter 100g', dept: 'dairy', price: 58, mrp: 58, size: '100 g' },
  { id: '107', name: 'Tomato', dept: 'veg', price: 30, mrp: 30, size: 'per kg', kg: true },
  { id: '108', name: 'Banana Robusta', dept: 'fruits', price: 60, mrp: 60, size: 'per kg', kg: true },
  { id: '109', name: 'Aashirvaad Atta 5kg', dept: 'staples', price: 265, mrp: 299, size: '5 kg' },
  { id: '110', name: "Lay's Classic Salted 52g", dept: 'munchies', price: 20, mrp: 20, size: '52 g' },
  { id: '111', name: 'Vim Dishwash Bar 200g', dept: 'cleaning', price: 22, mrp: 25, size: '200 g' },
  { id: '112', name: 'Coca-Cola 750ml', dept: 'drinks', price: 40, mrp: 40, size: '750 ml' },
  { id: '113', name: 'Agarbatti Rose 100 sticks', dept: 'pooja', price: 55, mrp: 65, size: '100 pcs' },
].map(p => ({ seller: 'asha-stores', sellerName: 'Asha Stores', createdAt: '2026-12-01T00:00:00.000Z', img: 'assets/brand/mark-192.png', ...p }));
// (the shop lists only products with a photo, so each has one)

async function startServer(env = {}) {
  const redis = process.env.KRIP_TEST_STORE === 'redis' ? await startFakeUpstash() : null;
  const config = loadConfig({
    KRIP_DB_FILE: ':memory:', KRIP_DEMO_PRODUCTS: '0', KRIP_OWNER_PASSWORD: PASSWORDS.owner, KRIP_SHOP_PASSWORD: PASSWORDS.shop,
    GEOCODER: 'mock', ...(redis ? { UPSTASH_REDIS_REST_URL: redis.url, UPSTASH_REDIS_REST_TOKEN: redis.token } : {}), ...env,
  });
  const logs = [];
  const app = createApp(config, { log: m => logs.push(m) });
  await app.ready;
  // The seed products' seller: an approved seller account, as the shop lists only approved sellers' products.
  await app.store.addStaff('asha-stores', { role: 'seller', shopName: 'Asha Stores', name: 'Asha', phone: '9876500000', salt: 'x', hash: '00',
    createdAt: '2026-12-01T00:00:00.000Z', status: 'approved', fee: { status: 'waived', amount: 0 }, payouts: [] });
  for (const p of SEED) await app.store.putProduct(p);
  const servers = {};
  const bases = {};
  for (const site of ['shop', 'admin', 'vendor', 'rider']) {
    servers[site] = http.createServer((req, res) => app.handle(req, res, site));
    await new Promise(resolve => servers[site].listen(0, '127.0.0.1', resolve));
    bases[site] = `http://127.0.0.1:${servers[site].address().port}`;
    app.listening(site, servers[site].address().port);
  }
  const base = bases.shop;
  const jar = {};
  // The owner works in the admin portal, "shop" (the vendor account) in the vendor portal, customers in the shop.
  const siteOf = as => (as === 'owner' ? 'admin' : as ? 'vendor' : 'shop');

  async function call(method, path, body, { as, site = siteOf(as), headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    if (as && jar[as]) h.cookie = jar[as];
    const res = await fetch(bases[site] + path, {
      method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (as && setCookie) jar[as] = setCookie.split(';')[0];
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers, text };
  }

  return {
    base, adminBase: bases.admin, vendorBase: bases.vendor, bases, app, logs, call, redis,
    get: (p, o) => call('GET', p, undefined, o),
    post: (p, b = {}, o) => call('POST', p, b, o),
    put: (p, b = {}, o) => call('PUT', p, b, o),
    del: (p, o) => call('DELETE', p, undefined, o),
    async login(user, password = PASSWORDS[user]) {
      const r = await call('POST', '/api/staff/login', { username: user, password }, { as: user });
      assert.equal(r.status, 200, `login ${user}: ${JSON.stringify(r.data)}`);
      return r;
    },
    close: async () => {
      await Promise.all(Object.values(servers).map(sv => new Promise(resolve => sv.close(resolve))));
      if (redis) await redis.close();
    },
  };
}

function orderBody(over = {}) {
  return {
    customer: { phone: '9876543210', name: 'Asha Kumar' },
    address: { areaId: MUGALIVAKKAM, line: '12, 2nd Cross Street', pin: '600125' },
    items: [{ id: PICKLE.id, qty: 2 }],
    payment: 'cod',
    ...over,
  };
}

/** Starts a fake third-party HTTP service; `routes` maps "METHOD /path" (or '*' for any other) to (req, url, body) → [status, json]. */
async function fakeService(routes) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
    const handler = routes[`${req.method} ${url.pathname}`] || routes['*'];
    const [status, json] = handler ? await handler(req, url, body) : [404, { message: 'not found' }];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise(r => server.close(r)) };
}

/** A stand-in for Cashfree's Payment Gateway API (version 2026-01-01). Tests set an order's status with `pay`. */
async function fakeCashfree() {
  const orders = {};
  const auth = req => req.headers['x-client-id'] === 'TEST-APP-1' && req.headers['x-client-secret'] === 'cfsk_ma_test_secret'
    && req.headers['x-api-version'] === '2026-01-01';
  const fake = await fakeService({
    'POST /pg/orders': (req, url, body) => {
      if (!auth(req)) return [401, { message: 'authentication Failed', code: 'request_failed' }];
      if (!/^[A-Za-z0-9_-]{1,45}$/.test(body.order_id) || orders[body.order_id]) return [400, { message: 'order_id is invalid' }];
      orders[body.order_id] = { cf_order_id: String(1000 + Object.keys(orders).length), order_id: body.order_id, order_amount: body.order_amount,
        order_currency: body.order_currency, order_status: 'ACTIVE', payment_session_id: `session_${body.order_id}`, payments: [] };
      const { payments, ...o } = orders[body.order_id];
      return [200, o];
    },
    '*': (req, url) => {
      const m = url.pathname.match(/^\/pg\/orders\/([^/]+)(\/payments)?$/);
      const o = m && orders[decodeURIComponent(m[1])];
      if (!auth(req) || req.method !== 'GET') return [401, { message: 'authentication Failed' }];
      if (!o) return [404, { message: 'order not found' }];
      const { payments, ...rest } = o;
      return [200, m[2] ? payments : rest];
    },
  });
  fake.orders = orders;
  fake.pay = (id, status = 'SUCCESS', message) => {
    const o = orders[id];
    o.payments.unshift({ cf_payment_id: `55${o.payments.length + 1}`, order_id: id, payment_status: status, payment_amount: o.order_amount, payment_message: message });
    if (status === 'SUCCESS') o.order_status = 'PAID';
  };
  return fake;
}
/** Settings that point the server at the stand-in Cashfree (test keys, so sandbox mode). */
const CASHFREE_ENV = fake => ({ CASHFREE_APP_ID: 'TEST-APP-1', CASHFREE_SECRET_KEY: 'cfsk_ma_test_secret', CASHFREE_BASE_URL: fake.url + '/pg' });

/** JSON keys that must never reach a customer's browser. */
const PRIVATE_KEYS = /"(storeFee|courierCost|deliveryCost|courierEstimate|contribution|economics|ratePerKm|outBy)"/;

module.exports = { SEED, startServer, orderBody, fakeService, fakeCashfree, CASHFREE_ENV, MUGALIVAKKAM, PICKLE, PASSWORDS, PRIVATE_KEYS };
