'use strict';
// Madhuram Pazhamudhir Solai's product feed: their in-stock products are listed in the shop under their own seller
// account, at their own price (GST and today's offer included, never above MRP). The key comes from MPS_API_KEY.
//
// How it runs: there is no background job on Vercel, so the shop's catalogue request checks whether a sync is due
// (all products every 15 minutes, stock and prices every 5), and one copy of the server does it at a time.
// A product that leaves the feed (sold out or removed) is taken off the shop. A product Kripfresh already sells
// (same barcode, or the same name) is not added a second time.
const crypto = require('node:crypto');

const PRODUCTS_EVERY_MS = 15 * 60 * 1000;
const STOCK_EVERY_MS = 5 * 60 * 1000;
const LOOK_EVERY_MS = 60 * 1000; // how often each copy of the server reads the saved sync times
const PER_PAGE = 2000;
const MAX_PAGES = 20;
const ID_PREFIX = 'mps';
const SHOP_NAME = 'Madhuram Pazhamudhir Solai';
const round2 = n => Math.round(n * 100) / 100;
// Products whose photo from the feed was poor: a cleaner photo is kept in the site's own assets.
// The address carries a short fingerprint of the file, so a replaced photo is not served from a day-old cache.
const OWN_PHOTOS = new Map(Object.keys(require('../data/mps-photos.json').ids || {}).map(id => {
  try { return [id, crypto.createHash('sha1').update(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'assets', 'products', `mps${id}.webp`))).digest('hex').slice(0, 8)]; }
  catch { return [id, null]; }
}).filter(([, v]) => v));
const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Products kept off Kripfresh. "removed" ones stay off for good; the others come back when the feed's photo changes.
const HIDDEN_DATA = require('../data/mps-hidden.json').ids || {};
const HIDDEN_VER = crypto.createHash('sha1').update(JSON.stringify(HIDDEN_DATA)).digest('hex').slice(0, 10);
const photoKey = image => crypto.createHash('sha1').update(image).digest('hex').slice(0, 10);

