'use strict';
// KRIP server: serves three websites from one process and one database, and the JSON API behind them:
//   shop    the customer storefront (checkout, payment, tracking)
//   admin   the owner's portal (orders, prices and settings, vendor accounts, stock, report)
//   vendor  the shop staff's portal (orders: pack, send out with a rider, delivered; stock)
// Each site answers only its own pages and API routes. Data lives in the store (server/store.js): a JSON file for
// one long-running server, or Upstash Redis when many short-lived copies run at once (Vercel).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../pricing.js');
const { send, RawReply, readBody, parseCookies, cookie, serveStatic } = require('./http');
const { HttpError, ProviderError } = require('./errors');
const { createStore } = require('./store');
const { loadCatalog, imageOf } = require('./catalog');
const { ensureStaff, createSessions, createLimits, checkPassword, hashPassword, ROLES } = require('./auth');
const { createQuoter, customerView: quoteForCustomer, pricingOf } = require('./quote');
const { createPayments } = require('./payments');
const { createGeocoder } = require('./geocode');
const { createWebPush, validSubscription } = require('./webpush');
const O = require('./orders');
const OF = require('./offers');
const FEST = require('./festivals');
const I = require('./insights');
const { createMpsFeed } = require('./mps-feed');
const M = require('./market');

const FINAL = ['delivered', 'cancelled'];
const SETTINGS_FRESH_MS = 5000; // each copy of the server re-reads the owner's settings at least this often
// Who may sign in to each portal, and its sign-in cookie. One cookie per portal, so signing in to one portal
// never signs you out of the other in the same browser.
// The vendor portal is for the shop's staff (who pack and deliver every order) and for sellers (who sign up free,
// list their own products and see only their part of each order).
const PORTALS = { admin: { roles: [ROLES.owner, ROLES.manager], cookie: 'krip_admin' }, vendor: { roles: [ROLES.shop, ROLES.seller], cookie: 'krip_vendor' },
  rider: { roles: [ROLES.rider], cookie: 'krip_rider' } };
