// What the server must keep private and apart: files, the store fee, and the three sites (shop, admin portal,
// vendor portal) with their own pages, API routes and sign-ins.
const test = require('node:test');
const http = require('node:http');
const assert = require('node:assert/strict');
const { startServer, orderBody, PRIVATE_KEYS } = require('./helpers');
const { loadConfig } = require('../../server/config');

let s;
test.before(async () => { s = await startServer(); });
test.after(() => s.close());

const page = (site, path) => s.call('GET', path, undefined, { site });

/** GET with a chosen Host header, as a reverse proxy sends it. */
function getWithHost(base, host, path = '/') {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    http.get({ hostname: url.hostname, port: url.port, path: url.pathname, headers: { host } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    }).on('error', reject);
  });
}

test('each site serves only its own pages — never code, spreadsheets, delivery pricing or the database', async () => {
  const own = {
    shop: ['/', '/index.html', '/app.js', '/styles.css', '/shop.css', '/motion.js', '/icons.js', '/data/products.js', '/data/chennai-areas.js',
      '/assets/categories/veg.webp', '/assets/fonts/poppins-latin-400.woff2', '/assets/fonts/poppins-latin-ext-700.woff2'],
    admin: ['/', '/admin.html', '/portal.js', '/portal.css', '/styles.css', '/icons.js'],
    vendor: ['/', '/vendor.html', '/portal.js', '/portal.css', '/styles.css', '/icons.js'],
  };
  for (const [site, paths] of Object.entries(own)) {
    for (const path of paths) assert.equal((await page(site, path)).status, 200, `${site} ${path}`);
  }
  assert.match((await page('admin', '/')).text, /Admin portal/);
  assert.match((await page('vendor', '/')).text, /Seller portal/);

  const notHere = {
    shop: ['/admin', '/admin.html', '/vendor.html', '/portal.js'],
    admin: ['/index.html', '/app.js', '/vendor.html', '/data/chennai-areas.js'],
    vendor: ['/index.html', '/app.js', '/admin.html'],
  };
  for (const [site, paths] of Object.entries(notHere)) {
    for (const path of paths) assert.equal((await page(site, path)).status, 404, `${site} must not serve ${path}`);
  }
  for (const site of ['shop', 'admin', 'vendor']) {
    for (const path of ['/data/chennai-areas.json', '/data/Chennai_Delivery_Estimates.xlsx', '/pricing.js', '/server/app.js',
      '/private/Madhuram_Product_with_image_1.xlsx', '/var/krip-db.json', '/.env', '/package.json', '/tests/api/helpers.js',
      '/tools/build_products.py', '/%2e%2e/etc/passwd', '/assets/../server/app.js', '/assets/categories/../../.env', '/assets/fonts/x.ttf', '/%E0%A4%A']) {
      assert.equal((await page(site, path)).status, 404, `${site} ${path}`);
    }
  }
  assert.equal((await page('admin', '/')).headers.get('x-robots-tag'), 'noindex, nofollow', 'portals stay out of search engines');
});

test('the public files never contain the store fee or pricing rules', async () => {
  for (const path of ['/app.js', '/motion.js', '/data/chennai-areas.js', '/index.html']) {
    const body = (await s.get(path)).text;
    assert.doesNotMatch(body, /storeFee|ratePerKm|courierMinimum/, path);
  }
  assert.doesNotMatch((await s.get('/api/config')).text, PRIVATE_KEYS);
});

test('staff API lives only on the portals; customer API only on the shop', async () => {
  assert.equal((await s.call('GET', '/api/staff/orders', undefined, { site: 'shop' })).status, 404);
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1' }, { site: 'shop' })).status, 404);
  for (const site of ['admin', 'vendor']) {
    assert.equal((await s.call('POST', '/api/orders', orderBody(), { site })).status, 404, site);
    assert.equal((await s.call('GET', '/api/config', undefined, { site })).status, 404, site);
  }
});

test('each portal takes only its own accounts, with its own cookie', async () => {
  const adminLogin = await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1' }, { site: 'admin' });
  assert.equal(adminLogin.status, 200);
  assert.match(adminLogin.headers.get('set-cookie'), /^krip_admin=.*HttpOnly; SameSite=Strict/);
  const vendorLogin = await s.call('POST', '/api/staff/login', { username: 'shop', password: 'shop-pass-1' }, { site: 'vendor' });
  assert.match(vendorLogin.headers.get('set-cookie'), /^krip_vendor=/);

  // The right password on the wrong portal is refused, without saying why.
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'shop', password: 'shop-pass-1' }, { site: 'admin' })).status, 401);
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1' }, { site: 'vendor' })).status, 401);

  // A portal's cookie means nothing to the other portal.
  const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
  const asVendorCookie = adminCookie.replace('krip_admin=', 'krip_vendor=');
  const r = await s.call('GET', '/api/staff/orders', undefined, { site: 'vendor', headers: { cookie: asVendorCookie } });
  assert.equal(r.status, 401);
});