/** The feed's item as Kripfresh product fields, or a reason it is not listed. */
function mapItem(item, deptIndex) {
  if (!item || !Number.isInteger(Number(item.id))) return { skip: 'bad' };
  if (item.stock && item.stock.in_stock === false) return { skip: 'out' };
  const dept = item.section?.key;
  if (!deptIndex.has(dept)) return { skip: 'section' };
  const image = String(item.image || '');
  if (!/^https:\/\/[^\s"'<>]{4,500}$/.test(image)) return { skip: 'photo' };
  const hid = HIDDEN_DATA[String(Number(item.id))];
  if (hid && (hid.removed || hid.photo === photoKey(image))) return { skip: 'hidden' };
  const name = String(item.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name.length < 2) return { skip: 'bad' };
  let price = Number(item.price);
  const mrpRaw = item.mrp === null || item.mrp === undefined ? null : Number(item.mrp);
  if (mrpRaw !== null && mrpRaw > 0 && price > mrpRaw) price = mrpRaw; // never above MRP
  if (!(price > 0 && price <= 100000)) return { skip: 'bad' };
  const mrp = mrpRaw !== null && mrpRaw >= price && mrpRaw <= 100000 ? mrpRaw : price;
  const kg = item.unit === 'kg';
  const counted = item.stock?.counted && item.stock.qty !== null && item.stock.qty !== undefined;
  const stock = counted ? Math.max(0, Math.min(100000, round2(Number(item.stock.qty) || 0))) : null;
  const barcodes = (Array.isArray(item.barcodes) ? item.barcodes : []).map(b => String(b?.code || '').trim()).filter(Boolean).slice(0, 10);
  return {
    id: ID_PREFIX + Number(item.id), feedId: Number(item.id), name, dept, price: round2(price), mrp: round2(mrp),
    size: kg ? 'per kg' : '', kg, stock, barcodes, feedImg: image,
    img: OWN_PHOTOS.has(String(Number(item.id))) ? `assets/products/mps${Number(item.id)}.webp?v=${OWN_PHOTOS.get(String(Number(item.id)))}`
      : `api/mps-photos/${Number(item.id)}?v=${crypto.createHash('sha1').update(image).digest('hex').slice(0, 10)}`,
    feedUpdatedAt: String(item.updated_at || ''),
  };
}

// The fields the feed owns. Anything else on the product (the admin's review, a photo they uploaded) is kept.
const FEED_FIELDS = ['master', 'name', 'dept', 'price', 'mrp', 'size', 'kg', 'stock', 'barcodes', 'feedImg', 'img'];
const sameFeed = (a, b) => FEED_FIELDS.every(k => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

function createMpsFeed({ config, store, catalog, fetchImpl = fetch, log = console.log, onChange = async () => {} }) {
  const conf = config.mps || {};
  const on = Boolean(conf.key);
  const base = String(conf.url || '').replace(/\/+$/, '');
  const defaultSeller = conf.seller || 'madhuram';
  // The account the products belong to: the one the sync made, or the seller's own account once the owner links it.
  const sellerUser = async () => (await store.kvGet('mps:seller')) || defaultSeller;
  const isFeedProduct = (p, user) => p.seller === user && Boolean(p.feedId);
  const feedHost = (() => { try { return new URL(base).hostname; } catch { return ''; } })();
  let lookedAt = 0;
  let running = null;

  async function get(pathAndQuery, etag) {
    const headers = { 'X-Api-Key': conf.key, Accept: 'application/json', 'User-Agent': 'Kripfresh product sync' };
    if (etag) headers['If-None-Match'] = etag;
    const res = await fetchImpl(base + pathAndQuery, { headers, signal: AbortSignal.timeout(20000) });
    if (res.status === 304) return { notModified: true, etag };
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
      const why = res.status === 401 || res.status === 403 ? 'the API key was refused (check MPS_API_KEY)'
        : res.status === 429 ? 'too many requests, will try again later'
          : data?.error || `the feed answered ${res.status}`;
      throw new Error(why);
    }
    return { data, etag: res.headers.get('etag') || '' };
  }

  /** Every page of a list endpoint. Returns null when the first page did not change since `etag`. */
  async function getAll(endpoint, etag) {
    const items = [];
    let firstEtag = '';
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const r = await get(`${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`, page === 1 ? etag : '');
      if (r.notModified) return null;
      if (page === 1) firstEtag = r.etag;
      const list = r.data.products || r.data.items || [];
      items.push(...list);
      const total = Number(r.data.total);
      if (!list.length || list.length < PER_PAGE || (total && items.length >= total)) break;
    }
    return { items, etag: firstEtag };
  }

  /** The seller account the feed's products belong to; made once, approved, no sign-up fee. */
  async function ensureSeller(seller) {
    const r = await store.getStaff(seller);
    if (r) return r;
    const now = new Date().toISOString();
    const salt = crypto.randomBytes(16).toString('hex');
    const record = {
      role: 'seller', shopName: SHOP_NAME, name: SHOP_NAME, phone: '', email: '', feed: 'mps',
      salt, hash: crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 32).toString('hex'), // set a real password in the admin portal to sign in
      autoMade: true, createdAt: now, status: 'approved', statusNote: '', fee: { status: 'waived', amount: 0, at: now, note: 'Product feed' },
    };
    await store.addStaff(seller, record);
    log(`[krip] Made the seller account "${seller}" for ${SHOP_NAME}'s product feed`);
    return store.getStaff(seller);
  }

  async function state() { return (await store.kvGet('mps:state')) || {}; }
  async function saveState(s) { await store.kvSet('mps:state', s); }

  /** All products: add new ones, update changed ones, take off ones that left the feed. */
  async function syncProducts(st, force) {
    const got = await getAll('/products?in_stock=1', force ? '' : st.productsEtag);
    if (!got) return { unchanged: true };
    const seller = await sellerUser();
    const r = await ensureSeller(seller);
    const all = await store.listProducts();
    const mine = new Map(all.filter(p => isFeedProduct(p, seller)).map(p => [p.id, p]));
    const others = all.filter(p => !isFeedProduct(p, seller)); // includes products the seller added by hand
    // A product another store already lists is the same product: theirs is mapped to it (one listing, two stores).
    const groupOf = p => p.master || p.id;
    const byCode = new Map();
    const byName = new Map();
    for (const p of others) {
      for (const c of [...(p.barcodes || []), p.barcode].filter(Boolean)) if (!byCode.has(String(c))) byCode.set(String(c), groupOf(p));
      if (!byName.has(normName(p.name))) byName.set(normName(p.name), groupOf(p));
    }
    const now = new Date().toISOString();
    const counts = { listed: 0, added: 0, updated: 0, removed: 0, duplicates: 0, noPhoto: 0, otherSection: 0 };
    const keep = new Set();
    const writes = [];
    for (const item of got.items) {
      const m = mapItem(item, catalog.deptIndex);
      if (m.skip === 'photo') { counts.noPhoto += 1; continue; }
      if (m.skip === 'section') { counts.otherSection += 1; continue; }
      if (m.skip === 'hidden') { counts.hidden = (counts.hidden || 0) + 1; continue; }
      if (m.skip) continue;
      const match = m.barcodes.map(c => byCode.get(c)).find(Boolean) || byName.get(normName(m.name));
      if (match) { m.master = match; counts.duplicates += 1; }
      if (keep.has(m.id)) continue;
      keep.add(m.id);
      counts.listed += 1;
      const old = mine.get(m.id);
      if (old && sameFeed(old, m)) continue;
      writes.push(old ? { ...old, ...m, updatedAt: now }
        : { ...m, seller, sellerName: r?.shopName || SHOP_NAME, review: 'approved', brand: '', description: '', features: [], createdAt: now, updatedAt: now });
      if (old) counts.updated += 1; else counts.added += 1;
    }
    const gone = [...mine.keys()].filter(id => !keep.has(id));
    // A feed that suddenly has nothing is more likely a fault on their side than an empty shop: keep what is listed.
    if (!keep.size && mine.size) throw new Error('the feed listed no products, so nothing was taken off');
    if (writes.length) await store.putProducts(writes);
    for (const id of gone) await store.deleteProduct(id);
    counts.removed = gone.length;
    return { etag: got.etag, counts, changed: writes.length + gone.length > 0 };
  }

  /** Stock and prices only (a smaller request), for products already listed. */
  async function syncStock(st) {
    const got = await getAll('/stock', st.stockEtag);
    if (!got) return { unchanged: true };
    const seller = await sellerUser();
    const mine = new Map((await store.listProducts()).filter(p => isFeedProduct(p, seller)).map(p => [p.id, p]));
    const writes = [];
    const gone = [];
    const now = new Date().toISOString();
    for (const item of got.items) {
      const old = mine.get(ID_PREFIX + Number(item.id));
      if (!old) continue;
      if (item.stock && item.stock.in_stock === false) { gone.push(old.id); continue; }
      const m = mapItem({ ...item, name: old.name, section: { key: old.dept }, image: old.feedImg, barcodes: (old.barcodes || []).map(code => ({ code })),
        unit: item.unit || (old.kg ? 'kg' : 'piece') }, catalog.deptIndex);
      if (m.skip) continue;
      const next = { ...old, price: m.price, mrp: m.mrp, stock: m.stock };
      if (!sameFeed(old, next)) writes.push({ ...next, updatedAt: now });
    }
    if (writes.length) await store.putProducts(writes);
    for (const id of gone) await store.deleteProduct(id);
    return { etag: got.etag, changed: writes.length + gone.length > 0, updated: writes.length, removed: gone.length };
  }

  /** Runs whatever is due (or everything, with force). One copy of the server at a time. */
  async function run({ force = false } = {}) {
    if (!on) return { on: false };
    if (running) return running;
    running = (async () => {
      const st = await state();
      const now = Date.now();
      if (st.hiddenVer !== HIDDEN_VER) force = true;   // the hidden list changed: run a full sync now
      const productsDue = force || !st.productsAt || now - Date.parse(st.productsAt) >= PRODUCTS_EVERY_MS;
      const stockDue = !productsDue && (!st.stockAt || now - Date.parse(st.stockAt) >= STOCK_EVERY_MS);
      if (!productsDue && !stockDue) return { due: false };
      const next = { ...st, lastTryAt: new Date().toISOString() };
      let changed = false;
      try {
        if (productsDue) {
          const r = await syncProducts(st, force);
          next.productsAt = next.stockAt = new Date().toISOString();
          next.hiddenVer = HIDDEN_VER;
          if (!r.unchanged) { next.productsEtag = r.etag; next.counts = r.counts; changed = r.changed; }
        } else {
          const r = await syncStock(st);
          next.stockAt = new Date().toISOString();
          if (!r.unchanged) { next.stockEtag = r.etag; changed = r.changed; }
        }
        next.error = '';
        next.okAt = new Date().toISOString();
      } catch (e) {
        next.error = String(e.message || e).slice(0, 200);
        // try again in a few minutes, not on every request
        if (productsDue) next.productsAt = new Date(now - PRODUCTS_EVERY_MS + 3 * 60 * 1000).toISOString();
        else next.stockAt = new Date(now - STOCK_EVERY_MS + 2 * 60 * 1000).toISOString();
        log(`[krip] ${SHOP_NAME} feed: ${next.error}`);
      }
      await saveState(next);
      if (changed) await onChange();
      return { ok: !next.error, error: next.error, counts: next.counts, changed };
    })();
    try { return await running; } finally { running = null; lookedAt = Date.now(); }
  }

  return {
    on, feedHost, shopName: SHOP_NAME, sellerUser,
    /**
     * Moves the feed's products to a seller account the seller made themselves (with their own username and
     * password). Returns the account they were on before.
     */
    async linkSeller(user, shopName) {
      const before = await sellerUser();
      const now = new Date().toISOString();
      const moved = (await store.listProducts()).filter(p => p.feedId && p.seller !== user)
        .map(p => ({ ...p, seller: user, sellerName: shopName, updatedAt: now }));
      if (moved.length) await store.putProducts(moved);
      await store.kvSet('mps:seller', user);
      return { before, moved: moved.length };
    },
    /** Called on catalogue requests: cheap unless a sync is due. */
    async maybeRun() {
      if (!on || Date.now() - lookedAt < LOOK_EVERY_MS) return;
      lookedAt = Date.now();
      // several copies of the server may be running: only one of them looks each minute
      if ((await store.hit('mps-sync-look', 55)) > 1) return;
      await run().catch(e => log(`[krip] ${SHOP_NAME} feed: ${e.message}`));
    },
    run,
    async status() {
      const st = on ? await state() : {};
      return { on, seller: await sellerUser(), shopName: SHOP_NAME, okAt: st.okAt || null, tryAt: st.lastTryAt || null, error: st.error || '', counts: st.counts || null };
    },
    /** A product photo from the feed, for the shop's photo route (only from the feed's own website). */
    async photo(product) {
      const src = product?.feedImg;
      if (!src) return null;
      let u;
      try { u = new URL(src); } catch { return null; }
      if (u.protocol !== 'https:' || u.hostname !== feedHost) return null;
      const res = await fetchImpl(u.href, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Kripfresh product sync' } });
      const type = (res.headers.get('content-type') || '').split(';')[0].trim();
      if (!res.ok || !/^image\/(webp|jpeg|png|gif|avif)$/.test(type)) return null;
      const body = Buffer.from(await res.arrayBuffer());
      return body.length && body.length <= 5 * 1024 * 1024 ? { type, body } : null;
    },
  };
}

module.exports = { createMpsFeed, mapItem, ID_PREFIX, SHOP_NAME };
