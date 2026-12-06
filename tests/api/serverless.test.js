// On Vercel many short-lived copies of the server run at once, sharing one Upstash Redis database. These tests
// run two copies against one (local stand-in) Redis and check that orders, sign-ins, stock, the simulated rider
// and rate limits are shared, and that nothing is kept only in one copy's memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PASSWORDS } = require('./helpers');
const { startFakeUpstash } = require('./fake-upstash');

let redis;
let a;
let b;
test.before(async () => {
  redis = await startFakeUpstash();
  const env = { UPSTASH_REDIS_REST_URL: redis.url, UPSTASH_REDIS_REST_TOKEN: redis.token };
  a = await startServer(env);
  b = await startServer(env);
});
test.after(async () => {
  await a.close();
  await b.close();
  await redis.close();
});

test('an order placed through one copy is seen, sent out and tracked through another', async () => {
  const placed = await a.post('/api/orders', orderBody());
  assert.equal(placed.status, 201);
  const { order, token } = placed.data;
  assert.equal((await b.get(`/api/orders/${order.id}?token=${token}`)).data.order.status, 'placed');

  await b.login('shop');
  const list = (await b.get('/api/staff/orders', { as: 'shop' })).data.orders;
  assert.ok(list.some(o => o.id === order.id));
  assert.equal((await b.post(`/api/staff/orders/${order.id}/out-for-delivery`, { riderName: 'Ravi' }, { as: 'shop' })).status, 200);
  // Sent out on one copy; the customer checks on the other, then it is delivered there.
  const seen = (await a.get(`/api/orders/${order.id}?token=${token}`)).data.order;
  assert.equal(seen.status, 'picked_up');
  assert.equal(seen.rider.name, 'Ravi');
  await a.login('shop');
  assert.equal((await a.post(`/api/staff/orders/${order.id}/delivered`, {}, { as: 'shop' })).data.order.status, 'delivered');
  assert.equal((await b.get(`/api/orders/${order.id}?token=${token}`)).data.order.status, 'delivered');

  const second = (await b.post('/api/orders', orderBody())).data.order;
  assert.notEqual(second.id, order.id, 'order numbers come from one shared counter');
});

test('a sign-in from one copy works on another; changing the password signs it out everywhere', async () => {
  await a.login('owner');
  const cookie = { headers: { cookie: (await a.call('POST', '/api/staff/login', { username: 'shop', password: PASSWORDS.shop }, { site: 'vendor' })).headers.get('set-cookie').split(';')[0] } };
  assert.equal((await b.call('GET', '/api/staff/me', undefined, { site: 'vendor', ...cookie })).status, 200);
  assert.equal((await a.post('/api/staff/password', { user: 'shop', password: 'changed-pass-1' }, { as: 'owner' })).status, 200);
  assert.equal((await b.call('GET', '/api/staff/me', undefined, { site: 'vendor', ...cookie })).status, 401);
  await a.post('/api/staff/password', { user: 'shop', password: PASSWORDS.shop }, { as: 'owner' });
});

test('stock and vendor accounts are shared', async () => {
  await a.login('owner');
  assert.equal((await a.post('/api/staff/users', { username: 'meena', password: 'meena-pass-1' }, { as: 'owner' })).status, 201);
  await b.login('meena', 'meena-pass-1');
  assert.equal((await b.put('/api/staff/stock', { id: '9779', inStock: false }, { as: 'meena' })).status, 200);
  assert.deepEqual((await a.get('/api/stock')).data.outOfStock, ['9779']);
  assert.equal((await a.post('/api/orders', orderBody())).status, 409);
  await b.put('/api/staff/stock', { id: '9779', inStock: true }, { as: 'meena' });
});

test('failed sign-ins are counted across copies', async () => {
  const wrong = s => s.call('POST', '/api/staff/login', { username: 'owner', password: 'nope' }, { site: 'admin' });
  for (let i = 0; i < 5; i++) assert.equal((await wrong(a)).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await wrong(b)).status, 401);
  assert.equal((await wrong(a)).status, 429);
});

test('a new database is set up once: settings and the first sign-ins', async () => {
  const fresh = await startFakeUpstash();
  const env = { UPSTASH_REDIS_REST_URL: fresh.url, UPSTASH_REDIS_REST_TOKEN: fresh.token };
  const [x, y] = await Promise.all([startServer(env), startServer(env)]);
  try {
    await Promise.all([x.app.ready, y.app.ready]);
    const staff = await x.app.store.listStaff();
    assert.deepEqual(Object.keys(staff).filter(u => u !== 'asha-stores').sort(), ['owner', 'shop']); // + the test seller
    assert.ok(await y.app.store.getSettings());
    await x.login('owner');
    await x.call('DELETE', '/api/staff/users/shop', undefined, { as: 'owner' });
    const z = await startServer(env); // a later cold start must not bring the removed account back
    await z.app.ready;
    assert.deepEqual(Object.keys(await z.app.store.listStaff()).filter(u => u !== 'asha-stores'), ['owner']);
    await z.close();
  } finally {
    await x.close();
    await y.close();
    await fresh.close();
  }
});