test('staff changes from another website are refused', async () => {
  const r = await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1' },
    { site: 'admin', headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('admin-only actions are not on the vendor portal; the vendor cannot change passwords', async () => {
  for (const [method, path] of [['GET', '/api/staff/orders'], ['GET', '/api/staff/settings'], ['PUT', '/api/staff/settings'], ['GET', '/api/staff/report'], ['POST', '/api/staff/password'], ['GET', '/api/staff/users']]) {
    assert.equal((await s.call(method, path, method === 'GET' ? undefined : {}, { site: 'admin' })).status, 401, `${method} ${path}`);
  }
  await s.login('shop');
  assert.equal((await s.post('/api/staff/password', { user: 'shop', password: 'new-password-1' }, { as: 'shop' })).status, 404);
  assert.equal((await s.get('/api/staff/users', { as: 'shop' })).status, 404);
});

test('owner adds a vendor account; it signs in to the vendor portal; removing it ends its sign-ins', async () => {
  await s.login('owner');
  assert.equal((await s.post('/api/staff/users', { username: 'Ravi', password: 'short' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/users', { username: 'owner', password: 'long-enough-1' }, { as: 'owner' })).status, 409);
  const made = await s.post('/api/staff/users', { username: 'Ravi', password: 'ravi-pass-1' }, { as: 'owner' });
  assert.equal(made.status, 201);
  assert.ok(made.data.users.some(u => u.user === 'ravi' && u.portal === 'vendor'));
  assert.doesNotMatch(JSON.stringify(made.data), /hash|salt/);

  await s.login('ravi', 'ravi-pass-1');
  assert.equal((await s.get('/api/staff/orders', { as: 'ravi' })).status, 200);
  assert.equal((await s.del('/api/staff/users/owner', { as: 'owner' })).status, 400, 'the admin account stays');
  assert.equal((await s.del('/api/staff/users/ravi', { as: 'owner' })).status, 200);
  assert.equal((await s.get('/api/staff/orders', { as: 'ravi' })).status, 401, 'removed account is signed out');
  const links = await s.get('/api/staff/links', { as: 'owner' });
  assert.equal(links.data.vendor, s.vendorBase);
  assert.equal(links.data.shop, s.base);
});

test('owner can change a password; the old one stops working and old sign-ins end', async () => {
  await s.login('owner');
  await s.login('shop');
  assert.equal((await s.post('/api/staff/password', { user: 'shop', password: 'short' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/password', { user: 'shop', password: 'brand-new-pass' }, { as: 'owner' })).status, 200);
  assert.equal((await s.get('/api/staff/orders', { as: 'shop' })).status, 401, 'existing vendor session ended');
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'shop', password: 'shop-pass-1' }, { site: 'vendor' })).status, 401);
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'shop', password: 'brand-new-pass' }, { site: 'vendor' })).status, 200);
});

test('pages cannot be framed by other sites (clickjacking)', async () => {
  for (const site of ['shop', 'admin', 'vendor']) {
    const r = await page(site, '/');
    assert.equal(r.headers.get('x-frame-options'), 'DENY', site);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, site);
  }
});

test('with their own web addresses, all three sites can share one port', async () => {
  const one = await startServer({ SHOP_HOST: 'shop.example.in', ADMIN_HOST: 'admin.example.in', VENDOR_HOST: 'vendor.example.in' });
  try {
    const on = host => getWithHost(one.base, host);
    assert.match((await on('admin.example.in')).text, /Admin portal/);
    assert.match((await on('vendor.example.in')).text, /Seller portal/);
    assert.match((await on('shop.example.in')).text, /Kripfresh/);
    assert.match((await on('203.0.113.9:8080')).text, /Kripfresh/, 'unknown addresses get the shop');
  } finally {
    await one.close();
  }
  const cfg = loadConfig({ SHOP_HOST: 'shop.example.in', ADMIN_HOST: 'https://Admin.Example.in/', VENDOR_HOST: 'vendor.example.in' });
  assert.equal(cfg.sites.admin.host, 'admin.example.in');
  assert.equal(cfg.sites.admin.port, null, 'no separate port is opened');
  assert.throws(() => loadConfig({ ADMIN_PORT: '8080' }), /must be different/);
});

test('behind a proxy (TRUST_PROXY=1), rate limits apply per customer, not to everyone', async () => {
  const proxied = await startServer({ TRUST_PROXY: '1' });
  try {
    const login = ip => proxied.call('POST', '/api/staff/login', { username: 'shop', password: 'wrong' }, { site: 'vendor', headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } });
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

test('production refuses simulated payments, and test controls are off', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'mock' }), /Simulated payments/);
  assert.throws(() => loadConfig({ PAYMENT_PROVIDER: 'razorpay' }), /RAZORPAY_KEY_ID/);
  const prod = loadConfig({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'none' });
  assert.equal(prod.mockControls, false);
  assert.equal(prod.cookieSecure, true);
});

test('a forgotten admin password is reset once from KRIP_RESET_OWNER_PASSWORD', async () => {
  const { ensureStaff, checkPassword } = require('../../server/auth');
  const store = require('../../server/store').createFileStore(null); // memory only
  const quiet = () => {};
  await ensureStaff(store, { ownerPassword: 'first-password-1' }, quiet);
  await store.putSession('tok-1', { user: 'owner', role: 'owner', site: 'admin' }, 3600);

  await ensureStaff(store, { ownerPassword: 'first-password-1', ownerReset: 'new-password-22' }, quiet);
  assert.ok(checkPassword('new-password-22', await store.getStaff('owner')));
  assert.equal(await store.getSession('tok-1'), null, 'signed out everywhere');

  // Changed later in the portal: a restart with the same setting does not undo it.
  const { hashPassword } = require('../../server/auth');
  await store.putStaff('owner', { ...(await store.getStaff('owner')), ...hashPassword('changed-in-portal') });
  await ensureStaff(store, { ownerPassword: 'first-password-1', ownerReset: 'new-password-22' }, quiet);
  assert.ok(checkPassword('changed-in-portal', await store.getStaff('owner')));
  assert.throws(() => loadConfig({ KRIP_RESET_OWNER_PASSWORD: 'short' }), /8 or more/);
});
