'use strict';
// KRIP server: serves the storefront and staff dashboard, and the JSON API behind checkout, payment,
// Shiprocket Quick dispatch and tracking.
const crypto = require('node:crypto');
const P = require('../pricing.js');
const { send, readBody, parseCookies, cookie, serveStatic, rateLimiter } = require('./http');
const { HttpError, ProviderError } = require('./errors');
const { createDb } = require('./db');
const { loadCatalog } = require('./catalog');
const { ensureStaff, createSessions, checkPassword, hashPassword } = require('./auth');
const { createQuoter, customerView: quoteForCustomer } = require('./quote');
const { createPayments } = require('./payments');
const { createCourier } = require('./couriers');
const { createGeocoder } = require('./geocode');
const O = require('./orders');

const FINAL = ['delivered', 'cancelled'];
const TRACK_EVERY_MS = 20 * 1000;

function createApp(config, { fetchImpl = fetch, log = console.log } = {}) {
  const catalog = loadCatalog(config.root);
  const db = createDb(config.dbFile);
  if (!db.data.settings) {
    db.data.settings = O.defaultSettings(catalog);
    db.save();
  }
  ensureStaff(db, config.staff, log);
  const sessions = createSessions();
  const payments = createPayments(config.payments, fetchImpl);
  const courier = createCourier(config.courier, fetchImpl);
  const geocoder = createGeocoder(config.geocoder, fetchImpl);
  const settings = () => db.data.settings;
  const quoter = createQuoter({ catalog, courier, getSettings: settings });
  const limit = {
    login: rateLimiter(10, 60e3), order: rateLimiter(20, 60e3), geo: rateLimiter(30, 60e3), quote: rateLimiter(300, 60e3),
  };

  const routes = [];
  const route = (method, path, handler, opts = {}) => {
    const pattern = new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');
    routes.push({ method, pattern, handler, ...opts });
  };

  // ---------- helpers ----------
  const orders = () => db.data.orders;
  function findOrder(id) {
    const o = orders()[id];
    if (!o) throw new HttpError(404, 'Order not found');
    return o;
  }
  function customerOrder(id, token) {
    const o = orders()[id];
    // Same answer for "no such order" and "wrong token", and a constant-time comparison.
    const ok = o && typeof token === 'string' && token.length === o.token.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(o.token));
    if (!ok) throw new HttpError(404, 'Order not found');
    return o;
  }
  const merchandiseOf = items => P.round2(items.reduce((s, i) => s + i.total, 0));
  const weightOf = items => Math.max(0.5, Math.ceil(items.reduce((s, i) => s + i.weightKg, 0) * 2) / 2);

  async function startOnlinePayment(o) {
    const rp = await payments.createOrder({ amountPaise: Math.round(o.total * 100), receipt: o.id, notes: { order: o.id } });
    o.payment.razorpayOrderId = rp.id;
    return { provider: payments.name, keyId: payments.keyId, orderId: rp.id, amountPaise: rp.amountPaise, currency: rp.currency };
  }

  function markPaid(o, paymentId, via) {
    if (o.payment.status === 'paid') return false;
    o.payment.status = 'paid';
    o.payment.paymentId = paymentId;
    o.payment.paidAt = new Date().toISOString();
    o.payment.confirmedBy = via;
    if (o.status === 'awaiting_payment') O.setStatus(o, 'placed');
    return true;
  }

  async function refreshTracking(o, { force = false } = {}) {
    if (!o.courier || FINAL.includes(o.status) || o.status === 'issue') return;
    if (!force && Date.now() - (o.courier.checkedAt || 0) < TRACK_EVERY_MS) return;
    const t = await courier.track(o.courier);
    o.courier.checkedAt = Date.now();
    o.courier.trackUrl = t.trackUrl || o.courier.trackUrl;
    o.courier.rider = t.rider || o.courier.rider || null;
    o.courier.activities = (t.activities || []).slice(0, 20);
    O.applyCourierStatus(o, t.rawStatus);
    db.save();
  }

  function staffFor(req) {
    return sessions.get(parseCookies(req.headers.cookie).krip_staff);
  }

  // ---------- public: storefront ----------
  route('GET', '/api/config', () => ({
    store: { name: settings().pickup.name },
    freeDeliveryThreshold: settings().pricing.freeDeliveryThreshold,
    payments: { online: Boolean(payments), provider: payments?.name || null, keyId: payments?.keyId || null },
    courier: courier.name,
    addressLookup: Boolean(geocoder),
  }));

  route('POST', '/api/quote', async ({ body, ip }) => {
    if (!limit.quote(ip)) throw new HttpError(429, 'Too many requests, please slow down');
    const items = Array.isArray(body.items) && body.items.length ? O.pricedItems(body.items, catalog) : [];
    const merchandise = items.length ? merchandiseOf(items) : Math.max(0, Number(body.merchandise) || 0);
    const address = { pin: /^6\d{5}$/.test(body.pin || '') ? body.pin : '', lat: Number(body.lat), lon: Number(body.lon) };
    const q = await quoter.quote({ areaId: body.areaId, address, merchandise, cod: body.payment === 'cod', weightKg: items.length ? weightOf(items) : 2 });
    if (!q) throw new HttpError(400, 'Choose your delivery area');
    return { merchandise, ...quoteForCustomer(q) };
  });

  route('POST', '/api/orders', async ({ body, ip }) => {
    if (!limit.order(ip)) throw new HttpError(429, 'Too many orders from this connection, please wait a minute');
    const customer = O.validCustomer(body.customer);
    const address = O.validAddress(body.address, catalog);
    const items = O.pricedItems(body.items, catalog);
    const tip = body.tip === undefined ? 0 : body.tip;
    if (!O.TIPS.includes(tip)) throw new HttpError(400, 'Choose a valid tip');
    const method = body.payment;
    if (method !== 'cod' && method !== 'online') throw new HttpError(400, 'Choose how you want to pay');
    if (method === 'online' && !payments) throw new HttpError(400, 'Online payment is not available. Please choose cash on delivery.');

    const merchandise = merchandiseOf(items);
    const weightKg = weightOf(items);
    const q = await quoter.quote({ areaId: address.areaId, address, merchandise, cod: method === 'cod', weightKg });
    const total = P.round2(merchandise + q.deliveryCharge + tip);
    if (body.expectedTotal !== undefined && Math.abs(Number(body.expectedTotal) - total) > 0.009) {
      throw new HttpError(409, `Prices have changed. Your new total is ₹${total}. Please check your cart.`, { total });
    }

    const now = new Date().toISOString();
    const o = {
      id: O.nextOrderId(db), token: O.newToken(), createdAt: now,
      status: method === 'online' ? 'awaiting_payment' : 'placed',
      customer, address, items, merchandise, weightKg, tip, total,
      delivery: {
        charge: q.deliveryCharge, paidDelivery: q.paidDelivery, free: q.free, courierCost: q.courierCost,
        storeFee: q.storeFee, source: q.source, km: q.area.km,
      },
      payment: { method, status: method === 'cod' ? 'cod_due' : 'pending' },
      courier: null,
      timeline: [{ status: method === 'online' ? 'awaiting_payment' : 'placed', at: now }],
    };
    let payment = null;
    if (method === 'online') payment = await startOnlinePayment(o);
    orders()[o.id] = o;
    db.save();
    return [201, { order: O.customerView(o), token: o.token, payment }];
  });

  route('GET', '/api/orders/:id', async ({ params, query }) => {
    const o = customerOrder(params.id, query.get('token'));
    try {
      await refreshTracking(o);
    } catch (e) {
      log(`[krip] tracking ${o.id}: ${e.message}`);
    }
    return { order: O.customerView(o) };
  });

  route('POST', '/api/orders/lookup', ({ body }) => {
    const list = Array.isArray(body.orders) ? body.orders.slice(0, 50) : [];
    const found = [];
    for (const { id, token } of list) {
      try { found.push(O.customerView(customerOrder(String(id), token))); } catch { /* skip unknown */ }
    }
    return { orders: found };
  });

  route('POST', '/api/orders/:id/pay', async ({ params, body }) => {
    const o = customerOrder(params.id, body.token);
    if (o.payment.method !== 'online' || o.status !== 'awaiting_payment') throw new HttpError(409, 'This order does not need payment');
    const payment = await startOnlinePayment(o);
    db.save();
    return { payment };
  });

  route('POST', '/api/orders/:id/pay/verify', ({ params, body }) => {
    const o = customerOrder(params.id, body.token);
    if (o.payment.status === 'paid') return { order: O.customerView(o) };
    const ok = body.razorpay_order_id === o.payment.razorpayOrderId &&
      payments?.verifyPayment({ orderId: body.razorpay_order_id, paymentId: body.razorpay_payment_id, signature: body.razorpay_signature });
    if (!ok) throw new HttpError(400, 'We could not confirm this payment. If money was taken, it will be refunded automatically.');
    markPaid(o, body.razorpay_payment_id, 'checkout');
    db.save();
    return { order: O.customerView(o) };
  });

  route('POST', '/api/orders/:id/cancel', ({ params, body }) => {
    const o = customerOrder(params.id, body.token);
    if (!['awaiting_payment', 'placed'].includes(o.status)) throw new HttpError(409, 'This order is already being packed and can no longer be cancelled here. Please call the shop.');
    O.setStatus(o, 'cancelled', 'Cancelled by customer');
    if (o.payment.status === 'paid') o.payment.status = 'refund_due';
    db.save();
    return { order: O.customerView(o) };
  });

  route('GET', '/api/geo/reverse', async ({ query, ip }) => {
    if (!geocoder) throw new HttpError(404, 'Address lookup is switched off');
    if (!limit.geo(ip)) throw new HttpError(429, 'Too many address lookups, please wait a minute');
    const lat = Number(query.get('lat'));
    const lon = Number(query.get('lon'));
    if (!(lat > 12.5 && lat < 13.6 && lon > 79.8 && lon < 80.6)) throw new HttpError(400, 'That location is outside our delivery area');
    return await geocoder.reverse(lat, lon);
  });

  // ---------- webhooks ----------
  route('POST', '/api/webhooks/razorpay', ({ raw, body, req }) => {
    if (!payments?.verifyWebhook(raw, req.headers['x-razorpay-signature'])) throw new HttpError(401, 'Bad signature');
    const entity = body.payload?.payment?.entity || {};
    const rpOrderId = body.payload?.order?.entity?.id || entity.order_id;
    const o = Object.values(orders()).find(x => x.payment.razorpayOrderId && x.payment.razorpayOrderId === rpOrderId);
    if (!o) return { ok: true, matched: false };
    if (['payment.captured', 'order.paid'].includes(body.event)) markPaid(o, entity.id, 'webhook');
    if (body.event === 'payment.failed' && o.payment.status === 'pending') o.payment.lastError = entity.error_description || 'Payment failed';
    db.save();
    return { ok: true, matched: true };
  });

  route('POST', '/api/webhooks/shiprocket', ({ body, req }) => {
    const expected = config.courier.webhookToken;
    const given = String(req.headers[config.courier.webhookHeader] || '');
    const ok = expected && given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) throw new HttpError(401, 'Bad token');
    const awb = String(body.awb || body.awb_code || '');
    const o = awb && Object.values(orders()).find(x => x.courier?.awb === awb);
    if (!o) return { ok: true, matched: false };
    O.applyCourierStatus(o, body.current_status || body.shipment_status || '');
    db.save();
    return { ok: true, matched: true, status: o.status };
  });

  // ---------- test-only controls ----------
  if (config.mockControls) {
    route('POST', '/api/mock/pay', ({ body }) => {
      if (payments?.name !== 'mock') throw new HttpError(404, 'Not found');
      return payments.simulate(String(body.orderId || ''));
    });
    route('POST', '/api/mock/courier/advance', async ({ body }) => {
      if (courier.name !== 'mock') throw new HttpError(404, 'Not found');
      const raw = courier.advance(String(body.awb || ''));
      if (!raw) throw new HttpError(404, 'No such booking');
      const o = Object.values(orders()).find(x => x.courier?.awb === body.awb);
      if (o) await refreshTracking(o, { force: true }); // same path as a real tracking check
      return { rawStatus: raw, status: o?.status };
    });
  }

  // ---------- staff ----------
  route('POST', '/api/staff/login', ({ body, ip, res }) => {
    if (!limit.login(ip)) throw new HttpError(429, 'Too many attempts, please wait a minute');
    const user = String(body.username || '').toLowerCase();
    const record = db.data.staff[user];
    if (!checkPassword(String(body.password || ''), record)) throw new HttpError(401, 'Wrong username or password');
    const token = sessions.start(user, record.role);
    res.setHeader('Set-Cookie', cookie('krip_staff', token, { maxAge: sessions.maxAgeSeconds, secure: config.cookieSecure }));
    return { user, role: record.role };
  });

  route('POST', '/api/staff/logout', ({ req, res }) => {
    sessions.end(parseCookies(req.headers.cookie).krip_staff);
    res.setHeader('Set-Cookie', cookie('krip_staff', '', { maxAge: 0, secure: config.cookieSecure }));
    return { ok: true };
  });

  route('GET', '/api/staff/me', ({ staff }) => ({ user: staff.user, role: staff.role }), { staff: 'any' });

  route('GET', '/api/staff/orders', ({ query, staff }) => {
    const view = query.get('view') || 'active';
    const groups = {
      active: o => !['delivered', 'cancelled', 'awaiting_payment'].includes(o.status),
      unpaid: o => o.status === 'awaiting_payment',
      done: o => ['delivered', 'cancelled'].includes(o.status),
      all: () => true,
    };
    const keep = groups[view] || groups.active;
    const list = Object.values(orders()).filter(keep).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 300);
    return { orders: list.map(o => O.staffView(o, staff.role)) };
  }, { staff: 'any' });

  route('GET', '/api/staff/orders/:id', ({ params, staff }) => ({ order: O.staffView(findOrder(params.id), staff.role) }), { staff: 'any' });

  route('POST', '/api/staff/orders/:id/pack', ({ params, staff }) => {
    const o = findOrder(params.id);
    if (o.status !== 'placed') throw new HttpError(409, 'Only new orders can be marked packed');
    O.setStatus(o, 'packed');
    db.save();
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  function assertDispatchable(o) {
    if (o.payment.method === 'online' && o.payment.status !== 'paid' && o.status !== 'cancelled') {
      throw new HttpError(409, 'Wait until the online payment is confirmed');
    }
    if (!['placed', 'packed'].includes(o.status)) throw new HttpError(409, 'This order is not ready to dispatch');
  }

  route('POST', '/api/staff/orders/:id/courier-quote', async ({ params }) => {
    const o = findOrder(params.id);
    assertDispatchable(o);
    const q = await courier.quote({
      pickup: settings().pickup, drop: { lat: o.address.lat, lon: o.address.lon, pin: o.address.pin },
      weightKg: o.weightKg, cod: o.payment.method === 'cod', value: o.merchandise,
    });
    return { couriers: q.couriers, best: q.best };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/dispatch', async ({ params, body, staff }) => {
    const o = findOrder(params.id);
    assertDispatchable(o);
    const booking = await courier.book(o, { pickup: settings().pickup, courierId: body.courierId });
    o.courier = { ...booking, bookedAt: new Date().toISOString(), bookedBy: staff.user, checkedAt: Date.now() };
    O.setStatus(o, 'dispatched', `Booked with ${booking.courierName}`);
    db.save();
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/track', async ({ params, staff }) => {
    const o = findOrder(params.id);
    if (!o.courier) throw new HttpError(409, 'This order has not been dispatched');
    await refreshTracking(o, { force: true });
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/delivered', ({ params, staff }) => {
    const o = findOrder(params.id);
    if (!['dispatched', 'rider_assigned', 'picked_up', 'issue'].includes(o.status)) throw new HttpError(409, 'Dispatch the order first');
    O.setStatus(o, 'delivered', `Marked delivered by ${staff.user}`);
    db.save();
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/cash-collected', ({ params, staff }) => {
    const o = findOrder(params.id);
    if (o.payment.method !== 'cod') throw new HttpError(409, 'This order was paid online');
    if (o.payment.status === 'cod_collected') return { order: O.staffView(o, staff.role) };
    o.payment.status = 'cod_collected';
    o.payment.collectedAt = new Date().toISOString();
    o.payment.collectedBy = staff.user;
    db.save();
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/cancel', async ({ params, body, staff }) => {
    const o = findOrder(params.id);
    if (FINAL.includes(o.status)) throw new HttpError(409, 'This order is already finished');
    if (o.courier) {
      await courier.cancel(o.courier); // cancel the rider booking first; if that fails, nothing changes
      o.courier.cancelledAt = new Date().toISOString();
    }
    O.setStatus(o, 'cancelled', String(body.reason || `Cancelled by ${staff.user}`).slice(0, 200));
    if (o.payment.status === 'paid') o.payment.status = 'refund_due';
    db.save();
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  // ---------- owner only ----------
  route('GET', '/api/staff/settings', () => ({ settings: settings(), courier: courier.name, payments: payments?.name || 'none' }), { staff: 'owner' });

  route('PUT', '/api/staff/settings', ({ body }) => {
    const s = settings();
    const p = body.pricing || {};
    const pricing = P.settings({ ...s.pricing, ...p }); // validates; blank threshold = free delivery off
    const pickup = { ...s.pickup };
    const pk = body.pickup || {};
    for (const k of ['name', 'address', 'phone', 'email', 'shiprocketLocation']) {
      if (pk[k] !== undefined) pickup[k] = String(pk[k]).trim().slice(0, 200);
    }
    if (pk.pin !== undefined) {
      if (!/^6\d{5}$/.test(String(pk.pin))) throw new HttpError(400, 'Pickup PIN code must be 6 digits');
      pickup.pin = String(pk.pin);
    }
    for (const k of ['lat', 'lon']) {
      if (pk[k] !== undefined) {
        const v = Number(pk[k]);
        if (!Number.isFinite(v)) throw new HttpError(400, `Pickup ${k} must be a number`);
        pickup[k] = v;
      }
    }
    db.data.settings = { ...s, pricing, pickup, liveQuotes: body.liveQuotes === undefined ? s.liveQuotes : Boolean(body.liveQuotes) };
    db.save();
    return { settings: db.data.settings };
  }, { staff: 'owner' });

  route('POST', '/api/staff/password', ({ body }) => {
    const user = String(body.user || '');
    if (!db.data.staff[user]) throw new HttpError(400, 'Unknown user');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters');
    db.data.staff[user] = { ...db.data.staff[user], ...hashPassword(String(body.password)) };
    sessions.endAllFor(user);
    db.save();
    return { ok: true };
  }, { staff: 'owner' });

  route('GET', '/api/staff/report', ({ query }) => {
    const days = Math.min(90, Math.max(1, Number(query.get('days')) || 7));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const list = Object.values(orders()).filter(o => o.createdAt >= since && o.status !== 'cancelled' && o.status !== 'awaiting_payment');
    const sum = f => P.round2(list.reduce((s, o) => s + f(o), 0));
    return {
      days, orders: list.length,
      sales: sum(o => o.merchandise), deliveryCharges: sum(o => o.delivery.charge), tips: sum(o => o.tip),
      courierCosts: sum(o => o.courier?.fare ?? o.delivery.courierCost),
      deliveryContribution: sum(o => o.delivery.charge - (o.courier?.fare ?? o.delivery.courierCost)),
      freeDeliveries: list.filter(o => o.delivery.free).length,
      cashToCollect: sum(o => (o.payment.method === 'cod' && o.payment.status === 'cod_due' ? o.total : 0)),
    };
  }, { staff: 'owner' });

  // ---------- request handling ----------
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const forwarded = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    const ip = forwarded || req.socket.remoteAddress || '';
    try {
      if (!url.pathname.startsWith('/api/')) {
        if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(config.root, url.pathname, res, req.method)) return;
        return send(res, 404, { error: 'Not found' });
      }
      const match = routes.find(r => r.method === req.method && r.pattern.test(url.pathname));
      if (!match) return send(res, 404, { error: 'Not found' });
      const params = url.pathname.match(match.pattern).groups || {};
      let staff = null;
      if (match.staff) {
        staff = staffFor(req);
        if (!staff) throw new HttpError(401, 'Please sign in');
        if (match.staff === 'owner' && staff.role !== 'owner') throw new HttpError(403, 'Only the owner can do this');
      }
      const { raw, json } = req.method === 'GET' ? { raw: '', json: {} } : await readBody(req);
      const out = await match.handler({ req, res, params, query: url.searchParams, body: json, raw, ip, staff });
      const [status, payload] = Array.isArray(out) ? out : [200, out];
      send(res, status, payload);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra });
      if (e instanceof ProviderError) {
        log(`[krip] provider error: ${e.message}`);
        return send(res, e.status === 409 ? 409 : 502, { error: e.message });
      }
      log(`[krip] ${req.method} ${url.pathname} failed: ${e.stack || e}`);
      send(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  }

  return { handle, db, courier, payments, sessions, catalog, config };
}

module.exports = { createApp };