test('the server tells you when the database is missing on Vercel', () => {
  const { loadConfig } = require('../../server/config');
  assert.throws(() => loadConfig({ VERCEL: '1' }), /Upstash for Redis/);
  const cfg = loadConfig({ VERCEL: '1', NODE_ENV: 'production', KRIP_TEST_MODE: '1', KV_REST_API_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: 't' });
  assert.equal(cfg.store.kind, 'redis');
  assert.equal(cfg.cookieSecure, true);
  assert.equal(cfg.trustProxy, true);
  assert.equal(cfg.payments.provider, 'mock', 'test mode keeps the test gateway');
  const redis = { KV_REST_API_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: 't' };
  const live = loadConfig({ VERCEL: '1', VERCEL_ENV: 'production', ...redis });
  assert.equal(live.payments.provider, 'none', 'a live site without Razorpay keys takes cash on delivery only');
  assert.equal(live.mockControls, false);
  assert.equal(loadConfig({ VERCEL: '1', VERCEL_ENV: 'preview', ...redis }).payments.provider, 'mock', 'previews are test sites');
});

test('the database is found whatever names Vercel gives its variables', () => {
  const { findRedis, loadConfig } = require('../../server/config');
  assert.equal(findRedis({ KV_REST_API_URL: 'https://a.upstash.io', KV_REST_API_TOKEN: 't' }).from, 'KV_REST_API_URL');
  assert.equal(findRedis({ STORAGE_KV_REST_API_URL: 'https://b.upstash.io', STORAGE_KV_REST_API_TOKEN: 't' }).url, 'https://b.upstash.io');
  assert.equal(findRedis({ UPSTASH_REDIS_REST_URL: 'https://c.upstash.io', UPSTASH_REDIS_REST_TOKEN: 't' }).from, 'UPSTASH_REDIS_REST_URL');
  assert.equal(findRedis({ KV_REST_API_URL: 'https://a.upstash.io', KV_REST_API_READ_ONLY_TOKEN: 'r' }), null, 'a read-only token is not enough');
  assert.throws(() => loadConfig({ VERCEL: '1', KRIP_TEST_MODE: '1', REDIS_URL: 'rediss://default:x@y.upstash.io:6379' }), /REST details/);
});

test('until it is set up, the Vercel function shows a checklist of what is missing (never the values)', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const run = env => {
    const script = `const h = require(${JSON.stringify(path.join(__dirname, '..', '..', 'api', 'index.js'))});
      const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { console.log(JSON.stringify({ status: this.statusCode, headers: this.headers, body: b })); } };
      h({ url: process.argv[1] }, res);`;
    const out = spawnSync(process.execPath, ['-e', script, env.URL || '/'], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
    return JSON.parse(out.stdout.trim().split('\n').pop());
  };
  const page = run({ VERCEL: '1', VERCEL_ENV: 'production', KRIP_OWNER_PASSWORD: 'very-secret-pass' });
  assert.equal(page.status, 503);
  assert.match(page.headers['Content-Type'], /text\/html/);
  assert.match(page.body, /Connect the database/);
  assert.match(page.body, /Redeploy/);
  assert.doesNotMatch(page.body, /very-secret-pass/);
  const api = run({ VERCEL: '1', VERCEL_ENV: 'production', URL: '/api/config' });
  assert.equal(api.status, 503);
  assert.match(api.headers['Content-Type'], /json/);

  const { setupPage } = require('../../server/setup-page');
  const ready = setupPage({ VERCEL: '1', KRIP_TEST_MODE: '1', KV_REST_API_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: 'token-value' });
  assert.match(ready, /Connected/);
  assert.doesNotMatch(ready, /token-value|x\.upstash\.io/);
});

test('vercel.json passes Vercel\'s limits and ships every file the sites serve', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..', '..');
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const include = cfg.functions['api/index.js'].includeFiles;
  assert.ok(include.length <= 256, `includeFiles is ${include.length} characters; Vercel allows 256`);
  const globs = include.replace(/^\{|\}$/g, '').split(',').map(g =>
    new RegExp('^' + g.replace(/[.]/g, '\\.').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$'));
  const { SITES } = require('../../server/http');
  for (const { files } of Object.values(SITES)) {
    for (const f of files) {
      assert.ok(fs.existsSync(path.join(root, f)), `${f} exists`);
      assert.ok(globs.some(rx => rx.test(f)), `${f} is uploaded to Vercel`);
    }
  }
  assert.ok(!globs.some(rx => rx.test('data/Chennai_Delivery_Estimates.xlsx')), 'the spreadsheet is never uploaded');
});