const SHOP_SELLER = 'eageto'; // internal id of the shop's own products (demo products and anything the admin adds); kept as is so existing data still matches
const SHOP_NAME = /^[\p{L}\p{N} &'.,()-]{2,60}$/u;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

// What an admin team member (manager) may open. The owner has everything; only the owner manages the team, the
// audit log, system health, backups and the roadmap.
const AREAS = {
  dashboard: 'Dashboard and reports', orders: 'Orders', products: 'Products and CSV import', inventory: 'Inventory',
  sellers: 'Sellers, listing review and payouts', customers: 'Customers', marketing: 'Coupons, festival offers and offer tiles',
  storefront: 'Store & footer and shop text', finance: 'Delivery & charges',
};
// The area each admin request belongs to (first match). 'self' is open to every admin account.
const AREA_OF = [
  [/^GET \/api\/staff\/(me|session|links)$/, 'self'],
  [/^(GET|POST) \/api\/staff\/(notifications|search|security)(\/|$)/, 'self'],
  [/^\w+ \/api\/staff\/(dashboard|report|insights)(\/|$)/, 'dashboard'],
  [/^\w+ \/api\/staff\/orders(\/|$)/, 'orders'],
  [/^\w+ \/api\/staff\/products\/[^/]+\/review$/, 'sellers'],
  [/^\w+ \/api\/staff\/(listings|sellers|commission)(\/|$)/, 'sellers'],
  [/^GET \/api\/staff\/users$/, 'sellers'],
  [/^\w+ \/api\/staff\/(products|photos)(\/|$)/, 'products'],
  [/^\w+ \/api\/staff\/stock(\/|$)/, 'inventory'],
  [/^\w+ \/api\/staff\/customers(\/|$)/, 'customers'],
  [/^\w+ \/api\/staff\/(coupons|festivals|tiles|seasons)(\/|$)/, 'marketing'],
  [/^\w+ \/api\/staff\/(storefront|content)$/, 'storefront'],
  [/^GET \/api\/staff\/marketing$/, ['marketing', 'storefront']],
  [/^\w+ \/api\/staff\/settings$/, 'finance'],
];
const areaOf = key => AREA_OF.find(([re]) => re.test(key))?.[1] || null;
const mayOpen = (perms, area) => area === 'self' || [].concat(area || []).some(a => perms.includes(a));

function createApp(config, { fetchImpl = fetch, log = console.log } = {}) {
  const catalog = loadCatalog(config.root);
  const store = createStore(config, fetchImpl);
  const sessions = createSessions(store);
  const limits = createLimits(store);
  const payments = createPayments(config.payments, fetchImpl);
  const geocoder = createGeocoder(config.geocoder, fetchImpl);
  const mps = createMpsFeed({ config, store, catalog, fetchImpl, log, onChange: () => freshProducts(true) });

  let cachedSettings = null;
  async function settings() {
    if (cachedSettings && Date.now() - cachedSettings.at < SETTINGS_FRESH_MS) return cachedSettings.value;
    const value = await store.getSettings();
    cachedSettings = { at: Date.now(), value };
    return value;
  }
  async function saveSettings(value) {
    await store.setSettings(value);
    cachedSettings = { at: Date.now(), value };
  }
  const quoter = createQuoter({ catalog, getSettings: settings });

  // New-order notifications on the stores' phones, even with the seller portal closed (web push).
  const webpush = createWebPush({ store });
  /** Tells each store with items in this new order, once per store (a store that gets items later is told then). */
  async function announceOrder(o) {
    if (o.status !== 'placed') return;
    const sellers = [...new Set(o.items.filter(i => i.qty > 0).map(i => i.seller || SHOP_SELLER))];
    const fresh = sellers.filter(u => !(o.alerted || []).includes(u));
    if (!fresh.length) return;
    o.alerted = [...(o.alerted || []), ...fresh];
    await Promise.all(fresh.map(u => {
      const n = o.items.filter(i => (i.seller || SHOP_SELLER) === u && i.qty > 0).length;
      return webpush.notify([u], {
        title: 'New Kripfresh order', body: `Order ${o.id}: ${n} item${n === 1 ? '' : 's'} for ${o.address.areaName}. Tap to accept.`, tag: `order-${o.id}`,
      }).catch(() => 0);
    }));
  }

  // Seller products live in the database; every copy of the server re-reads them at least this often.
  let productsAt = 0;
  /** Products customers cannot order: marked out of stock, or a stock count that has run out. */
  async function outIds() {
    const ids = new Set(Object.keys(await store.outOfStock()));
    for (const p of catalog.products.values()) if (p.stock !== null && p.stock !== undefined && p.stock <= 0) ids.add(p.id);
    return [...ids];
  }

  /** Takes ordered items off counted stock (sign -1), or puts a cancelled order's items back (+1). */
  async function moveStock(items, sign, why = {}) {
    let changed = false;
    for (const i of items) {
      const p = await store.getProduct(i.id);
      if (!p || p.stock === null || p.stock === undefined || !i.qty) continue;
      const before = p.stock;
      p.stock = Math.max(0, P.round2(p.stock + sign * i.qty * (i.step || 1)));
      await store.putProduct(p);
      await ledger(p, before, why.reason || (sign < 0 ? 'Sold' : 'Back in stock'), why);
      changed = true;
    }
    if (changed) await freshProducts(true);
  }
  /** One line in the stock ledger: every change of a product's stock, with why and who. */
  async function ledger(p, before, reason, { order = '', by = '' } = {}) {
    const after = p.stock ?? null;
    if (before === after) return;
    await store.addEntry('stock', { at: new Date().toISOString(), id: p.id, name: p.name, before: before ?? null, after,
      change: before === null || before === undefined || after === null ? null : P.round2(after - before), reason, order, by }, 3000)
      .catch(e => log(`[krip] stock ledger: ${e.message}`));
  }

  async function freshProducts(force = false) {
    if (!force && Date.now() - productsAt < SETTINGS_FRESH_MS) return;
    const [list, staff] = await Promise.all([store.listProducts(), store.listStaff()]);
    const promos = activePromos(await promoList());
    catalog.setProducts(list.filter(p => listed(p, staff)).map(p => withPromo(p, promos)));
    staffNow = staff;
    market = M.createMarket({ products: [...catalog.products.values()], staff, shopSeller: SHOP_SELLER, radiusKm: radiusOf(await settings()), now: new Date() });
    productsAt = Date.now();
  }
  // ---------- store discounts: a store offers % off its products for some days; the admin approves ----------
  const promoList = async () => (await store.kvGet('promos')) || [];
  const savePromos = list => store.kvSet('promos', list.slice(0, 500));
  const activePromos = (list, day = OF.todayIST()) => list.filter(x => x.status === 'approved' && x.from <= day && x.to >= day);
  function withPromo(p, promos) {
    const hit = promos.filter(x => x.seller === p.seller && (x.all || (x.ids || []).includes(p.id))).sort((a, b) => b.pct - a.pct)[0];
    if (!hit || !(p.price > 0)) return p;
    const price = Math.max(1, P.round2(p.price * (1 - hit.pct / 100)));
    return { ...p, price, mrp: Math.max(Number(p.mrp) || 0, p.price), promo: { pct: hit.pct, id: hit.id } };
  }
  const promoView = x => ({ ...x, products: x.all ? 'All products' : `${(x.ids || []).length} product${(x.ids || []).length === 1 ? '' : 's'}`,
    live: activePromos([x]).length > 0 });

  let staffNow = {};
  let market = M.createMarket({ products: [], staff: {}, shopSeller: SHOP_SELLER });
  const radiusOf = s => (Number(s?.radiusKm) > 0 ? Number(s.radiusKm) : M.DEFAULT_RADIUS_KM);

  // ---------- many stores: which store serves which product for a customer ----------
  // The customer's area travels in a cookie (set by the shop when they choose where to deliver), so the product
  // list, the product page and stock all show the nearest store's offer. Before an area is chosen: the shop's area.
  async function areaFor(req, areaId) {
    const a = catalog.areas.get(String(areaId || parseCookies(req?.headers?.cookie || '').krip_area || ''));
    if (a) return a;
    const s = await settings();
    return { id: '', name: '', km: 0, lat: s.pickup.lat, lon: s.pickup.lon };
  }
  /** The customer-facing id of a product: its group (the same item sold by several stores). */
  const keyOfId = id => (catalog.products.has(String(id)) ? M.groupOf(catalog.products.get(String(id))) : String(id));
  const nameOfKey = key => market.groups.get(key)?.[0]?.name || 'An item';
  /** Customer cart lines (group ids) to the stores' products that serve them. */
  function routeCart(items, area, out) {
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Your cart is empty');
    const back = {};
    const routed = items.map(({ id, qty } = {}) => {
      const key = keyOfId(id);
      if (!market.groups.has(key)) throw new HttpError(409, 'An item in your cart is no longer available. Please remove it and try again.', { unavailable: [String(id)] });
      const o = market.offerFor(key, area, out);
      if (!o) throw new HttpError(409, `Sorry, ${nameOfKey(key)} is not delivered to ${area.name || 'your area'}. Please remove it to continue.`, { unavailable: [String(id)] });
      back[o.p.id] = String(id);
      return { id: o.p.id, qty };
    });
    return { routed, back };
  }
  /** Road km of the delivery: the farthest store in the order. */
  const deliveryKm = (items, area) => Math.max(0, ...[...new Set(items.map(i => i.seller))].map(u => market.reach(u, area).km));
  /** Out-of-stock products as the customer sees them (group ids, for their area). */
  async function outKeysFor(area) {
    const out = new Set(await outIds());
    return market.offersFor(area, out).filter(o => !o.inStock).map(o => o.key);
  }

  // ---------- seller approval and listing review ----------
  // A seller is "pending" until the admin approves them; they can then be suspended (no sign-in, products hidden) or
  // rejected. Sellers who joined before approval existed count as approved.
  const sellerStatus = r => r?.status || (r?.suspended ? 'suspended' : 'approved');
  // A seller's product needs the admin's approval before it shows in the shop (products from before: approved).
  const reviewOf = p => p.review || 'approved';
  /** Shown in the shop: the shop's own products, and approved products of approved sellers. */
  function listed(p, staff) {
    if (p.seller === SHOP_SELLER) return true;
    const r = staff[p.seller];
    return Boolean(r) && sellerStatus(r) === 'approved' && reviewOf(p) === 'approved';
  }

  // ---------- commission: a % of each seller sale (by the product's selling price per unit) ----------
  const commissionOf = s => ({ lowPct: 0, limit: 100, highPct: 0, ...(s.commission || {}) });
  const pctFor = (price, c) => (price <= c.limit ? c.lowPct : c.highPct);
  /** A store's own commission (set by the owner in Sellers), or the shared one. */
  const storeCommission = (user, shared) => (staffNow[user]?.commission ? { ...shared, ...staffNow[user].commission } : shared);
  const lineCommission = i => P.round2(i.total * (i.commissionPct || 0) / 100);
  /** Words for the seller page and the seller portal. */
  function commissionText(c) {
    const pc = n => `${Number(n.toFixed(2))}%`;
    const none = !c.lowPct && !c.highPct;
    const same = c.lowPct === c.highPct;
    return {
      ...c, none,
      range: none ? '0%' : same ? pc(c.lowPct) : `${pc(Math.min(c.lowPct, c.highPct))}–${pc(Math.max(c.lowPct, c.highPct))}`,
      rule: none ? 'no commission' : same ? `${pc(c.lowPct)} of the selling price`
        : `${pc(c.lowPct)} of the selling price on products up to ${rupeesOf(c.limit)}, ${pc(c.highPct)} above ${rupeesOf(c.limit)}`,
    };
  }
  const rupeesOf = n => '₹' + Number(n).toLocaleString('en-IN');

  // A new database gets the default settings and the first two sign-ins.
  const ready = (async () => {
    await store.setSettingsIfMissing(O.defaultSettings(catalog));
    await ensureStaff(store, config.staff, log);
    if (config.demoProducts && !await store.getFlag('demoProducts')) {
      const demo = JSON.parse(fs.readFileSync(path.join(config.root, 'data/demo-products.json'), 'utf8')).products;
      const start = Date.now();
      for (const [i, p] of demo.entries()) {
        const at = new Date(start - i * 1000).toISOString(); // keeps the file's order (newest first)
        await store.putProduct({ ...p, seller: SHOP_SELLER, sellerName: 'Kripfresh', stock: null, demo: true, createdAt: at, updatedAt: at });
      }
      await store.setFlag('demoProducts', true);
      log(`[krip] Added ${demo.length} demo products (edit or remove them in the admin portal)`);
    }
    // The shop was renamed from Eageto to Kripfresh: update names saved in an existing database, once.
    if (!await store.getFlag('renamedKripfresh')) {
      const s = await store.getSettings();
      if (s?.pickup?.name === 'Eageto') await store.setSettings({ ...s, pickup: { ...s.pickup, name: 'Kripfresh' } });
      for (const p of await store.listProducts()) if (p.sellerName === 'Eageto') await store.putProduct({ ...p, sellerName: 'Kripfresh' });
      await store.setFlag('renamedKripfresh', true);
    }
  })();
  ready.catch(e => log(`[krip] could not start: ${e.message}`));

  const routes = [];
  // A route belongs to the shop unless it is for staff: staff routes live on both portals, owner-only ones
  // on the admin portal.
  const route = (method, path, handler, opts = {}) => {
    const pattern = new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');
    const sites = opts.sites || (opts.staff === 'owner' ? ['admin'] : opts.staff ? ['admin', 'vendor'] : ['shop']);
    routes.push({ method, pattern, handler, ...opts, sites });
  };

  // ---------- helpers ----------
  async function findOrder(id) {
    const o = await store.getOrder(String(id));
    if (!o) throw new HttpError(404, 'Order not found');
    return o;
  }
  async function customerOrder(id, token) {
    const o = await store.getOrder(String(id));
    // Same answer for "no such order" and "wrong token", and a constant-time comparison.
    const ok = o && typeof token === 'string' && token.length === o.token.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(o.token));
    if (!ok) throw new HttpError(404, 'Order not found');
    return o;
  }
  const merchandiseOf = items => P.round2(items.reduce((s, i) => s + i.total, 0));
  const weightOf = items => Math.max(0.5, Math.ceil(items.reduce((s, i) => s + i.weightKg, 0) * 2) / 2);

  // The payment gateway's order id (orders paid before Cashfree was added stored it as razorpayOrderId).
  const gatewayIdOf = p => p?.gatewayOrderId || p?.razorpayOrderId || null;
  /** This site's own https address, where the payment page sends the customer back and Cashfree sends updates. */
  function httpsOrigin(req) {
    const forwarded = config.trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() : '';
    const proto = forwarded || (req.socket?.encrypted ? 'https' : 'http');
    const host = String(req.headers.host || '');
    return proto === 'https' && /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? `https://${host}` : null;
  }
  async function startOnlinePayment(o, req) {
    const origin = httpsOrigin(req);
    const amountPaise = Math.round(o.total * 100);
    const gw = await payments.createOrder({
      amountPaise, receipt: o.id, notes: { order: o.id },
      customer: { id: `c${o.customer.phone}`, name: o.customer.name, phone: o.customer.phone, email: o.customer.email },
      returnUrl: origin && `${origin}/?paid=${encodeURIComponent(o.id)}`,
      notifyUrl: origin && `${origin}/api/webhooks/${payments.name}`,
    });
    o.payment.gateway = payments.name;
    o.payment.gatewayOrderId = gw.id;
    o.payment.amountPaise = amountPaise;
    delete o.payment.razorpayOrderId;
    return payments.client(gw);
  }
  async function orderByGatewayId(id) {
    return id ? (await store.findOrder('pay', id)) || (await store.findOrder('razorpay', id)) : null;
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

  async function staffFor(req, site) {
    const portal = PORTALS[site];
    const s = portal && await sessions.get(parseCookies(req.headers.cookie)[portal.cookie]);
    return s && s.site === site ? s : null;
  }

  /** Which site a request is for: its web address when the sites have their own, otherwise the port it came in on. */
  function siteFor(req, fallback) {
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    return Object.keys(config.sites).find(name => config.sites[name].host && config.sites[name].host === host) || fallback;
  }

  const boundPorts = {}; // the ports the sites actually listen on (set by whoever starts the servers)

  /** The address of a site, for links shown in the admin portal. */
  function siteUrl(name, req) {
    const s = { ...config.sites[name], port: boundPorts[name] || config.sites[name].port };
    const forwarded = config.trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() : '';
    const proto = forwarded || (req.socket?.encrypted ? 'https' : 'http');
    if (s.host) return `${config.production || proto === 'https' ? 'https' : proto}://${s.host}`;
    if (config.vercel) return null; // on Vercel each portal needs its own web address
    const host = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
    return `${proto}://${host}:${s.port}`;
  }

  /** Staff changes must come from the portal's own pages (on top of JSON-only request bodies). */
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  /** Cash on delivery: on unless the owner turned it off, and always on when there is no online payment. */
  // Cash on delivery is paused for now (the owner's request): with online payment set up, customers pay online only.
  // Set KRIP_COD_PAUSED=0 to let the admin's "Cash on delivery" switch decide again.
  const codPaused = process.env.KRIP_COD_PAUSED !== '0';
  const codOn = s => !payments || (!codPaused && s.cod !== false);

  // ---------- public: storefront ----------
  route('GET', '/api/config', async ({ req, query }) => {
    const s = await settings();
    return {
      // the festival the shop dresses up for today (null on other days); ?festival=<id> previews one for the viewer
      season: FEST.seasonFor(s.seasons || {}, { preview: String(query.get('festival') || '').slice(0, 40) || null }),
      eta: etaOf(s),
      store: { name: s.pickup.name },
      freeDeliveryThreshold: s.pricing.freeDeliveryThreshold,
      payments: { online: Boolean(payments), provider: payments?.name || null, mode: payments?.mode || null, cod: codOn(s) },
      addressLookup: Boolean(geocoder),
      slots: s.slots ? slotChoices() : null,
      minOrder: Number(s.minOrder) > 0 ? Number(s.minOrder) : 0,
      refunds: refundPolicy(s),
      referral: (r => (r.friend || r.referrer ? r : null))(referralOf(s)),
      outOfStock: await outKeysFor(await areaFor(req)),
      ...OF.publicOffers(s),
    };
  });

  /** The delivery time customers see: packing and handing over, plus the ride (minutes per km), as the owner sets it. */
  function etaOf(s) {
    const e = s.eta || {};
    const ok = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
    return { base: ok(e.base, 5, 90) ? e.base : 18, perKm: ok(e.perKm, 0, 15) ? e.perKm : 3 };
  }

  /** The refund policy the owner sets: how long after delivery a problem can be reported, and where refunds go. No returns. */
  function refundPolicy(s) {
    const r = s.refunds || {};
    return { hours: Number.isInteger(r.hours) && r.hours >= 1 && r.hours <= 168 ? r.hours : 48, to: r.to === 'wallet' ? 'wallet' : 'original' };
  }

  // ---------- delivery slots (the owner turns them on): two-hour windows today and tomorrow ----------
  const SLOT_HOURS = [8, 10, 12, 14, 16, 18];
  function slotChoices(nowMs = Date.now()) {
    const ist = new Date(nowMs + 330 * 60000);
    const today = ist.toISOString().slice(0, 10);
    const tomorrow = new Date(ist.getTime() + 864e5).toISOString().slice(0, 10);
    const minsNow = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const list = [];
    for (const date of [today, tomorrow]) {
      for (const from of SLOT_HOURS) {
        if (date === today && from * 60 < minsNow + 60) continue; // at least an hour to get it ready
        const s = { date, from, to: from + 2 };
        list.push({ id: `${date}|${from}`, ...s, label: O.slotLabel(s, today) });
      }
    }
    return list;
  }
  async function validSlot(id) {
    if (id === undefined || id === null || id === '' || id === 'now') return null;
    if (!(await settings()).slots) throw new HttpError(400, 'Scheduled delivery is not available right now');
    const s = slotChoices().find(c => c.id === String(id));
    if (!s) throw new HttpError(409, 'That delivery time is no longer available. Please choose another.');
    return { date: s.date, from: s.from, to: s.to };
  }

  route('GET', '/api/stock', async ({ req }) => ({ outOfStock: await outKeysFor(await areaFor(req)) }));

  /** Which stores deliver to an area: the shop reloads its product list when this changes. */
  route('GET', '/api/coverage', async ({ query }) => {
    const area = catalog.areas.get(String(query.get('areaId') || ''));
    if (!area) throw new HttpError(400, 'Choose your delivery area');
    return market.storesFor(area);
  });

  /** The discount on an order: today's festival offer, plus a coupon code if one was typed (and can be used). */
  async function discountOn(merchandise, code, phone) {
    const s = await settings();
    const festival = OF.activeFestival(s.festivals);
    let coupon = null;
    let couponError = '';
    if (code) {
      const want = String(code).trim().toUpperCase();
      try {
        const cp = (s.coupons || []).find(c => c.code === want);
        coupon = OF.checkCoupon(s.coupons, want, merchandise, {
          uses: cp ? await store.getCount(`coupon:${want}`) : 0,
          usedBefore: Boolean(cp?.oncePerCustomer && phone && await store.kvGet(`coupon:${want}:${phone}`)),
        });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        couponError = e.message;
      }
    }
    return { discount: OF.discountFor(merchandise, { festival, coupon }), couponError };
  }

  route('POST', '/api/quote', async ({ body, ip }) => {
    if (!await limits.hit('quote', ip)) throw new HttpError(429, 'Too many requests, please slow down');
    const area = catalog.areas.get(String(body.areaId || ''));
    if (!area) throw new HttpError(400, 'Choose your delivery area');
    const items = Array.isArray(body.items) && body.items.length
      ? O.pricedItems(routeCart(body.items, area, new Set(await outIds())).routed, catalog) : [];
    const merchandise = items.length ? merchandiseOf(items) : Math.max(0, Number(body.merchandise) || 0);
    const q = await quoter.quote({ areaId: area.id, merchandise, km: items.length ? deliveryKm(items, area) : undefined, weightKg: items.length ? weightOf(items) : 0 });
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const { discount, couponError } = await discountOn(merchandise, body.coupon, phone);
    return { merchandise, ...quoteForCustomer(q), discount, ...(couponError ? { couponError } : {}) };
  });

  // ---------- Kripfresh wallet: store credit (refunds, goodwill) kept per mobile number ----------
  // The shop has no customer passwords, so spending needs proof: the id and private token of an earlier order
  // placed with that number (only the customer's own phone has them).
  const walletKey = phone => `wallet:${phone}`;
  const walletOf = async phone => (await store.kvGet(walletKey(phone))) || { balance: 0, log: [] };
  async function walletMove(phone, amount, why, extra = {}) {
    const w = await walletOf(phone);
    const balance = P.round2(w.balance + amount);
    if (balance < -0.009) throw new HttpError(409, 'Not enough in the wallet');
    const next = { balance, log: [{ at: new Date().toISOString(), amount: P.round2(amount), why, ...extra }, ...(w.log || [])].slice(0, 100) };
    await store.kvSet(walletKey(phone), next);
    return next;
  }
  async function walletPhones(proofs) {
    const list = Array.isArray(proofs) ? proofs.slice(0, 30) : [];
    const found = await Promise.all(list.map(({ id, token } = {}) => customerOrder(id, token).catch(() => null)));
    return found.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(o => o.customer.phone);
  }
  // ---------- referrals: a customer shares a code; after the friend's first order is delivered, both get wallet credit ----------
  const referralOf = s => ({ friend: Number(s?.referral?.friend) || 0, referrer: Number(s?.referral?.referrer) || 0 });
  async function codeFor(phone) {
    let code = await store.kvGet(`refcode:${phone}`);
    if (code) return code;
    const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let tries = 0; tries < 20; tries++) {
      const c = 'KF' + Array.from(crypto.randomBytes(5), b => ABC[b % ABC.length]).join('');
      if (!await store.kvGet(`ref:${c}`)) { code = c; break; }
    }
    await store.kvSet(`ref:${code}`, phone);
    await store.kvSet(`refcode:${phone}`, code);
    return code;
  }
  async function referralFor(input, phone) {
    const code = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (!code) return null;
    const r = referralOf(await settings());
    if (!r.friend && !r.referrer) return null;
    const by = await store.kvGet(`ref:${code}`);
    if (!by || by === phone) return null;
    const before = (await store.recentOrders(5000)).some(o => o.customer.phone === phone && I.counted(o));
    return before ? null : { code, by, friend: r.friend, referrer: r.referrer };
  }
  /** Runs when an order is marked delivered (by a rider, a store or the admin). */
  async function afterDelivered(o) {
    const ref = o.referral;
    if (ref && !ref.paidAt) {
      if (ref.friend) await walletMove(o.customer.phone, ref.friend, 'Welcome credit: a friend invited you', { order: o.id });
      if (ref.referrer) await walletMove(ref.by, ref.referrer, `Your friend ${String(o.customer.name || '').split(' ')[0] || ''} got their first order`.replace('  ', ' '), { order: o.id });
      ref.paidAt = new Date().toISOString();
    }
  }
  route('POST', '/api/referral', async ({ body, ip }) => {
    if (!await limits.hit('wallet', ip)) throw new HttpError(429, 'Please wait a few minutes and try again');
    const r = referralOf(await settings());
    if (!r.friend && !r.referrer) return { on: false };
    const phones = [...new Set(await walletPhones(body.proofs))];
    const phone = phones.includes(String(body.phone || '')) ? String(body.phone) : phones[0];
    if (!phone) return { on: true, code: null, ...r };
    const mine = (await store.recentOrders(5000)).filter(o => o.referral?.by === phone);
    return { on: true, code: await codeFor(phone), ...r, invited: mine.length, joined: mine.filter(o => o.referral.paidAt).length,
      earned: P.round2(mine.filter(o => o.referral.paidAt).reduce((s, o) => s + (o.referral.referrer || 0), 0)) };
  });

  // The customer's history across their orders: totals, money saved and the things they buy most.
  route('POST', '/api/my/summary', async ({ body, ip }) => {
    if (!await limits.hit('wallet', ip)) throw new HttpError(429, 'Please wait a few minutes and try again');
    const phones = [...new Set(await walletPhones(body.proofs))];
    const phone = phones.includes(String(body.phone || '')) ? String(body.phone) : phones[0];
    if (!phone) return { phone: null };
    const mine = (await store.recentOrders(5000)).filter(o => o.customer.phone === phone && I.counted(o));
    const items = new Map();
    let saved = 0;
    for (const o of mine) {
      saved += o.discount?.total || 0;
      for (const i of o.items.filter(x => x.qty > 0)) {
        const mrp = i.mrp || catalog.products.get(i.id)?.mrp;
        if (mrp && i.price && mrp > i.price) saved += (mrp - i.price) * i.qty;
        const e = items.get(i.id) || { id: i.id, name: i.name, qty: 0, orders: 0 };
        e.qty += i.qty; e.orders += 1;
        items.set(i.id, e);
      }
    }
    const spent = P.round2(mine.reduce((s, o) => s + (o.total || 0), 0));
    const months = mine.length ? Math.max(1, Math.round((Date.now() - Date.parse(mine[mine.length - 1].createdAt)) / (30 * 864e5))) : 1;
    return {
      phone, orders: mine.length, delivered: mine.filter(o => o.status === 'delivered').length, spent, saved: P.round2(saved),
      since: mine.length ? mine[mine.length - 1].createdAt : null, perMonth: P.round2(spent / months),
      favourites: [...items.values()].sort((a, b) => b.orders - a.orders || b.qty - a.qty).slice(0, 6)
        .map(f => ({ ...f, inShop: catalog.products.has(f.id) })),
    };
  });

  route('POST', '/api/wallet', async ({ body, ip }) => {
    if (!await limits.hit('wallet', ip)) throw new HttpError(429, 'Please wait a few minutes and try again');
    const phones = [...new Set(await walletPhones(body.proofs))];
    const phone = phones.includes(String(body.phone || '')) ? String(body.phone) : phones[0];
    if (!phone) return { phone: null, balance: 0, log: [] };
    const w = await walletOf(phone);
    return { phone, balance: w.balance, log: (w.log || []).slice(0, 20) };
  });
  const returnWallet = async (o, why) => {
    if (o.walletUsed && !o.walletReturned) {
      await walletMove(o.customer.phone, o.walletUsed, why, { order: o.id });
      o.walletReturned = new Date().toISOString();
    }
  };

  route('POST', '/api/orders', async ({ body, ip, req }) => {
    if (!await limits.hit('order', ip)) throw new HttpError(429, 'Too many orders from this connection, please wait a minute');
    const customer = O.validCustomer(body.customer);
    const address = O.validAddress(body.address, catalog);
    const area = catalog.areas.get(address.areaId);
    const out = new Set(await outIds());
    // each item goes to the nearest store that has it (the order is split when they are different stores)
    const { routed, back } = routeCart(body.items, area, out);
    const items = O.pricedItems(routed, catalog);
    const comm = commissionOf(await settings());
    for (const i of items) if (i.seller && i.seller !== SHOP_SELLER) i.commissionPct = pctFor(i.price, storeCommission(i.seller, comm));
    const gone = items.filter(i => out.has(i.id));
    if (gone.length) {
      throw new HttpError(409, gone.length === 1
        ? `Sorry, ${gone[0].name} is out of stock. Please remove it to continue.`
        : `Sorry, ${gone.length} items in your cart are out of stock. Please remove them to continue.`, { outOfStock: gone.map(i => back[i.id] || i.id) });
    }
    for (const i of items) { // counted stock: never sell more than is left
      const left = catalog.products.get(i.id).stock;
      if (left !== null && left !== undefined && i.qty * i.step > left) {
        throw new HttpError(409, `Sorry, only ${i.kg ? `${left} kg` : left} of ${i.name} left. Please change the quantity.`, { stockLeft: { [back[i.id] || i.id]: left } });
      }
    }
    const tip = 0; // no rider tips (orders from before may still carry one)
    let method = body.payment;
    if (method !== 'cod' && method !== 'online') throw new HttpError(400, 'Choose how you want to pay');

    const merchandise = merchandiseOf(items);
    const weightKg = weightOf(items);
    const km = deliveryKm(items, area);
    const q = await quoter.quote({ areaId: address.areaId, merchandise, km, weightKg });
    const { discount, couponError } = await discountOn(merchandise, body.coupon, customer.phone);
    if (couponError) throw new HttpError(400, couponError, { couponError });
    const fullTotal = P.round2(merchandise - discount.total + q.deliveryCharge + tip);
    if (body.expectedTotal !== undefined && Math.abs(Number(body.expectedTotal) - fullTotal) > 0.009) {
      throw new HttpError(409, `Prices have changed. Your new total is ₹${fullTotal}. Please check your cart.`, { total: fullTotal });
    }
    let walletUsed = 0;
    if (body.useWallet) {
      if (!(await walletPhones(body.proofs)).includes(customer.phone)) throw new HttpError(403, 'The wallet can be used only from the phone that ordered with this number before');
      walletUsed = P.round2(Math.min((await walletOf(customer.phone)).balance, fullTotal));
    }
    const total = P.round2(fullTotal - walletUsed);
    if (total <= 0) method = 'wallet';
    if (method === 'online' && !payments) throw new HttpError(400, 'Online payment is not available. Please choose cash on delivery.');
    if (method === 'cod' && !codOn(await settings())) throw new HttpError(400, 'Cash on delivery is not available right now. Please pay online.');
    const prefs = O.validPrefs(body, method === 'wallet' ? 'online' : method, total);
    const slot = await validSlot(body.slot);
    const minOrder = Number((await settings()).minOrder) || 0;
    if (minOrder && merchandise < minOrder) throw new HttpError(409, `The minimum order is ₹${minOrder}. Add ₹${P.round2(minOrder - merchandise)} more to order.`, { minOrder });
    const referral = await referralFor(body.referral, customer.phone);

    const now = new Date().toISOString();
    const o = {
      id: O.orderIdFor(await store.nextOrderNumber()), token: O.newToken(), createdAt: now,
      status: method === 'online' ? 'awaiting_payment' : 'placed',
      customer, address, items, merchandise, weightKg, tip, total, prefs, ...(slot ? { slot } : {}), ...(discount.total || discount.coupon ? { discount } : {}),
      ...(walletUsed ? { walletUsed } : {}),
      ...(referral ? { referral } : {}),
      delivery: {
        charge: q.deliveryCharge, paidDelivery: q.paidDelivery, free: q.free, courierCost: q.courierCost,
        storeFee: q.storeFee, km: q.area.km, ...(q.weightCharge ? { weightCharge: q.weightCharge } : {}), ...(q.timeBand ? { timeBand: q.timeBand } : {}),
        stores: [...new Set(items.map(i => i.seller))].map(u => ({ user: u, name: items.find(i => i.seller === u).sellerName || u, km: market.reach(u, area).km })),
      },
      payment: method === 'wallet' ? { method: 'cod', status: 'cod_collected', collectedAt: now, collectedBy: 'wallet', handedAt: now, wallet: true }
        : { method, status: method === 'cod' ? 'cod_due' : 'pending' },
      timeline: [{ status: method === 'online' ? 'awaiting_payment' : 'placed', at: now }],
    };
    let payment = null;
    if (method === 'online') payment = await startOnlinePayment(o, req);
    if (walletUsed) await walletMove(customer.phone, -walletUsed, 'Used for an order', { order: o.id });
    await announceOrder(o);
    await store.putOrder(o);
    await moveStock(o.items, -1, { reason: 'Sold', order: o.id });
    if (discount.coupon) { // count the use (for the usage limit and the admin's numbers)
      await store.incr(`coupon:${discount.coupon.code}`);
      await store.kvSet(`coupon:${discount.coupon.code}:${customer.phone}`, o.id);
    }
    return [201, { order: O.customerView(o), token: o.token, payment }];
  });

  route('GET', '/api/orders/:id', async ({ params, query }) => {
    const o = await customerOrder(params.id, query.get('token'));
    return { order: { ...O.customerView(o), ...(await trackMap(o)) } };
  });

  /** Map points for the customer's tracking page: the store(s) packing the order and the home pin. No store names. */
  async function trackMap(o) {
    const pts = [];
    for (const seller of new Set(o.items.filter(i => i.qty > 0).map(i => i.seller || SHOP_SELLER))) {
      let g = null;
      if (seller === SHOP_SELLER) { const p = (await settings()).pickup; if (p?.lat !== undefined) g = { lat: p.lat, lon: p.lon }; }
      else { const u = await store.getStaff(seller); if (u?.geo?.lat !== undefined) g = { lat: u.geo.lat, lon: u.geo.lon }; }
      if (g) pts.push(g);
    }
    const a = o.address;
    const accepted = Object.values(o.accepted || {}).map(x => (typeof x === 'string' ? x : x?.at)).filter(x => typeof x === 'string').sort()[0] || null;
    return { stores: pts, home: a.lat !== undefined ? { lat: a.lat, lon: a.lon } : null, acceptedAt: accepted };
  }

  route('POST', '/api/orders/lookup', async ({ body }) => {
    const list = Array.isArray(body.orders) ? body.orders.slice(0, 50) : [];
    const found = await Promise.all(list.map(({ id, token } = {}) => customerOrder(id, token).catch(() => null)));
    return { orders: found.filter(Boolean).map(O.customerView) };
  });

  route('POST', '/api/orders/:id/pay', async ({ params, body, req }) => {
    const o = await customerOrder(params.id, body.token);
    if (o.payment.method !== 'online' || o.status !== 'awaiting_payment') throw new HttpError(409, 'This order does not need payment');
    if (!payments) throw new HttpError(409, 'Online payment is switched off. Please call the shop.');
    const payment = await startOnlinePayment(o, req);
    await store.putOrder(o);
    return { payment };
  });

  route('POST', '/api/orders/:id/pay/verify', async ({ params, body }) => {
    const o = await customerOrder(params.id, body.token);
    if (o.payment.status === 'paid') return { order: O.customerView(o) };
    const result = payments ? await payments.confirm(gatewayIdOf(o.payment), body, o.payment.amountPaise) : { paid: false };
    if (!result.paid) {
      if (body.check) return { order: O.customerView(o), paid: false }; // only asking (back from the payment page)
      throw new HttpError(400, result.error ? `Payment not completed: ${result.error}`
        : 'We could not confirm this payment. If money was taken, it will be refunded automatically.');
    }
    markPaid(o, result.paymentId, 'checkout');
    await announceOrder(o);
    await store.putOrder(o);
    return { order: O.customerView(o), paid: true };
  });

  route('POST', '/api/orders/:id/cancel', async ({ params, body }) => {
    const o = await customerOrder(params.id, body.token);
    if (!['awaiting_payment', 'placed'].includes(o.status)) throw new HttpError(409, 'This order is already being packed and can no longer be cancelled here. Please call the shop.');
    O.setStatus(o, 'cancelled', 'Cancelled by customer');
    if (o.payment.status === 'paid') o.payment.status = 'refund_due';
    await returnWallet(o, 'Order cancelled: wallet amount returned');
    await store.putOrder(o);
    await moveStock(o.items, 1, { reason: 'Cancelled by the customer', order: o.id });
    return { order: O.customerView(o) };
  });

  // The customer rates a delivered order (1 to 5 stars and an optional comment). They can change it for 7 days.
  route('POST', '/api/orders/:id/rate', async ({ params, body, ip }) => {
    const o = await customerOrder(params.id, body.token);
    if (o.status !== 'delivered') throw new HttpError(409, 'You can rate an order once it has been delivered');
    if (o.rating && Date.now() - Date.parse(o.rating.at) > 7 * 864e5) throw new HttpError(409, 'This order was rated more than a week ago');
    if (!await limits.hit('rate', ip)) throw new HttpError(429, 'Please wait a few minutes and try again');
    const stars = Number(body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, 'Choose 1 to 5 stars');
    const comment = String(body.comment ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (comment.length > 300) throw new HttpError(400, 'Keep the comment under 300 characters');
    let rider = o.rating?.rider;
    if (body.riderStars !== undefined && body.riderStars !== null && body.riderStars !== '') {
      const rs = Number(body.riderStars);
      if (!o.rider) throw new HttpError(400, 'No delivery person was recorded on this order');
      if (!Number.isInteger(rs) || rs < 1 || rs > 5) throw new HttpError(400, 'Rate the delivery with 1 to 5 stars');
      rider = rs;
    }
    o.rating = { stars, ...(comment ? { comment } : {}), ...(rider ? { rider } : {}), at: new Date().toISOString() };
    await store.putOrder(o);
    return { order: O.customerView(o) };
  });

  // "Report a problem" on a delivered order (within 2 days): what went wrong, which items, a note. The admin and the stores see it.
  route('POST', '/api/orders/:id/problem', async ({ params, body, ip }) => {
    const o = await customerOrder(params.id, body.token);
    if (o.status !== 'delivered') throw new HttpError(409, 'You can report a problem once the order has been delivered');
    const deliveredAt = [...o.timeline].reverse().find(t => t.status === 'delivered')?.at || o.createdAt;
    const pol = refundPolicy(await settings());
    if (Date.now() - Date.parse(deliveredAt) > pol.hours * 3600e3) throw new HttpError(409, `Problems can be reported up to ${pol.hours} hours after delivery. Please call us.`);
    if (o.problem?.status === 'resolved') throw new HttpError(409, 'We have already sorted out a problem on this order. Please call us.');
    if (!O.PROBLEMS[body.type]) throw new HttpError(400, 'Choose what went wrong');
    const ids = new Set(o.items.filter(i => i.qty > 0).map(i => i.id));
    const items = [...new Set((Array.isArray(body.items) ? body.items : []).map(String))].filter(x => ids.has(x));
    if (['missing', 'damaged', 'wrong', 'quality'].includes(body.type) && !items.length) throw new HttpError(400, 'Tick the items with the problem');
    const note = String(body.note ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (note.length > 500) throw new HttpError(400, 'Keep the note under 500 characters');
    if (body.type === 'other' && !note) throw new HttpError(400, 'Tell us what went wrong');
    if (!await limits.hit('problem', ip)) throw new HttpError(429, 'Please wait a few minutes and try again');
    o.problem = { type: body.type, items, ...(note ? { note } : {}), at: new Date().toISOString(), status: 'open' };
    await store.putOrder(o);
    return { order: O.customerView(o) };
  });

  // "Tell me when it's back": a customer asks for an out-of-stock product. The admin and the stores see what is wanted.
  route('POST', '/api/wants', async ({ body, ip, req }) => {
    await freshProducts();
    const key = keyOfId(String(body.id || ''));
    const group = market.groups.get(key);
    if (!group?.length) throw new HttpError(404, 'This product is no longer sold');
    const phone = String(body.phone ?? '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
    if (phone && !/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a 10-digit mobile number, or leave it empty');
    if (!await limits.hit('wants', ip)) throw new HttpError(429, 'Thanks, we have your requests. Please try again later.');
    const area = await areaFor(req);
    await store.addEntry('wants', { key, name: group[0].name, ...(phone ? { phone } : {}), area: area?.name || '', at: new Date().toISOString() }, 5000);
    return { ok: true };
  });

  /** What customers asked for while it was out of stock, most asked first (only = the groups to include). */
  async function wantedList(only = null) {
    await freshProducts();
    const out = new Set(await outIds());
    const done = (await store.kvGet('wants-done')) || {};
    const by = {};
    for (const e of await store.listEntries('wants', 5000)) {
      if (only && !only.has(e.key)) continue;
      if (done[e.key] && e.at <= done[e.key]) continue;
      const w = (by[e.key] ||= { key: e.key, name: e.name, asks: 0, phones: [], last: e.at, areas: {} });
      w.asks += 1;
      if (e.phone && !w.phones.includes(e.phone) && w.phones.length < 30) w.phones.push(e.phone);
      if (e.area) w.areas[e.area] = (w.areas[e.area] || 0) + 1;
      if (e.at > w.last) w.last = e.at;
    }
    return Object.values(by).map(w => ({ ...w, areas: Object.entries(w.areas).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a]) => a),
      inStockNow: (market.groups.get(w.key) || []).some(p => !out.has(p.id) && !(p.stock !== null && p.stock !== undefined && p.stock <= 0)) }))
      .sort((a, b) => Number(b.inStockNow) - Number(a.inStockNow) || b.asks - a.asks);
  }
  route('GET', '/api/staff/wants', async () => ({ wants: (await wantedList()).slice(0, 100) }), { staff: 'owner' });
  // The owner has called everyone who asked: clear those requests (new asks after this start a new list).
  route('POST', '/api/staff/wants/done', async ({ body }) => {
    const key = String(body.key || '');
    if (!key) throw new HttpError(400, 'Which product?');
    const done = (await store.kvGet('wants-done')) || {};
    done[key] = new Date().toISOString();
    await store.kvSet('wants-done', done);
    return { wants: (await wantedList()).slice(0, 100) };
  }, { staff: 'owner' });

  // "Tell me when you deliver here": customers in an area no store covers yet. The admin sees which areas ask most.
  route('POST', '/api/demand', async ({ body, ip }) => {
    const area = catalog.areas.get(String(body.areaId || ''));
    if (!area) throw new HttpError(400, 'Choose your delivery area');
    const phone = String(body.phone ?? '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
    if (phone && !/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a 10-digit mobile number, or leave it empty');
    if (!await limits.hit('demand', ip)) throw new HttpError(429, 'Thanks, we already have your request');
    await store.addEntry('demand', { areaId: area.id, area: area.name, ...(phone ? { phone } : {}), at: new Date().toISOString() }, 5000);
    return { ok: true };
  });

  route('GET', '/api/geo/reverse', async ({ query, ip }) => {
    if (!geocoder) throw new HttpError(404, 'Address lookup is switched off');
    if (!await limits.hit('geo', ip)) throw new HttpError(429, 'Too many address lookups, please wait a minute');
    const lat = Number(query.get('lat'));
    const lon = Number(query.get('lon'));
    if (!(lat > 12.5 && lat < 13.6 && lon > 79.8 && lon < 80.6)) throw new HttpError(400, 'That location is outside our delivery area');
    return await geocoder.reverse(lat, lon);
  });

  // ---------- webhooks ----------
  // Razorpay and Cashfree both tell the server about payments directly, so an order is marked paid even if the
  // customer closes the page before coming back. Each checks its own signature.
  async function paymentWebhook({ raw, req }) {
    const ev = payments?.parseWebhook(raw, req.headers);
    if (!ev) throw new HttpError(401, 'Bad signature');
    const o = await orderByGatewayId(ev.orderId);
    if (!o) { // a seller's registration fee?
      const user = ev.orderId ? await store.getFlag(`fee:${ev.orderId}`) : null;
      const r = user ? await store.getStaff(user) : null;
      if (!r) return { ok: true, matched: false };
      const amountOk = r.fee?.gatewayOrderId === ev.orderId && (ev.amountPaise === undefined || r.fee?.amountPaise === undefined || ev.amountPaise === r.fee.amountPaise);
      if (ev.status === 'paid' && amountOk && markFeePaid(r, ev.paymentId, 'webhook')) await store.putStaff(user, r);
      return { ok: true, matched: true, seller: user };
    }
    const amountOk = ev.amountPaise === undefined || o.payment.amountPaise === undefined || ev.amountPaise === o.payment.amountPaise;
    if (ev.status === 'paid' && amountOk && markPaid(o, ev.paymentId, 'webhook')) await announceOrder(o);
    if (ev.status === 'failed' && o.payment.status === 'pending') o.payment.lastError = ev.error || 'Payment failed';
    await store.putOrder(o);
    return { ok: true, matched: true };
  }
  route('POST', '/api/webhooks/razorpay', paymentWebhook);
  route('POST', '/api/webhooks/cashfree', paymentWebhook);

  // ---------- test-only controls ----------
  if (config.mockControls) {
    route('POST', '/api/mock/pay', ({ body }) => {
      if (payments?.name !== 'mock') throw new HttpError(404, 'Not found');
      return payments.simulate(String(body.orderId || ''));
    }, { sites: ['shop', 'vendor'] });
  }

  // ---------- staff: sign-in (each portal takes only its own accounts) ----------
  route('POST', '/api/staff/login', async ({ body, ip, res, site, req }) => {
    if (await limits.blocked('login', ip)) throw new HttpError(429, 'Too many attempts, please wait a minute');
    const user = String(body.username || '').trim().toLowerCase();
    const record = USERNAME.test(user) ? await store.getStaff(user) : null;
    const ok = checkPassword(String(body.password || ''), record) && PORTALS[site].roles.includes(record.role);
    const ua = String(req.headers['user-agent'] || '').slice(0, 160);
    const signin = (outcome, who = user) => store.addEntry('logins', { at: new Date().toISOString(), user: who.slice(0, 30), site, ip, ua, outcome }, 500)
      .catch(e => log(`[krip] sign-in history: ${e.message}`));
    if (!ok) {
      await limits.hit('login', ip); // only failed attempts count towards the limit
      await signin(record ? 'wrong_password' : 'unknown_user');
      throw new HttpError(401, 'Wrong username or password');
    }
    if (record.mfa) { // two-step sign-in: the code from the authenticator app
      if (!body.code) return [200, { needCode: true }];
      if (!I.checkTotp(record.mfa, body.code)) {
        await limits.hit('login', ip);
        await signin('wrong_code');
        throw new HttpError(401, 'That code is not right. Check the time on your phone and try the newest code.');
      }
    }
    await signin('success');
    await store.putStaff(user, { ...record, lastLoginAt: new Date().toISOString() });
    if (record.role === ROLES.rider && record.active === false) throw new HttpError(403, 'This rider account is switched off. Please contact the shop.');
    if (record.role === ROLES.seller && sellerStatus(record) === 'suspended') {
      throw new HttpError(403, 'This seller account is suspended. Please contact Kripfresh.');
    }
    const token = await sessions.start(user, record.role, site);
    audit({ user, role: record.role }, site, 'POST', '/api/staff/login');
    res.setHeader('Set-Cookie', cookie(PORTALS[site].cookie, token, { maxAge: sessions.maxAgeSeconds, secure: config.cookieSecure }));
    return { user, role: record.role, portal: site, ...adminSelf(record), ...riderSelf(record), ...(record.role === ROLES.seller ? { status: sellerStatus(record), statusNote: record.statusNote || '' } : {}) };
  }, { sites: ['admin', 'vendor', 'rider'] });

  route('POST', '/api/staff/logout', async ({ req, res, site }) => {
    await sessions.end(parseCookies(req.headers.cookie)[PORTALS[site].cookie]);
    res.setHeader('Set-Cookie', cookie(PORTALS[site].cookie, '', { maxAge: 0, secure: config.cookieSecure }));
    return { ok: true };
  }, { sites: ['admin', 'vendor', 'rider'] });

  /** For rider accounts: the name and phone shown to customers. */
  const riderStatus = r => r?.status || 'approved'; // riders the owner added before sign-up existed are approved
  const riderSelf = r => (r?.role === ROLES.rider ? { name: r.name || '', phone: r.phone || '', status: riderStatus(r), statusNote: r.statusNote || '',
    team: r.owner ? r.ownerName || r.owner : null } : {});

  /** For admin accounts: the name, the areas they may open and whether two-step sign-in is on. */
  function adminSelf(r) {
    if (r?.role !== ROLES.owner && r?.role !== ROLES.manager) return {};
    return { name: r.name || '', perms: r.role === ROLES.owner ? ['all'] : r.perms || [], mfa: Boolean(r.mfa) };
  }
  const whoAmI = async (staff, site) => {
    const rec = await store.getStaff(staff.user);
    const r = staff.role === ROLES.seller ? rec : null;
    return { user: staff.user, role: staff.role, portal: site, ...adminSelf(rec), ...riderSelf(rec), ...(r ? { shopName: r.shopName, fee: feeView(r, await settings()),
      status: sellerStatus(r), statusNote: r.statusNote || '' } : {}) };
  };
  route('GET', '/api/staff/me', ({ staff, site }) => whoAmI(staff, site), { staff: 'all' });
  // Same, but "not signed in" is a normal answer (200), so opening the sign-in page logs no error.
  route('GET', '/api/staff/session', async ({ req, site }) => {
    const staff = await staffFor(req, site);
    return staff ? { signedIn: true, ...await whoAmI(staff, site) } : { signedIn: false };
  }, { sites: ['admin', 'vendor', 'rider'] });

  // ---------- sellers: sign-up with a one-time registration fee, own products, own part of each order ----------
  // The registration fee depends on the store's size, which the owner sets in Sellers after checking the store.
  const STORE_SIZES = { small: 'Small', medium: 'Medium', large: 'Large' };
  const sizeFeesOf = s => ({ small: 1000, medium: 2500, large: 5000, ...(s?.sellerFees || {}) });
  /** What this store pays: the fee for its size, or the amount it was given before sizes existed, or null (not set yet). */
  const feeFor = (r, s) => (STORE_SIZES[r?.size] ? sizeFeesOf(s)[r.size] : Number.isInteger(r?.fee?.amount) ? r.fee.amount : null);
  const feeSettled = r => ['paid', 'waived'].includes(r?.fee?.status);
  const rupees = n => '₹' + Number(n).toLocaleString('en-IN');
  const feeNeeded = (r, s) => (feeFor(r, s) !== null
    ? `Pay the one-time ${rupees(feeFor(r, s))} registration fee to start listing products`
    : 'Kripfresh sets your registration fee after checking your store. You can list products once it is paid.');

  // What the seller page in the shop shows: the fees by store size and the commission.
  route('GET', '/api/seller/info', async () => {
    const s = await settings();
    return { fees: sizeFeesOf(s), commission: commissionText(commissionOf(s)), onlinePayment: Boolean(payments) };
  }, { sites: ['shop', 'vendor'] });

  route('POST', '/api/seller/signup', async ({ body, ip, res, site }) => {
    const shopName = String(body.shopName || '').trim().replace(/\s+/g, ' ');
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const phone = String(body.phone || '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
    const user = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!SHOP_NAME.test(shopName)) throw new HttpError(400, 'Enter your shop name (2 to 60 letters)');
    if (name.length < 2 || name.length > 60) throw new HttpError(400, 'Enter your name');
    if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a 10-digit mobile number');
    if (!USERNAME.test(user)) throw new HttpError(400, 'Use 3 to 30 letters, numbers, dots, dashes or underscores for the username');
    if (password.length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
    const email = String(body.email || '').trim().toLowerCase();
    if (email && !EMAIL.test(email)) throw new HttpError(400, 'Check the email address');
    if (body.agree !== true) throw new HttpError(400, 'Please accept the seller terms');
    // Counted once the form is filled in correctly, so typing mistakes never lock anyone out.
    if (!await limits.hit('signup', ip)) throw new HttpError(429, 'Too many sign-ups from this connection, please wait a few minutes');
    const now = new Date().toISOString();
    const made = await store.addStaff(user, {
      role: ROLES.seller, shopName, name, phone, email, ...hashPassword(password), createdAt: now, status: 'pending',
      fee: { status: 'due' }, // the amount is set with the store size
      payouts: [],
    });
    if (!made) throw new HttpError(409, 'That username is already taken');
    const token = await sessions.start(user, ROLES.seller, site);
    res.setHeader('Set-Cookie', cookie(PORTALS[site].cookie, token, { maxAge: sessions.maxAgeSeconds, secure: config.cookieSecure }));
    return [201, { user, role: ROLES.seller, portal: site, shopName, fee: feeView(await store.getStaff(user), await settings()), status: 'pending', statusNote: '' }];
  }, { sites: ['vendor'] });

  async function sellerRecord(user) {
    const r = await store.getStaff(user);
    if (!r || r.role !== ROLES.seller) throw new HttpError(404, 'No such seller');
    return r;
  }
  const feeView = (r, s) => ({ ...(r.fee || { status: 'due' }), amount: feeSettled(r) ? r.fee.amount : feeFor(r, s),
    size: STORE_SIZES[r.size] ? r.size : null, sizeLabel: STORE_SIZES[r.size] || null, sizeFees: sizeFeesOf(s) });

  // Registration fee: paid online (Cashfree or Razorpay), confirmed with the gateway or by its webhook.
  route('POST', '/api/seller/fee/pay', async ({ staff, req }) => {
    const r = await sellerRecord(staff.user);
    if (feeSettled(r)) throw new HttpError(409, 'Your registration fee is already paid');
    const amount = feeFor(r, await settings());
    if (amount === null) throw new HttpError(409, 'Kripfresh will check your store and set your registration fee by store size. You can pay here once it is set.');
    if (!payments) throw new HttpError(409, 'Online payment is not switched on yet. Please pay the shop directly; the admin will then activate your account.');
    const origin = httpsOrigin(req);
    const gw = await payments.createOrder({ amountPaise: amount * 100, receipt: `fee-${staff.user}`.slice(0, 40),
      notes: { seller: staff.user, type: 'seller registration' },
      customer: { id: `s-${staff.user}`, name: r.name, phone: r.phone, email: r.email },
      returnUrl: origin && `${origin}/?fee=paid`, notifyUrl: origin && `${origin}/api/webhooks/${payments.name}` });
    const { razorpayOrderId, ...fee } = r.fee || {};
    r.fee = { ...fee, status: 'due', amount, gateway: payments.name, gatewayOrderId: gw.id, amountPaise: amount * 100 };
    await store.putStaff(staff.user, r);
    await store.setFlag(`fee:${gw.id}`, staff.user);
    return { payment: { ...payments.client(gw), name: r.name, phone: r.phone, email: r.email || '' } };
  }, { staff: 'seller' });

  function markFeePaid(r, paymentId, via) {
    if (feeSettled(r)) return false;
    r.fee = { ...r.fee, status: 'paid', paymentId, paidAt: new Date().toISOString(), via, ...(payments?.name === 'mock' ? { test: true } : {}) };
    return true;
  }

  route('POST', '/api/seller/fee/verify', async ({ body, staff }) => {
    const r = await sellerRecord(staff.user);
    if (!feeSettled(r)) {
      const result = payments ? await payments.confirm(gatewayIdOf(r.fee), body, r.fee?.amountPaise) : { paid: false };
      if (!result.paid) {
        if (body.check) return { fee: r.fee, paid: false };
        throw new HttpError(400, result.error ? `Payment not completed: ${result.error}`
          : 'We could not confirm this payment. If money was taken, it will be refunded automatically.');
      }
      markFeePaid(r, result.paymentId, 'checkout');
      await store.putStaff(staff.user, r);
    }
    return { fee: r.fee };
  }, { staff: 'seller' });

  // The admin can record a fee paid another way (cash, UPI to the shop), waive it, or set it back to due.
  route('POST', '/api/staff/sellers/:user/fee', async ({ params, body, staff }) => {
    const r = await sellerRecord(params.user);
    const status = String(body.status || '');
    if (!['paid', 'waived', 'due'].includes(status)) throw new HttpError(400, 'Choose paid, waived or due');
    const amount = feeFor(r, await settings());
    if (status === 'paid' && !(amount > 0)) throw new HttpError(400, 'Set the store size first, so the fee amount is known');
    const note = String(body.note || '').trim().slice(0, 120);
    r.fee = status === 'due' ? { status, ...(amount !== null ? { amount } : {}) }
      : { ...(r.fee || {}), status, amount: status === 'waived' ? 0 : amount, at: new Date().toISOString(), by: staff.user,
        via: status === 'paid' ? 'admin' : undefined, paidAt: status === 'paid' ? new Date().toISOString() : undefined, note };
    await store.putStaff(params.user, r);
    return { users: await accounts() };
  }, { staff: 'owner' });

  // The owner checks the store and sets its size; an unpaid fee follows the size. A paid fee is never changed.
  route('POST', '/api/staff/sellers/:user/size', async ({ params, body, staff }) => {
    const r = await sellerRecord(params.user);
    const size = String(body.size || '');
    if (!STORE_SIZES[size]) throw new HttpError(400, 'Choose small, medium or large');
    r.size = size;
    if (!feeSettled(r)) {
      const amount = sizeFeesOf(await settings())[size];
      r.fee = amount > 0 ? { status: 'due', amount }
        : { status: 'waived', amount: 0, at: new Date().toISOString(), by: staff.user, note: `Free for ${STORE_SIZES[size].toLowerCase()} stores` };
    }
    await store.putStaff(params.user, r);
    return { users: await accounts() };
  }, { staff: 'owner' });

  route('POST', '/api/staff/sellers/:user/status', async ({ params, body, staff }) => {
    const r = await sellerRecord(params.user);
    const status = String(body.status || '');
    if (!['approved', 'rejected', 'suspended'].includes(status)) throw new HttpError(400, 'Choose approve, reject or suspend');
    const note = String(body.note || '').trim().slice(0, 200);
    r.status = status;
    r.statusNote = status === 'approved' ? '' : note;
    r.statusAt = new Date().toISOString();
    r.statusBy = staff.user;
    delete r.suspended;
    await store.putStaff(params.user, r);
    if (status === 'suspended') await sessions.endAllFor(params.user);
    await freshProducts(true);
    return { users: await accounts() };
  }, { staff: 'owner' });

  route('POST', '/api/staff/sellers/:user/payouts', async ({ params, body, staff }) => {
    const r = await sellerRecord(params.user);
    const amount = Number(body.amount);
    if (!(amount > 0 && amount <= 10000000)) throw new HttpError(400, 'Enter the amount paid to the seller');
    const ref = String(body.ref || '').trim().slice(0, 60);
    (r.payouts ||= []).unshift({ id: crypto.randomBytes(4).toString('hex'), amount: P.round2(amount), ref, at: new Date().toISOString(), by: staff.user });
    await store.putStaff(params.user, r);
    return { users: await accounts() };
  }, { staff: 'owner' });

  /** Each seller's money: delivered sales after commission (earned), sales still on the way (pending), order count. */
  async function sellerSales() {
    const all = await store.ordersSince('2000-01-01T00:00:00.000Z');
    const by = {};
    for (const o of all) {
      if (o.status === 'awaiting_payment' || o.status === 'cancelled') continue;
      const sums = {};
      for (const i of o.items) {
        if (!i.seller || !(i.qty > 0)) continue;
        const s = (sums[i.seller] ||= { total: 0, commission: 0, units: 0 });
        s.total += i.total;
        s.commission += lineCommission(i);
        s.units += i.kg ? 1 : i.qty;
      }
      for (const [user, s] of Object.entries(sums)) {
        const m = (by[user] ||= { earned: 0, pending: 0, orders: 0, sales: 0, commission: 0, units: 0, ready: 0 });
        m.orders += 1;
        if (o.status === 'delivered') {
          m.earned += s.total - s.commission;
          if (redeemableAt(o) <= Date.now()) m.ready += s.total - s.commission;
          m.sales += s.total;
          m.commission += s.commission;
          m.units += s.units;
        } else m.pending += s.total - s.commission;
      }
    }
    return by;
  }
  function moneyOf(r, sales) {
    const m = { earned: 0, pending: 0, orders: 0, sales: 0, commission: 0, units: 0, ready: 0, ...sales };
    const paidOut = P.round2((r.payouts || []).reduce((s, p) => s + p.amount, 0));
    const requested = P.round2((r.payoutRequests || []).filter(q => q.status === 'pending').reduce((s, q) => s + q.amount, 0));
    return { earned: P.round2(m.earned), pending: P.round2(m.pending), orders: m.orders, paidOut, balance: P.round2(m.earned - paidOut),
      sales: P.round2(m.sales), commission: P.round2(m.commission), units: m.units,
      requested, available: Math.max(0, P.round2(m.ready - paidOut - requested)), onHold: Math.max(0, P.round2(m.earned - Math.max(m.ready, paidOut + requested))) };
  }

  /** A delivered order's money can be withdrawn 24 working hours after delivery (Sundays don't count). */
  function redeemableAt(o) {
    const at = Date.parse([...(o.timeline || [])].reverse().find(s => s.status === 'delivered')?.at || o.createdAt);
    let t = at, left = 24 * 3600e3;
    while (left > 0) {
      const ist = new Date(t + 330 * 60e3);
      const dayEnd = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1) - 330 * 60e3;
      if (ist.getUTCDay() === 0) { t = dayEnd; continue; }
      const step = Math.min(left, dayEnd - t);
      t += step; left -= step;
    }
    return t;
  }

  // ---------- payout requests: the seller asks, the owner pays and records the reference ----------
  const reqView = q => ({ id: q.id, amount: q.amount, at: q.at, status: q.status, ref: q.ref || '', note: q.note || '', doneAt: q.doneAt || null });
  route('POST', '/api/seller/payout-requests', async ({ body, staff }) => {
    const r = await sellerRecord(staff.user);
    const money = moneyOf(r, (await sellerSales())[staff.user]);
    const p = r.payout || {};
    if (!p.upi && !(p.account && p.ifsc)) throw new HttpError(400, 'Add your UPI ID or bank account first: Account → Payout details');
    const amount = P.round2(body.amount === undefined || body.amount === '' ? money.available : Number(body.amount));
    if (!(amount >= 1)) throw new HttpError(400, money.available >= 1 ? 'Enter an amount of ₹1 or more' : 'Nothing to withdraw yet. Money from an order can be withdrawn 24 working hours after delivery.');
    if (amount > money.available) throw new HttpError(400, `You can withdraw up to ₹${money.available.toLocaleString('en-IN')} now`);
    (r.payoutRequests ||= []).unshift({ id: crypto.randomBytes(4).toString('hex'), amount, at: new Date().toISOString(), status: 'pending' });
    r.payoutRequests = r.payoutRequests.slice(0, 100);
    await store.putStaff(staff.user, r);
    return { money: moneyOf(r, (await sellerSales())[staff.user]), requests: r.payoutRequests.map(reqView) };
  }, { staff: 'seller' });
  route('DELETE', '/api/seller/payout-requests/:id', async ({ params, staff }) => {
    const r = await sellerRecord(staff.user);
    const q = (r.payoutRequests || []).find(x => x.id === params.id);
    if (!q || q.status !== 'pending') throw new HttpError(409, 'This request is no longer waiting');
    q.status = 'withdrawn'; q.doneAt = new Date().toISOString();
    await store.putStaff(staff.user, r);
    return { money: moneyOf(r, (await sellerSales())[staff.user]), requests: r.payoutRequests.map(reqView) };
  }, { staff: 'seller' });
  route('GET', '/api/staff/payout-requests', async () => {
    const staff = await store.listStaff();
    const sales = await sellerSales();
    const list = [];
    for (const [user, r] of Object.entries(staff)) {
      if (r.role !== ROLES.seller) continue;
      for (const q of r.payoutRequests || []) {
        if (q.status !== 'pending' && Date.now() - Date.parse(q.doneAt || q.at) > 30 * 864e5) continue;
        list.push({ ...reqView(q), user, shopName: r.shopName, phone: r.phone, payout: { upi: '', holder: '', bank: '', account: '', ifsc: '', ...(r.payout || {}) }, balance: moneyOf(r, sales[user]).balance });
      }
    }
    list.sort((a, b) => (b.status === 'pending') - (a.status === 'pending') || b.at.localeCompare(a.at));
    return { requests: list };
  }, { staff: 'owner' });
  route('POST', '/api/staff/payout-requests/:user/:id', async ({ params, body, staff }) => {
    const r = await sellerRecord(params.user);
    const q = (r.payoutRequests || []).find(x => x.id === params.id);
    if (!q || q.status !== 'pending') throw new HttpError(409, 'This request was already handled');
    const now = new Date().toISOString();
    if (body.action === 'paid') {
      const ref = String(body.ref || '').trim().slice(0, 60);
      if (ref.length < 3) throw new HttpError(400, 'Enter the UPI or bank reference of the payment');
      q.status = 'paid'; q.ref = ref; q.doneAt = now;
      (r.payouts ||= []).unshift({ id: crypto.randomBytes(4).toString('hex'), amount: q.amount, ref, at: now, by: staff.user, note: 'Payout request' });
    } else if (body.action === 'reject') {
      const note = String(body.note || '').trim().slice(0, 200);
      if (note.length < 3) throw new HttpError(400, 'Write why, so the seller knows');
      q.status = 'rejected'; q.note = note; q.doneAt = now;
    } else throw new HttpError(400, 'Choose paid or reject');
    await store.putStaff(params.user, r);
    return { ok: true };
  }, { staff: 'owner' });

  const accountView = r => ({
    shopName: r.shopName, name: r.name, phone: r.phone, email: r.email || '', address: r.address || '', pin: r.pin || '',
    gstin: r.gstin || '', fssai: r.fssai || '', payout: { upi: '', holder: '', bank: '', account: '', ifsc: '', ...(r.payout || {}) },
    createdAt: r.createdAt, geo: r.geo || null, paused: Boolean(r.paused), commission: r.commission ? commissionText(r.commission) : null, hours: M.validHours(r.hours), openNow: M.isOpen(r), feed: Boolean(r.feed), autoMade: Boolean(r.autoMade || r.fee?.note === 'Product feed'),
  });

  // A store's own "warn me at" stock level; the shop-wide level until it sets one.
  const storeLowAt = async r => (Number.isFinite(r?.lowStock) ? r.lowStock : lowLimit(await settings()));
  const isLow = (p, at) => p.stock !== null && p.stock !== undefined && p.stock <= at;
  route('GET', '/api/seller/stock-alerts', async ({ staff }) => {
    const r = await sellerRecord(staff.user);
    const at = await storeLowAt(r);
    const out = await store.outOfStock();
    const mine = (await store.listProducts()).filter(p => p.seller === staff.user && p.review !== 'rejected').map(p => productView(p, out));
    return {
      lowAt: at, own: Number.isFinite(r.lowStock),
      out: mine.filter(p => !p.inStock).map(p => ({ id: p.id, name: p.name })).slice(0, 100),
      low: mine.filter(p => p.inStock && isLow(p, at)).map(p => ({ id: p.id, name: p.name, stock: p.stock, kg: p.kg })).slice(0, 100),
    };
  }, { staff: 'seller' });
  route('PUT', '/api/seller/stock-alerts', async ({ body, staff }) => {
    const r = await sellerRecord(staff.user);
    if (body.lowAt === null || body.lowAt === '') delete r.lowStock;
    else {
      const n = Number(body.lowAt);
      if (!Number.isInteger(n) || n < 0 || n > 1000) throw new HttpError(400, 'Use a whole number from 0 to 1000');
      r.lowStock = n;
    }
    await store.putStaff(staff.user, r);
    return { lowAt: await storeLowAt(r) };
  }, { staff: 'seller' });

  route('GET', '/api/seller/dashboard', async ({ staff }) => {
    const r = await sellerRecord(staff.user);
    const lowAt = await storeLowAt(r);
    const out = await store.outOfStock();
    const mine = (await store.listProducts()).filter(p => p.seller === staff.user).map(p => productView(p, out));
    const orders = (await store.recentOrders(400)).filter(o => o.status !== 'awaiting_payment' && o.items.some(i => i.seller === staff.user && i.qty > 0));
    const today = new Date().toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const mySum = o => o.items.filter(i => i.seller === staff.user).reduce((s, i) => s + i.total, 0);
    return {
      account: accountView(r), fee: feeView(r, await settings()), onlinePayment: Boolean(payments),
      money: moneyOf(r, (await sellerSales())[staff.user]),
      stats: {
        products: mine.length, live: mine.filter(p => p.inStock).length, outOfStock: mine.filter(p => !p.inStock).length,
        ordersToday: orders.filter(o => o.createdAt.slice(0, 10) === today && o.status !== 'cancelled').length,
        toPrepare: orders.filter(o => ['placed', 'packed'].includes(o.status) && !o.ready?.[staff.user]).length,
        salesMonth: P.round2(orders.filter(o => o.createdAt.slice(0, 7) === month && o.status !== 'cancelled').reduce((s, o) => s + mySum(o), 0)),
      },
      lowAt,
      lowStock: mine.filter(p => isLow(p, lowAt))
        .map(p => ({ id: p.id, name: p.name, stock: p.stock, kg: p.kg })).slice(0, 10),
      recent: orders.slice(0, 5).map(o => sellerOrderView(o, staff.user)),
      insights: sellerInsights(orders, staff.user),
      wanted: (await wantedList(new Set(mine.map(p => p.master || p.id)))).slice(0, 10).map(w => ({ name: w.name, asks: w.asks, inStockNow: w.inStockNow })),
      yesterday: (() => {
        const to = new Date(`${OF.todayIST()}T00:00:00+05:30`).toISOString();
        const from = new Date(Date.parse(to) - 864e5).toISOString();
        const y = orders.filter(o => o.createdAt >= from && o.createdAt < to);
        const kept = y.filter(o => o.status !== 'cancelled');
        return { day: from, orders: kept.length, cancelled: y.length - kept.length, sales: P.round2(kept.reduce((s, o) => s + mySum(o), 0)),
          problems: y.filter(o => o.problem && (o.problem.items || []).some(id => o.items.some(i => i.id === id && i.seller === staff.user))).length,
          lowStock: mine.filter(p => isLow(p, lowAt)).length, outOfStock: mine.filter(p => !p.inStock).length };
      })(),
      quality: (await storePerformance())[staff.user] || null,
      reviews: await (async () => {
        const rated = (await store.recentOrders(3000)).filter(o => o.rating && o.items.some(i => i.seller === staff.user && i.qty > 0));
        const list = rated.slice(0, 20).map(o => ({ order: o.id, stars: o.rating.stars, comment: o.rating.comment || '', at: o.rating.at,
          name: String(o.customer.name || '').split(' ')[0] || 'Customer' }));
        return { avg: rated.length ? Math.round(rated.reduce((s, o) => s + o.rating.stars, 0) / rated.length * 10) / 10 : null, count: rated.length, list };
      })(),
    };
  }, { staff: 'seller' });

  /** A store's last 7 days of sales (by day, India time) and its best sellers over 30 days. */
  function sellerInsights(orders, user) {
    const dayOf = iso => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);
    const today = dayOf(new Date().toISOString());
    const days = [];
    for (let i = 6; i >= 0; i -= 1) days.push({ day: dayOf(new Date(Date.parse(`${today}T12:00:00Z`) - i * 864e5).toISOString()), sales: 0, orders: 0 });
    const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
    const top = {};
    for (const o of orders) {
      if (o.status === 'cancelled') continue;
      const mine = o.items.filter(i => i.seller === user && i.qty > 0);
      const d = days.find(x => x.day === dayOf(o.createdAt));
      if (d) { d.orders += 1; d.sales = P.round2(d.sales + mine.reduce((s, i) => s + i.total, 0)); }
      if (o.createdAt >= since30) {
        for (const i of mine) {
          const k = top[i.name] ||= { name: i.name, units: 0, sales: 0 };
          k.units += i.qty;
          k.sales = P.round2(k.sales + i.total);
        }
      }
    }
    return { days, top: Object.values(top).sort((a, b) => b.sales - a.sales).slice(0, 5) };
  }

  // Bulk price and stock: the seller downloads their products as a CSV, changes price, MRP or stock, and uploads it.
  route('GET', '/api/seller/products.csv', async ({ staff }) => {
    const mine = (await store.listProducts()).filter(p => p.seller === staff.user && !p.feedId)
      .sort((a, b) => a.name.localeCompare(b.name));
    const q = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const lines = ['id,name,price,mrp,stock', ...mine.map(p => [p.id, p.name, p.price, p.mrp, p.stock ?? ''].map(q).join(','))];
    return new RawReply('text/csv; charset=utf-8', Buffer.from(`\ufeff${lines.join('\r\n')}\r\n`),
      { 'Content-Disposition': 'attachment; filename="my-products.csv"', 'Cache-Control': 'no-store' });
  }, { staff: 'seller' });

  route('POST', '/api/seller/products/bulk', async ({ body, staff }) => {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw new HttpError(400, 'The file has no products');
    if (rows.length > 2000) throw new HttpError(400, 'Up to 2,000 products at a time');
    const result = { updated: 0, unchanged: 0, errors: [] };
    const changed = [];
    const before = new Map();
    for (const [n, row] of rows.entries()) {
      try {
        const old = await myProduct(String(row.id || ''), staff);
        if (old.feedId) throw new HttpError(400, 'Updates from your billing system');
        const patch = {};
        for (const k of ['price', 'mrp', 'stock']) {
          if (row[k] === undefined || row[k] === null) continue;
          if (k === 'stock' && String(row[k]).trim() === '') { patch.stock = null; continue; }
          patch[k] = Number(String(row[k]).replace(/[₹,\s]/g, ''));
        }
        const p = { ...old, ...productFields({ price: old.price, mrp: old.mrp, stock: old.stock ?? null, ...patch }, old) };
        if (p.price === old.price && p.mrp === old.mrp && (p.stock ?? null) === (old.stock ?? null)) { result.unchanged += 1; continue; }
        p.updatedAt = new Date().toISOString();
        before.set(p.id, old.stock ?? null);
        changed.push(p);
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        if (result.errors.length < 50) result.errors.push({ row: n + 2, id: String(row.id || ''), error: e.message });
      }
    }
    if (changed.length) {
      await store.putProducts(changed);
      for (const p of changed) await ledger(p, before.get(p.id), 'Bulk update', { by: staff.user });
      await freshProducts(true);
    }
    result.updated = changed.length;
    return result;
  }, { staff: 'seller', maxBody: 2 * 1024 * 1024 });

  const csvOf = rows => {
    const q = v => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
    return Buffer.from(`\ufeff${rows.map(r => r.map(q).join(',')).join('\r\n')}\r\n`);
  };
  const csvReply = (rows, name) => new RawReply('text/csv; charset=utf-8', csvOf(rows),
    { 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  const istDate = iso => (iso ? new Date(Date.parse(iso) + 330 * 60000).toISOString().replace('T', ' ').slice(0, 16) : '');

  /** A store's statement: every item it sold (with commission and what it earns), then every payout. */
  async function sellerStatement(user) {
    const r = await sellerRecord(user);
    const rows = [['Date', 'Order', 'Status', 'Item', 'Qty', 'Sale (₹)', 'Commission (₹)', 'You earn (₹)']];
    const orders = (await store.ordersSince('2000-01-01T00:00:00.000Z'))
      .filter(o => o.status !== 'awaiting_payment' && o.items.some(i => i.seller === user && i.qty > 0))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const sum = { sale: 0, comm: 0 };
    for (const o of orders) {
      for (const i of o.items.filter(x => x.seller === user && x.qty > 0)) {
        const c = lineCommission(i);
        const counted = o.status === 'delivered';
        if (counted) { sum.sale += i.total; sum.comm += c; }
        rows.push([istDate(o.createdAt), o.id, O.LABELS[o.status] || o.status, i.name, i.qtyText || i.qty, i.total, c, counted ? P.round2(i.total - c) : 0]);
      }
    }
    rows.push([], ['', '', '', 'Delivered sales', '', P.round2(sum.sale), P.round2(sum.comm), P.round2(sum.sale - sum.comm)]);
    rows.push([], ['Payout date', 'Reference', 'Method', 'Note', '', 'Amount (₹)']);
    let paid = 0;
    for (const pay of [...(r.payouts || [])].reverse()) {
      paid += pay.amount;
      rows.push([istDate(pay.at), pay.ref || '', pay.method || '', pay.note || '', '', pay.amount]);
    }
    rows.push([], ['', '', '', 'Balance due', '', P.round2(sum.sale - sum.comm - paid)]);
    return rows;
  }
  route('GET', '/api/seller/statement.csv', async ({ staff }) => csvReply(await sellerStatement(staff.user), 'statement.csv'), { staff: 'seller' });
  route('GET', '/api/staff/sellers/:user/statement.csv', async ({ params }) =>
    csvReply(await sellerStatement(params.user), `statement-${params.user}.csv`), { staff: 'owner' });

  route('GET', '/api/seller/earnings', async ({ staff }) => {
    const r = await sellerRecord(staff.user);
    const all = (await store.ordersSince('2000-01-01T00:00:00.000Z'))
      .filter(o => o.status !== 'awaiting_payment' && o.items.some(i => i.seller === staff.user && i.qty > 0))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 300);
    return {
      money: moneyOf(r, (await sellerSales())[staff.user]),
      payouts: r.payouts || [],
      requests: (r.payoutRequests || []).slice(0, 20).map(reqView),
      payout: accountView(r).payout,
      orders: all.map(o => sellerOrderView(o, staff.user)),
    };
  }, { staff: 'seller' });

  const PROFILE_RULES = {
    email: [EMAIL, 'Check the email address'], pin: [/^\d{6}$/, 'PIN code must be 6 digits'],
    gstin: [/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/, 'Check the GSTIN (15 characters)'], fssai: [/^\d{14}$/, 'FSSAI licence number must be 14 digits'],
  };
  const PAYOUT_RULES = {
    upi: [/^[\w.-]{2,}@[a-zA-Z][\w]{1,}$/, 'Check the UPI ID (like name@bank)'], holder: [/^.{2,60}$/, 'Enter the account holder name'],
    bank: [/^.{2,60}$/, 'Enter the bank name'], account: [/^\d{9,18}$/, 'Bank account number must be 9 to 18 digits'],
    ifsc: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Check the IFSC code (like SBIN0001234)'],
  };

  route('PUT', '/api/seller/profile', async ({ body, staff }) => {
    const r = await sellerRecord(staff.user);
    const next = { ...r };
    if (body.shopName !== undefined) {
      const v = String(body.shopName).trim().replace(/\s+/g, ' ');
      if (!SHOP_NAME.test(v)) throw new HttpError(400, 'Enter your shop name (2 to 60 letters)');
      next.shopName = v;
    }
    if (body.name !== undefined) {
      const v = String(body.name).trim().replace(/\s+/g, ' ');
      if (v.length < 2 || v.length > 60) throw new HttpError(400, 'Enter your name');
      next.name = v;
    }
    if (body.phone !== undefined) {
      const v = String(body.phone).replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
      if (!/^[6-9]\d{9}$/.test(v)) throw new HttpError(400, 'Enter a 10-digit mobile number');
      next.phone = v;
    }
    if (body.location !== undefined) {
      if (String(body.location ?? '').trim() === '' && typeof body.location !== 'object') delete next.geo;
      else {
        const geo = M.parseLocation(body.location);
        if (!geo) throw new HttpError(400, 'Shop location: tap "Use my current location" at the shop, or paste the numbers from Google Maps (like 13.0123, 80.1765)');
        next.geo = geo;
      }
    }
    if (body.hours !== undefined) {
      if (!body.hours || (!body.hours.open && !body.hours.close)) delete next.hours;
      else {
        const h = M.validHours(body.hours);
        if (!h) throw new HttpError(400, 'Opening hours: choose an opening and a closing time (like 08:00 and 22:00)');
        next.hours = h;
      }
    }
    if (body.address !== undefined) next.address = String(body.address).trim().replace(/\s+/g, ' ').slice(0, 200);
    for (const [k, [rx, msg]] of Object.entries(PROFILE_RULES)) {
      if (body[k] === undefined) continue;
      const v = String(body[k]).trim();
      const val = k === 'email' ? v.toLowerCase() : k === 'gstin' ? v.toUpperCase() : v;
      if (val && !rx.test(val)) throw new HttpError(400, msg);
      next[k] = val;
    }
    if (body.payout && typeof body.payout === 'object') {
      const pay = { upi: '', holder: '', bank: '', account: '', ifsc: '', ...(r.payout || {}) };
      for (const [k, [rx, msg]] of Object.entries(PAYOUT_RULES)) {
        if (body.payout[k] === undefined) continue;
        let v = String(body.payout[k]).trim().replace(/\s+/g, k === 'account' ? '' : ' ');
        if (k === 'ifsc') v = v.toUpperCase();
        if (v && !rx.test(v)) throw new HttpError(400, msg);
        pay[k] = v;
      }
      next.payout = pay;
    }
    await store.putStaff(staff.user, next);
    if (next.shopName !== r.shopName) { // the shop shows the new name on every product
      for (const p of await store.listProducts()) if (p.seller === staff.user) await store.putProduct({ ...p, sellerName: next.shopName });
      await freshProducts(true);
    }
    return { account: accountView(next) };
  }, { staff: 'seller' });

  route('POST', '/api/seller/password', async ({ body, staff }) => {
    const r = await sellerRecord(staff.user);
    if (!checkPassword(String(body.current || ''), r)) throw new HttpError(400, 'Your current password is not right');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters for the new password');
    await store.putStaff(staff.user, { ...r, ...hashPassword(String(body.password)) });
    return { ok: true };
  }, { staff: 'seller' });

  const PHOTO_CHECK = { 'image/webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
    'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff };
  const MAX_PHOTO = 300 * 1024;
  function photoFrom(body) {
    const check = PHOTO_CHECK[body.type];
    const buf = typeof body.image === 'string' && /^[A-Za-z0-9+/=]+$/.test(body.image) ? Buffer.from(body.image, 'base64') : null;
    if (!check || !buf || !check(buf)) throw new HttpError(400, 'Add a photo of the product (JPEG or WebP)');
    if (buf.length > MAX_PHOTO) throw new HttpError(413, 'That photo is too large (300 KB at most)');
    return { buf, type: body.type, v: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8) };
  }
  function productFields(body, old = {}) {
    const name = String(body.name ?? old.name ?? '').trim().replace(/\s+/g, ' ');
    const dept = String(body.dept ?? old.dept ?? '');
    const price = Number(body.price ?? old.price);
    const mrp = body.mrp === undefined || body.mrp === '' || body.mrp === null ? (old.mrp ?? price) : Number(body.mrp);
    const size = String(body.size ?? old.size ?? '').trim().slice(0, 30);
    const kg = Boolean(body.kg ?? old.kg);
    const rawStock = body.stock === undefined ? old.stock : body.stock;
    const stock = rawStock === null || rawStock === '' || rawStock === undefined ? null : Number(rawStock);
    if (stock !== null && !(stock >= 0 && stock <= 100000)) throw new HttpError(400, 'Enter the quantity in stock (0 or more), or leave it empty');
    if (name.length < 2 || name.length > 80) throw new HttpError(400, 'Enter the product name (2 to 80 characters)');
    if (!catalog.deptIndex.has(dept)) throw new HttpError(400, 'Choose a category');
    if (!(price > 0 && price <= 100000)) throw new HttpError(400, 'Enter a selling price in rupees');
    if (!(mrp >= price && mrp <= 100000)) throw new HttpError(400, 'MRP must be at least the selling price');
    return { name, dept, price: P.round2(price), mrp: P.round2(mrp), size: kg ? 'per kg' : size, kg, stock: stock === null ? null : P.round2(stock),
      ...detailFields(body, old) };
  }

  // Optional details customers see on the product page. All plain text; empty means "not given".
  const DETAIL_LIMITS = { brand: 60, description: 1500, shelfLife: 60, origin: 60, manufacturer: 300, ingredients: 1000 };
  function detailFields(body, old) {
    const out = {};
    for (const [k, max] of Object.entries(DETAIL_LIMITS)) {
      const v = body[k] === undefined ? old[k] : body[k];
      const text = String(v ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      if (text.length > max) throw new HttpError(400, `${DETAIL_NAMES[k]} is too long (${max} characters at most)`);
      out[k] = text;
    }
    const raw = body.features === undefined ? old.features : body.features;
    const lines = (Array.isArray(raw) ? raw : String(raw ?? '').split('\n')).map(s => String(s).replace(/^[\s•*-]+/, '').trim()).filter(Boolean);
    if (lines.length > 8 || lines.some(s => s.length > 120)) throw new HttpError(400, 'Key features: up to 8 lines, 120 characters each');
    out.features = lines;
    return out;
  }
  const DETAIL_NAMES = { brand: 'Brand', description: 'Description', shelfLife: 'Shelf life', origin: 'Country of origin', manufacturer: 'Manufacturer', ingredients: 'Ingredients' };
  async function myProduct(id, staff) {
    const p = await store.getProduct(String(id));
    if (!p || (staff.role === ROLES.seller && p.seller !== staff.user)) throw new HttpError(404, 'No such product');
    return p;
  }
  const productView = (p, out) => ({ ...p, inStock: !out[p.id] && !(p.stock !== null && p.stock !== undefined && p.stock <= 0), img: imageOf(p) });

  route('GET', '/api/seller/products', async ({ staff }) => {
    const out = await store.outOfStock();
    const list = (await store.listProducts()).filter(p => p.seller === staff.user)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return { products: list.map(p => productView(p, out)) };
  }, { staff: 'seller' });

  async function addProduct(body, staff) {
    const owner = staff.role === ROLES.owner || staff.role === ROLES.manager; // the shop's own product
    const seller = owner ? SHOP_SELLER : staff.user;
    if (!owner) {
      const rec = await store.getStaff(staff.user);
      if (['rejected', 'suspended'].includes(sellerStatus(rec))) throw new HttpError(403, 'Your seller account cannot list products. Please contact Kripfresh.');
      if (!feeSettled(rec)) throw new HttpError(402, feeNeeded(rec, await settings()));
    }
    const mine = (await store.listProducts()).filter(p => p.seller === seller).length;
    if (!owner && mine >= 2000) throw new HttpError(409, 'You can list up to 2,000 products');
    const fields = productFields(body);
    // One list of products for every store: a product Kripfresh already lists is mapped, not added again.
    const same = [...catalog.products.values()].find(p => M.normName(p.name) === M.normName(fields.name));
    if (same) {
      throw new HttpError(409, `Kripfresh already lists "${same.name}". Search for it and tap "Sell this" to add your price and stock.`, { existing: M.groupOf(same) });
    }
    const photo = photoFrom(body);
    const r = owner ? null : await store.getStaff(staff.user);
    const now = new Date().toISOString();
    const p = { id: 'p' + crypto.randomBytes(5).toString('hex'), seller, sellerName: owner ? 'Kripfresh' : r?.shopName || staff.user,
      ...fields, photo: photo.v, createdAt: now, updatedAt: now, ...(owner ? {} : { review: 'pending' }) };
    await store.setPhoto(p.id, { v: photo.v, type: photo.type, at: now, by: staff.user }, photo.buf.toString('base64'));
    await store.putProduct(p);
    if (p.stock !== null) await ledger(p, null, 'New product', { by: staff.user });
    await freshProducts(true);
    return [201, { product: productView(p, {}) }];
  }

  // ---------- one list of products: a store finds a product Kripfresh already lists and sells it too ----------
  const catalogueCard = (key, user) => {
    const list = market.groups.get(key) || [];
    const p = list.find(x => x.id === key) || list[0];
    return { key, name: p.name, dept: p.dept, deptName: catalog.departments.find(d => d.id === p.dept)?.name || '', size: p.size || '',
      kg: Boolean(p.kg), img: imageOf(p), stores: new Set(list.map(x => x.seller)).size, mine: list.some(x => x.seller === user) };
  };
  route('GET', '/api/seller/catalogue', async ({ query, staff }) => {
    const words = M.normName(query.get('q')).split(' ').filter(Boolean);
    if (!words.length) return { products: [] };
    const found = [];
    for (const [key, list] of market.groups) {
      const name = M.normName(list[0].name);
      if (!words.every(w => name.includes(w))) continue;
      found.push({ key, starts: name.startsWith(words[0]) ? 0 : 1, len: name.length });
      if (found.length > 400) break;
    }
    found.sort((a, b) => a.starts - b.starts || a.len - b.len);
    return { products: found.slice(0, 20).map(f => catalogueCard(f.key, staff.user)) };
  }, { staff: 'seller' });
  route('POST', '/api/seller/products/map', async ({ body, staff }) => {
    const rec = await store.getStaff(staff.user);
    if (['rejected', 'suspended'].includes(sellerStatus(rec))) throw new HttpError(403, 'Your seller account cannot list products. Please contact Kripfresh.');
    if (!feeSettled(rec)) throw new HttpError(402, feeNeeded(rec, await settings()));
    const key = String(body.key || '');
    const list = market.groups.get(key);
    if (!list) throw new HttpError(404, 'That product is no longer listed');
    if (list.some(x => x.seller === staff.user)) throw new HttpError(409, 'You already sell this product. Change its price or stock in My products.');
    const root = await store.getProduct(list.find(x => x.id === key)?.id || list[0].id);
    const fields = productFields({ price: body.price, mrp: body.mrp, stock: body.stock }, root);
    const now = new Date().toISOString();
    const p = { ...fields, id: 'p' + crypto.randomBytes(5).toString('hex'), seller: staff.user, sellerName: rec.shopName || staff.user, master: key,
      img: imageOf(root), review: 'approved', createdAt: now, updatedAt: now };
    await store.putProduct(p);
    if (p.stock !== null) await ledger(p, null, 'New product', { by: staff.user });
    await freshProducts(true);
    return [201, { product: productView(p, {}) }];
  }, { staff: 'seller' });

  // Products from a seller's own billing system (Madhuram Pazhamudhir Solai's product feed) are changed there, not
  // here: the next sync would undo the change. The seller can still mark them out of stock.
  const FEED_LOCKED = 'This product updates from your own billing system. Change its name, price or stock there and Kripfresh shows it within 15 minutes. You can still mark it out of stock here.';
  async function editProduct(id, body, staff) {
    const old = await myProduct(id, staff);
    if (staff.role === ROLES.seller && old.feedId) throw new HttpError(400, FEED_LOCKED);
    if (staff.role === ROLES.seller && old.master) body = { price: body.price, mrp: body.mrp, stock: body.stock }; // the rest is Kripfresh's listing
    const p = { ...old, ...productFields(body, old), updatedAt: new Date().toISOString() };
    // A seller changing what the listing says or shows sends it back for review; price and stock changes do not.
    const CONTENT = ['name', 'dept', 'size', 'kg', 'brand', 'description', 'shelfLife', 'origin', 'manufacturer', 'ingredients'];
    const contentChanged = body.image !== undefined || CONTENT.some(k => JSON.stringify(p[k] ?? '') !== JSON.stringify(old[k] ?? ''))
      || JSON.stringify(p.features || []) !== JSON.stringify(old.features || []);
    if (staff.role === ROLES.seller && contentChanged) { p.review = 'pending'; delete p.reviewNote; }
    if (body.image !== undefined) {
      const photo = photoFrom(body);
      await store.setPhoto(p.id, { v: photo.v, type: photo.type, at: p.updatedAt, by: staff.user }, photo.buf.toString('base64'));
      p.photo = photo.v;
    }
    if (p.photo) delete p.img; // an uploaded photo replaces a demo link
    await store.putProduct(p);
    await ledger(p, old.stock ?? null, 'Product edited', { by: staff.user });
    await freshProducts(true);
    return { product: productView(p, await store.outOfStock()) };
  }

  route('POST', '/api/seller/products', ({ body, staff }) => addProduct(body, staff), { staff: 'seller', maxBody: 512 * 1024 });
  route('PUT', '/api/seller/products/:id', ({ params, body, staff }) => editProduct(params.id, body, staff), { staff: 'seller', maxBody: 512 * 1024 });
  // The admin can add products for the shop and change any product, whoever listed it.
  route('POST', '/api/staff/products', ({ body, staff }) => addProduct(body, staff), { staff: 'owner', maxBody: 512 * 1024 });
  route('PUT', '/api/staff/products/:id', ({ params, body, staff }) => editProduct(params.id, body, staff), { staff: 'owner', maxBody: 512 * 1024 });

  // Several at once, e.g. every product whose photo does not load. Ids that are not the caller's are skipped.
  async function deleteMany(body, staff) {
    const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map(String) : [])];
    if (!ids.length || ids.length > 5000) throw new HttpError(400, 'Choose the products to delete');
    const deleted = [];
    for (let i = 0; i < ids.length; i += 20) {
      await Promise.all(ids.slice(i, i + 20).map(async id => {
        const p = await myProduct(id, staff).catch(() => null);
        if (!p || (staff.role === ROLES.seller && p.feedId)) return;
        await store.deleteProduct(p.id);
        deleted.push(p.id);
      }));
    }
    await freshProducts(true);
    return { deleted: deleted.length, ids: deleted };
  }
  route('POST', '/api/seller/products/delete', ({ body, staff }) => deleteMany(body, staff), { staff: 'seller', maxBody: 256 * 1024 });
  route('POST', '/api/staff/products/delete', ({ body, staff }) => deleteMany(body, staff), { staff: 'owner', maxBody: 256 * 1024 });

  route('DELETE', '/api/seller/products/:id', async ({ params, staff }) => {
    const p = await myProduct(params.id, staff);
    if (p.feedId) throw new HttpError(400, FEED_LOCKED);
    await store.deleteProduct(p.id);
    await freshProducts(true);
    return { id: p.id, deleted: true };
  }, { staff: 'seller' });

  // A seller sees the orders that include their products: only their lines, the area and the status. The
  // customer's phone and address stay with the shop, which packs and delivers the whole order.
  function sellerOrderView(o, user, withCustomer = false) {
    const items = o.items.filter(i => i.seller === user && i.qty > 0);
    return {
      id: o.id, createdAt: o.createdAt, status: o.status, statusLabel: O.customerView(o).statusLabel, area: o.address.areaName,
      items: items.map(i => ({ id: i.id, name: i.name, qty: i.qty, qtyText: i.qtyText, total: i.total, commission: lineCommission(i) })),
      total: P.round2(items.reduce((s, i) => s + i.total, 0)), commission: P.round2(items.reduce((s, i) => s + lineCommission(i), 0)),
      ready: o.ready?.[user] || null, accepted: acceptedBy(o, user), acceptBy: acceptDeadline(o, user), slot: o.slot ? O.customerView(o).slot : null,
      rating: o.rating ? { stars: o.rating.stars, comment: o.rating.comment || '' } : null,
      problem: o.problem && (o.problem.items || []).some(id => items.some(i => i.id === id)) ? (p => ({ ...p, items: o.items.filter(i => p.items.includes(i.id) && i.seller === user).map(i => i.name) }))(O.problemView(o.problem)) : null,
      delivery: o.handoffs?.[user] ? { ...o.handoffs[user], viaLabel: O.VIA[o.handoffs[user].via] } : null,
      mode: o.dmode?.[user]?.mode || (o.handoffs?.[user] ? (o.handoffs[user].riderUser ? 'own' : 'partner') : null),
      live: o.handoffs?.[user]?.riderUser && o.live ? o.live : null,
      timeline: (o.timeline || []).map(s => ({ status: s.status, at: s.at })),
      shopDelivery: o.handoffs?.shop ? { name: o.handoffs.shop.name, viaLabel: O.VIA[o.handoffs.shop.via] } : null,
      soleSeller: [...partsOf(o)].every(p => p === user),
      payment: { method: o.payment.method, status: o.payment.status, unpaid: o.payment.method === 'online' && o.payment.status !== 'paid' },
      // Sellers who send their own delivery (Rapido…) need where to send it, only while the order is open.
      ...(!withCustomer || FINAL.includes(o.status) || o.status === 'awaiting_payment' ? {} : {
        customer: { name: o.customer.name, phone: o.customer.phone },
        address: { line: o.address.line, area: o.address.areaName, pin: o.address.pin, lat: o.address.lat, lon: o.address.lon, exact: Boolean(o.address.exact) },
        prefs: O.customerView(o).prefs, toCollect: o.payment.method === 'cod' && o.payment.status === 'cod_due' ? o.total : 0,
      }),
    };
  }
  route('GET', '/api/seller/orders', async ({ staff }) => {
    await rerouteLate();
    const list = (await store.recentOrders(400))
      .filter(o => o.status !== 'awaiting_payment' && o.items.some(i => i.seller === staff.user && i.qty > 0))
      .slice(0, 200);
    return { orders: list.map(o => sellerOrderView(o, staff.user, true)) };
  }, { staff: 'seller' });

  route('POST', '/api/seller/orders/:id/accept', async ({ params, staff }) => {
    settingsCache = await settings();
    const o = await findOrder(params.id);
    if (!o.items.some(i => i.seller === staff.user && i.qty > 0)) throw new HttpError(409, 'This order has moved to another store');
    if (!['placed', 'packed'].includes(o.status)) throw new HttpError(409, 'This order has already left or was cancelled');
    if (!acceptedBy(o, staff.user)) (o.accepted ||= {})[staff.user] = new Date().toISOString();
    if (o.late) delete o.late[staff.user];
    await store.putOrder(o);
    return { order: sellerOrderView(o, staff.user, true) };
  }, { staff: 'seller' });

  // "Can't take this order": the store's items go to the next nearest store that has them.
  route('POST', '/api/seller/orders/:id/decline', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (!o.items.some(i => i.seller === staff.user && i.qty > 0)) throw new HttpError(409, 'This order has moved to another store');
    if (o.status !== 'placed' || o.ready?.[staff.user] || o.handoffs?.[staff.user]) throw new HttpError(409, 'This order is already being prepared. Call the shop to change it.');
    const moved = await reroutePart(o, staff.user, 'declined');
    await announceOrder(o); // the store that takes the items over
    await store.putOrder(o);
    return { moved, left: o.items.filter(i => i.seller === staff.user && i.qty > 0).length };
  }, { staff: 'seller' });

  // The store's phones sign up for new-order notifications (the portal does it when alerts are turned on).
  route('GET', '/api/seller/push', async () => ({ key: await webpush.publicKey() }), { staff: 'seller' });
  route('POST', '/api/seller/push', async ({ body, staff }) => {
    const sub = validSubscription(body.subscription);
    if (!sub) throw new HttpError(400, 'This phone could not sign up for notifications');
    await webpush.subscribe(staff.user, sub);
    return { ok: true };
  }, { staff: 'seller' });
  route('DELETE', '/api/seller/push', async ({ body, staff }) => {
    await webpush.unsubscribe(staff.user, String(body.endpoint || ''));
    return { ok: true };
  }, { staff: 'seller' });

  route('POST', '/api/seller/orders/:id/ready', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (!o.items.some(i => i.seller === staff.user)) throw new HttpError(404, 'Order not found');
    if (!['placed', 'packed'].includes(o.status)) throw new HttpError(409, 'This order has already left or was cancelled');
    (o.ready ||= {})[staff.user] = new Date().toISOString();
    // Every store's part is packed (the shop's own items need the shop to pack them): the customer sees "Packed".
    if (o.status === 'placed' && [...partsOf(o)].every(p => p !== 'shop' && o.ready[p])) O.setStatus(o, 'packed', 'Packed by the store');
    await store.putOrder(o);
    return { order: sellerOrderView(o, staff.user, true) };
  }, { staff: 'seller' });

  route('PUT', '/api/seller/orders/:id/delivery', async ({ params, body, staff }) => {
    const r = await sellerRecord(staff.user);
    const o = await findOrder(params.id);
    if (!o.items.some(i => i.seller === staff.user && i.qty > 0)) throw new HttpError(404, 'Order not found');
    if (o.handoffs?.[staff.user]?.riderUser) throw new HttpError(409, 'Your own rider has this order. Ask them to give it back first.');
    applyHandoff(o, staff.user, O.validHandoff(body), r.shopName || staff.user, staff.user, 'assigned');
    (o.ready ||= {})[staff.user] ||= new Date().toISOString();
    await store.putOrder(o);
    return { order: sellerOrderView(o, staff.user, true) };
  }, { staff: 'seller' });

  // The delivery partner collected the store's packed items.
  route('POST', '/api/seller/orders/:id/picked-up', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    const h = o.handoffs?.[staff.user];
    if (!h) throw new HttpError(409, 'Add the delivery partner first');
    if (FINAL.includes(o.status)) throw new HttpError(409, 'This order is already finished');
    h.pickedAt ||= new Date().toISOString();
    const covered = o.handoffs.shop || [...partsOf(o)].every(p => o.handoffs[p]);
    if (covered && Object.values(o.handoffs).every(x => x.pickedAt) && ['placed', 'packed', 'rider_assigned'].includes(o.status)) {
      O.setStatus(o, 'picked_up', `Picked up from ${h.fromName || 'the store'}: on the way to you`);
    }
    await store.putOrder(o);
    return { order: sellerOrderView(o, staff.user, true) };
  }, { staff: 'seller' });

  // How this store delivers this order: its own rider team, or another delivery partner (Rapido, Porter...).
  route('POST', '/api/seller/orders/:id/mode', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    if (!o.items.some(i => i.seller === staff.user && i.qty > 0)) throw new HttpError(404, 'Order not found');
    const mode = body.mode === 'own' || body.mode === 'partner' ? body.mode : null;
    if (!mode) throw new HttpError(400, 'Choose your own rider or another delivery partner');
    if (!['placed', 'packed'].includes(o.status) || o.handoffs?.[staff.user] || o.riderUser) throw new HttpError(409, 'The delivery for this order is already arranged');
    if (mode === 'own') {
      if (![...partsOf(o)].every(p => p === staff.user)) throw new HttpError(409, 'This order also has items from other stores, so use a delivery partner for your items');
      const team = Object.values(await store.listStaff()).filter(r => r.role === ROLES.rider && r.owner === staff.user && r.active !== false);
      if (!team.length) throw new HttpError(409, 'Add a rider to your team first: Riders → Add a rider');
    }
    (o.dmode ||= {})[staff.user] = { mode, at: new Date().toISOString() };
    await store.putOrder(o);
    return { order: sellerOrderView(o, staff.user, true) };
  }, { staff: 'seller' });

  // ---------- a store's own rider team ----------
  const deliveredAtOf = o => [...(o.timeline || [])].reverse().find(s => s.status === 'delivered')?.at || null;
  async function sellerRiders(seller) {
    const list = Object.entries(await store.listStaff()).filter(([, r]) => r.role === ROLES.rider && r.owner === seller);
    const open = list.length ? await store.openOrders() : [];
    const recent = list.length ? await store.recentOrders(1500) : [];
    const since = sinceIST();
    return list.map(([user, r]) => ({
      user, name: r.name || '', phone: r.phone || '', active: r.active !== false, onDuty: onDuty(r), lastLoginAt: r.lastLoginAt || null,
      onRoad: open.filter(o => o.riderUser === user && O.OUT_FOR_DELIVERY.includes(o.status)).map(o => o.id),
      today: recent.filter(o => o.riderUser === user && o.status === 'delivered' && (deliveredAtOf(o) || '') >= since).length,
    })).sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
  }
  async function teamRider(user, seller) {
    const r = await store.getStaff(String(user));
    if (!r || r.role !== ROLES.rider || r.owner !== seller) throw new HttpError(404, 'No such rider in your team');
    return r;
  }
  route('GET', '/api/seller/riders', async ({ staff }) => ({ riders: await sellerRiders(staff.user) }), { staff: 'seller' });
  route('POST', '/api/seller/riders', async ({ body, staff }) => {
    const me = await sellerRecord(staff.user);
    const user = String(body.username || '').trim().toLowerCase();
    if (!USERNAME.test(user)) throw new HttpError(400, 'Use 3 to 30 letters, numbers, dots, dashes or underscores for the username');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
    const made = await store.addStaff(user, { role: ROLES.rider, active: true, status: 'approved', owner: staff.user, ownerName: me.shopName || staff.user,
      ...riderFields({ name: body.name, phone: body.phone, password: body.password }, false), createdAt: new Date().toISOString(), createdBy: staff.user });
    if (!made) throw new HttpError(409, 'That username is already taken');
    return [201, { riders: await sellerRiders(staff.user) }];
  }, { staff: 'seller' });
  route('PUT', '/api/seller/riders/:user', async ({ params, body, staff }) => {
    const r = await teamRider(params.user, staff.user);
    const changes = riderFields({ name: body.name, phone: body.phone, password: body.password, active: body.active }, true);
    await store.putStaff(params.user, { ...r, ...changes });
    if (changes.hash || changes.active === false) await sessions.endAllFor(params.user);
    return { riders: await sellerRiders(staff.user) };
  }, { staff: 'seller' });
  route('DELETE', '/api/seller/riders/:user', async ({ params, staff }) => {
    await teamRider(params.user, staff.user);
    await store.deleteStaff(params.user);
    await sessions.endAllFor(params.user);
    return { riders: await sellerRiders(staff.user) };
  }, { staff: 'seller' });

  // A seller who sent the whole order themselves marks it delivered.
  route('POST', '/api/seller/orders/:id/delivered', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (!o.items.some(i => i.seller === staff.user && i.qty > 0)) throw new HttpError(404, 'Order not found');
    if (![...partsOf(o)].every(p => p === staff.user)) throw new HttpError(403, 'The shop marks this order delivered, as it has other items too');
    if (!O.OUT_FOR_DELIVERY.includes(o.status)) throw new HttpError(409, 'Add the delivery person first');
    O.setStatus(o, 'delivered', `Marked delivered by ${staff.user}`);
    await afterDelivered(o);
    await store.putOrder(o);
    return { order: sellerOrderView(o, staff.user, true) };
  }, { staff: 'seller' });

  // ---------- staff: orders (both portals) ----------
  route('GET', '/api/staff/orders', async ({ query, staff }) => {
    await rerouteLate();
    const view = query.get('view') || 'active';
    let list;
    if (view === 'done') list = (await store.recentOrders(400)).filter(o => FINAL.includes(o.status)).slice(0, 300);
    else if (view === 'all') list = await store.recentOrders(300);
    else {
      const open = await store.openOrders();
      list = open.filter(o => (view === 'unpaid' ? o.status === 'awaiting_payment' : o.status !== 'awaiting_payment')).slice(0, 300);
    }
    return { orders: list.map(o => O.staffView(o, staff.role)) };
  }, { staff: 'any' });

  // ---------- admin: orders as a spreadsheet (before /orders/:id, which would take "export" as an id) ----------
  route('GET', '/api/staff/orders/export', async ({ query }) => {
    const days = Math.min(365, Math.max(1, Number(query.get('days')) || 30));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const list = (await store.ordersSince(since)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return new RawReply('text/csv; charset=utf-8', Buffer.from('﻿' + I.ordersCsv(list, O.LABELS)),
      { 'Content-Disposition': `attachment; filename="kripfresh-orders-${OF.todayIST()}.csv"`, 'Cache-Control': 'no-store' });
  }, { staff: 'owner' });
  route('GET', '/api/staff/orders/:id', async ({ params, staff }) => ({ order: O.staffView(await findOrder(params.id), staff.role) }), { staff: 'any' });

  route('POST', '/api/staff/orders/:id/pack', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (o.status !== 'placed') throw new HttpError(409, 'Only new orders can be marked packed');
    O.setStatus(o, 'packed', `Packed by ${staff.user}`);
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/bulk', async ({ body, staff }) => {
    const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map(String) : [])].slice(0, 50);
    if (!ids.length) throw new HttpError(400, 'Choose at least one order');
    if (body.action !== 'pack') throw new HttpError(400, 'Unknown action');
    const done = [], skipped = [];
    for (const id of ids) {
      const o = await store.getOrder(id).catch(() => null);
      if (!o || o.status !== 'placed') { skipped.push(id); continue; }
      O.setStatus(o, 'packed', `Packed by ${staff.user}`);
      await store.putOrder(o);
      done.push(id);
    }
    return { done, skipped };
  }, { staff: 'any' });

  // Change an item's quantity on a new order (− / +): e.g. only one of two packs in stock. The delivery charge
  // stays as quoted; the total, the weight and any change for a cash note are worked out again. A paid online
  // order can only go down, and the difference is recorded as a refund the shop owes.
  route('POST', '/api/staff/orders/:id/items', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    if (o.status !== 'placed') throw new HttpError(409, 'Items can only be changed before the order is packed');
    const item = o.items.find(i => i.id === String(body.id));
    if (!item) throw new HttpError(404, 'That item is not in this order');
    const p = catalog.products.get(item.id);
    const max = p ? p.max : item.qty;
    const qty = body.qty;
    if (!Number.isInteger(qty) || qty < 0 || qty > max) throw new HttpError(400, `Choose a quantity from 0 to ${max}`);
    if (item.ordered === undefined) item.ordered = item.qty;
    const paidOnline = o.payment.method === 'online';
    if (paidOnline && qty > item.ordered) throw new HttpError(409, 'This order was paid online: items can be reduced, not increased');
    if (qty === 0 && !o.items.some(i => i !== item && i.qty > 0)) throw new HttpError(409, 'An order needs at least one item. Cancel the order instead.');
    if (qty === item.qty) return { order: O.staffView(o, staff.role) };

    const from = item.qty;
    O.setItemQty(item, qty, p);
    o.merchandise = merchandiseOf(o.items);
    o.weightKg = weightOf(o.items.filter(i => i.qty > 0));
    if (o.originalTotal === undefined) o.originalTotal = o.total;
    if (o.discount) o.discount = OF.recomputeDiscount(o.discount, o.merchandise);
    o.total = P.round2(o.merchandise - (o.discount?.total || 0) + o.delivery.charge + (o.tip || 0));
    if (paidOnline) o.payment.refundDue = P.round2(Math.max(0, o.originalTotal - o.total));
    if (o.prefs?.cashFor) {
      if (o.prefs.cashFor >= o.total) o.prefs.change = P.round2(o.prefs.cashFor - o.total);
      else { delete o.prefs.cashFor; delete o.prefs.change; } // the note no longer covers it: the rider settles at the door
    }
    (o.edits ||= []).push({ at: new Date().toISOString(), by: staff.user, id: item.id, name: item.name, from, to: qty });
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  function assertDispatchable(o) {
    if (o.payment.method === 'online' && o.payment.status !== 'paid' && o.status !== 'cancelled') {
      throw new HttpError(409, 'Wait until the online payment is confirmed');
    }
    if (!['placed', 'packed'].includes(o.status)) throw new HttpError(409, 'This order is not ready to go out');
  }

  // The shop's own rider takes the order: name and phone are optional and shown to the customer.
  route('POST', '/api/staff/orders/:id/out-for-delivery', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    assertDispatchable(o);
    const rider = O.validRider(body);
    o.rider = rider;
    o.outBy = staff.user;
    if (body.via || body.link) (o.handoffs ||= {}).shop = { ...O.validHandoff({ name: rider.name, phone: rider.phone, via: body.via, link: body.link }, { phoneRequired: false }),
      fromName: 'Kripfresh', by: staff.user, at: new Date().toISOString() };
    O.setStatus(o, 'picked_up', rider.name ? `Out for delivery with ${rider.name}` : `Sent out for delivery by ${staff.user}`);
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/delivered', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (!O.OUT_FOR_DELIVERY.includes(o.status)) throw new HttpError(409, 'Send the order out for delivery first');
    O.setStatus(o, 'delivered', `Marked delivered by ${staff.user}`);
    await afterDelivered(o);
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/cash-collected', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (o.payment.method !== 'cod') throw new HttpError(409, 'This order was paid online');
    if (o.payment.status === 'cod_collected') return { order: O.staffView(o, staff.role) };
    o.payment.status = 'cod_collected';
    o.payment.collectedAt = new Date().toISOString();
    o.payment.collectedBy = staff.user;
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  route('POST', '/api/staff/orders/:id/cancel', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    if (FINAL.includes(o.status)) throw new HttpError(409, 'This order is already finished');
    O.setStatus(o, 'cancelled', String(body.reason || `Cancelled by ${staff.user}`).slice(0, 200));
    if (o.payment.status === 'paid') o.payment.status = 'refund_due';
    await returnWallet(o, 'Order cancelled: wallet amount returned');
    await store.putOrder(o);
    await moveStock(o.items, 1, { reason: 'Order cancelled', order: o.id, by: staff.user });
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  // ---------- delivery hand-off: who carries the order (Rapido, Porter, own rider…) with a live tracking link ----------
  // A seller sets it for their own items; the shop (admin or shop staff) for the whole order or any seller's part.
  // Once every part of the order has someone carrying it, the customer sees "On the way to you".
  const partsOf = o => new Set(o.items.filter(i => i.qty > 0).map(i => (i.seller && i.seller !== SHOP_SELLER ? i.seller : 'shop')));
  // stage 'assigned' (a store booked a partner): the order shows "partner assigned" until the store taps "Picked up".
  // Without it (the shop's screens) the order is on its way at once.
  function applyHandoff(o, from, h, fromName, by, stage) {
    if (FINAL.includes(o.status)) throw new HttpError(409, 'This order is already finished');
    if (o.status === 'awaiting_payment' || (o.payment.method === 'online' && o.payment.status !== 'paid')) {
      throw new HttpError(409, 'Wait until the online payment is confirmed');
    }
    const now = new Date().toISOString();
    const before = o.handoffs?.[from];
    (o.handoffs ||= {})[from] = { ...h, fromName, by, at: now, ...(stage === 'assigned' ? (before?.pickedAt ? { pickedAt: before.pickedAt } : {}) : { pickedAt: before?.pickedAt || now }) };
    if (stage === 'assigned') (o.dmode ||= {})[from] ||= { mode: 'partner', at: now };
    const list = Object.values(o.handoffs);
    o.rider = list.length === 1 && (h.name || h.phone) ? { name: h.name, phone: h.phone } : null;
    const covered = o.handoffs.shop || [...partsOf(o)].every(p => o.handoffs[p]);
    const via = `${O.VIA[h.via] || 'a delivery partner'}${h.name ? ` (${h.name})` : ''}`;
    if (covered && ['placed', 'packed', 'rider_assigned'].includes(o.status)) {
      const picked = Object.values(o.handoffs).every(x => x.pickedAt);
      o.outBy = by;
      if (picked) O.setStatus(o, 'picked_up', `On the way with ${via}`);
      else if (o.status !== 'rider_assigned') O.setStatus(o, 'rider_assigned', `Delivery partner assigned: ${via}`);
    }
  }
  route('PUT', '/api/staff/orders/:id/delivery', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    const from = body.from && body.from !== 'shop' ? String(body.from) : 'shop';
    if (from !== 'shop' && !partsOf(o).has(from)) throw new HttpError(400, 'That seller has no items in this order');
    const name = from === 'shop' ? 'Kripfresh' : o.items.find(i => i.seller === from)?.sellerName || from;
    applyHandoff(o, from, O.validHandoff(body, { phoneRequired: false }), name, staff.user);
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });
  route('DELETE', '/api/staff/orders/:id/delivery/:from', async ({ params, staff }) => {
    const o = await findOrder(params.id);
    if (o.handoffs) delete o.handoffs[params.from];
    const list = Object.values(o.handoffs || {});
    o.rider = list.length === 1 ? { name: list[0].name, phone: list[0].phone } : o.riderUser ? o.rider : null;
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'any' });

  // ---------- staff: stock (both portals) ----------
  // Sellers mark only their own products.
  route('GET', '/api/staff/stock', async ({ staff }) => ({
    out: Object.entries(await store.outOfStock())
      .filter(([id]) => staff.role !== ROLES.seller || catalog.products.get(id)?.seller === staff.user)
      .map(([id, s]) => ({ id, name: catalog.products.get(id)?.name || id, at: s.at, by: s.by }))
      .sort((a, b) => b.at.localeCompare(a.at)),
  }), { staff: 'all' });

  route('PUT', '/api/staff/stock', async ({ body, staff }) => {
    const p = catalog.products.get(String(body.id || ''));
    if (!p || (staff.role === ROLES.seller && p.seller !== staff.user)) throw new HttpError(404, 'No such product');
    if (body.inStock === false) await store.setStock(p.id, { at: new Date().toISOString(), by: staff.user });
    else if (body.inStock === true) await store.setStock(p.id, null);
    else throw new HttpError(400, 'Say whether the product is in stock');
    return { id: p.id, inStock: body.inStock };
  }, { staff: 'all' });

  // ---------- product page: everything a customer may want to know before buying ----------
  route('GET', '/api/products/:id', async ({ params, req }) => {
    await freshProducts();
    const out = new Set(await outIds());
    const offer = market.offerFor(keyOfId(params.id), await areaFor(req), out);
    const p = offer ? await store.getProduct(offer.p.id) : null;
    if (!p) throw new HttpError(404, 'This product is no longer sold');
    return {
      product: {
        id: String(params.id), name: p.name, dept: p.dept, price: offer.p.price ?? p.price, mrp: offer.p.mrp ?? p.mrp, size: p.size || '', kg: Boolean(p.kg), img: imageOf(p),
        inStock: offer.inStock, stock: p.stock ?? null,
        brand: p.brand || '', description: p.description || '', features: p.features || [], shelfLife: p.shelfLife || '',
        origin: p.origin || '', manufacturer: p.manufacturer || '', ingredients: p.ingredients || '',
        updatedAt: p.updatedAt || p.createdAt || null,
      },
    };
  });

  // ---------- product photos (every site shows them) ----------
  route('GET', '/api/photos/:id', async ({ params }) => {
    const info = (await store.photoIndex())[params.id];
    const b64 = info && !info.hidden ? await store.getPhoto(params.id) : null;
    if (!b64) throw new HttpError(404, 'No photo');
    return new RawReply(info.type, Buffer.from(b64, 'base64'), { 'Cache-Control': 'public, max-age=31536000, immutable' });
  }, { sites: ['shop', 'admin', 'vendor'] });
  // Photos of Madhuram Pazhamudhir Solai's products: fetched from their website once, then kept by the browser and
  // Vercel's cache (their guide asks shops not to link to their photos directly).
  route('GET', '/api/mps-photos/:id', async ({ params }) => {
    const p = /^\d{1,9}$/.test(params.id) ? await store.getProduct('mps' + params.id) : null;
    const got = p ? await mps.photo(p).catch(() => null) : null;
    if (!got) throw new HttpError(404, 'No photo');
    return new RawReply(got.type, got.body, { 'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable' });
  }, { sites: ['shop', 'admin', 'vendor'] });

  // ---------- admin: Madhuram Pazhamudhir Solai's product feed ----------
  route('GET', '/api/staff/mps', async () => mps.status(), { staff: 'owner' });
  route('POST', '/api/staff/mps/sync', async () => {
    if (!mps.on) throw new HttpError(400, 'The product feed is off: add MPS_API_KEY in Vercel and redeploy');
    const r = await mps.run({ force: true });
    return { ...await mps.status(), result: r };
  }, { staff: 'owner' });

  // The seller registers on the seller portal with their own username and password (like any seller); the owner
  // then gives that account the feed's products. The account the sync made is removed if it never sold anything.
  route('POST', '/api/staff/mps/seller', async ({ body }) => {
    if (!mps.on) throw new HttpError(400, 'The product feed is off: add MPS_API_KEY in Vercel and redeploy');
    const user = String(body.user || '');
    const r = USERNAME.test(user) ? await store.getStaff(user) : null;
    if (!r || r.role !== ROLES.seller) throw new HttpError(404, 'No such seller');
    if (sellerStatus(r) !== 'approved') throw new HttpError(400, 'Approve this seller first');
    const { before, moved } = await mps.linkSeller(user, r.shopName);
    if (before !== user) {
      const old = await store.getStaff(before);
      if (old) {
        const auto = old.autoMade || old.fee?.note === 'Product feed';
        const sold = (await sellerSales())[before];
        if (auto && !sold) {
          await store.deleteStaff(before);
          await sessions.endAllFor(before);
        } else {
          delete old.feed;
          await store.putStaff(before, old);
        }
      }
    }
    await store.putStaff(user, { ...await store.getStaff(user), feed: 'mps' });
    await freshProducts(true);
    return { moved, users: await accounts() };
  }, { staff: 'owner' });

  // ---------- admin: listing review ----------
  route('GET', '/api/staff/listings/review', async () => {
    const staffList = await store.listStaff();
    const list = (await store.listProducts()).filter(p => p.seller !== SHOP_SELLER && reviewOf(p) === 'pending')
      .sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''));
    return {
      products: list.map(p => ({ ...productView(p, {}), shopName: staffList[p.seller]?.shopName || p.sellerName || p.seller,
        sellerStatus: sellerStatus(staffList[p.seller]), deptName: catalog.departments.find(d => d.id === p.dept)?.name || p.dept })),
    };
  }, { staff: 'owner' });

  route('POST', '/api/staff/products/:id/review', async ({ params, body, staff }) => {
    const p = await store.getProduct(String(params.id));
    if (!p || p.seller === SHOP_SELLER) throw new HttpError(404, 'No such listing');
    const decision = String(body.decision || '');
    if (!['approved', 'rejected'].includes(decision)) throw new HttpError(400, 'Approve or reject the listing');
    p.review = decision;
    p.reviewNote = decision === 'rejected' ? String(body.note || '').trim().slice(0, 200) : '';
    p.reviewedAt = new Date().toISOString();
    p.reviewedBy = staff.user;
    await store.putProduct(p);
    await freshProducts(true);
    return { id: p.id, review: p.review };
  }, { staff: 'owner' });

  // ---------- admin: commission on sellers' sales ----------
  function validCommission(body) {
    const pct = v => Number(v);
    const c = { lowPct: pct(body.lowPct), limit: pct(body.limit), highPct: pct(body.highPct) };
    for (const k of ['lowPct', 'highPct']) if (!(c[k] >= 0 && c[k] <= 50)) throw new HttpError(400, 'Commission must be between 0% and 50%');
    if (!(c.limit > 0 && c.limit <= 100000)) throw new HttpError(400, 'Enter a price limit in rupees');
    for (const k of Object.keys(c)) c[k] = P.round2(c[k]);
    return c;
  }
  // One store's own commission (new orders only); { shared: true } puts it back on the shared rate.
  route('PUT', '/api/staff/sellers/:user/commission', async ({ params, body }) => {
    const r = await sellerRecord(params.user);
    if (body.shared) delete r.commission; else r.commission = validCommission(body);
    await store.putStaff(params.user, r);
    await freshProducts(true);
    return { users: await accounts() };
  }, { staff: 'owner' });
  route('PUT', '/api/staff/commission', async ({ body }) => {
    const c = validCommission(body);
    await saveSettings({ ...await settings(), commission: c });
    return { commission: commissionText(c) };
  }, { staff: 'owner' });

  // ---------- admin: every seller's products ----------
  route('GET', '/api/staff/products', async () => {
    const out = await store.outOfStock();
    const list = (await store.listProducts()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return { products: list.map(p => productView(p, out)) };
  }, { staff: 'owner' });

  route('DELETE', '/api/staff/products/:id', async ({ params, staff }) => {
    const p = await myProduct(params.id, staff);
    await store.deleteProduct(p.id);
    await freshProducts(true);
    return { id: p.id, deleted: true };
  }, { staff: 'owner' });

  // ---------- admin portal only ----------
  route('GET', '/api/staff/settings', async () => ({ settings: { ...(await settings()), pricing: pricingOf(await settings()) }, payments: payments ? (payments.mode === 'sandbox' ? 'cashfree-test' : payments.name) : 'none' }), { staff: 'owner' });

  route('PUT', '/api/staff/settings', async ({ body }) => {
    const s = await store.getSettings();
    const p = body.pricing || {};
    const pricing = P.settings({ ...pricingOf(s), ...p }); // validates; blank threshold = free delivery off
    const pickup = { ...s.pickup };
    const pk = body.pickup || {};
    for (const k of ['name', 'address', 'phone', 'email']) {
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
    const sellerFees = sizeFeesOf(s);
    for (const k of Object.keys(STORE_SIZES)) {
      const v = body.sellerFees?.[k];
      if (v === undefined || v === '') continue;
      const n = Number(v);
      if (!(Number.isInteger(n) && n >= 0 && n <= 100000)) throw new HttpError(400, `The ${STORE_SIZES[k].toLowerCase()} store fee must be whole rupees, 0 to 1,00,000`);
      sellerFees[k] = n;
    }
    const { sellerFee: _oldFee, feeV2: _oldV2, ...rest } = s;
    const next = { ...rest, pricing, pickup, sellerFees };
    if (body.radiusKm !== undefined && body.radiusKm !== '') {
      const km = Number(body.radiusKm);
      if (!(km >= 0.5 && km <= 50)) throw new HttpError(400, 'The delivery radius must be 0.5 to 50 km');
      next.radiusKm = Math.round(km * 10) / 10;
    }
    if (body.slots !== undefined) next.slots = body.slots === true;
    if (body.referral !== undefined) {
      const friend = Number(body.referral?.friend ?? 0);
      const referrer = Number(body.referral?.referrer ?? 0);
      if (!(Number.isInteger(friend) && Number.isInteger(referrer) && friend >= 0 && friend <= 500 && referrer >= 0 && referrer <= 500)) throw new HttpError(400, 'Referral credit: whole rupees, ₹0 to ₹500 each (0 = off)');
      next.referral = { friend, referrer };
    }
    if (body.refunds !== undefined) {
      const hours = Number(body.refunds?.hours ?? 48);
      if (!(Number.isInteger(hours) && hours >= 1 && hours <= 168)) throw new HttpError(400, 'Refund window: whole hours, 1 to 168 (7 days)');
      next.refunds = { hours, to: body.refunds?.to === 'wallet' ? 'wallet' : 'original' };
    }
    if (body.eta !== undefined) {
      const base = Number(body.eta?.base ?? 18);
      const perKm = Number(body.eta?.perKm ?? 3);
      if (!(Number.isInteger(base) && base >= 5 && base <= 90)) throw new HttpError(400, 'Delivery time: packing and pickup must be 5 to 90 minutes');
      if (!(perKm >= 0 && perKm <= 15)) throw new HttpError(400, 'Delivery time: 0 to 15 minutes per km');
      next.eta = { base, perKm: P.round2(perKm) };
    }
    if (body.minOrder !== undefined && body.minOrder !== '') {
      const v = Number(body.minOrder);
      if (!(Number.isInteger(v) && v >= 0 && v <= 5000)) throw new HttpError(400, 'Minimum order: whole rupees, 0 to 5,000 (0 means no minimum)');
      next.minOrder = v;
    }
    if (body.riderPay !== undefined) {
      const base = Number(body.riderPay?.base ?? 0);
      const perKm = Number(body.riderPay?.perKm ?? 0);
      if (!(base >= 0 && base <= 500 && perKm >= 0 && perKm <= 100)) throw new HttpError(400, 'Rider pay: ₹0 to ₹500 per delivery and ₹0 to ₹100 per km');
      next.riderPay = { base: P.round2(base), perKm: P.round2(perKm) };
    }
    if (body.acceptMins !== undefined && body.acceptMins !== '') {
      const m = Number(body.acceptMins);
      if (!(Number.isInteger(m) && m >= 0 && m <= 60)) throw new HttpError(400, 'Time to accept an order: 0 to 60 minutes (0 turns it off)');
      next.acceptMins = m;
    }
    if (body.cod !== undefined) {
      if (body.cod === false && !payments) throw new HttpError(400, 'Cash on delivery is the only way to pay until online payment is set up');
      next.cod = body.cod !== false;
    }
    delete next.liveQuotes; // live courier fares are gone
    await saveSettings(next);
    await freshProducts(true);
    return { settings: next };
  }, { staff: 'owner' });

  // The owner sets a store's location (from Google Maps), e.g. for a supermarket that has not done it yet.
  /** Pause or restart a store's orders: while paused, every customer is served by the next nearest store. */
  async function setPaused(user, paused, by) {
    const r = await sellerRecord(user);
    if (paused) Object.assign(r, { paused: true, pausedAt: new Date().toISOString(), pausedBy: by });
    else { delete r.paused; delete r.pausedAt; delete r.pausedBy; }
    await store.putStaff(user, r);
    await freshProducts(true);
    return r;
  }
  route('PUT', '/api/seller/pause', async ({ body, staff }) =>
    ({ account: accountView(await setPaused(staff.user, Boolean(body.paused), staff.user)) }), { staff: 'seller' });
  route('PUT', '/api/staff/sellers/:user/pause', async ({ params, body, staff }) => {
    await setPaused(params.user, Boolean(body.paused), staff.user);
    return { users: await accounts() };
  }, { staff: 'owner' });

  route('PUT', '/api/staff/sellers/:user/location', async ({ params, body }) => {
    const r = await sellerRecord(params.user);
    const geo = String(body.location ?? '').trim() === '' ? null : M.parseLocation(body.location);
    if (geo === undefined) throw new HttpError(400, 'Paste the numbers from Google Maps (like 13.0123, 80.1765) or a Google Maps link that has them');
    if (geo) r.geo = geo; else delete r.geo;
    await store.putStaff(params.user, r);
    await freshProducts(true);
    return { users: await accounts() };
  }, { staff: 'owner' });

  route('POST', '/api/staff/password', async ({ body }) => {
    const user = String(body.user || '');
    const record = USERNAME.test(user) ? await store.getStaff(user) : null;
    if (!record) throw new HttpError(400, 'Unknown user');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters');
    await store.putStaff(user, { ...record, ...hashPassword(String(body.password)) });
    await sessions.endAllFor(user);
    return { ok: true };
  }, { staff: 'owner' });

  /** Each store's last 30 days: orders, how many were delivered, cancelled or short, how fast it got ready, and ratings. */
  // Quality score out of 100 over the last 30 days: starts at 100 and loses points for cancelled orders,
  // missing items and problem reports; ratings move it up or down. Null until a store has 5 orders.
  function qualityScore(s) {
    if (s.orders < 5) return null;
    const pct = n => (n / s.orders) * 100;
    const stars = s.stars.length ? s.stars.reduce((a, b) => a + b, 0) / s.stars.length : null;
    let score = 100 - pct(s.cancelled) - pct(s.short) * 0.7 - pct(s.problems) * 1.5 + (stars === null ? 0 : (stars - 4) * 8);
    return Math.max(0, Math.min(100, Math.round(score)));
  }
  async function storePerformance() {
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    const by = {};
    for (const o of await store.ordersSince(since)) {
      if (o.status === 'awaiting_payment') continue;
      for (const user of new Set(o.items.map(i => i.seller))) {
        const s = (by[user] ||= { orders: 0, delivered: 0, cancelled: 0, short: 0, readyMins: [], stars: [], problems: 0 });
        if (o.problem && (o.problem.items || []).some(id => o.items.some(i => i.id === id && i.seller === user))) s.problems += 1;
        s.orders += 1;
        if (o.status === 'delivered') s.delivered += 1;
        if (o.status === 'cancelled') s.cancelled += 1;
        if (o.items.some(i => i.seller === user && i.ordered !== undefined && i.qty < i.ordered)) s.short += 1;
        if (o.ready?.[user]) s.readyMins.push((Date.parse(o.ready[user]) - Date.parse(o.createdAt)) / 60000);
        if (o.rating) s.stars.push(o.rating.stars);
      }
    }
    const avg = a => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : null);
    return Object.fromEntries(Object.entries(by).map(([u, s]) => [u, {
      orders: s.orders, delivered: s.delivered, cancelled: s.cancelled, short: s.short,
      cancelRate: s.orders ? Math.round(s.cancelled / s.orders * 100) : 0,
      readyMins: s.readyMins.length ? Math.round(s.readyMins.sort((a, b) => a - b)[Math.floor(s.readyMins.length / 2)]) : null,
      rating: avg(s.stars), ratings: s.stars.length, problems: s.problems,
      score: qualityScore(s),
    }]));
  }

  async function accounts() {
    const counts = {};
    const listingCounts = {};
    const staffList = await store.listStaff();
    for (const p of await store.listProducts()) {
      counts[p.seller] = (counts[p.seller] || 0) + 1;
      const c = (listingCounts[p.seller] ||= { live: 0, review: 0, rejected: 0 });
      const rv = reviewOf(p);
      if (rv === 'pending') c.review += 1; else if (rv === 'rejected') c.rejected += 1; else if (listed(p, staffList)) c.live += 1;
    }
    const anySeller = Object.values(staffList).some(r => r.role === ROLES.seller);
    const sales = anySeller ? await sellerSales() : {};
    const perf = anySeller ? await storePerformance() : {};
    const s = await settings();
    return Object.entries(staffList)
      .filter(([, r]) => r.role !== ROLES.manager && r.role !== ROLES.rider) // the admin team and riders are listed on their own
      .map(([user, r]) => ({
        user, portal: r.role === ROLES.owner ? 'admin' : 'vendor', seller: r.role === ROLES.seller, createdAt: r.createdAt || null,
        ...(r.role === ROLES.seller ? { ...accountView(r), products: counts[user] || 0, listings: listingCounts[user] || { live: 0, review: 0, rejected: 0 },
          fee: feeView(r, s), status: sellerStatus(r), statusNote: r.statusNote || '',
          money: moneyOf(r, sales[user]), payouts: (r.payouts || []).slice(0, 10),
          perf: perf[user] || null } : {}),
      }))
      .sort((a, b) => a.portal.localeCompare(b.portal) || a.seller - b.seller || a.user.localeCompare(b.user));
  }

  // ---------- the accept timer: a store has acceptMins to accept a new order, or its items move to the next store ----------
  const acceptMinsOf = s => (Number.isInteger(s?.acceptMins) ? s.acceptMins : 5);
  const placedAt = o => o.timeline.find(t => t.status === 'placed')?.at || null;
  const acceptedBy = (o, user) => o.accepted?.[user] || o.ready?.[user] || o.handoffs?.[user]?.at || (o.handoffs?.[user] ? o.createdAt : null) || null;
  function acceptDeadline(o, user) {
    const at = placedAt(o);
    const mins = acceptMinsOf(settingsCache);
    if (!at || !mins || user === SHOP_SELLER || acceptedBy(o, user) || o.status !== 'placed') return null;
    return new Date(Date.parse(at) + mins * 60000).toISOString();
  }
  let settingsCache = null;

  /** Moves one store's items in an order to the next nearest store that has them in stock; returns how many moved. */
  async function reroutePart(o, user, why) {
    await freshProducts();
    const area = catalog.areas.get(o.address.areaId);
    const skip = new Set([...(o.declined || []), user]);
    if (!o.declined?.includes(user)) (o.declined ||= []).push(user);
    let moved = 0;
    const out = new Set(Object.keys(await store.outOfStock()));
    for (const item of o.items) {
      if (item.seller !== user || item.qty <= 0) continue;
      const p = catalog.products.get(item.id) || await store.getProduct(item.id);
      const key = p ? M.groupOf(p) : null;
      const offer = key && area ? market.offerFor(key, area, out, skip) : null;
      if (!offer || !offer.inStock) continue;
      await moveStock([item], 1, { reason: `Moved to another store (${why})`, order: o.id });
      (o.reroutes ||= []).push({ at: new Date().toISOString(), item: item.name, from: user, fromName: item.sellerName || user,
        to: offer.p.seller, toName: offer.p.sellerName || offer.p.seller, why });
      Object.assign(item, { id: offer.p.id, seller: offer.p.seller, sellerName: offer.p.sellerName });
      if (item.seller !== SHOP_SELLER) item.commissionPct = pctFor(item.price, storeCommission(item.seller, commissionOf(await settings())));
      else delete item.commissionPct;
      await moveStock([item], -1, { reason: 'Sold (moved from another store)', order: o.id });
      moved += 1;
    }
    o.delivery.stores = [...new Set(o.items.filter(i => i.qty > 0).map(i => i.seller))].map(u => ({ user: u, name: o.items.find(i => i.seller === u).sellerName || u,
      km: area ? market.reach(u, area).km : 0 }));
    if (o.items.some(i => i.seller === user && i.qty > 0)) (o.late ||= {})[user] = new Date().toISOString(); // nobody else has it: the admin calls the store
    return moved;
  }

  /** Looks at new orders (at most every 20 seconds) and moves the parts no store accepted in time. */
  async function rerouteLate(force = false) {
    settingsCache = await settings();
    const mins = acceptMinsOf(settingsCache);
    if (!mins) return;
    if (!force && config.rerouteLookSec > 0 && await store.hit('reroute-look', config.rerouteLookSec) > 1) return;
    const now = Date.now();
    for (const o of await store.openOrders()) {
      if (o.status !== 'placed') continue;
      const at = placedAt(o);
      if (!at || now - Date.parse(at) < mins * 60000) continue;
      let changed = false;
      for (const user of new Set(o.items.filter(i => i.qty > 0).map(i => i.seller))) {
        if (user === SHOP_SELLER || acceptedBy(o, user) || o.late?.[user]) continue;
        await reroutePart(o, user, 'not accepted in time');
        changed = true;
      }
      if (changed) { await announceOrder(o); await store.putOrder(o); }
    }
  }

  /** Stores map: every store with a location, its radius and status; and the areas asking for Kripfresh. */
  route('GET', '/api/staff/stores-map', async () => {
    await freshProducts(true);
    const s = await settings();
    const staff = await store.listStaff();
    const counts = {};
    for (const p of catalog.products.values()) counts[p.seller] = (counts[p.seller] || 0) + 1;
    const stores = Object.entries(staff).filter(([, r]) => r.role === ROLES.seller && sellerStatus(r) === 'approved')
      .map(([user, r]) => ({ user, name: r.shopName || user, geo: r.geo || null, paused: Boolean(r.paused), openNow: M.isOpen(r),
        hours: M.validHours(r.hours), products: counts[user] || 0 }));
    const asks = {};
    for (const e of await store.listEntries('demand', 5000)) asks[e.areaId] = (asks[e.areaId] || 0) + 1;
    const demand = Object.entries(asks).map(([id, n]) => {
      const a = catalog.areas.get(id);
      return a && Number.isFinite(a.lat) ? { area: a.name, lat: a.lat, lon: a.lon, asks: n } : null;
    }).filter(Boolean);
    const shop = Number.isFinite(s.pickup?.lat) ? { name: s.pickup.name || 'Kripfresh', lat: s.pickup.lat, lon: s.pickup.lon, products: counts[SHOP_SELLER] || 0 } : null;
    return { radiusKm: radiusOf(s), roadFactor: M.ROAD_FACTOR, shop, stores, demand };
  }, { staff: 'owner' });

  route('GET', '/api/staff/demand', async () => {
    const by = {};
    for (const e of await store.listEntries('demand', 5000)) {
      const a = (by[e.areaId] ||= { areaId: e.areaId, area: e.area, asks: 0, phones: [], last: e.at });
      a.asks += 1;
      if (e.phone && !a.phones.includes(e.phone) && a.phones.length < 50) a.phones.push(e.phone);
      if (e.at > a.last) a.last = e.at;
    }
    await freshProducts();
    const areas = Object.values(by).map(a => {
      const area = catalog.areas.get(a.areaId);
      return { ...a, stores: area ? market.storesFor(area).stores : 0 };
    });
    return { areas: areas.sort((a, b) => b.asks - a.asks) };
  }, { staff: 'owner' });

  route('GET', '/api/staff/users', async () => ({ users: await accounts(), mps: mps.on, commission: commissionText(commissionOf(await settings())),
    review: (await store.listProducts()).filter(p => p.seller !== SHOP_SELLER && reviewOf(p) === 'pending').length }), { staff: 'owner' });

  route('POST', '/api/staff/users', async ({ body, staff }) => {
    const user = String(body.username || '').trim().toLowerCase();
    if (!USERNAME.test(user)) throw new HttpError(400, 'Use 3 to 30 letters, numbers, dots, dashes or underscores for the username');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
    const made = await store.addStaff(user, {
      role: ROLES.shop, ...hashPassword(String(body.password)), createdAt: new Date().toISOString(), createdBy: staff.user,
    });
    if (!made) throw new HttpError(409, 'That username is already taken');
    return [201, { users: await accounts() }];
  }, { staff: 'owner' });

  route('DELETE', '/api/staff/users/:user', async ({ params }) => {
    const user = params.user;
    const record = USERNAME.test(user) ? await store.getStaff(user) : null;
    if (!record) throw new HttpError(404, 'No such account');
    if (record.role === ROLES.owner) throw new HttpError(400, 'The admin account cannot be removed');
    if (record.role === ROLES.seller) { // a removed seller's products leave the shop too
      for (const p of await store.listProducts()) if (p.seller === user) await store.deleteProduct(p.id);
      await freshProducts(true);
    }
    await store.deleteStaff(user);
    await sessions.endAllFor(user);
    return { users: await accounts() };
  }, { staff: 'owner' });

  route('GET', '/api/staff/links', ({ req }) => ({
    shop: siteUrl('shop', req), admin: siteUrl('admin', req), vendor: siteUrl('vendor', req), rider: siteUrl('rider', req),
    sellerPage: siteUrl('shop', req) ? siteUrl('shop', req) + '/seller' : null,
  }), { staff: 'owner' });

  route('GET', '/api/staff/report', async ({ query }) => {
    const days = Math.min(90, Math.max(1, Number(query.get('days')) || 7));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const list = (await store.ordersSince(since)).filter(o => o.status !== 'cancelled' && o.status !== 'awaiting_payment');
    const sum = f => P.round2(list.reduce((s, o) => s + f(o), 0));
    return {
      days, orders: list.length,
      sales: sum(o => o.merchandise), discounts: sum(o => o.discount?.total || 0), deliveryCharges: sum(o => o.delivery.charge),
      deliveryCosts: sum(o => o.delivery.courierCost),
      deliveryContribution: sum(o => o.delivery.charge - o.delivery.courierCost),
      freeDeliveries: list.filter(o => o.delivery.free).length,
      cashToCollect: sum(o => (o.payment.method === 'cod' && o.payment.status === 'cod_due' ? o.total : 0)),
    };
  }, { staff: 'owner' });

  // ---------- admin: dashboard ----------
  route('GET', '/api/staff/dashboard', async () => {
    const dayStart = new Date(`${OF.todayIST()}T00:00:00+05:30`).toISOString();
    const week = new Date(Date.now() - 7 * 864e5).toISOString();
    const counted = o => o.status !== 'cancelled' && o.status !== 'awaiting_payment';
    const recent = (await store.ordersSince(week)).filter(counted);
    const today = recent.filter(o => o.createdAt >= dayStart);
    const open = await store.openOrders();
    const staffList = await store.listStaff();
    const sellers = Object.values(staffList).filter(r => r.role === ROLES.seller);
    const products = await store.listProducts();
    const sum = (list, f) => P.round2(list.reduce((s, o) => s + f(o), 0));
    const byDay = {};
    for (let i = 6; i >= 0; i--) byDay[OF.todayIST(Date.now() - i * 864e5)] = { orders: 0, sales: 0 };
    for (const o of recent) {
      const d = byDay[OF.todayIST(Date.parse(o.createdAt))];
      if (d) { d.orders += 1; d.sales = P.round2(d.sales + o.merchandise); }
    }
    const status = {};
    for (const o of open) status[o.status] = (status[o.status] || 0) + 1;
    const s = await settings();
    return {
      today: { orders: today.length, sales: sum(today, o => o.merchandise), discounts: sum(today, o => o.discount?.total || 0) },
      week: { orders: recent.length, sales: sum(recent, o => o.merchandise),
        avgOrder: recent.length ? P.round2(sum(recent, o => o.merchandise) / recent.length) : 0 },
      days: Object.entries(byDay).map(([day, v]) => ({ day, ...v })),
      open: { total: open.filter(o => o.status !== 'awaiting_payment').length, byStatus: status },
      sellers: { total: sellers.length, pending: sellers.filter(r => sellerStatus(r) === 'pending').length },
      review: products.filter(p => p.seller !== SHOP_SELLER && reviewOf(p) === 'pending').length,
      lowStock: products.filter(p => p.stock !== null && p.stock !== undefined && p.stock <= 5).length,
      outOfStock: (await outIds()).length,
      cashToCollect: sum(open, o => (o.payment.method === 'cod' && o.payment.status === 'cod_due' ? o.total : 0)),
      festival: OF.activeFestival(s.festivals)?.name || null,
      recentOrders: (await store.recentOrders(6)).map(o => ({ id: o.id, createdAt: o.createdAt, status: o.status,
        statusLabel: O.LABELS[o.status], customer: o.customer.name, total: o.total, items: o.items.filter(i => i.qty > 0).length })),
    };
  }, { staff: 'owner' });

  // ---------- admin: customers (from their orders) ----------
  route('GET', '/api/staff/customers', async () => {
    const people = new Map();
    for (const o of await store.recentOrders(5000)) {
      const key = o.customer.phone;
      const c = people.get(key) || { phone: key, name: o.customer.name, email: o.customer.email || '', orders: 0, cancelled: 0, spent: 0,
        firstOrder: o.createdAt, lastOrder: o.createdAt, area: o.address.areaName || '', lastOrderId: o.id };
      if (o.createdAt > c.lastOrder) Object.assign(c, { lastOrder: o.createdAt, name: o.customer.name, area: o.address.areaName || c.area, lastOrderId: o.id });
      if (o.createdAt < c.firstOrder) c.firstOrder = o.createdAt;
      if (o.status === 'cancelled') c.cancelled += 1;
      else if (o.status !== 'awaiting_payment') { c.orders += 1; c.spent = P.round2(c.spent + o.total); }
      if (!c.email && o.customer.email) c.email = o.customer.email;
      people.set(key, c);
    }
    const customers = [...people.values()].sort((a, b) => b.lastOrder.localeCompare(a.lastOrder));
    return { customers, total: customers.length, repeat: customers.filter(c => c.orders > 1).length };
  }, { staff: 'owner' });

  // ---------- admin: marketing and the shop's details ----------
  const tabOk = t => t === 'offers' || catalog.deptIndex.has(t) || (t.startsWith('offers:') && catalog.deptIndex.has(t.slice(7)));
  async function marketing() {
    const s = await settings();
    const coupons = await Promise.all((s.coupons || []).map(async c => ({ ...c, uses: await store.getCount(`coupon:${c.code}`) })));
    return { coupons, festivals: s.festivals || [], tiles: s.tiles || [], storefront: s.storefront || {}, content: OF.shopText(s.content), roadmap: s.roadmap || [],
      activeFestival: OF.activeFestival(s.festivals)?.id || null, today: OF.todayIST(),
      seasons: FEST.calendar(s.seasons || {}), seasonSettings: FEST.validSeasons(s.seasons || {}),
      departments: catalog.departments.map(d => ({ id: d.id, name: d.name })) };
  }
  route('GET', '/api/staff/marketing', () => marketing(), { staff: 'owner' });
  const MARKETING = {
    coupons: b => OF.validCoupons(b.coupons),
    festivals: b => OF.validFestivals(b.festivals),
    tiles: b => OF.validTiles(b.tiles, tabOk),
    storefront: b => OF.validStorefront(b.storefront),
    content: b => OF.validShopText(b.content),
    roadmap: b => OF.validRoadmap(b.roadmap),
    seasons: b => FEST.validSeasons(b.seasons),
  };
  for (const [key, check] of Object.entries(MARKETING)) {
    route('PUT', `/api/staff/${key}`, async ({ body }) => {
      const value = check(body || {});
      await saveSettings({ ...await store.getSettings(), [key]: value });
      return marketing();
    }, { staff: 'owner', maxBody: 256 * 1024 });
  }

  // ---------- admin: add or update the shop's products from a spreadsheet (CSV) ----------
  route('POST', '/api/staff/products/import', async ({ body, staff }) => {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw new HttpError(400, 'The file has no product rows');
    if (rows.length > 2000) throw new HttpError(400, 'Up to 2,000 rows at a time');
    const deptByName = new Map(catalog.departments.flatMap(d => [[d.id.toLowerCase(), d.id], [d.name.toLowerCase(), d.id]]));
    const mine = (await store.listProducts()).filter(p => p.seller === SHOP_SELLER);
    const byId = new Map(mine.map(p => [p.id, p]));
    const byName = new Map(mine.map(p => [p.name.toLowerCase(), p]));
    const result = { added: 0, updated: 0, noPhoto: 0, errors: [] };
    const now = new Date().toISOString();
    for (const [i, raw] of rows.entries()) {
      const row = Object.fromEntries(Object.entries(raw || {}).map(([k, v]) => [String(k).trim().toLowerCase(), String(v ?? '').trim()]));
      try {
        const old = byId.get(row.id) || byName.get((row.name || '').toLowerCase().replace(/\s+/g, ' '));
        const dept = row.category ? deptByName.get(row.category.toLowerCase()) : old?.dept;
        if (row.category && !dept) throw new HttpError(400, `Unknown category "${row.category}"`);
        const sameName = old && row.name && row.name.toLowerCase() === old.name.toLowerCase();
        const input = { name: sameName ? old.name : row.name || old?.name, dept, price: row.price || old?.price, size: row.size };
        if (row.mrp !== undefined) input.mrp = row.mrp;
        if (row.stock !== undefined) input.stock = row.stock === '' ? null : row.stock;
        if (row.kg !== undefined) input.kg = /^(1|y|yes|true)$/i.test(row.kg);
        for (const k of ['brand', 'description']) if (row[k] !== undefined) input[k] = row[k];
        const fields = productFields(input, old || {});
        let img = old?.img;
        if (row.image) {
          if (!/^https:\/\/[^\s"'<>]{4,500}$/.test(row.image)) throw new HttpError(400, 'The image must be an https:// link');
          img = row.image;
        }
        const p = old ? { ...old, ...fields, updatedAt: now } : { id: 'p' + crypto.randomBytes(5).toString('hex'), seller: SHOP_SELLER,
          sellerName: 'Kripfresh', ...fields, createdAt: now, updatedAt: now };
        if (img && !p.photo) p.img = img;
        await store.putProduct(p);
        byId.set(p.id, p);
        byName.set(p.name.toLowerCase(), p);
        if (old) result.updated += 1; else result.added += 1;
        if (!imageOf(p)) result.noPhoto += 1;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        if (result.errors.length < 100) result.errors.push({ row: i + 2, name: row.name || '', error: e.message });
      }
    }
    await freshProducts(true);
    void staff;
    return result;
  }, { staff: 'owner', maxBody: 4 * 1024 * 1024 });

  // ---------- admin: audit log (who changed what) ----------
  const ACTIONS = [
    [/^POST \/api\/staff\/login$/, 'Signed in'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/pack$/, 'Packed order $1'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/items$/, 'Changed items in order $1'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/out-for-delivery$/, 'Sent order $1 out for delivery'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/delivered$/, 'Marked order $1 delivered'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/cash-collected$/, 'Collected cash for order $1'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/cancel$/, 'Cancelled order $1'],
    [/^PUT \/api\/staff\/stock$/, 'Changed stock'],
    [/^POST \/api\/staff\/products\/import$/, 'Imported products from a CSV file'],
    [/^POST \/api\/staff\/products\/delete$/, 'Deleted products'],
    [/^POST \/api\/staff\/products\/([^/]+)\/review$/, 'Reviewed listing $1'],
    [/^POST \/api\/staff\/products$/, 'Added a product'],
    [/^PUT \/api\/staff\/products\/([^/]+)$/, 'Edited product $1'],
    [/^DELETE \/api\/staff\/products\/([^/]+)$/, 'Removed product $1'],
    [/^POST \/api\/staff\/sellers\/([^/]+)\/status$/, 'Changed the status of seller $1'],
    [/^POST \/api\/staff\/sellers\/([^/]+)\/payouts$/, 'Recorded a payout to seller $1'],
    [/^POST \/api\/staff\/sellers\/([^/]+)\/fee$/, 'Changed the fee of seller $1'],
    [/^PUT \/api\/staff\/commission$/, 'Changed the commission'],
    [/^PUT \/api\/staff\/settings$/, 'Changed delivery and charges'],
    [/^POST \/api\/staff\/password$/, 'Changed a password'],
    [/^POST \/api\/staff\/users$/, 'Added a staff account'],
    [/^DELETE \/api\/staff\/users\/([^/]+)$/, 'Removed account $1'],
    [/^PUT \/api\/staff\/coupons$/, 'Changed coupons'],
    [/^PUT \/api\/staff\/festivals$/, 'Changed festival offers'],
    [/^PUT \/api\/staff\/seasons$/, 'Changed the festival look'],
    [/^PUT \/api\/staff\/tiles$/, 'Changed offer tiles'],
    [/^PUT \/api\/staff\/storefront$/, 'Changed the store details and footer'],
    [/^PUT \/api\/staff\/content$/, 'Changed the shop text (banner, bottom bar, help page or policies)'],
    [/^POST \/api\/staff\/orders\/([^/]+)\/refunded$/, 'Marked the refund on $1 as paid'],
    [/^POST \/api\/staff\/customers\/(\d+)\/notes$/, 'Changed the notes on customer $1'],
    [/^POST \/api\/staff\/stock\/adjust$/, 'Adjusted stock'],
    [/^PUT \/api\/staff\/stock\/threshold$/, 'Changed the low-stock level'],
    [/^POST \/api\/staff\/security\/password$/, 'Changed their own password'],
    [/^POST \/api\/staff\/security\/mfa\/confirm$/, 'Turned on two-step sign-in'],
    [/^POST \/api\/staff\/security\/mfa\/off$/, 'Turned off two-step sign-in'],
    [/^POST \/api\/staff\/team$/, 'Added a team member'],
    [/^PUT \/api\/staff\/team\/(.+)$/, 'Changed team member $1'],
    [/^DELETE \/api\/staff\/team\/(.+)$/, 'Removed team member $1'],
    [/^POST \/api\/staff\/security\/mfa\/start$/, 'Started setting up two-step sign-in'],
    [/^POST \/api\/staff\/notifications\/seen$/, 'Read the notifications'],
    [/^PUT \/api\/staff\/roadmap$/, 'Changed the roadmap'],
    [/^POST \/api\/staff\/mps\/sync$/, 'Synced Madhuram Pazhamudhir Solai products'],
    [/^PUT \/api\/staff\/sellers\/(.+)\/location$/, 'Set the shop location of seller $1'],
    [/^POST \/api\/staff\/mps\/seller$/, 'Moved Madhuram Pazhamudhir Solai products to another seller account'],
  ];
  function audit(staff, site, method, pathname) {
    const key = `${method} ${pathname}`;
    const hit = ACTIONS.find(([re]) => re.test(key));
    if (!hit && !pathname.startsWith('/api/staff/')) return; // sellers' own changes are not logged
    const what = hit ? key.replace(hit[0], hit[1]) : key;
    store.addLog({ at: new Date().toISOString(), user: staff.user, role: staff.role, site, what })
      .catch(e => log(`[krip] audit log: ${e.message}`));
  }
  route('GET', '/api/staff/audit', async ({ query }) => ({
    entries: await store.listLog(Math.min(1000, Math.max(1, Number(query.get('limit')) || 300))),
  }), { staff: 'owner' });

  // ---------- admin: dashboard for a period, compared with the period before ----------
  const lowLimit = s => (Number.isFinite(s.lowStock) ? s.lowStock : 5);
  const deptName = id => catalog.departments.find(d => d.id === catalog.products.get(id)?.dept)?.name || '';
  async function needsAttention(perms) {
    const can = a => perms.includes('all') || perms.includes(a);
    const out = [];
    if (can('orders')) {
      const open = await store.openOrders();
      const n = st => open.filter(o => st.includes(o.status)).length;
      out.push({ key: 'toPack', label: 'Orders to pack', n: n(['placed']), go: 'orders' },
        { key: 'toSend', label: 'Packed, waiting for a rider', n: n(['packed']), go: 'orders' },
        { key: 'onWay', label: 'Out for delivery', n: n(O.OUT_FOR_DELIVERY), go: 'orders', tone: 'ok' },
        { key: 'unpaid', label: 'Waiting for online payment', n: n(['awaiting_payment']), go: 'orders', tone: 'ok' },
        { key: 'cod', label: 'Cash to collect', n: open.filter(o => o.payment.method === 'cod' && o.payment.status === 'cod_due').length, go: 'orders' });
      const recent = await store.recentOrders(500);
      out.push({ key: 'refunds', label: 'Refunds to pay', n: recent.filter(o => o.payment.status === 'refund_due' || (o.payment.refundDue && !o.payment.refundedAt)).length, go: 'orders', tone: 'bad' });
    }
    if (can('inventory')) {
      const limit = lowLimit(await settings());
      const products = await store.listProducts();
      out.push({ key: 'low', label: `Low stock (${limit} or fewer)`, n: products.filter(p => p.stock !== null && p.stock !== undefined && p.stock > 0 && p.stock <= limit).length, go: 'stock' },
        { key: 'out', label: 'Out of stock', n: (await outIds()).length, go: 'stock' });
    }
    if (can('sellers')) {
      const staffList = await store.listStaff();
      out.push({ key: 'sellers', label: 'Sellers waiting for approval', n: Object.values(staffList).filter(r => r.role === ROLES.seller && sellerStatus(r) === 'pending').length, go: 'vendors' },
        { key: 'review', label: 'Listings to review', n: (await store.listProducts()).filter(p => p.seller !== SHOP_SELLER && reviewOf(p) === 'pending').length, go: 'review' });
    }
    return out;
  }
  route('GET', '/api/staff/insights', async ({ query, staff }) => {
    const days = [7, 30, 90].includes(Number(query.get('days'))) ? Number(query.get('days')) : 30;
    const now = Date.now();
    const to = new Date(now).toISOString();
    const from = new Date(now - days * 864e5).toISOString();
    const prevFrom = new Date(now - 2 * days * 864e5).toISOString();
    const all = await store.recentOrders(5000);
    const phonesBefore = at => new Set(all.filter(o => o.createdAt < at && I.counted(o)).map(o => o.customer.phone));
    const cur = I.kpis(all, from, to, phonesBefore(from));
    const prev = I.kpis(all, prevFrom, from, phonesBefore(prevFrom));
    const perms = staff.perms || ['all'];
    return {
      days, cur, prev,
      change: Object.fromEntries(Object.keys(cur).map(k => [k, I.change(cur[k], prev[k])])),
      ...I.breakdowns(all, from, to, deptName, days),
      attention: await needsAttention(perms),
      recentOrders: all.slice(0, 6).map(o => ({ id: o.id, createdAt: o.createdAt, status: o.status, statusLabel: O.LABELS[o.status],
        customer: o.customer.name, total: o.total })),
    };
  }, { staff: 'owner' });

  // ---------- admin: notifications (worked out from live data, so they cannot go stale) ----------
  // Store discounts
  function validPromo(body, mine) {
    const pct = Number(body.pct);
    if (!(Number.isInteger(pct) && pct >= 5 && pct <= 50)) throw new HttpError(400, 'Discount: a whole number from 5 to 50 %');
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const today = OF.todayIST();
    const from = String(body.from || today);
    const to = String(body.to || '');
    if (!DAY.test(from) || !DAY.test(to)) throw new HttpError(400, 'Choose the first and last day of the discount');
    if (from < today) throw new HttpError(400, 'The discount cannot start in the past');
    if (to < from) throw new HttpError(400, 'The last day must be on or after the first day');
    if ((Date.parse(to) - Date.parse(from)) / 864e5 > 30) throw new HttpError(400, 'A discount can run for up to 31 days');
    const all = body.all === true;
    const own = new Set(mine.map(p => p.id));
    const ids = all ? [] : [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))].filter(id => own.has(id));
    if (!all && !ids.length) throw new HttpError(400, 'Choose the products, or "All my products"');
    const title = String(body.title || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60);
    return { pct, from, to, all, ids: ids.slice(0, 2000), title };
  }
  route('GET', '/api/seller/promos', async ({ staff }) => ({
    promos: (await promoList()).filter(x => x.seller === staff.user).map(promoView),
  }), { staff: 'seller' });
  route('POST', '/api/seller/promos', async ({ body, staff }) => {
    const me = await store.getStaff(staff.user);
    if (sellerStatus(me) !== 'approved') throw new HttpError(403, 'Your shop must be approved before it can run discounts');
    const mine = (await store.listProducts()).filter(p => p.seller === staff.user);
    const p = validPromo(body, mine);
    const list = await promoList();
    if (list.filter(x => x.seller === staff.user && ['pending', 'approved'].includes(x.status) && x.to >= OF.todayIST()).length >= 10) throw new HttpError(409, 'You can have up to 10 discounts at a time. Stop one first.');
    const promo = { id: crypto.randomBytes(5).toString('hex'), seller: staff.user, shopName: me.shopName || staff.user, ...p, status: 'pending', createdAt: new Date().toISOString() };
    list.unshift(promo);
    await savePromos(list);
    return { promo: promoView(promo) };
  }, { staff: 'seller' });
  route('POST', '/api/seller/promos/:id/stop', async ({ params, staff }) => {
    const list = await promoList();
    const x = list.find(p => p.id === params.id && p.seller === staff.user);
    if (!x) throw new HttpError(404, 'No such discount');
    x.status = 'stopped'; x.stoppedAt = new Date().toISOString();
    await savePromos(list);
    productsAt = 0;
    return { promo: promoView(x) };
  }, { staff: 'seller' });
  route('GET', '/api/staff/promos', async () => {
    const names = Object.fromEntries((await store.listProducts()).map(p => [p.id, p.name]));
    return { promos: (await promoList()).slice(0, 100).map(x => ({ ...promoView(x), names: x.all ? [] : (x.ids || []).slice(0, 12).map(id => names[id] || id) })) };
  }, { staff: 'owner' });
  route('POST', '/api/staff/promos/:id/decide', async ({ params, body, staff }) => {
    const list = await promoList();
    const x = list.find(p => p.id === params.id);
    if (!x) throw new HttpError(404, 'No such discount');
    const to = body.status;
    if (!['approved', 'rejected', 'stopped'].includes(to)) throw new HttpError(400, 'Approve, reject or stop');
    if (to !== 'stopped' && x.status !== 'pending') throw new HttpError(409, 'This discount was already decided');
    x.status = to; x.decidedBy = staff.user; x.decidedAt = new Date().toISOString();
    if (body.note) x.note = String(body.note).slice(0, 200);
    await savePromos(list);
    productsAt = 0;
    return { promo: promoView(x) };
  }, { staff: 'owner' });

  // Monthly accounts: money in and out for one month, for the owner's books.
  async function monthlyAccounts(month) {
    const from = new Date(`${month}-01T00:00:00+05:30`);
    const next = new Date(from); next.setUTCMonth(next.getUTCMonth() + 1);
    const [a, b] = [from.toISOString(), next.toISOString()];
    const inMonth = at => at && at >= a && at < b;
    const all = (await store.ordersSince(new Date(Date.parse(a) - 62 * 864e5).toISOString()));
    const placed = all.filter(o => inMonth(o.createdAt) && o.status !== 'awaiting_payment');
    const live = placed.filter(I.counted);
    const delivered = live.filter(o => o.status === 'delivered');
    const sum = (list, f) => P.round2(list.reduce((s, o) => s + (Number(f(o)) || 0), 0));
    let storeSales = 0, commission = 0, ownSales = 0;
    const byStore = {};
    for (const o of delivered) for (const i of o.items.filter(x => x.qty > 0)) {
      if (i.seller && i.seller !== SHOP_SELLER) {
        const c = lineCommission(i);
        storeSales += i.total; commission += c;
        const s = (byStore[i.sellerName || i.seller] ||= { name: i.sellerName || i.seller, sales: 0, commission: 0 });
        s.sales = P.round2(s.sales + i.total); s.commission = P.round2(s.commission + c);
      } else ownSales += i.total;
    }
    const staff = await store.listStaff();
    const paidIn = role => P.round2(Object.values(staff).filter(r => r.role === role).flatMap(r => r.payouts || []).filter(p => inMonth(p.at)).reduce((s, p) => s + p.amount, 0));
    const refunded = all.filter(o => inMonth(o.payment?.refundedAt));
    const delivery = sum(delivered, o => o.delivery?.charge);
    const discounts = sum(delivered, o => o.discount?.total);
    const riderPay = sum(delivered, o => o.riderPay);
    return {
      month, orders: live.length, cancelled: placed.length - live.length, delivered: delivered.length,
      itemSales: sum(delivered, o => o.merchandise), delivery, tips: sum(delivered, o => o.tip), discounts, walletUsed: sum(delivered, o => o.walletUsed),
      collectedOnline: sum(delivered.filter(o => o.payment.method === 'online'), o => o.total), collectedCash: sum(delivered.filter(o => o.payment.method === 'cod' && !o.payment.wallet), o => o.total),
      storeSales: P.round2(storeSales), commission: P.round2(commission), ownSales: P.round2(ownSales), storesEarned: P.round2(storeSales - commission),
      storePayouts: paidIn(ROLES.seller), riderPay, riderPayouts: paidIn(ROLES.rider),
      refunds: { count: refunded.length, amount: sum(refunded, o => (o.payment.status === 'refunded' ? o.total : o.payment.refundDue)), wallet: refunded.filter(o => o.payment.refundRef === 'Kripfresh wallet').length },
      kripfresh: P.round2(commission + delivery - discounts - riderPay),
      stores: Object.values(byStore).sort((x, y) => y.sales - x.sales),
    };
  }
  const monthOf = q => { const m = String(q.get('month') || OF.todayIST().slice(0, 7)); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new HttpError(400, 'Month as YYYY-MM'); return m; };
  route('GET', '/api/staff/reports/monthly', async ({ query }) => ({ accounts: await monthlyAccounts(monthOf(query)) }), { staff: 'owner' });
  route('GET', '/api/staff/reports/monthly.csv', async ({ query }) => {
    const r = await monthlyAccounts(monthOf(query));
    const rows = [['Kripfresh monthly accounts', r.month], [],
      ['Orders placed', r.orders], ['Cancelled', r.cancelled], ['Delivered', r.delivered], [],
      ['Item sales (delivered)', r.itemSales], ['Delivery charges', r.delivery], ['Tips', r.tips], ['Discounts given', r.discounts], ['Paid from customer wallets', r.walletUsed],
      ['Collected online', r.collectedOnline], ['Collected in cash', r.collectedCash], [],
      ['Stores\' sales', r.storeSales], ['Commission earned', r.commission], ['Stores earned (after commission)', r.storesEarned], ['Paid to stores this month', r.storePayouts],
      ['Kripfresh\'s own products sold', r.ownSales], [],
      ['Rider pay earned', r.riderPay], ['Paid to riders this month', r.riderPayouts], [],
      ['Refunds', r.refunds.count], ['Refund amount', r.refunds.amount], [],
      ['Kripfresh earnings (commission + delivery charges - discounts - rider pay)', r.kripfresh], [],
      ['Store', 'Sales', 'Commission'], ...r.stores.map(s => [s.name, s.sales, s.commission])];
    return csvReply(rows, `kripfresh-accounts-${r.month}.csv`);
  }, { staff: 'owner' });

  // Daily report: one day's orders, sales and stores, for the owner each morning.
  async function dailyReport(day) {
    const from = new Date(`${day}T00:00:00+05:30`).toISOString();
    const to = new Date(Date.parse(from) + 864e5).toISOString();
    const all = (await store.ordersSince(from)).filter(o => o.createdAt < to && o.status !== 'awaiting_payment');
    const live = all.filter(I.counted);
    const sum = (list, f) => P.round2(list.reduce((s, o) => s + (Number(f(o)) || 0), 0));
    const before = new Set((await store.recentOrders(5000)).filter(o => o.createdAt < from && I.counted(o)).map(o => o.customer.phone));
    const stores = {};
    const items = {};
    for (const o of live) {
      for (const i of o.items.filter(x => x.qty > 0)) {
        const name = i.sellerName || 'Kripfresh';
        const s = (stores[name] ||= { name, orders: new Set(), sales: 0 });
        s.orders.add(o.id); s.sales = P.round2(s.sales + i.price * i.qty);
        const it = (items[i.id] ||= { name: i.name, qty: 0, sales: 0 });
        it.qty = P.round2(it.qty + i.qty); it.sales = P.round2(it.sales + i.price * i.qty);
      }
    }
    const riders = {};
    for (const o of all.filter(x => x.status === 'delivered' && x.rider)) { const n = o.rider.name || 'Delivery person'; riders[n] = (riders[n] || 0) + 1; }
    return {
      day, orders: live.length, cancelled: all.length - live.length, sales: sum(live, o => o.merchandise), total: sum(live, o => o.total + (o.walletUsed || 0)),
      delivery: sum(live, o => o.delivery?.charge), discounts: sum(live, o => o.discount?.total), wallet: sum(live, o => o.walletUsed),
      online: live.filter(o => o.payment.method === 'online').length, cod: live.filter(o => o.payment.method === 'cod' && !o.payment.wallet).length,
      delivered: all.filter(o => o.status === 'delivered').length,
      newCustomers: new Set(live.filter(o => !before.has(o.customer.phone)).map(o => o.customer.phone)).size,
      avgOrder: live.length ? P.round2(sum(live, o => o.merchandise) / live.length) : 0,
      problems: all.filter(o => o.problem).length,
      stores: Object.values(stores).map(s => ({ name: s.name, orders: s.orders.size, sales: s.sales })).sort((a, b) => b.sales - a.sales),
      top: Object.values(items).sort((a, b) => b.sales - a.sales).slice(0, 10),
      riders: Object.entries(riders).map(([name, n]) => ({ name, delivered: n })).sort((a, b) => b.delivered - a.delivered),
    };
  }
  const reportDay = q => { const d = String(q.get('day') || OF.todayIST(Date.now() - 864e5)); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'Day as YYYY-MM-DD'); return d; };
  route('GET', '/api/staff/reports/daily', async ({ query }) => ({ report: await dailyReport(reportDay(query)) }), { staff: 'owner' });
  route('GET', '/api/staff/reports/daily.csv', async ({ query }) => {
    const r = await dailyReport(reportDay(query));
    const rows = [['Kripfresh daily report', r.day], [],
      ['Orders', r.orders], ['Cancelled', r.cancelled], ['Delivered', r.delivered], ['Item sales', r.sales], ['Order value', r.total], ['Delivery charges', r.delivery],
      ['Discounts', r.discounts], ['Paid from wallet', r.wallet], ['Online orders', r.online], ['Cash orders', r.cod], ['New customers', r.newCustomers], ['Average order', r.avgOrder], ['Problems reported', r.problems], [],
      ['Store', 'Orders', 'Sales'], ...r.stores.map(s => [s.name, s.orders, s.sales]), [],
      ['Top product', 'Quantity', 'Sales'], ...r.top.map(t => [t.name, t.qty, t.sales]), [],
      ['Delivery person', 'Delivered'], ...r.riders.map(x => [x.name, x.delivered])];
    return csvReply(rows, `kripfresh-report-${r.day}.csv`);
  }, { staff: 'owner' });

  route('GET', '/api/staff/notifications', async ({ staff }) => {
    const me = await store.getStaff(staff.user);
    const perms = staff.role === ROLES.owner ? ['all'] : me?.perms || [];
    const can = a => perms.includes('all') || perms.includes(a);
    const seen = me?.notificationsSeenAt || '';
    const week = new Date(Date.now() - 7 * 864e5).toISOString();
    const n = [];
    if (can('orders')) {
      const recent = (await store.ordersSince(week)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      for (const o of recent.filter(x => x.status === 'placed').slice(0, 8)) {
        n.push({ id: `new-${o.id}`, title: `New order ${o.id}`, detail: `${o.customer.name} · ₹${Number(o.total).toFixed(2).replace(/\.00$/, '')} · ${o.payment.method === 'cod' ? 'Cash on delivery' : 'Paid online'}`, go: 'orders', q: o.id, at: o.createdAt, tone: 'info' });
      if (o.late && Object.keys(o.late).length && !FINAL.includes(o.status)) {
        n.push({ id: `late-${o.id}-${Object.keys(o.late).join(',')}`, title: `Store not answering: ${o.id}`,
          detail: `${Object.keys(o.late).join(', ')} has not accepted it and no other store has the items. Call the store.`, go: 'orders', q: o.id, at: Object.values(o.late)[0], tone: 'bad' });
      }
      }
      for (const o of recent.filter(x => x.problem?.status === 'open').slice(0, 8)) {
        n.push({ id: `problem-${o.id}`, title: `Problem reported: ${o.id}`, detail: `${O.PROBLEMS[o.problem.type]}${o.problem.note ? ` · “${o.problem.note.slice(0, 80)}”` : ''} · ${o.customer.name}`,
          go: 'orders', q: o.id, at: o.problem.at, tone: 'bad' });
      }
      for (const o of recent.filter(x => x.payment.lastError && x.status === 'awaiting_payment').slice(0, 5)) {
        n.push({ id: `fail-${o.id}`, title: `Payment failed: ${o.id}`, detail: `${o.customer.name} · ₹${o.total}`, go: 'orders', q: o.id, at: o.createdAt, tone: 'warn' });
      }
    }
    for (const a of (await needsAttention(perms)).filter(x => x.n && ['refunds', 'low', 'sellers', 'review'].includes(x.key))) {
      const day = new Date(Math.floor(Date.now() / 864e5) * 864e5).toISOString();
      n.push({ id: `${a.key}-${a.n}`, title: `${a.label}: ${a.n}`, detail: { refunds: 'Cancelled or changed orders paid online', low: 'Order more soon', sellers: 'New sellers to check', review: 'Seller products waiting for you' }[a.key],
        go: a.go, at: day, tone: a.key === 'refunds' ? 'bad' : 'warn' });
    }
    if (staff.role === ROLES.owner) {
      const waiting = Object.values(await store.listStaff()).filter(r => r.role === ROLES.rider && r.status === 'pending');
      if (waiting.length) n.push({ id: `riders-${waiting.length}`, title: `Riders waiting: ${waiting.length}`, detail: 'New riders registered. Check their details and approve them',
        go: 'staff', at: waiting.map(r => r.createdAt || '').sort().pop(), tone: 'warn' });
      for (const w of (await wantedList()).filter(x => x.inStockNow).slice(0, 10)) {
        n.push({ id: `back-${w.key}-${w.asks}`, title: `Back in stock: ${w.name}`,
          detail: `${w.asks} customer${w.asks === 1 ? '' : 's'} asked for it${w.phones.length ? `. Call ${w.phones.slice(0, 5).join(', ')}${w.phones.length > 5 ? ` and ${w.phones.length - 5} more` : ''}` : ''}`,
          go: 'stock', at: w.last, tone: 'info' });
      }
      const pend = (await promoList()).filter(x => x.status === 'pending');
      if (pend.length) n.push({ id: `promos-${pend.length}-${pend[0].id}`, title: `Store discount${pend.length === 1 ? '' : 's'} to approve: ${pend.length}`, detail: pend.slice(0, 3).map(x => `${x.shopName} ${x.pct}% off`).join(' · '), go: 'review', at: pend[0].createdAt, tone: 'warn' });
      const nowMins = (new Date().getUTCHours() * 60 + new Date().getUTCMinutes() + 330) % 1440;
      if (nowMins >= 7 * 60) {
        const y = OF.todayIST(Date.now() - 864e5);
        const rep = await dailyReport(y);
        if (rep.orders || rep.cancelled) n.push({ id: `report-${y}`, title: "Yesterday's report is ready", detail: `${rep.orders} order${rep.orders === 1 ? '' : 's'} · ₹${rep.sales.toLocaleString('en-IN')} item sales · ${rep.newCustomers} new customer${rep.newCustomers === 1 ? '' : 's'}`, go: 'dashboard', at: new Date(`${OF.todayIST()}T07:00:00+05:30`).toISOString(), tone: 'info' });
      }
      const asks = Object.values(await store.listStaff()).filter(r => r.role === ROLES.seller).flatMap(r => (r.payoutRequests || []).filter(q => q.status === 'pending').map(q => ({ ...q, shop: r.shopName })));
      if (asks.length) n.push({ id: `payreq-${asks.map(q => q.id).sort().join('')}`.slice(0, 80), title: `Payout requested: ${asks.length} store${asks.length === 1 ? '' : 's'}`,
        detail: `₹${P.round2(asks.reduce((s, q) => s + q.amount, 0)).toLocaleString('en-IN')} · ${asks.slice(0, 3).map(q => q.shop).join(', ')}`, go: 'payouts', at: asks[0].at, tone: 'warn' });
      const due = await payoutsDue();
      if (due.stores.length && due.reminder) {
        n.push({ id: `payouts-${due.week}`, title: `Weekly payouts: ${due.stores.length} store${due.stores.length === 1 ? '' : 's'} to pay`,
          detail: `₹${due.total.toLocaleString('en-IN')} due in all. Pay them and press "Done for this week"`, go: 'payouts', at: due.week, tone: 'warn' });
      }
      const fails = (await store.listEntries('logins', 200)).filter(e => e.outcome !== 'success' && e.site === 'admin' && Date.parse(e.at) > Date.now() - 864e5);
      if (fails.length >= 5) n.push({ id: `signin-${fails.length}`, title: `${fails.length} failed admin sign-ins in 24 hours`, detail: 'Check the sign-in history', go: 'security', at: fails[0].at, tone: 'bad' });
    }
    if (me && !me.mfa) n.push({ id: 'mfa', title: 'Turn on two-step sign-in', detail: 'A code from your phone keeps the admin portal safe even if your password leaks', go: 'security', at: me.createdAt || '', tone: 'warn', sticky: true });
    const items = n.sort((a, b) => b.at.localeCompare(a.at)).map(x => ({ ...x, unread: x.sticky || x.at > seen }));
    return { items, unread: items.filter(x => x.unread).length };
  }, { staff: 'owner' });
  /** Stores with a balance due, and whether this week's payout round is still to do (weeks start Monday, India time). */
  async function payoutsDue() {
    const ist = new Date(Date.now() + 5.5 * 36e5);
    const monday = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - ((ist.getUTCDay() + 6) % 7)) - 5.5 * 36e5).toISOString();
    const round = await store.kvGet('payout-round');
    const stores = (await accounts()).filter(u => u.seller && u.money.balance > 0)
      .map(u => ({ user: u.user, shopName: u.shopName, balance: u.money.balance, phone: u.phone }))
      .sort((a, b) => b.balance - a.balance);
    return { week: monday, round: round || null, reminder: !round || round < monday, stores, total: P.round2(stores.reduce((s, u) => s + u.balance, 0)) };
  }
  route('GET', '/api/staff/payouts/due', async () => payoutsDue(), { staff: 'owner' });
  route('POST', '/api/staff/payouts/round', async () => {
    await store.kvSet('payout-round', new Date().toISOString());
    return payoutsDue();
  }, { staff: 'owner' });

  route('POST', '/api/staff/notifications/seen', async ({ staff }) => {
    const me = await store.getStaff(staff.user);
    if (me) await store.putStaff(staff.user, { ...me, notificationsSeenAt: new Date().toISOString() });
    return { ok: true };
  }, { staff: 'owner' });

  // ---------- admin: search everything (orders, products, customers, sellers) ----------
  route('GET', '/api/staff/search', async ({ query, staff }) => {
    const q = String(query.get('q') || '').trim().toLowerCase();
    if (q.length < 2) return { orders: [], products: [], customers: [], sellers: [] };
    const perms = staff.perms || ['all'];
    const can = a => perms.includes('all') || perms.includes(a);
    const words = q.split(/\s+/);
    const hit = s => words.every(w => s.toLowerCase().includes(w));
    const all = can('orders') || can('customers') ? await store.recentOrders(5000) : [];
    const orders = can('orders') ? all.filter(o => hit(`${o.id} ${o.customer.name} ${o.customer.phone} ${o.address?.areaName || ''}`)).slice(0, 8)
      .map(o => ({ id: o.id, customer: o.customer.name, total: o.total, status: O.LABELS[o.status], createdAt: o.createdAt })) : [];
    const people = new Map();
    if (can('customers')) for (const o of all) if (!people.has(o.customer.phone) && hit(`${o.customer.name} ${o.customer.phone} ${o.customer.email || ''}`)) people.set(o.customer.phone, { phone: o.customer.phone, name: o.customer.name, area: o.address?.areaName || '' });
    const products = can('products') || can('inventory') ? (await store.listProducts()).filter(p => hit(`${p.name} ${p.brand || ''} ${p.id}`)).slice(0, 8)
      .map(p => ({ id: p.id, name: p.name, price: p.price, stock: p.stock ?? null, seller: p.sellerName || '' })) : [];
    const sellers = can('sellers') ? Object.entries(await store.listStaff()).filter(([u, r]) => r.role === ROLES.seller && hit(`${u} ${r.shopName || ''} ${r.phone || ''}`)).slice(0, 6)
      .map(([user, r]) => ({ user, shopName: r.shopName || user, status: sellerStatus(r) })) : [];
    return { orders, products, customers: [...people.values()].slice(0, 8), sellers };
  }, { staff: 'owner' });

  // ---------- admin: orders as a spreadsheet, refunds paid ----------
  route('POST', '/api/staff/orders/:id/refunded', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    const due = o.payment.status === 'refund_due' || (o.payment.refundDue && !o.payment.refundedAt);
    if (!due) throw new HttpError(409, 'No refund is due on this order');
    const amount = o.payment.status === 'refund_due' ? o.total : o.payment.refundDue;
    if (body.wallet) await walletMove(o.customer.phone, amount, 'Refund', { order: o.id, by: staff.user });
    if (o.payment.status === 'refund_due') o.payment.status = 'refunded';
    o.payment.refundedAt = new Date().toISOString();
    o.payment.refundedBy = staff.user;
    o.payment.refundRef = body.wallet ? 'Kripfresh wallet' : String(body.ref || '').trim().slice(0, 60);
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'owner' });

  route('POST', '/api/staff/orders/:id/problem/resolve', async ({ params, body, staff }) => {
    const o = await findOrder(params.id);
    if (!o.problem) throw new HttpError(404, 'No problem was reported on this order');
    let resolution = String(body.resolution ?? '').replace(/\s+/g, ' ').trim();
    const credit = P.round2(Number(body.credit) || 0);
    if (credit < 0 || credit > Math.max(o.total + (o.walletUsed || 0), 1)) throw new HttpError(400, 'The wallet credit can be up to the order total');
    if (!resolution && credit) resolution = `Added ₹${credit.toLocaleString('en-IN')} to your Kripfresh wallet`;
    if (!resolution) throw new HttpError(400, 'Say what you did (the customer sees it)');
    if (resolution.length > 300) throw new HttpError(400, 'Keep it under 300 characters');
    if (credit) await walletMove(o.customer.phone, credit, `For a problem with order ${o.id}`, { order: o.id, by: staff.user });
    Object.assign(o.problem, { status: 'resolved', resolution, resolvedAt: new Date().toISOString(), resolvedBy: staff.user });
    await store.putOrder(o);
    return { order: O.staffView(o, staff.role) };
  }, { staff: 'owner' });
  route('GET', '/api/staff/problems', async () => {
    const list = (await store.recentOrders(3000)).filter(o => o.problem)
      .sort((a, b) => (a.problem.status === 'open' ? 0 : 1) - (b.problem.status === 'open' ? 0 : 1) || b.problem.at.localeCompare(a.problem.at)).slice(0, 100);
    return { problems: list.map(o => ({ id: o.id, customer: o.customer.name, phone: o.customer.phone, area: o.address.areaName, total: o.total,
      stores: [...new Set(o.items.filter(i => (o.problem.items || []).includes(i.id)).map(i => i.sellerName || 'Kripfresh'))],
      itemNames: o.items.filter(i => (o.problem.items || []).includes(i.id)).map(i => i.name), ...O.problemView(o.problem) })) };
  }, { staff: 'owner' });

  // ---------- admin: one customer (orders and private notes) ----------
  route('GET', '/api/staff/customers/:phone', async ({ params }) => {
    const phone = String(params.phone).replace(/\D/g, '').slice(-10);
    const orders = (await store.recentOrders(5000)).filter(o => o.customer.phone === phone);
    if (!orders.length) throw new HttpError(404, 'No such customer');
    const live = orders.filter(I.counted);
    const note = await store.getFlag(`note:${phone}`);
    return {
      customer: { phone, name: orders[0].customer.name, email: orders.find(o => o.customer.email)?.customer.email || '',
        addresses: [...new Map(orders.map(o => [`${o.address.line}|${o.address.pin}`, `${o.address.line}, ${o.address.areaName} ${o.address.pin}`])).values()].slice(0, 5),
        orders: live.length, spent: P.round2(live.reduce((s, o) => s + o.total, 0)), cancelled: orders.filter(o => o.status === 'cancelled').length,
        avgOrder: live.length ? P.round2(live.reduce((s, o) => s + o.total, 0) / live.length) : 0,
        firstOrder: orders.at(-1).createdAt, lastOrder: orders[0].createdAt },
      orders: orders.slice(0, 50).map(o => ({ id: o.id, createdAt: o.createdAt, status: O.LABELS[o.status], total: o.total,
        items: o.items.filter(i => i.qty > 0).length, payment: o.payment.method === 'online' ? 'Online' : 'Cash' })),
      notes: Array.isArray(note) ? note : [],
      wallet: await (async () => { const w = await walletOf(phone); return { balance: w.balance, log: (w.log || []).slice(0, 20) }; })(),
    };
  }, { staff: 'owner' });
  route('POST', '/api/staff/customers/:phone/wallet', async ({ params, body, staff }) => {
    const phone = String(params.phone).replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Not a mobile number');
    const amount = P.round2(Number(body.amount));
    if (!Number.isFinite(amount) || !amount || Math.abs(amount) > 10000) throw new HttpError(400, 'Enter an amount up to ₹10,000 (minus to take credit back)');
    const why = String(body.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!why) throw new HttpError(400, 'Say why (the customer sees it)');
    const w = await walletMove(phone, amount, why, { by: staff.user, ...(body.order ? { order: String(body.order).slice(0, 20) } : {}) });
    return { wallet: { balance: w.balance, log: w.log.slice(0, 20) } };
  }, { staff: 'owner' });
  route('POST', '/api/staff/customers/:phone/notes', async ({ params, body, staff }) => {
    const phone = String(params.phone).replace(/\D/g, '').slice(-10);
    const text = String(body.text || '').trim().replace(/\s+/g, ' ').slice(0, 500);
    const old = (await store.getFlag(`note:${phone}`)) || [];
    const notes = body.remove ? old.filter(n => n.at !== body.remove)
      : text ? [{ at: new Date().toISOString(), by: staff.user, text }, ...old].slice(0, 50) : null;
    if (!notes) throw new HttpError(400, 'Type a note');
    await store.setFlag(`note:${phone}`, notes);
    return { notes };
  }, { staff: 'owner' });

  // ---------- admin: who used a coupon ----------
  route('GET', '/api/staff/coupons/:code/orders', async ({ params }) => {
    const code = String(params.code).toUpperCase();
    const orders = (await store.recentOrders(5000)).filter(o => o.discount?.coupon?.code === code);
    const live = orders.filter(I.counted);
    return {
      code, uses: live.length, discount: P.round2(live.reduce((s, o) => s + (o.discount.coupon.amount ?? o.discount.total ?? 0), 0)),
      sales: P.round2(live.reduce((s, o) => s + o.merchandise, 0)),
      orders: orders.slice(0, 100).map(o => ({ id: o.id, createdAt: o.createdAt, customer: o.customer.name, phone: o.customer.phone,
        status: O.LABELS[o.status], discount: o.discount.coupon.amount ?? o.discount.total ?? 0, total: o.total })),
    };
  }, { staff: 'owner' });

  // ---------- admin: stock levels, adjustments and the ledger ----------
  route('GET', '/api/staff/stock/levels', async () => {
    const limit = lowLimit(await settings());
    const products = (await store.listProducts()).filter(p => p.stock !== null && p.stock !== undefined)
      .sort((a, b) => a.stock - b.stock).map(p => ({ id: p.id, name: p.name, stock: p.stock, kg: Boolean(p.kg), seller: p.sellerName || '', low: p.stock <= limit }));
    return { lowStock: limit, products };
  }, { staff: 'owner' });
  route('POST', '/api/staff/stock/adjust', async ({ body, staff }) => {
    const p = await store.getProduct(String(body.id || ''));
    if (!p) throw new HttpError(404, 'No such product');
    const REASONS = ['Received from supplier', 'Counted (stock check)', 'Damaged or expired', 'Returned by a customer', 'Other'];
    const reason = REASONS.includes(body.reason) ? body.reason : 'Other';
    const note = String(body.note || '').trim().slice(0, 120);
    const before = p.stock ?? null;
    let after;
    if (body.set !== undefined && body.set !== '' && body.set !== null) after = Number(body.set);
    else after = (before || 0) + Number(body.change);
    if (!(Number.isFinite(after) && after >= 0 && after <= 100000)) throw new HttpError(400, 'Stock must end between 0 and 1,00,000');
    p.stock = P.round2(after);
    p.updatedAt = new Date().toISOString();
    await store.putProduct(p);
    await ledger(p, before, note ? `${reason}: ${note}` : reason, { by: staff.user });
    await freshProducts(true);
    return { id: p.id, stock: p.stock };
  }, { staff: 'owner' });
  route('GET', '/api/staff/stock/ledger', async ({ query }) => {
    const id = query.get('id');
    const list = await store.listEntries('stock', 3000);
    return { entries: (id ? list.filter(e => e.id === id) : list).slice(0, 500) };
  }, { staff: 'owner' });
  route('PUT', '/api/staff/stock/threshold', async ({ body }) => {
    const n = Number(body.lowStock);
    if (!(Number.isInteger(n) && n >= 0 && n <= 1000)) throw new HttpError(400, 'Enter a whole number from 0 to 1,000');
    await saveSettings({ ...await store.getSettings(), lowStock: n });
    return { lowStock: n };
  }, { staff: 'owner' });

  // ---------- admin: my security (password, two-step sign-in) and the sign-in history ----------
  route('GET', '/api/staff/security', async ({ staff }) => {
    const me = await store.getStaff(staff.user);
    const all = await store.listEntries('logins', 500);
    return {
      user: staff.user, mfa: Boolean(me?.mfa), lastLoginAt: me?.lastLoginAt || null,
      logins: (staff.role === ROLES.owner ? all : all.filter(e => e.user === staff.user)).slice(0, 200),
    };
  }, { staff: 'owner' });
  route('POST', '/api/staff/security/password', async ({ body, staff }) => {
    const me = await store.getStaff(staff.user);
    if (!checkPassword(String(body.current || ''), me)) throw new HttpError(400, 'Your current password is not right');
    if (String(body.next || '').length < 8) throw new HttpError(400, 'Use at least 8 characters');
    await store.putStaff(staff.user, { ...me, ...hashPassword(String(body.next)) });
    return { ok: true };
  }, { staff: 'owner' });
  route('POST', '/api/staff/security/mfa/start', async ({ staff }) => {
    const me = await store.getStaff(staff.user);
    if (me.mfa) throw new HttpError(409, 'Two-step sign-in is already on');
    const secret = I.newSecret();
    await store.putStaff(staff.user, { ...me, mfaPending: secret });
    return { secret: secret.replace(/(.{4})/g, '$1 ').trim(), url: I.otpauthUrl(secret, staff.user) };
  }, { staff: 'owner' });
  route('POST', '/api/staff/security/mfa/confirm', async ({ body, staff }) => {
    const me = await store.getStaff(staff.user);
    if (!me.mfaPending) throw new HttpError(409, 'Start again: tap Turn on');
    if (!I.checkTotp(me.mfaPending, body.code)) throw new HttpError(400, 'That code is not right. Type the 6 digits the app shows now.');
    const { mfaPending, ...rest } = me; // eslint-disable-line no-unused-vars
    await store.putStaff(staff.user, { ...rest, mfa: me.mfaPending, mfaOnAt: new Date().toISOString() });
    return { mfa: true };
  }, { staff: 'owner' });
  route('POST', '/api/staff/security/mfa/off', async ({ body, staff }) => {
    const me = await store.getStaff(staff.user);
    if (!checkPassword(String(body.password || ''), me)) throw new HttpError(400, 'Your password is not right');
    const { mfa, mfaPending, ...rest } = me; // eslint-disable-line no-unused-vars
    await store.putStaff(staff.user, rest);
    return { mfa: false };
  }, { staff: 'owner' });

  // ---------- riders: the delivery riders' own portal (shop/rider/ or RIDER_HOST) ----------
  // A rider sees the orders ready to go out, takes one (the customer then sees the rider's name and phone),
  // and marks it delivered, with the cash collected for cash-on-delivery orders.
  async function riderRecord(staff) {
    const r = await store.getStaff(staff.user);
    if (!r || r.role !== ROLES.rider || r.active === false) throw new HttpError(403, 'This rider account is switched off. Please contact the shop.');
    if (riderStatus(r) === 'pending') throw new HttpError(403, 'Your registration is still being checked. You can take orders once the shop approves you.');
    if (riderStatus(r) === 'rejected') throw new HttpError(403, 'Your registration was not approved. Please contact the shop.');
    return r;
  }

  // Anyone can register as a rider; the owner checks the details and approves them before they take orders.
  const VEHICLES = { bike: 'Motorbike', scooter: 'Scooter', ev: 'Electric scooter', cycle: 'Bicycle' };
  const VEHICLE_NO = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/;
  const LICENCE = /^[A-Z]{2}[0-9A-Z]{6,18}$/;
  const UPI = /^[\w.-]{2,64}@[a-z][a-z0-9.]{1,30}$/i;
  function riderProfile(body) {
    const name = String(body.name || '').replace(/\s+/g, ' ').trim();
    const phone = String(body.phone || '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
    const vehicle = String(body.vehicle || '');
    const vehicleNo = String(body.vehicleNo || '').toUpperCase().replace(/[\s-]/g, '');
    const licence = String(body.licence || '').toUpperCase().replace(/[\s-]/g, '');
    const area = String(body.area || '').replace(/\s+/g, ' ').trim();
    const upi = String(body.upi || '').trim();
    if (name.length < 2 || name.length > 60) throw new HttpError(400, 'Enter your full name');
    if (!PHONE.test(phone)) throw new HttpError(400, 'Enter your 10-digit mobile number');
    if (!VEHICLES[vehicle]) throw new HttpError(400, 'Choose your vehicle');
    const motor = vehicle !== 'cycle';
    if (motor && !VEHICLE_NO.test(vehicleNo)) throw new HttpError(400, 'Enter your vehicle number, like TN 09 AB 1234');
    if (motor && !LICENCE.test(licence)) throw new HttpError(400, 'Enter your driving licence number');
    if (area.length < 2 || area.length > 60) throw new HttpError(400, 'Enter the area where you want to deliver');
    if (upi && !UPI.test(upi)) throw new HttpError(400, 'Check your UPI ID (like name@okbank), or leave it blank');
    return { name, phone, vehicle, vehicleNo: motor ? vehicleNo : '', licence: motor ? licence : '', area, upi };
  }
  route('POST', '/api/rider/signup', async ({ body, ip, res, site }) => {
    const user = String(body.username || '').trim().toLowerCase();
    const profile = riderProfile(body);
    if (!USERNAME.test(user)) throw new HttpError(400, 'Use 3 to 30 letters, numbers, dots, dashes or underscores for the username');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
    if (body.agree !== true) throw new HttpError(400, 'Please accept the rider terms');
    if (!await limits.hit('signup', ip)) throw new HttpError(429, 'Too many sign-ups from this connection, please wait a few minutes');
    const made = await store.addStaff(user, { role: ROLES.rider, active: true, status: 'pending', ...profile,
      ...hashPassword(String(body.password)), createdAt: new Date().toISOString(), createdBy: 'self' });
    if (!made) throw new HttpError(409, 'That username is already taken');
    const token = await sessions.start(user, ROLES.rider, site);
    res.setHeader('Set-Cookie', cookie(PORTALS[site].cookie, token, { maxAge: sessions.maxAgeSeconds, secure: config.cookieSecure }));
    return [201, { user, role: ROLES.rider, portal: site, ...riderSelf(await store.getStaff(user)) }];
  }, { sites: ['rider'] });

  const readyToGo = o => ['placed', 'packed'].includes(o.status) && !(o.payment.method === 'online' && o.payment.status !== 'paid');
  // A store's own rider sees only that store's orders it chose to deliver itself; Kripfresh's riders see orders no store arranged.
  const soleStore = o => { const parts = [...partsOf(o)]; return parts.length === 1 ? parts[0] : null; };
  const jobFor = (o, me) => readyToGo(o) && !o.handoffs?.[soleStore(o)] && (me.owner
    ? o.dmode?.[me.owner]?.mode === 'own' && soleStore(o) === me.owner
    : !Object.values(o.dmode || {}).some(m => m.mode));
  const cashToCollect = o => (o.payment.method === 'cod' && o.payment.status !== 'cod_collected' ? o.total : 0);
  const sinceIST = () => new Date(`${OF.todayIST()}T00:00:00+05:30`).toISOString();
  function riderJob(o) {
    const a = o.address || {};
    const items = o.items.filter(i => i.qty > 0);
    const at = s => [...o.timeline].reverse().find(t => t.status === s)?.at || null;
    return {
      id: o.id, status: o.status, statusLabel: O.customerView(o).statusLabel, createdAt: o.createdAt,
      customer: { name: o.customer.name, phone: o.customer.phone },
      address: { line: a.line || '', area: a.areaName || '', pin: a.pin || '', lat: a.lat ?? null, lon: a.lon ?? null, exact: Boolean(a.exact) },
      items: items.map(i => ({ name: i.name, qty: i.qty, qtyText: i.qtyText || '' })), count: items.reduce((s, i) => s + i.qty, 0),
      total: o.total, payment: { method: o.payment.method, status: o.payment.status }, toCollect: cashToCollect(o),
      prefs: O.customerView(o).prefs, slot: O.customerView(o).slot || null, pay: o.riderPay || 0, km: o.delivery?.km ?? null, takenAt: at('picked_up'), assignedAt: at('rider_assigned'), deliveredAt: at('delivered'),
      problem: o.status === 'issue' ? o.timeline[o.timeline.length - 1]?.note || '' : '',
    };
  }
  /** What the rider earns for one delivery: the owner's base pay plus a rate per km (0 when not set). */
  function riderPayFor(o, s) {
    const rp = s.riderPay || {};
    return P.round2((Number(rp.base) || 0) + (Number(rp.perKm) || 0) * (Number(o.delivery?.km) || 0));
  }
  /** The rider's last 7 days: deliveries and pay. */
  async function riderWeek(user) {
    const since = new Date(Date.parse(sinceIST()) - 6 * 864e5).toISOString();
    const done = (await store.recentOrders(1000)).filter(o => o.riderUser === user && o.status === 'delivered'
      && ([...o.timeline].reverse().find(t => t.status === 'delivered')?.at || '') >= since);
    return { delivered: done.length, earned: P.round2(done.reduce((s, o) => s + (o.riderPay || 0), 0)) };
  }
  async function riderToday(user) {
    const since = sinceIST();
    const done = (await store.recentOrders(400)).filter(o => o.riderUser === user && o.status === 'delivered')
      .map(riderJob).filter(j => j.deliveredAt && j.deliveredAt >= since);
    const cash = P.round2(done.filter(j => j.payment.method === 'cod').reduce((s, j) => s + j.total, 0));
    const earned = P.round2(done.reduce((s, j) => s + (j.pay || 0), 0));
    return { done, cash, earned };
  }
  async function myJob(staff, id) {
    const o = await findOrder(id);
    if (o.riderUser !== staff.user || !O.OUT_FOR_DELIVERY.includes(o.status)) throw new HttpError(409, 'This order is not with you any more. Pull down to refresh.');
    return o;
  }

  /** Where to pick an order up: each store in it, with its distance from the rider when the rider's phone shared where it is. */
  async function pickupsOf(o, from) {
    const s = await settings();
    const staff = await store.listStaff();
    return [...new Set(o.items.filter(i => i.qty > 0).map(i => i.seller))].map(u => {
      const geo = u === SHOP_SELLER ? (Number.isFinite(s.pickup?.lat) ? { lat: s.pickup.lat, lon: s.pickup.lon } : null) : staff[u]?.geo || null;
      const name = u === SHOP_SELLER ? (s.pickup?.name || 'Kripfresh') : staff[u]?.shopName || o.items.find(i => i.seller === u)?.sellerName || u;
      return { name, lat: geo?.lat ?? null, lon: geo?.lon ?? null,
        km: geo && from ? Math.round(M.straightKm(from, geo) * M.ROAD_FACTOR * 10) / 10 : null };
    });
  }

  // On duty: riders turn it on when they start and off when they stop. It turns off by itself after 14 hours.
  const DUTY_HOURS = 14;
  const onDuty = r => r.duty !== false && !(r.duty === true && r.dutyAt && Date.now() - Date.parse(r.dutyAt) > DUTY_HOURS * 36e5);
  route('PUT', '/api/rider/duty', async ({ staff, body }) => {
    const r = await riderRecord(staff);
    const on = body.on === true;
    await store.putStaff(staff.user, { ...r, duty: on, dutyAt: new Date().toISOString() });
    return { onDuty: on };
  }, { staff: 'rider', sites: ['rider'] });

  route('GET', '/api/rider/jobs', async ({ staff, query }) => {
    const me = await riderRecord(staff);
    const duty = onDuty(me);
    await rerouteLate();
    const open = await store.openOrders();
    const today = await riderToday(staff.user);
    const lat = Number(query.get('lat'));
    const lon = Number(query.get('lon'));
    const from = lat > 6 && lat < 37 && lon > 68 && lon < 98 ? { lat, lon } : null;
    const ready = duty ? await Promise.all(open.filter(o => jobFor(o, me)).map(async o => ({ ...riderJob(o), pickups: await pickupsOf(o, from) }))) : [];
    const near = j => Math.min(...j.pickups.map(p => (p.km === null ? 999 : p.km)));
    return {
      ready: ready.sort((a, b) => (from ? near(a) - near(b) : 0) || a.createdAt.localeCompare(b.createdAt)),
      mine: (await Promise.all(open.filter(o => o.riderUser === staff.user && O.OUT_FOR_DELIVERY.includes(o.status))
        .map(async o => ({ ...riderJob(o), pickups: await pickupsOf(o, from) })))).sort((a, b) => String(a.assignedAt || a.takenAt).localeCompare(String(b.assignedAt || b.takenAt))),
      team: me.owner ? me.ownerName || me.owner : null,
      done: today.done, cash: today.cash, earned: today.earned, week: await riderWeek(staff.user), onDuty: duty,
      pay: await riderMoney(staff.user, me),
      rating: await (async () => {
        const rated = (await store.recentOrders(2000)).filter(o => o.riderUser === staff.user && o.rating?.rider).map(o => o.rating.rider);
        return rated.length ? { avg: Math.round(rated.reduce((a, b) => a + b, 0) / rated.length * 10) / 10, count: rated.length } : null;
      })(),
      cashDue: (({ amount, orders }) => ({ amount, orders: orders.length }))(await cashWith(staff.user)),
    };
  }, { staff: 'rider', sites: ['rider'] });

  route('POST', '/api/rider/jobs/:id/take', async ({ params, staff }) => {
    const r = await riderRecord(staff);
    const o = await findOrder(params.id);
    if (o.riderUser === staff.user && O.OUT_FOR_DELIVERY.includes(o.status)) return { job: riderJob(o) };
    if (O.OUT_FOR_DELIVERY.includes(o.status)) throw new HttpError(409, 'Another rider has already taken this order');
    if (!onDuty(r)) throw new HttpError(409, 'Go on duty first, then take orders');
    assertDispatchable(o);
    if (!jobFor(o, r)) throw new HttpError(409, 'This order is not one you can take. Pull down to refresh.');
    o.rider = { name: r.name || staff.user, phone: r.phone || '' };
    o.riderUser = staff.user;
    o.outBy = staff.user;
    if (r.owner) (o.handoffs ||= {})[r.owner] = { via: 'own', name: o.rider.name, phone: o.rider.phone, link: '', fromName: r.ownerName || r.owner, by: staff.user, at: new Date().toISOString(), riderUser: staff.user };
    O.setStatus(o, 'rider_assigned', `${o.rider.name} is on the way to the store`);
    await store.putOrder(o);
    return { job: riderJob(o) };
  }, { staff: 'rider', sites: ['rider'] });

  // At the store: the rider has the packed order and sets off to the customer.
  route('POST', '/api/rider/jobs/:id/picked-up', async ({ params, staff }) => {
    const r = await riderRecord(staff);
    const o = await myJob(staff, params.id);
    if (o.status === 'rider_assigned') {
      const h = r.owner && o.handoffs?.[r.owner];
      if (h) h.pickedAt = new Date().toISOString();
      O.setStatus(o, 'picked_up', `Picked up by ${r.name || staff.user}: on the way to you`);
      await store.putOrder(o);
    }
    return { job: riderJob(o) };
  }, { staff: 'rider', sites: ['rider'] });

  route('POST', '/api/rider/jobs/:id/delivered', async ({ params, body, staff }) => {
    const r = await riderRecord(staff);
    const o = await myJob(staff, params.id);
    const due = cashToCollect(o);
    if (due && body.cash !== true) throw new HttpError(409, `Collect ₹${due.toLocaleString('en-IN')} cash first, then tick "Cash collected"`);
    if (due) Object.assign(o.payment, { status: 'cod_collected', collectedAt: new Date().toISOString(), collectedBy: staff.user });
    O.setStatus(o, 'delivered', `Delivered by ${r.name || staff.user}`);
    o.riderPay = riderPayFor(o, await settings());
    await afterDelivered(o);
    await store.putOrder(o);
    return { job: riderJob(o) };
  }, { staff: 'rider', sites: ['rider'] });

  // Could not deliver (customer not answering, wrong address…): the shop sees it and calls the customer.
  route('POST', '/api/rider/jobs/:id/problem', async ({ params, body, staff }) => {
    await riderRecord(staff);
    const o = await myJob(staff, params.id);
    const note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (note.length < 3) throw new HttpError(400, 'Say what the problem is');
    o.status = 'picked_up'; // so a second problem report is recorded too
    O.setStatus(o, 'issue', `Rider: ${note}`);
    await store.putOrder(o);
    return { job: riderJob(o) };
  }, { staff: 'rider', sites: ['rider'] });

  // The rider's phone shares its position while they have orders on the way; customers see it on a map.
  route('POST', '/api/rider/location', async ({ body, staff }) => {
    await riderRecord(staff);
    const lat = Number(body.lat);
    const lon = Number(body.lon);
    if (!(lat > 6 && lat < 37 && lon > 68 && lon < 98)) throw new HttpError(400, 'That location is outside India');
    const live = { lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, acc: Math.min(9999, Math.round(Number(body.acc) || 0)), at: new Date().toISOString() };
    const mine = (await store.openOrders()).filter(o => o.riderUser === staff.user && O.OUT_FOR_DELIVERY.includes(o.status));
    for (const o of mine) { o.live = live; await store.putOrder(o); }
    return { ok: true, orders: mine.length };
  }, { staff: 'rider', sites: ['rider'] });

  // Hand the order back to the shop (the rider could not take it after all).
  route('POST', '/api/rider/jobs/:id/return', async ({ params, staff }) => {
    await riderRecord(staff);
    const o = await myJob(staff, params.id);
    const me = await store.getStaff(staff.user);
    if (me?.owner && o.handoffs?.[me.owner]?.riderUser === staff.user) delete o.handoffs[me.owner];
    delete o.riderUser;
    delete o.live;
    o.rider = null;
    O.setStatus(o, 'packed', 'Back at the shop');
    await store.putOrder(o);
    return { ok: true };
  }, { staff: 'rider', sites: ['rider'] });

  // ---------- admin: rider accounts, owner only ----------
  const PHONE = /^[6-9]\d{9}$/;
  function riderFields(body, partial) {
    const out = {};
    if (!partial || body.name !== undefined) {
      const name = String(body.name || '').replace(/\s+/g, ' ').trim();
      if (name.length < 2 || name.length > 60) throw new HttpError(400, "Enter the rider's name");
      out.name = name;
    }
    if (!partial || body.phone !== undefined) {
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      if (!PHONE.test(phone)) throw new HttpError(400, "Enter the rider's 10-digit mobile number");
      out.phone = phone;
    }
    if (body.password !== undefined && body.password !== '') {
      if (String(body.password).length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
      Object.assign(out, hashPassword(String(body.password)));
    }
    if (body.active !== undefined) out.active = Boolean(body.active);
    if (body.status !== undefined) {
      if (!['pending', 'approved', 'rejected'].includes(body.status)) throw new HttpError(400, 'Unknown status');
      out.status = body.status;
      out.statusNote = String(body.statusNote || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    }
    return out;
  }
  const cashWithSync = (user, orders) => {
    const list = orders.filter(o => o.payment.method === 'cod' && o.payment.status === 'cod_collected' && o.payment.collectedBy === user && !o.payment.handedAt);
    return { amount: P.round2(list.reduce((s, o) => s + o.total, 0)), orders: list.map(o => o.id), list };
  };
  /** Cash a rider collected on delivery and has not handed in yet. */
  const cashWith = async user => cashWithSync(user, await store.recentOrders(3000));
  // The admin counts what the rider hands in. Less than due needs a reason; it is kept in the rider's cash log.
  // Rider pay: earned on delivered orders (rider pay settings), what the shop has paid, the balance.
  async function riderMoney(user, r, recent) {
    const list = recent || await store.recentOrders(5000);
    const earned = P.round2(list.filter(o => o.riderUser === user && o.status === 'delivered').reduce((s, o) => s + (o.riderPay || 0), 0));
    const paid = P.round2((r.payouts || []).reduce((s, p) => s + p.amount, 0));
    return { earned, paid, balance: P.round2(earned - paid), payouts: (r.payouts || []).slice(0, 5) };
  }
  route('POST', '/api/staff/riders/:user/payouts', async ({ params, body, staff }) => {
    const r = await store.getStaff(params.user);
    if (!r || r.role !== ROLES.rider) throw new HttpError(404, 'No such rider');
    const amount = Number(body.amount);
    if (!(amount > 0 && amount <= 1000000)) throw new HttpError(400, 'Enter the amount paid to the rider');
    const ref = String(body.ref || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60);
    (r.payouts ||= []).unshift({ id: crypto.randomBytes(4).toString('hex'), amount: P.round2(amount), ref, at: new Date().toISOString(), by: staff.user });
    r.payouts = r.payouts.slice(0, 200);
    await store.putStaff(params.user, r);
    return { pay: await riderMoney(params.user, r) };
  }, { staff: 'owner' });

  route('POST', '/api/staff/riders/:user/cash-received', async ({ params, body, staff }) => {
    const r = await riderOrThrow(params.user);
    const due = await cashWith(params.user);
    if (!due.orders.length) throw new HttpError(409, 'This rider has no cash to hand in');
    const got = body.amount === undefined || body.amount === '' ? due.amount : Number(body.amount);
    if (!(got >= 0) || got > due.amount + 0.5) throw new HttpError(400, `Enter the amount handed in (₹${due.amount.toLocaleString('en-IN')} is due)`);
    const short = P.round2(due.amount - got);
    const note = String(body.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (short > 0.5 && !note) throw new HttpError(400, `That is ₹${short.toLocaleString('en-IN')} less than due. Say why.`);
    const at = new Date().toISOString();
    for (const o of due.list) {
      Object.assign(o.payment, { handedAt: at, handedTo: staff.user });
      await store.putOrder(o);
    }
    const entry = { at, due: due.amount, amount: P.round2(got), orders: due.orders.length, by: staff.user, ...(short > 0.5 ? { short, note } : {}) };
    await store.putStaff(params.user, { ...r, cashLog: [entry, ...(r.cashLog || [])].slice(0, 200) });
    return { riders: await riderList() };
  }, { staff: 'owner' });

  route('GET', '/api/staff/riders/leaderboard', async ({ query }) => {
    const days = [1, 7, 30].includes(Number(query.get('days'))) ? Number(query.get('days')) : 7;
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const riders = Object.entries(await store.listStaff()).filter(([, r]) => r.role === ROLES.rider);
    const done = (await store.ordersSince(new Date(Date.parse(since) - 864e5).toISOString())).filter(o => o.riderUser && o.status === 'delivered');
    const at = (o, s) => [...o.timeline].reverse().find(t => t.status === s)?.at || null;
    const rows = riders.map(([user, r]) => {
      const mine = done.filter(o => o.riderUser === user && (at(o, 'delivered') || '') >= since);
      const mins = mine.map(o => (Date.parse(at(o, 'delivered')) - Date.parse(at(o, 'picked_up') || at(o, 'delivered'))) / 60000).filter(m => m >= 0 && m < 600);
      const rated = mine.map(o => o.rating?.rider).filter(Boolean);
      return {
        user, name: r.name || user, deliveries: mine.length,
        avgMins: mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null,
        rating: rated.length ? Math.round(rated.reduce((a, b) => a + b, 0) / rated.length * 10) / 10 : null, ratings: rated.length,
        km: P.round2(mine.reduce((s, o) => s + (o.delivery?.km || 0), 0)),
        problems: mine.filter(o => o.problem).length,
      };
    }).filter(x => x.deliveries).sort((a, b) => b.deliveries - a.deliveries || (a.avgMins ?? 1e9) - (b.avgMins ?? 1e9));
    return { days, riders: rows };
  }, { staff: 'owner' });

  async function riderList() {
    const everyone = await store.listStaff();
    const list = Object.entries(everyone).filter(([, r]) => r.role === ROLES.rider);
    const open = list.length ? await store.openOrders() : [];
    const recent = list.length ? await store.recentOrders(3000) : [];
    const since = sinceIST();
    return Promise.all(list.map(async ([user, r]) => {
      const done = recent.filter(o => o.riderUser === user && o.status === 'delivered' &&
        ([...o.timeline].reverse().find(t => t.status === 'delivered')?.at || '') >= since);
      const rated = recent.filter(o => o.riderUser === user && o.rating?.rider).map(o => o.rating.rider);
      return {
        rating: rated.length ? Math.round(rated.reduce((a, b) => a + b, 0) / rated.length * 10) / 10 : null, ratings: rated.length,
        pay: await riderMoney(user, r, recent),
        user, name: r.name || '', phone: r.phone || '', active: r.active !== false, createdAt: r.createdAt || null, lastLoginAt: r.lastLoginAt || null,
        status: riderStatus(r), statusNote: r.statusNote || '', self: r.createdBy === 'self',
        team: r.owner ? { user: r.owner, name: everyone[r.owner]?.shopName || r.ownerName || r.owner } : null,
        vehicle: VEHICLES[r.vehicle] || '', vehicleNo: r.vehicleNo || '', licence: r.licence || '', area: r.area || '', upi: r.upi || '',
        onRoad: open.filter(o => o.riderUser === user && O.OUT_FOR_DELIVERY.includes(o.status)).map(o => o.id), onDuty: onDuty(r),
        cashDue: (({ amount, orders }) => ({ amount, orders: orders.length }))(cashWithSync(user, recent)), cashLog: (r.cashLog || []).slice(0, 5),
        today: { delivered: done.length, cash: P.round2(done.filter(o => o.payment.method === 'cod').reduce((s, o) => s + o.total, 0)),
          earned: P.round2(done.reduce((s, o) => s + (o.riderPay || 0), 0)) },
      };
    })).then(rows => rows.sort((a, b) => (b.status === 'pending') - (a.status === 'pending') || b.active - a.active || a.name.localeCompare(b.name)));
  }
  async function riderOrThrow(user) {
    const r = await store.getStaff(String(user));
    if (!r || r.role !== ROLES.rider) throw new HttpError(404, 'No such rider');
    return r;
  }
  /** A rider's deliveries of the last 30 days, with pay and cash collected. */
  async function riderStatement(user) {
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    const done = (await store.recentOrders(2000)).filter(o => o.riderUser === user && o.status === 'delivered')
      .map(o => ({ o, at: [...o.timeline].reverse().find(x => x.status === 'delivered')?.at || o.createdAt }))
      .filter(x => x.at >= since).sort((a, b) => a.at.localeCompare(b.at));
    const rows = [['Delivered', 'Order', 'Area', 'Distance (km)', 'Pay (₹)', 'Cash collected (₹)']];
    let pay = 0;
    let cash = 0;
    for (const { o, at } of done) {
      const c = o.payment.method === 'cod' ? o.total : 0;
      pay += o.riderPay || 0;
      cash += c;
      rows.push([istDate(at), o.id, o.address?.areaName || '', o.delivery?.km ?? '', o.riderPay || 0, c]);
    }
    rows.push([], ['', `${done.length} deliveries`, '', 'Total', P.round2(pay), P.round2(cash)]);
    return rows;
  }
  route('GET', '/api/staff/riders/:user/pay.csv', async ({ params }) => {
    await riderOrThrow(params.user);
    return csvReply(await riderStatement(params.user), `rider-${params.user}.csv`);
  }, { staff: 'owner', ownerOnly: true });
  route('GET', '/api/rider/pay.csv', async ({ staff }) => csvReply(await riderStatement(staff.user), 'my-deliveries.csv'), { staff: 'rider', sites: ['rider'] });

  route('GET', '/api/staff/riders', async () => ({ riders: await riderList() }), { staff: 'owner', ownerOnly: true });
  route('POST', '/api/staff/riders', async ({ body, staff }) => {
    const user = String(body.username || '').trim().toLowerCase();
    if (!USERNAME.test(user)) throw new HttpError(400, 'Use 3 to 30 letters, numbers, dots, dashes or underscores for the username');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
    const made = await store.addStaff(user, { role: ROLES.rider, active: true, status: 'approved', ...riderFields(body, false), createdAt: new Date().toISOString(), createdBy: staff.user });
    if (!made) throw new HttpError(409, 'That username is already taken');
    return [201, { riders: await riderList() }];
  }, { staff: 'owner', ownerOnly: true });
  route('PUT', '/api/staff/riders/:user', async ({ params, body }) => {
    const r = await riderOrThrow(params.user);
    const changes = riderFields(body, true);
    await store.putStaff(params.user, { ...r, ...changes });
    if (changes.hash || changes.active === false || changes.status === 'rejected') await sessions.endAllFor(params.user); // signed out everywhere
    return { riders: await riderList() };
  }, { staff: 'owner', ownerOnly: true });
  route('DELETE', '/api/staff/riders/:user', async ({ params }) => {
    await riderOrThrow(params.user);
    await store.deleteStaff(params.user);
    await sessions.endAllFor(params.user);
    return { riders: await riderList() };
  }, { staff: 'owner', ownerOnly: true });

  // ---------- admin: the team (admin accounts with chosen areas), owner only ----------
  async function team() {
    const list = await store.listStaff();
    return {
      areas: AREAS,
      members: Object.entries(list).filter(([, r]) => r.role === ROLES.owner || r.role === ROLES.manager)
        .map(([user, r]) => ({ user, name: r.name || '', owner: r.role === ROLES.owner, perms: r.role === ROLES.owner ? Object.keys(AREAS) : r.perms || [],
          mfa: Boolean(r.mfa), lastLoginAt: r.lastLoginAt || null, createdAt: r.createdAt || null }))
        .sort((a, b) => b.owner - a.owner || a.user.localeCompare(b.user)),
    };
  }
  const validPerms = v => (Array.isArray(v) ? [...new Set(v.filter(a => AREAS[a]))] : []);
  route('GET', '/api/staff/team', () => team(), { staff: 'owner', ownerOnly: true });
  route('POST', '/api/staff/team', async ({ body, staff }) => {
    const user = String(body.username || '').trim().toLowerCase();
    if (!USERNAME.test(user)) throw new HttpError(400, 'Use 3 to 30 letters, numbers, dots, dashes or underscores for the username');
    if (String(body.password || '').length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
    const perms = validPerms(body.perms);
    if (!perms.length) throw new HttpError(400, 'Tick at least one area this person may open');
    const made = await store.addStaff(user, { role: ROLES.manager, name: String(body.name || '').trim().slice(0, 60), perms,
      ...hashPassword(String(body.password)), createdAt: new Date().toISOString(), createdBy: staff.user });
    if (!made) throw new HttpError(409, 'That username is already taken');
    return [201, await team()];
  }, { staff: 'owner', ownerOnly: true });
  route('PUT', '/api/staff/team/:user', async ({ params, body }) => {
    const r = await store.getStaff(params.user);
    if (!r || r.role !== ROLES.manager) throw new HttpError(404, 'No such team member');
    const perms = validPerms(body.perms);
    if (!perms.length) throw new HttpError(400, 'Tick at least one area this person may open');
    const next = { ...r, perms, name: body.name === undefined ? r.name : String(body.name).trim().slice(0, 60) };
    if (body.password) {
      if (String(body.password).length < 8) throw new HttpError(400, 'Use at least 8 characters for the password');
      Object.assign(next, hashPassword(String(body.password)));
    }
    if (body.resetMfa) { delete next.mfa; delete next.mfaPending; }
    await store.putStaff(params.user, next);
    if (body.password || body.resetMfa) await sessions.endAllFor(params.user);
    return team();
  }, { staff: 'owner', ownerOnly: true });
  route('DELETE', '/api/staff/team/:user', async ({ params }) => {
    const r = await store.getStaff(params.user);
    if (!r || r.role !== ROLES.manager) throw new HttpError(404, 'No such team member');
    await store.deleteStaff(params.user);
    await sessions.endAllFor(params.user);
    return team();
  }, { staff: 'owner', ownerOnly: true });

  // ---------- admin: download everything (a backup), owner only ----------
  route('GET', '/api/staff/backup', async () => {
    const staffList = await store.listStaff();
    const strip = ({ hash, salt, mfa, mfaPending, ...r }) => ({ ...r, mfa: Boolean(mfa) }); // eslint-disable-line no-unused-vars
    const data = {
      exportedAt: new Date().toISOString(), shop: 'Kripfresh', settings: await store.getSettings(),
      products: await store.listProducts(), orders: await store.recentOrders(100000),
      accounts: Object.fromEntries(Object.entries(staffList).map(([u, r]) => [u, strip(r)])),
      stockLedger: await store.listEntries('stock', 3000), auditLog: await store.listLog(1000),
    };
    return new RawReply('application/json; charset=utf-8', Buffer.from(JSON.stringify(data, null, 1)),
      { 'Content-Disposition': `attachment; filename="kripfresh-backup-${OF.todayIST()}.json"`, 'Cache-Control': 'no-store' });
  }, { staff: 'owner', ownerOnly: true });

  // ---------- admin: system health ----------
  const startedAt = Date.now();
  route('GET', '/api/staff/health', async () => {
    const t0 = Date.now();
    let dbOk = true;
    let dbError = '';
    try { await store.getSettings(); } catch (e) { dbOk = false; dbError = e.message; }
    const dbMs = Date.now() - t0;
    const products = await store.listProducts().catch(() => []);
    const staffList = await store.listStaff().catch(() => ({}));
    const open = await store.openOrders().catch(() => []);
    const checks = [
      { name: 'Database', ok: dbOk, note: dbOk ? `${store.kind === 'redis' ? 'Upstash Redis' : 'File on this server'} · answered in ${dbMs} ms` : dbError },
      { name: 'Online payments', ok: Boolean(payments), warn: !payments, note: payments ? (payments.name === 'mock' ? 'Test payments (no real money)' : payments.name === 'cashfree' ? (payments.mode === 'sandbox' ? 'Cashfree is on in test mode (no real money)' : 'Cashfree is on in live mode (real payments)') : 'Razorpay is on') : 'Off: customers can pay cash on delivery only' },
      { name: 'Address lookup', ok: Boolean(geocoder), warn: !geocoder, note: geocoder ? 'On' : 'Off: customers type their address' },
      { name: 'Admin web address', ok: Boolean(config.sites.admin.host) || !config.vercel, warn: Boolean(config.vercel && !config.sites.admin.host),
        note: config.sites.admin.host || (config.vercel ? 'ADMIN_HOST is not set' : `Port ${boundPorts.admin || config.sites.admin.port}`) },
      { name: 'Password reset setting', ok: !config.staff.ownerReset, warn: Boolean(config.staff.ownerReset),
        note: config.staff.ownerReset ? 'KRIP_RESET_OWNER_PASSWORD is still set: remove it now that you can sign in' : 'Not set (good)' },
      ...(mps.on ? [await mps.status().then(s => ({ name: `${s.shopName} products`, ok: !s.error, warn: Boolean(s.error) || !s.okAt,
        note: s.error ? `Last sync failed: ${s.error}` : s.okAt ? `${(s.counts?.listed ?? 0).toLocaleString('en-IN')} listed · synced ${new Date(s.okAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}` : 'Not synced yet' }))] : []),
      { name: 'Products in the shop', ok: catalog.products.size > 0, warn: catalog.products.size === 0, note: `${catalog.products.size.toLocaleString('en-IN')} listed` },
    ];
    return {
      checks, status: checks.some(c => !c.ok && !c.warn) ? 'down' : checks.some(c => c.warn) ? 'warn' : 'ok',
      runtime: {
        node: process.version, hosting: config.vercel ? 'Vercel' : 'Own server', region: process.env.VERCEL_REGION || '',
        version: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7), uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      },
      counts: { products: products.length, live: catalog.products.size, sellers: Object.values(staffList).filter(r => r.role === ROLES.seller).length,
        staff: Object.values(staffList).filter(r => r.role === ROLES.shop).length, riders: Object.values(staffList).filter(r => r.role === ROLES.rider).length, openOrders: open.length },
    };
  }, { staff: 'owner' });

  // ---------- request handling ----------
  /** Handles one request. `port` names the site whose port the request arrived on (shop, admin or vendor). */
  async function handle(req, res, port = 'shop') {
    let site = siteFor(req, port);
    const url = new URL(req.url, 'http://localhost');
    let pathname = url.pathname;
    const forwarded = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    const ip = forwarded || req.socket?.remoteAddress || '';
    try {
      // The shop has a page for sellers (/seller) and carries the seller portal itself at /seller/portal/, so the
      // footer links work on any hosting, with or without a separate VENDOR_HOST.
      if (site === 'shop' && (pathname === '/seller' || pathname === '/seller/')) pathname = '/seller.html';
      else if (site === 'shop' && pathname === '/seller/portal') {
        res.writeHead(301, { Location: '/seller/portal/' + url.search, 'Cache-Control': 'no-store' });
        return res.end();
      } else if (site === 'shop' && pathname.startsWith('/seller/portal/')) {
        site = 'vendor';
        pathname = pathname.slice('/seller/portal'.length);
      } else if (site === 'shop' && pathname === '/rider') { // the delivery riders' portal
        res.writeHead(301, { Location: '/rider/' + url.search, 'Cache-Control': 'no-store' });
        return res.end();
      } else if (site === 'shop' && pathname.startsWith('/rider/')) {
        site = 'rider';
        pathname = pathname.slice('/rider'.length);
      }
      if (pathname === '/data/products.js' && (req.method === 'GET' || req.method === 'HEAD')) {
        await ready;
        await mps.maybeRun();
        await freshProducts();
        const area = await areaFor(req);
        const offers = market.offersFor(area, new Set(await outIds()));
        // one row per product (group), from the store that serves it; photos keep their own path
        const chosen = offers.map(o => ({ ...o.p, id: o.key, img: imageOf(o.p), photo: undefined }));
        const body = Buffer.from(catalog.script(chosen, { coverage: { areaId: area.id, ...market.storesFor(area) } }));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.length,
          'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      if (!pathname.startsWith('/api/')) {
        if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(config.root, pathname, res, req.method, site)) return;
        return send(res, 404, { error: 'Not found' });
      }
      const match = routes.find(r => r.method === req.method && r.sites.includes(site) && r.pattern.test(pathname));
      if (!match) return send(res, 404, { error: 'Not found' });
      await ready;
      await freshProducts();
      const params = pathname.match(match.pattern).groups || {};
      if ((pathname.startsWith('/api/staff/') || pathname.startsWith('/api/seller/') || pathname.startsWith('/api/rider/')) && req.method !== 'GET' && !sameOrigin(req)) {
        throw new HttpError(403, 'This request came from another website');
      }
      let staff = null;
      if (match.staff) {
        staff = await staffFor(req, site);
        if (!staff) throw new HttpError(401, 'Please sign in');
        if (match.ownerOnly && staff.role !== ROLES.owner) throw new HttpError(403, 'Only the owner can do this');
        if (staff.role === ROLES.manager) { // a team member: only the areas the owner gave them
          const r = await store.getStaff(staff.user);
          staff.perms = r?.role === ROLES.manager ? r.perms || [] : [];
          if (!r || !mayOpen(staff.perms, areaOf(`${req.method} ${pathname}`))) throw new HttpError(403, 'Your account cannot open this. Ask the owner.');
        } else if (match.staff === 'owner' && staff.role !== ROLES.owner) throw new HttpError(403, 'Only the admin can do this');
        // Sellers reach only routes made for them ('seller' or 'all'), never other sellers' orders or customers.
        if (staff.role === ROLES.seller && !['seller', 'all'].includes(match.staff)) throw new HttpError(403, 'Sellers cannot do this');
        if (match.staff === 'seller' && staff.role !== ROLES.seller) throw new HttpError(403, 'This is for seller accounts');
        if ((staff.role === ROLES.rider) !== (match.staff === 'rider')) throw new HttpError(403, staff.role === ROLES.rider ? 'Riders cannot do this' : 'This is for rider accounts');
      }
      const { raw, json } = req.method === 'GET' ? { raw: '', json: {} } : await readBody(req, match.maxBody);
      const out = await match.handler({ req, res, params, query: url.searchParams, body: json, raw, ip, staff, site });
      if (out instanceof RawReply) return out.write(res, req.method);
      const [status, payload] = Array.isArray(out) ? out : [200, out];
      if (staff && req.method !== 'GET') audit(staff, site, req.method, pathname);
      send(res, status, payload);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra });
      if (e instanceof ProviderError) {
        log(`[krip] provider error: ${e.message}`);
        return send(res, e.status === 409 ? 409 : 502, { error: e.message });
      }
      log(`[krip] ${req.method} ${pathname} failed: ${e.stack || e}`);
      send(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  }

  const listening = (site, port) => { boundPorts[site] = port; };

  return { handle, listening, ready, store, payments, sessions, catalog, config, mps };
}

module.exports = { createApp };
