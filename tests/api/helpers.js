'use strict';
// Starts a KRIP server on a random port with an in-memory database, for API tests.
const http = require('node:http');
const assert = require('node:assert/strict');
const { loadConfig } = require('../../server/config');
const { createApp } = require('../../server/app');

const PASSWORDS = { owner: 'owner-pass-1', shop: 'shop-pass-1' };
const MUGALIVAKKAM = 'node/294073614'; // 1.09 road km from the shop → ₹10.90 courier + ₹20 store fee = ₹30.90
const PICKLE = { id: '9779', price: 34 }; // "E-Pickle Powder 100g"

async function startServer(env = {}) {
  const config = loadConfig({
    KRIP_DB_FILE: ':memory:', KRIP_OWNER_PASSWORD: PASSWORDS.owner, KRIP_SHOP_PASSWORD: PASSWORDS.shop,
    GEOCODER: 'mock', ...env,
  });
  const logs = [];
  const app = createApp(config, { log: m => logs.push(m) });
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};

  async function call(method, path, body, { as, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    if (as && jar[as]) h.cookie = jar[as];
    const res = await fetch(base + path, {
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
    base, app, logs, call,
    get: (p, o) => call('GET', p, undefined, o),
    post: (p, b = {}, o) => call('POST', p, b, o),
    put: (p, b = {}, o) => call('PUT', p, b, o),
    async login(user) {
      const r = await call('POST', '/api/staff/login', { username: user, password: PASSWORDS[user] }, { as: user });
      assert.equal(r.status, 200, `login ${user}: ${JSON.stringify(r.data)}`);
      return r;
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

function orderBody(over = {}) {
  return {
    customer: { phone: '9876543210', name: 'Asha Kumar' },
    address: { areaId: MUGALIVAKKAM, line: '12, 2nd Cross Street', pin: '600125' },
    items: [{ id: PICKLE.id, qty: 2 }],
    tip: 0,
    payment: 'cod',
    ...over,
  };
}

/** Starts a fake third-party HTTP service; `routes` maps "METHOD /path" to (req, url, body) → [status, json]. */
async function fakeService(routes) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
    const handler = routes[`${req.method} ${url.pathname}`];
    const [status, json] = handler ? await handler(req, url, body) : [404, { message: 'not found' }];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise(r => server.close(r)) };
}

/** JSON keys that must never reach a customer's browser. */
const PRIVATE_KEYS = /"(storeFee|courierCost|courierEstimate|courierActual|contribution|fare|economics|ratePerKm)"/;

module.exports = { startServer, orderBody, fakeService, MUGALIVAKKAM, PICKLE, PASSWORDS, PRIVATE_KEYS };
