// What the server must keep private: files, the store fee, staff areas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PRIVATE_KEYS } = require('./helpers');
const { loadConfig } = require('../../server/config');

let s;
test.before(async () => { s = await startServer(); });
test.after(() => s.close());

test('only the website files are served — not code, spreadsheets, delivery pricing or the database', async () => {
  for (const path of ['/', '/index.html', '/admin', '/app.js', '/styles.css', '/data/products.js', '/data/chennai-areas.js', '/icons.js',
    '/motion.js', '/assets/categories/veg.webp', '/assets/fonts/plus-jakarta-sans-latin.woff2']) {
    assert.equal((await s.get(path)).status, 200, path);
  }
  for (const path of ['/data/chennai-areas.json', '/data/Chennai_Delivery_Estimates.xlsx', '/pricing.js', '/server/app.js',
    '/private/Madhuram_Product_with_image_1.xlsx', '/var/krip-db.json', '/.env', '/package.json', '/tests/api/helpers.js',
    '/tools/build_products.py', '/%2e%2e/etc/passwd', '/assets/../server/app.js', '/assets/categories/../../.env', '/assets/fonts/x.ttf']) {
    assert.equal((await s.get(path)).status, 404, path);
  }
});

test('the public files never contain the store fee or pricing rules', async () => {
  for (const path of ['/app.js', '/motion.js', '/data/chennai-areas.js', '/index.html']) {
    const body = (await s.get(path)).text;
    assert.doesNotMatch(body, /storeFee|ratePerKm|courierMinimum/, path);
  }
  assert.doesNotMatch((await s.get('/api/config')).text, PRIVATE_KEYS);
});

test('staff pages need a sign-in; owner-only actions need the owner', async () => {
  for (const [method, path] of [['GET', '/api/staff/orders'], ['GET', '/api/staff/settings'], ['PUT', '/api/staff/settings'], ['GET', '/api/staff/report'], ['POST', '/api/staff/password']]) {
    assert.equal((await s.call(method, path, method === 'GET' ? undefined : {})).status, 401, `${method} ${path}`);
  }
  await s.login('shop');
  assert.equal((await s.post('/api/staff/password', { user: 'shop', password: 'new-password-1' }, { as: 'shop' })).status, 403);
});

test('owner can change a password; the old one stops working and old sign-ins end', async () => {
  await s.login('owner');
  await s.login('shop');
  assert.equal((await s.post('/api/staff/password', { user: 'shop', password: 'short' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/password', { user: 'shop', password: 'brand-new-pass' }, { as: 'owner' })).status, 200);
  assert.equal((await s.get('/api/staff/orders', { as: 'shop' })).status, 401, 'existing shopkeeper session ended');
  assert.equal((await s.post('/api/staff/login', { username: 'shop', password: 'shop-pass-1' })).status, 401);
  assert.equal((await s.post('/api/staff/login', { username: 'shop', password: 'brand-new-pass' })).status, 200);
});

test('pages cannot be framed by other sites (clickjacking)', async () => {
  for (const path of ['/', '/admin']) {
    const r = await s.get(path);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', path);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, path);
  }
});

test('behind a proxy (TRUST_PROXY=1), rate limits apply per customer, not to everyone', async () => {
  const proxied = await startServer({ TRUST_PROXY: '1' });
  try {
    const login = ip => proxied.call('POST', '/api/staff/login', { username: 'shop', password: 'wrong' }, { headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } });
    for (let i = 0; i < 10; i++) assert.equal((await login('203.0.113.7')).status, 401);
    assert.equal((await login('203.0.113.7')).status, 429, 'the same customer is slowed down');
    assert.equal((await login('198.51.100.9')).status, 401, 'another customer behind the same proxy is not');
  } finally {
    await proxied.close();
  }
});

test('bad requests: wrong content type, oversized body, unknown routes', async () => {
  assert.equal((await s.call('POST', '/api/orders', 'customer=x', { headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await s.post('/api/orders', { ...orderBody(), padding: 'x'.repeat(70000) })).status, 413);
  assert.equal((await s.get('/api/nope')).status, 404);
});

test('production refuses simulated payments or couriers, and test controls are off', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'mock', COURIER_PROVIDER: 'mock' }), /Simulated payments/);
  assert.throws(() => loadConfig({ COURIER_PROVIDER: 'shiprocket' }), /SHIPROCKET_EMAIL/);
  assert.throws(() => loadConfig({ PAYMENT_PROVIDER: 'razorpay' }), /RAZORPAY_KEY_ID/);
  const prod = loadConfig({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'none', COURIER_PROVIDER: 'shiprocket', SHIPROCKET_EMAIL: 'a@b.c', SHIPROCKET_PASSWORD: 'x' });
  assert.equal(prod.mockControls, false);
  assert.equal(prod.cookieSecure, true);
});
