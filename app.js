// KRIP — quick-commerce storefront for Kripfresh.
// Delivery charges, orders, payment and tracking come from the KRIP server (server/). The browser never sees the
// store fee or delivery costs. Customer login is still simulated (the OTP is shown on screen; no SMS is sent).
// Visual 3D motion lives in motion.js; this file tells it what happened through 'krip:*' events.

// The catalogue is built from the store's spreadsheets by tools/build_products.py (data/products.js).
const CATALOG = window.KRIP_CATALOG || { groups: [], departments: [], products: [] };
const GROUPS = CATALOG.groups || [];               // home-page sections: { id, name }
const DEPTS = CATALOG.departments;                 // 29 categories: { id, name, short, group, img }
const deptById = Object.fromEntries(DEPTS.map(d => [d.id, d]));
const groupById = Object.fromEntries(GROUPS.map(g => [g.id, g]));
const deptsIn = g => DEPTS.filter(d => d.group === g);
const KG_STEP = 0.25;                              // loose items sold per kg are added 250 g at a time
// Names from a store's billing system often end in the pack size ("Saffola Active Oil 1lit", "Curd 400g"). The shop
// shows that as the pack size instead, so the card reads "Saffola Active Oil" and "1 L". Search still finds the full name.
const SIZE_AT_END = /\s*\(?\b(\d+(?:\.\d+)?)\s*(ml|l|lt|ltr|ltrs|lit|litre|liter|lr|g|gm|gms|gram|grams|gr|kg|kgs|k)\b\)?$/i;
const unitOf = u => (u === 'ml' ? 'ml' : /^(kg|kgs|k)$/.test(u) ? 'kg' : /^(g|gm|gms|gram|grams|gr)$/.test(u) ? 'g' : 'L');
const squash = v => String(v || '').toLowerCase().replace(/[^a-z0-9.]+/g, '');
function tidyName(raw, size) {
  let name = String(raw || '').trim().replace(/\s*\.+$/, '');
  let pack = String(size || '').trim();
  const m = SIZE_AT_END.exec(name);
  if (m) {
    const found = `${+m[1]} ${unitOf(m[2].toLowerCase())}`;
    const rest = name.slice(0, m.index).replace(/[\s,(-]+$/, '');
    if (rest.length >= 3 && (!pack || /^1\s*(pc|pcs|piece|no|nos|unit)$/i.test(pack) || squash(pack) === squash(found))) {
      name = rest;
      pack = found;
    }
  }
  name = name.replace(/\b(\d+)\s*rs\b\.?/gi, '₹$1');
  if (name === name.toLowerCase()) name = name.replace(/(^|\s)([a-z])/g, (s, a, b) => a + b.toUpperCase());
  return { name: name || String(raw || ''), size: pack };
}
// Products come from the sellers (the server adds them to data/products.js); the shop starts empty.
const PRODUCTS = CATALOG.products.map(([id, raw, d, price, mrp, rawSize, img, kg, seller, stock]) => {
  const { name, size } = kg ? { name: tidyName(raw, '').name, size: rawSize } : tidyName(raw, rawSize);
  const step = kg ? KG_STEP : 1;
  const limit = kg ? 20 : 10; // up to 5 kg, or 10 packs, of one item
  const left = stock === null || stock === undefined ? null : Number(stock);
  return {
    id: String(id), name, raw, dept: DEPTS[d].id, price, mrp: mrp || price, size, img, seller: seller || '', kg: !!kg, step,
    stock: left, max: left === null ? limit : Math.max(0, Math.min(limit, Math.floor(left / step))), // never more than is left
  };
});
const byId = Object.fromEntries(PRODUCTS.map(p => [p.id, p]));
// A product whose photo is missing, or fails to load in this browser, is taken off the shelves (it stays in the cart).
function unlist(id) {
  const i = PRODUCTS.findIndex(p => p.id === id);
  if (i < 0) return false;
  PRODUCTS.splice(i, 1);
  return true;
}
for (const p of [...PRODUCTS]) if (!p.img) unlist(p.id);
const PAGE = 48;                                   // products per "page" in category and search results

// Chennai delivery areas (from data/Chennai_Delivery_Estimates.xlsx). No prices or fees here: the server works
// out the delivery charge, so the store fee never reaches the browser.
const DELIVERY = window.CHENNAI_DELIVERY || { store: {}, areas: [] };
const AREAS = DELIVERY.areas;
const areaById = new Map(AREAS.map(a => [a.id, a]));

// ---------- Server ----------
const ONLINE = location.protocol === 'http:' || location.protocol === 'https:';
let CONFIG = { store: {}, freeDeliveryThreshold: null, payments: { online: false }, addressLookup: false };
let OUT = new Set(); // products the shop has marked out of stock (vendor portal)

async function api(path, { method = 'GET', body } = {}) {
  if (!ONLINE) throw new Error('To order, open the shop through the KRIP server (npm start).');
  let res;
  try {
    res = await fetch(path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('No connection. Please check your internet and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status, data });
  return data;
}

// ---------- Helpers ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const session$ = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
};
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const inr = n => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = p => (p.mrp > p.price ? Math.round((1 - p.price / p.mrp) * 100) : 0);
const plural = (n, w) => `${n.toLocaleString('en-IN')} ${w}${n === 1 ? '' : 's'}`;
const norm = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const fmtKg = kg => (kg < 1 ? `${Math.round(kg * 1000)} g` : `${+kg.toFixed(2)} kg`);
const qtyText = (p, q) => (p.kg ? fmtKg(q * p.step) : String(q));
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const lineTotal = (p, q, price = p.price) => round2(price * q * p.step);
const emit = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));
/** Icons come from icons.js (one consistent line style). */
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const FALLBACK = `<span class="img-fallback" aria-hidden="true">${icon('box')}</span>`;
// Product photos are cleaned up by tools/build_images.py (assets/products: product centred on white). A photo
// that fails to load, or a leftover link to a tiny picture, shows a neutral placeholder (listeners below).
const photo = (p, alt = p.name) => (p.img
  ? `<img data-ph src="${esc(p.img)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
  : FALLBACK);
// Category pictures ship with the shop (assets/categories).
const catPic = (d, lazy = true) => `<img src="${esc(d.img)}" alt="" ${lazy ? 'loading="lazy" ' : ''}decoding="async">`;
PRODUCTS.forEach(p => { p.key = ' ' + norm(p.name) + ' ' + (p.raw !== p.name ? norm(p.raw) + ' ' : ''); });

// ---------- State ----------
let cart = store.get('krip.cart', {});        // { productId: qty } — qty is packs, or 250 g steps for loose items
let cartOrder = store.get('krip.cartOrder', []); // product ids in the order they were added (object keys that look
                                                 // like numbers are always listed in numeric order, not insertion order)
let area = areaById.get(store.get('krip.area', null)) || null;          // chosen Chennai locality
// Many supermarkets: the customer's area goes to the server in a cookie, so the products, prices and stock shown
// come from the stores near them. When a different set of stores serves the new area, the product list reloads.
function setAreaCookie(id) { try { document.cookie = `krip_area=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax`; } catch { /* cookies off */ } }
async function followArea() {
  if (!area || !ONLINE) return;
  setAreaCookie(area.id);
  const cov = CATALOG.coverage;
  if (!cov || cov.areaId === area.id) return;
  try {
    const now = await api(`/api/coverage?areaId=${encodeURIComponent(area.id)}`);
    if (now.storeKey === cov.storeKey) return;
    if (sessionStorage.getItem('krip.reloadedFor') === area.id) return; // once per area, never in a loop
    sessionStorage.setItem('krip.reloadedFor', area.id);
    location.reload();
  } catch { /* offline: keep what is shown */ }
}
let addrLine = store.get('krip.addrLine', store.get('krip.addr', ''));  // house / street (older versions kept one free-text address)
let addrPin = store.get('krip.addrPin', '');                            // 6-digit PIN code (for the rider)
let addrGeo = store.get('krip.addrGeo', null);                          // { lat, lon } when the customer let us detect it
let payMethod = store.get('krip.payMethod', 'online');                  // online | cod
let myOrders = store.get('krip.myOrders', []);                          // [{ id, token }] orders placed on this device
let quote = null;                                                      // the server's delivery quote for this cart
let trackId = null;                                                    // order shown on the tracking screen
let users = store.get('krip.users', {});      // { phone: { name, email, joined } }
let session = store.get('krip.session', null); // logged-in phone number
let qtab = 'all';                             // home-page section tab: all | a group id
let page = 'home';                            // home | cats (when no category or search is open)
let tab = 'all';                              // open category id, 'offers', 'offers:<group or category>', or 'all' for none
let query = '';
// Browser history: each screen (a category, search, the categories page, offers) and each overlay (cart, product
// page, dialogs) is one step, so the phone's Back button goes back inside the shop instead of leaving it.
let histDepth = 0;      // overlay steps we added on top of the current screen
let histSkipPop = 0;    // our own history.go() calls, whose popstate is not a Back press
let histRestoring = false;
let drawerMode = 'cart';                      // cart | orders | track
let pendingCheckout = false;
let wish = store.get('krip.wish', []);
let wishPrice = store.get('krip.wishPrice', {});    // price when each wishlist item was saved, to spot price drops             // products the customer hearted (wishlist), newest first
let recents = store.get('krip.recent', []);        // recent searches, newest first
let bought = store.get('krip.bought', []);         // products ordered on this device, newest first (Buy again)
let addrLabel = store.get('krip.addrLabel', 'Home'); // what the current address is saved as: Home, Work or Other
let savedAddrs = store.get('krip.addrs', []);      // the customer's other addresses: [{ label, areaId, line, pin, geo }]
let filters = { sort: 'rel', under: 0, off: 0 };   // category pages and search: sort, "under ₹", minimum % off
let searching = false;                             // the search screen is open (recent searches and ideas)
let stealAt = null;                                // price store open in "Steal deals" (₹), null = trending
let stealCat = 'all';
let againCat = 'all';
let themeCat = null;
let drawerStack = [];                              // pages open in the cart panel, e.g. ['profile', 'help']

const user = () => (session && users[session] ? { phone: session, ...users[session] } : null);
const fmtPhone = p => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;
// The detected street often already names the area; don't repeat it.
const withArea = (line, a) => (!a ? line : !line ? a.name : line.toLowerCase().includes(a.name.toLowerCase()) ? line : `${line}, ${a.name}`);
const fullAddress = () => (area ? [withArea(addrLine, area), `Chennai ${addrPin}`.trim()].join(', ') : '');
const addressReady = () => !!(area && addrLine && /^6\d{5}$/.test(addrPin));
// The delivery time shown: the store packs and hands over (about 18 minutes, set by the owner), then the ride (3 minutes
// a road km), rounded up to 5 minutes. With a cart, the server's quote knows which store serves it and how far it is.
const etaMins = (a = area) => {
  if (!a) return null;
  if (a === area && quote && !quote.error && Number.isFinite(quote.etaMinutes)) return quote.etaMinutes;
  const e = CONFIG.eta || {};
  return Math.max(10, Math.ceil(((Number.isFinite(e.base) ? e.base : 18) + a.km * (Number.isFinite(e.perKm) ? e.perKm : 3)) / 5) * 5);
};
const fmtEta = m => (m < 60 ? `${m} mins` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const fmtEtaLong = m => (m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const zoneLabel = a => (a.insideGcc ? `${a.zone} · Ward ${a.ward}` : 'Near Chennai');

// ---------- What the home page shows for each section tab ----------
const QTABS = [
  { id: 'all', label: 'All', icon: 'basket' },
  { id: 'grocery', label: 'Grocery', icon: 'leaf' },
  { id: 'snacks', label: 'Snacks & Drinks', icon: 'soda' },
  { id: 'beauty', label: 'Beauty & Care', icon: 'lipstick' },
  { id: 'household', label: 'Household', icon: 'spray' },
].filter(t => t.id === 'all' || groupById[t.id]);

const HOME = {
  all: { featured: ['veg', 'fruits', 'freshjuice', 'sweets', 'pooja', 'icecream', 'exotics'], picks: ['veg', 'munchies', 'staples', 'drinks', 'dairy', 'biscuits'], theme: 'kitchen', rails: ['veg', 'dairy', 'munchies', 'biscuits', 'bath', 'cleaning'] },
  grocery: { featured: ['veg', 'fruits', 'exotics', 'dairy', 'staples', 'masala'], picks: ['veg', 'fruits', 'dairy', 'staples', 'masala', 'breakfast'], theme: 'kitchen', rails: ['veg', 'fruits', 'dairy', 'staples', 'breakfast', 'packaged'] },
  snacks: { featured: ['freshjuice', 'munchies', 'sweets', 'icecream', 'drinks', 'biscuits'], picks: ['munchies', 'biscuits', 'sweets', 'drinks', 'tea', 'icecream'], theme: 'snacks', rails: ['munchies', 'biscuits', 'sweets', 'drinks', 'tea'] },
  beauty: { featured: ['skin', 'hair', 'bath', 'fragrance', 'baby', 'health'], picks: ['bath', 'hair', 'skin', 'oral', 'fragrance', 'grooming'], theme: 'care', rails: ['bath', 'hair', 'skin', 'oral', 'baby'] },
  household: { featured: ['pooja', 'cleaning', 'laundry', 'fresheners', 'kitchen', 'kids'], picks: ['cleaning', 'laundry', 'pooja', 'fresheners', 'kitchen', 'kids'], theme: 'pooja', rails: ['cleaning', 'laundry', 'pooja', 'fresheners'] },
};
const THEMES = {
  kitchen: { kicker: 'Kripfresh specials', title: 'South Indian Kitchen', sub: 'Idli, dosa and filter coffee essentials', cats: ['staples', 'breakfast', 'masala', 'dairy', 'tea', 'veg'] },
  snacks: { kicker: 'Tea time', title: 'Evening Snacks', sub: 'Murukku, biscuits and something to sip', cats: ['munchies', 'biscuits', 'tea', 'freshjuice', 'sweets', 'drinks'] },
  care: { kicker: 'Self care', title: 'Glow & Groom', sub: 'Everything for your daily routine', cats: ['skin', 'hair', 'bath', 'fragrance', 'grooming', 'oral'] },
  pooja: { kicker: 'Home & pooja', title: 'Clean Home, Happy Home', sub: 'Pooja needs and cleaning essentials', cats: ['pooja', 'cleaning', 'laundry', 'fresheners', 'kitchen', 'kids'] },
};
// Featured tile colours: shades of the shop's green, plus two light ones with dark text.
const FEAT_COLORS = [['#0a7f3f', '#19b35d'], ['#05502a', '#0c8a44'], ['#e0f5e8', '#b9e8cb', 1], ['#0b6b5e', '#12a58c'], ['#ecf8dc', '#cdeca8', 1], ['#0f5132', '#1f9d55']];
const SEARCH_HINTS = ['rice', 'milk', 'atta', 'onion', 'bread', 'eggs', 'dal', 'chips', 'shampoo', 'agarbatti', 'coffee', 'detergent', 'biscuits'];

// ---------- Products ----------
const byDept = Object.fromEntries(DEPTS.map(d => [d.id, []]));
PRODUCTS.forEach(p => byDept[p.dept].push(p)); // catalogue order: products with photos first
const known = ids => ids.filter(id => deptById[id] && byDept[id].length);

function control(p) {
  const q = cart[p.id] || 0;
  const id = esc(p.id);
  const unit = p.kg ? '250 g' : 'one';
  const out = OUT.has(p.id);
  if (!q && out) return '<span class="sold-out">Sold out</span>';
  return q
    ? `<div class="stepper${p.kg ? ' wide' : ''}">
        <button type="button" data-dec="${id}" aria-label="Remove ${unit} of ${esc(p.name)}">${icon('minus')}</button>
        <span>${qtyText(p, q)}</span>
        <button type="button" data-inc="${id}" aria-label="Add ${unit} more of ${esc(p.name)}" ${out ? 'disabled' : ''}>${icon('plus')}</button>
      </div>`
    : `<button type="button" class="add" data-inc="${id}" aria-label="Add ${esc(p.name)} to cart">ADD</button>`;
}

const wished = id => wish.includes(id);
const heart = p => `<button type="button" class="wish${wished(p.id) ? ' on' : ''}" data-wish="${esc(p.id)}" aria-pressed="${wished(p.id)}"
  aria-label="Wishlist: ${esc(p.name)}">${icon('heart')}</button>`;
/** A product card: photo with a heart and ADD, then the price pill, the saving in rupees, name and pack size. */
function card(p, { mini = false } = {}) {
  const save = p.mrp > p.price ? round2(p.mrp - p.price) : 0;
  return `
    <article class="card${OUT.has(p.id) ? ' is-out' : ''}${mini ? ' mini-card' : ''}" data-pid="${esc(p.id)}">
      <div class="card-media">${photo(p)}${heart(p)}
        <div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div>
      </div>
      <div class="card-price"><b class="pp">${inr(p.price)}${p.kg ? '<small>/kg</small>' : ''}</b>${save ? `<s>${inr(p.mrp)}</s>` : ''}</div>
      ${save ? `<p class="tag-off">${inr(save < 10 ? save : Math.round(save))} OFF</p>` : ''}
      <h4 class="card-name"><button type="button" class="card-open" data-open="${esc(p.id)}">${esc(p.name)}</button></h4>
      <p class="card-size">${esc(p.kg ? 'Sold by weight' : p.size || '')}</p>
    </article>`;
}

// ---------- Header tabs and side rail ----------
function renderQtabs() {
  $('#qtabs').innerHTML = QTABS.map(t => `
    <button type="button" class="qtab${t.id === qtab ? ' on' : ''}" data-qtab="${t.id}" aria-pressed="${t.id === qtab}">
      ${icon(t.icon)}<span>${esc(t.label)}</span>
    </button>`).join('');
}

function setQtab(id) {
  if (!QTABS.some(t => t.id === id)) return;
  qtab = id;
  page = 'home';
  tab = 'all';
  query = '';
  $('#search').value = '';
  syncSearchHint();
  renderQtabs();
  renderHome();
  renderView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------- Home ----------
function sectionTile(d) {
  return `<button type="button" class="tile" data-tab="${d.id}">
      <span class="tile-pic">${catPic(d)}</span><span class="tile-name">${esc(d.name)}</span>
    </button>`;
}

// Shown while sellers have not listed anything (yet) in this part of the shop.
function openingSoon(scope) {
  return `
    <section class="opening" data-reveal>
      <img class="opening-art" src="${esc(deptById.veg?.img || '')}" alt="" decoding="async">
      <div class="opening-text">
        <p class="opening-kicker">${scope ? esc(scope) : 'Opening soon'}</p>
        <h2>${scope ? 'No products here yet' : 'Our sellers are stocking the shelves'}</h2>
        <p>Products appear here as soon as sellers add them. Check back soon.</p>
      </div>
    </section>`;
}

function categorySections(groupIds) {
  groupIds = groupIds.filter(g => deptsIn(g).some(d => byDept[d.id].length));
  if (!groupIds.length) return openingSoon();
  return groupIds.map(g => `
    <section class="cat-section" aria-label="${esc(groupById[g].name)}" data-reveal>
      <h2 class="block-title">${esc(groupById[g].name)}</h2>
      <div class="cat-grid">${deptsIn(g).filter(d => byDept[d.id].length).map(sectionTile).join('')}</div>
    </section>`).join('');
}

/** A row of product cards that scrolls sideways, with a full-width "See all" under it (as on the quick-commerce apps). */
function rail(list, seeAll, { title = '', count = 0, mini = false } = {}) {
  if (!list.length) return '';
  return `
    <div class="rail-box">
      <button type="button" class="rail-btn" data-rail="-1" aria-label="Scroll ${esc(title)} back">${icon('chevron-left')}</button>
      <div class="rail">${list.map(p => card(p, { mini })).join('')}</div>
      <button type="button" class="rail-btn" data-rail="1" aria-label="Scroll ${esc(title)} forward">${icon('chevron-right')}</button>
    </div>
    ${seeAll ? `<button type="button" class="see-all-bar" data-tab="${esc(seeAll)}">See all${count > list.length ? ` ${count.toLocaleString('en-IN')} products` : ''}${icon('chevron-right', 'ic-xs')}</button>` : ''}`;
}
const shelf = (title, list, tabId, total, extra = '') => `
  <section class="shelf" aria-label="${esc(title)}" data-reveal>
    <div class="block-head"><h2 class="block-title">${esc(title)}</h2>${extra}${tabId && total > list.length
      ? `<button type="button" class="see-all-link" data-tab="${esc(tabId)}">See all${icon('chevron-right', 'ic-xs')}</button>` : ''}</div>
    ${rail(list, tabId, { title, count: total })}
  </section>`;

// Price stores for "Steal deals": everything under ₹19, ₹29, ₹49, ₹99 or ₹199 (packs, not loose items).
const STEAL_AT = [19, 29, 49, 99, 199];
const underList = n => PRODUCTS.filter(p => !p.kg && p.price <= n).sort((a, b) => pct(b) - pct(a) || a.price - b.price);
const boughtList = () => bought.map(id => byId[id]).filter(Boolean);

const maxOff = list => list.reduce((m, p) => Math.max(m, pct(p)), 0);

function renderHome() {
  const cfg = HOME[qtab] || HOME.all;
  const noStore = $('#noStore');
  if (noStore) {
    const none = Boolean(area && CATALOG.coverage && CATALOG.coverage.areaId === area.id && CATALOG.coverage.stores === 0);
    noStore.hidden = !none;
    if (none) {
      const asked = store.get(`krip.asked.${area.id}`, 0);
      noStore.innerHTML = `<b>We don't deliver to ${esc(area.name)} yet</b><span>Kripfresh is coming to more areas soon. Try another delivery address.</span>
        ${asked ? `<span class="ns-done">We'll let you know when we deliver here.</span>` : ONLINE ? `
        <div class="ns-ask"><input id="notifyPhone" class="input" inputmode="tel" maxlength="13" placeholder="Mobile number (optional)" aria-label="Mobile number (optional)">
          <button type="button" class="btn btn-primary" data-act="notify-area">Tell me when you deliver here</button></div>` : ''}`;
    }
  }
  const groups = qtab === 'all' ? GROUPS.map(g => g.id) : [qtab];
  const inScope = p => qtab === 'all' || deptById[p.dept].group === qtab;
  const scoped = PRODUCTS.filter(inScope);
  const offAll = qtab === 'all' ? 'offers' : `offers:${qtab}`;

  // Category strip in the hero: "Top deals" first, then the section's categories
  const stripIds = [...new Set([...known(cfg.featured), ...groups.flatMap(g => deptsIn(g).map(d => d.id)).filter(id => byDept[id]?.length)])].slice(0, 14);
  const topOff = maxOff(scoped);
  $('#featRail').innerHTML = (topOff >= 5 ? `<button type="button" class="feat feat-deals" data-tab="${offAll}">
      <span class="feat-pic"><span class="feat-pct">${topOff}%<small>OFF</small></span></span><span class="feat-name">Top deals</span></button>` : '') +
    stripIds.map((id, i) => `<button type="button" class="feat" data-tab="${id}">
      <span class="feat-pic"><img src="${esc(deptById[id].img)}" alt="" decoding="async" ${i > 5 ? 'loading="lazy"' : ''}></span>
      <span class="feat-name">${esc(deptById[id].short)}</span></button>`).join('');

  // Hero product row: biggest savings in this section
  const deals = scoped.filter(p => p.img && pct(p) >= 5).sort((a, b) => pct(b) - pct(a));
  const heroList = (deals.length >= 4 ? deals : scoped).slice(0, 12);
  $('#heroRail').innerHTML = rail(heroList, deals.length >= 4 ? offAll : (stripIds[0] || ''), { title: 'Top deals', count: deals.length >= 4 ? deals.length : scoped.length });

  renderExplore();
  renderOfferCards();

  // Buy again: what was ordered on this device, with a tab per category
  const again = boughtList().filter(inScope);
  const againDepts = [...new Set(again.map(p => p.dept))];
  if (!againDepts.includes(againCat)) againCat = 'all';
  const againShown = again.filter(p => againCat === 'all' || p.dept === againCat);
  $('#againBlock').hidden = !again.length;
  $('#againBlock').innerHTML = again.length ? `
    <h2 class="block-title" id="againTitle">Buy again</h2>
    <div class="utabs" role="tablist">${[['all', 'All items'], ...againDepts.map(id => [id, deptById[id].short])].map(([id, name]) => `
      <button type="button" role="tab" class="utab${id === againCat ? ' on' : ''}" aria-selected="${id === againCat}" data-again="${esc(id)}">${esc(name)}</button>`).join('')}</div>
    ${rail(againShown.slice(0, 12), 'again', { title: 'Buy again', count: again.length })}` : '';

  // Steal deals: price stores
  renderSteal(inScope);

  // Theme: a tinted block with its own category tabs and a product row
  const festStore = SEASON && qtab === 'all' && window.KripFestive ? window.KripFestive.store(SEASON.id) : null;
  const theme = festStore && known(festStore.cats).length >= 2 ? festStore : THEMES[cfg.theme];
  const deep = theme === festStore ? window.KripFestive.deep(SEASON.id) : null;
  const themeCats = known(theme.cats);
  if (!themeCats.includes(themeCat)) themeCat = themeCats[0] || null;
  $('#themeBlock').innerHTML = themeCats.length ? `
    <div class="theme${deep ? ' theme-season' : ''}" aria-label="${esc(theme.title)}"${deep ? ` style="--d1:${deep[0]};--d2:${deep[1]}"` : ''}>
      <div class="theme-head">
        <p class="theme-kicker">${esc(theme.kicker)}</p>
        <h2 class="theme-title">${esc(theme.title)}</h2>
        <p class="theme-sub">${esc(theme.sub)}</p>
      </div>
      <div class="utabs theme-tabs" role="tablist">${themeCats.map(id => `
        <button type="button" role="tab" class="utab${id === themeCat ? ' on' : ''}" aria-selected="${id === themeCat}" data-theme-cat="${id}">${esc(deptById[id].short)}</button>`).join('')}</div>
      ${rail(byDept[themeCat].slice(0, 10), themeCat, { title: theme.title, count: byDept[themeCat].length })}
    </div>` : '';

  // Picture grid for every category in the section(s)
  $('#catGrid').innerHTML = scoped.length ? categorySections(groups) : openingSoon(qtab === 'all' ? '' : QTABS.find(t => t.id === qtab)?.label);

  // Product rows per category
  $('#shelves').innerHTML = known(cfg.rails).map(id => shelf(deptById[id].name, byDept[id].slice(0, 12), id, byDept[id].length)).join('');
  updateRailButtons();
  emit('krip:rendered');
}

/** Explore: big tiles. The admin's offer tiles first, then the shop's own: deals, fresh, price stores, buy again. */
function renderExplore() {
  const tiles = (CONFIG.tiles || []).filter(t => t.tab === 'offers' || t.tab.startsWith('offers:') || byDept[t.tab]?.length)
    .map(t => ({ tab: t.tab, title: t.title, sub: t.sub, badge: t.badge, style: `--c1:${t.c1};--c2:${t.c2}`, admin: true }));
  const off = maxOff(PRODUCTS);
  const pic = id => deptById[id]?.img;
  if (off >= 5) tiles.push({ tab: 'offers', title: 'Deal zone', sub: `Up to ${off}% off`, img: pic('munchies') || pic('staples'), cls: 'ex-deal' });
  if (byDept.veg?.length || byDept.fruits?.length) tiles.push({ tab: byDept.veg?.length ? 'veg' : 'fruits', title: 'Fresh today', sub: 'Fruits & vegetables', img: pic('veg') || pic('fruits'), cls: 'ex-fresh' });
  const under = STEAL_AT.find(n => underList(n).length >= 6);
  if (under) tiles.push({ tab: `under:${under}`, title: `Under ${inr(under)}`, sub: `${underList(under).length} products`, img: pic('biscuits') || pic('munchies'), cls: 'ex-under' });
  if (boughtList().length) tiles.push({ tab: 'again', title: 'Buy again', sub: 'Your usual items', img: pic('dairy') || pic('staples'), cls: 'ex-again' });
  if (byDept.pooja?.length) tiles.push({ tab: 'pooja', title: 'Pooja store', sub: 'Daily pooja needs', img: pic('pooja'), cls: 'ex-pooja' });
  const shown = tiles.slice(0, 6);
  $('#exploreBlock').hidden = !shown.length;
  $('#otiles').innerHTML = shown.map((t, i) => `
    <button type="button" class="otile ${t.cls || ''}${i === 1 || (shown.length === 4 && i === 2) ? ' wide' : ''}" data-tab="${esc(t.tab)}" ${t.style ? `style="${esc(t.style)}"` : ''}>
      ${t.badge ? `<span class="otile-badge">${esc(t.badge)}</span>` : ''}
      <span class="otile-text"><b>${esc(t.title)}</b>${t.sub ? `<span>${esc(t.sub)}</span>` : ''}</span>
      ${t.img ? `<img src="${esc(t.img)}" alt="" loading="lazy" decoding="async">` : ''}
    </button>`).join('');
}

/** Offers for you: the festival offer, free delivery, coupons and ways to pay, as small cards. */
function renderOfferCards() {
  const f = CONFIG.festival;
  const t = CONFIG.freeDeliveryThreshold;
  const cards = [
    f && { ic: 'sparkle', b: `${f.name}: ${f.pct}% off`, s: f.minOrder ? `On orders of ${inr(f.minOrder)} or more` : 'Taken off at checkout', tab: 'offers' },
    t && { ic: 'scooter', b: 'Free delivery', s: `On orders of ${inr(t)} or more`, act: 'free-rules' },
    CONFIG.coupons && { ic: 'tag', b: 'Have a coupon code?', s: 'Apply it in your cart', act: 'cart' },
    { ic: PAYS().cod ? 'cash' : 'card', b: PAYS().both ? 'Pay online or cash' : PAYS().on ? 'Pay online' : 'Cash on delivery', s: PAYS().both ? 'UPI, cards or cash at your door' : PAYS().on ? 'UPI, cards or net banking' : 'Pay the rider at your door', act: 'help' },
  ].filter(Boolean);
  $('#offersBlock').hidden = !ONLINE || cards.length < 2;
  $('#offerCards').innerHTML = cards.map(c => `
    <button type="button" class="offer-card" ${c.tab ? `data-tab="${c.tab}"` : `data-act="${c.act}"`}>
      <span class="oc-ic">${icon(c.ic)}</span><span class="oc-text"><b>${esc(c.b)}</b><small>${esc(c.s)}</small></span>${icon('chevron-right', 'ic-sm')}
    </button>`).join('');
}

/** Steal deals: "Trending" (biggest savings) and price stores, each with category chips and a 3-column grid. */
function renderSteal(inScope = () => true) {
  const box = $('#stealBlock');
  const stores = STEAL_AT.filter(n => underList(n).filter(inScope).length >= 3);
  if (!stores.length) { box.hidden = true; box.innerHTML = ''; return; }
  if (stealAt !== null && !stores.includes(stealAt)) stealAt = null;
  const base = stealAt === null
    ? PRODUCTS.filter(p => inScope(p) && pct(p) >= 5).sort((a, b) => pct(b) - pct(a))
    : underList(stealAt).filter(inScope);
  const cats = [...new Set(base.map(p => p.dept))].slice(0, 8);
  if (stealCat !== 'all' && !cats.includes(stealCat)) stealCat = 'all';
  const list = base.filter(p => stealCat === 'all' || p.dept === stealCat);
  box.hidden = false;
  box.innerHTML = `
    <div class="steal">
      <h2 class="block-title" id="stealTitle">Steal deals</h2>
      <p class="block-sub">${stealAt === null ? 'The biggest savings today' : `Everything under ${inr(stealAt)}`}</p>
      <div class="steal-tabs" role="tablist">
        <button type="button" role="tab" class="steal-tab${stealAt === null ? ' on' : ''}" aria-selected="${stealAt === null}" data-steal="">${icon('flame')}<small>Trending</small></button>
        ${stores.map(n => `<button type="button" role="tab" class="steal-tab${stealAt === n ? ' on' : ''}" aria-selected="${stealAt === n}" data-steal="${n}"><b>₹${n}</b><small>Store</small></button>`).join('')}
      </div>
      <div class="chips-row">${[['all', 'All', null], ...cats.map(id => [id, deptById[id].short, deptById[id].img])].map(([id, name, img]) => `
        <button type="button" class="pchip${id === stealCat ? ' on' : ''}" data-steal-cat="${id}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : icon('grid', 'ic-sm')}${esc(name)}</button>`).join('')}</div>
      <div class="steal-grid">${list.slice(0, 6).map(p => card(p, { mini: true })).join('')}</div>
      <button type="button" class="see-all-bar" data-tab="${stealAt === null ? 'offers' : `under:${stealAt}`}">See all${icon('chevron-right', 'ic-xs')}</button>
    </div>`;
}

function renderCatsPage() {
  $('#catsAll').innerHTML = categorySections(GROUPS.map(g => g.id));
}

/** What the admin set up: announcement strip, festival offer banner, offer tiles, and the store's contact details. */
// ---------- Festival look: on a festival (and the days around it) the shop dresses up for it ----------
// The server says which festival is on (CONFIG.season); festive.js and festive.css are loaded only then.
// ?festival=<name> in the address shows one festival's look to this visitor only (for the owner to check it).
let SEASON = null;
let festiveFiles = null;
const SEASON_PREVIEW = (() => { try { return new URLSearchParams(location.search).get('festival'); } catch { return null; } })();
const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
function loadFestive() {
  if (!festiveFiles) {
    festiveFiles = new Promise(resolve => {
      let left = 2;
      const done = () => { left -= 1; if (!left) resolve(window.KripFestive || null); };
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = 'festive.css';
      css.onload = css.onerror = done;
      const js = document.createElement('script');
      js.src = 'festive.js';
      js.onload = js.onerror = done;
      document.head.append(css, js);
    });
  }
  return festiveFiles;
}
async function setSeason(s) {
  const next = s && s.id ? s : null;
  if ((next?.id || null) === (SEASON?.id || null) && next?.title === SEASON?.title) return;
  SEASON = next;
  const fx = SEASON ? await loadFestive() : window.KripFestive;
  if (!fx) { SEASON = null; return; }
  fx.apply(SEASON);
  renderPromos();
  renderHome();
}
// The same day, a returning visitor sees the festival look at once (the server's answer follows a moment later).
if (!SEASON_PREVIEW) {
  const seen = store.get('krip.season', null);
  if (seen?.on === todayIst() && seen.season) setSeason(seen.season);
}

// ---------- Posters: the slider at the top of the home page ----------
// The festival's banner (or the admin's festival offer) comes first, then the admin's own banner (Shop text), then the
// shop's posters, each one only when its category has products. A pastel panel with the logo tab, a big headline and a
// button on the left; a picture scene behind a curved orange edge on the right.
const pArrow = () => icon('arrow-left', 'ic-xs p-arrow'); // drawn flipped: it points right
const pTab = dark => `<span class="p-tab" aria-hidden="true"><img src="assets/brand/${dark ? 'mark-white-64' : 'mark-64'}.png" alt="" width="64" height="64" draggable="false"><b>kripfresh</b></span>`;
/** The category photos on a poster, placed by the poster's own CSS (.pp-1, .pp-2, .pp-3). */
const pPics = (ids, set) => ids.map((id, k) => (deptById[id]?.img ? `<img class="p-pic pi-${set}-${k + 1}" src="${esc(deptById[id].img)}" alt="" decoding="async" draggable="false">` : '')).join('');
/** An orange price tag that hangs and sways a little. */
const pTag = html => `<span class="p-tag"><svg viewBox="0 0 150 84" aria-hidden="true"><path d="M150 0 C 132 6 116 16 112 30" fill="none" stroke="#7a4b1f" stroke-width="2.4"/><path d="M38 22 H138 a10 10 0 0 1 10 10 V74 a10 10 0 0 1 -10 10 H38 L8 53 Z" fill="#f47a1f"/><path d="M38 22 H138 a10 10 0 0 1 10 10 V40 C 110 34 70 40 38 22 Z" fill="#ff9a45" opacity=".55"/><circle cx="34" cy="53" r="6.5" fill="#fff8e6"/></svg><b>${html}</b></span>`;
/** A paper grocery bag with the Kripfresh mark, groceries standing up out of it. */
const pBag = ids => `<span class="p-bag">
    <svg class="p-bag-back" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M13 0 H87 L92 14 H8 Z" fill="#8a5a2b"/></svg>
    ${pPics(ids, 'bag')}
    <svg class="p-bag-front" viewBox="0 0 100 100" aria-hidden="true">
      <path d="M8 14 H92 L98 97 Q98 100 95 100 H5 Q2 100 2 97 Z" fill="#c98f52"/>
      <path d="M8 14 H92 L92.6 22 H7.4 Z" fill="#b57a3f"/>
      <path d="M60 14 L98 97 Q98 100 95 100 H78 Z" fill="#000" opacity=".08"/>
      <path d="M31 14 C 31 -4 49 -4 49 14" fill="none" stroke="#7a4b1f" stroke-width="2.6"/>
      <path d="M51 14 C 51 -4 69 -4 69 14" fill="none" stroke="#7a4b1f" stroke-width="2.6"/>
      <circle cx="50" cy="54" r="13" fill="#fff" opacity=".94"/>
      <image href="assets/brand/mark-64.png" x="41" y="45" width="18" height="18"/>
      <text x="50" y="80" text-anchor="middle" font-family="Poppins, sans-serif" font-weight="800" font-size="8.5" fill="#fff" opacity=".95">kripfresh</text>
    </svg>
  </span>`;
/** A shop front: a striped awning with groceries on the counter under it. */
const pShop = ids => `<span class="p-shop">
    <svg class="p-awning" viewBox="0 0 200 54" preserveAspectRatio="none" aria-hidden="true">
      <rect x="0" y="0" width="200" height="8" fill="#0b3f1c"/>
      ${Array.from({ length: 8 }, (_, k) => `<path d="M${k * 25} 8 H${k * 25 + 25} V38 A12.5 12.5 0 0 1 ${k * 25} 38 Z" fill="${k % 2 ? '#ffffff' : '#2bb24c'}"/>`).join('')}
    </svg>
    ${pPics(ids, 'shop')}
    <span class="p-counter"></span>
  </span>`;

function posterHtml(p) {
  return `<button type="button" class="poster p-${p.theme}${p.cls ? ` ${p.cls}` : ''}" ${p.go}${p.style ? ` style="${p.style}"` : ''}>
    <span class="p-edge" aria-hidden="true"></span><span class="p-scene" aria-hidden="true"></span>
    <span class="p-art" aria-hidden="true">${p.art || ''}</span>
    <span class="p-top">${pTab(p.dark)}${p.kicker && p.kicker.length <= 26 ? `<span class="p-kick">${p.kicker}</span>` : ''}</span>
    <span class="p-copy">
      ${p.kicker && p.kicker.length > 26 ? `<span class="p-kick">${p.kicker}</span>` : ''}
      <span class="p-head">${p.head}</span>
      ${p.sub ? `<span class="p-sub">${p.sub}</span>` : ''}
      ${p.small ? `<small class="p-small">${p.small}</small>` : ''}
      ${p.cta ? `<span class="p-cta">${esc(p.cta)}${pArrow()}</span>` : ''}
    </span>
  </button>`;
}

/** The shop's posters, in order. The admin's banner first; the rest unless the admin switched them off (Shop text). */
function posterList(mins) {
  const has = id => byDept[id]?.length > 0;
  const tx = TXT(), b = tx.banner, out = [];
  if (b.show) {
    const fresh = freshTab();
    out.push(posterHtml({
      theme: 'lime', cls: 'banner-fresh', go: fresh ? `data-tab="${fresh}"` : 'data-nav="cats"',
      kicker: esc(b.kicker || (mins ? `Delivery in ${fmtEta(mins)}` : 'Delivered across Chennai')),
      head: br(b.headline), sub: b.sub ? esc(b.sub) : '', cta: b.cta,
      art: pPics(['fruits', 'exotics', 'veg'].filter(has), 'lime'),
    }));
  }
  if (tx.sections.posters === false || !PRODUCTS.length) return out;
  const free = CONFIG.freeDeliveryThreshold;
  out.push(posterHtml({
    theme: 'mint', go: 'data-nav="cats"', head: 'Groceries to<br>your door.',
    sub: `${mins ? `In about ${fmtEta(mins)}` : 'Delivered'} from supermarkets near you.${free ? ` Free delivery over ${inr(free)}.` : ''}`,
    cta: 'Order groceries', art: pBag(['dairy', 'veg', 'fruits'].filter(has).slice(0, 3)),
  }));
  if (has('staples') || has('masala')) {
    const off = maxOff(PRODUCTS.filter(p => ['staples', 'masala', 'kitchen', 'packaged', 'breakfast'].includes(p.dept)));
    out.push(posterHtml({
      theme: 'cream', go: off >= 5 ? 'data-tab="offers"' : `data-tab="${has('staples') ? 'staples' : 'masala'}"`,
      head: 'Good food.<br>Smart shop.', sub: 'Rice, atta, dal, oil and masala for the week.', cta: 'Shop essentials',
      art: pPics(['staples', 'veg', 'masala'].filter(has), 'cream') + (off >= 5 ? pTag(`Up to<br>${off}% OFF`) : ''),
    }));
  }
  if (has('dairy')) out.push(posterHtml({ theme: 'sky', go: 'data-tab="dairy"', head: 'Morning<br>essentials.', sub: 'Milk, curd, butter, paneer, bread and eggs.', cta: 'Shop dairy', art: pPics(['breakfast', 'dairy'].filter(has), 'sky') }));
  if (has('exotics')) out.push(posterHtml({ theme: 'blush', go: 'data-tab="exotics"', head: 'Taste the<br>exotic.', sub: 'Avocado, kiwi, dragon fruit and berries.', cta: 'Shop exotics', art: pPics(['fruits', 'exotics'].filter(has), 'blush') }));
  if (has('munchies') || has('drinks')) out.push(posterHtml({ theme: 'sun', go: `data-tab="${has('munchies') ? 'munchies' : 'drinks'}"`, head: 'Snack time,<br>sorted.', sub: 'Murukku, mixture, chips and cold drinks.', cta: 'Shop snacks', art: pPics(['drinks', 'munchies'].filter(has), 'sun') }));
  if (has('pooja')) out.push(posterHtml({ theme: 'peach', go: 'data-tab="pooja"', head: 'Pooja<br>essentials.', sub: 'Agarbathi, camphor, kumkum, diyas and flowers.', cta: 'Shop pooja items', art: pPics(['pooja'], 'peach') }));
  out.push(posterHtml({
    theme: 'forest', dark: true, go: 'data-href="/seller"', head: 'Own a<br>supermarket?',
    sub: 'Sell on Kripfresh and get orders from homes near your store.', cta: 'Register your store',
    art: pShop(['staples', 'veg', 'fruits'].filter(has).slice(0, 3)),
  }));
  return out;
}

// The slider: one poster at a time on phones, two side by side from 720px. It loops, moves on every 5 seconds (the
// green bar in the dots shows the time; it waits while the pointer is over it, while a finger holds it, while it is out
// of sight, and when the customer's phone asks for less motion), and can be swiped or moved with the arrows and dots.
let pstAt = 0;        // the poster shown first; kept when the slider is drawn again
let pstStop = null;   // undoes the last slider's listeners
const PST_WIDE = '(min-width: 720px)';
function mountPosters(fb, slides) {
  pstStop?.();
  pstStop = null;
  const n = slides.length;
  fb.hidden = !n;
  if (!n) { fb.innerHTML = ''; return; }
  const C = n > 1 ? 2 : 0; // copies at each end, so the loop never shows a gap
  pstAt = Math.min(pstAt, n - 1);
  const copy = h => h.replace(/<button /, '<button tabindex="-1" ');
  const ring = C ? [...slides.slice(-C).map(copy), ...slides, ...slides.slice(0, C).map(copy)] : slides;
  fb.innerHTML = `<div class="posters${n === 1 ? ' is-one' : ''}" role="region" aria-roledescription="carousel" aria-label="Offers and highlights">
    <div class="pst-stage">
      <div class="pst-view"><div class="pst-track" style="--pos:${C + pstAt}">
        ${ring.map((h, k) => { const real = k - C; const extra = real < 0 || real >= n;
          return `<div class="pst-slide" ${extra ? 'aria-hidden="true"' : `role="group" aria-roledescription="slide" aria-label="${real + 1} of ${n}"`}>${h}</div>`; }).join('')}
      </div></div>
      ${C ? `<button type="button" class="pst-arrow prev" data-pst="-1" aria-label="Previous poster">${icon('chevron-left')}</button>
      <button type="button" class="pst-arrow next" data-pst="1" aria-label="Next poster">${icon('chevron-right')}</button>` : ''}
    </div>
    ${C ? `<div class="pst-dots">${slides.map((_, k) => `<button type="button" class="pst-dot${k === pstAt ? ' on' : ''}" data-pst-to="${k}" aria-label="Poster ${k + 1}"><span><i></i></span></button>`).join('')}</div>` : ''}
  </div>`;
  if (C) pstStop = runPosters(fb.firstElementChild, n, C);
}

function runPosters(root, n, C) {
  const track = root.querySelector('.pst-track');
  const dots = [...root.querySelectorAll('.pst-dot')];
  const wide = matchMedia(PST_WIDE);
  const per = () => (wide.matches ? 2 : 1);
  const real = k => ((k % n) + n) % n;
  let i = pstAt, drag = null, swallow = 0;
  const place = (k, glide) => {
    track.classList.toggle('no-glide', !glide);
    track.style.setProperty('--pos', C + k);
    if (!glide) { void track.offsetWidth; track.classList.remove('no-glide'); }
  };
  const mark = () => {
    pstAt = real(i);
    dots.forEach((d, k) => { d.classList.toggle('on', k === pstAt); if (k === pstAt) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); });
  };
  const settle = () => { if (i < 0 || i >= n) { i = real(i); place(i, false); } };
  const go = k => {
    if (root.classList.contains('is-still')) return;
    settle();
    i = k;
    place(i, true);
    mark();
    // no slide to wait for (less motion): leave a copy at once for the poster it copies
    requestAnimationFrame(() => { if (!track.getAnimations().length) settle(); });
  };
  const still = () => { // two posters on a wide screen: both show, nothing moves
    const on = n <= per();
    root.classList.toggle('is-still', on);
    if (on) { i = 0; place(0, false); mark(); }
  };
  still();
  wide.addEventListener('change', still);
  track.addEventListener('transitionend', e => { if (e.target === track && e.propertyName === 'transform') settle(); });
  // the green bar in the active dot fills in 5 seconds; when it is full, the next poster comes in
  root.querySelector('.pst-dots').addEventListener('animationend', e => { if (e.target.closest('.pst-dot.on')) go(i + 1); });
  root.addEventListener('click', e => { if (Date.now() < swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-pst], [data-pst-to]');
    if (!b) return;
    if (b.dataset.pst) go(i + Number(b.dataset.pst));
    else go(Number(b.dataset.pstTo));
  });
  root.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    go(i + (e.key === 'ArrowRight' ? 1 : -1));
  });
  // a poster reached with the Tab key comes into view
  track.addEventListener('focusin', e => {
    const k = [...track.children].indexOf(e.target.closest('.pst-slide')) - C;
    if (k >= 0 && k < n && (k < real(i) || k >= real(i) + per())) go(k);
  });
  // swipe (and drag with a mouse)
  track.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), on: false };
  });
  track.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
      if (Math.abs(dx) < 8 || root.classList.contains('is-still')) return;
      drag.on = true;
      settle();
      track.setPointerCapture(e.pointerId);
      track.classList.add('no-glide');
      root.classList.add('is-held');
    }
    track.style.setProperty('--drag', `${dx}px`);
  });
  const release = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.on) return;
    const dx = e.clientX - d.x;
    const w = track.firstElementChild.getBoundingClientRect().width;
    const fast = Math.abs(dx) / Math.max(1, performance.now() - d.t) > 0.45;
    track.classList.remove('no-glide');
    track.style.setProperty('--drag', '0px');
    root.classList.remove('is-held');
    swallow = Date.now() + 350;
    go(i + (Math.abs(dx) > w * 0.16 || (fast && Math.abs(dx) > 24) ? (dx < 0 ? 1 : -1) : 0));
  };
  track.addEventListener('pointerup', release);
  track.addEventListener('pointercancel', release);
  // nothing moves while the slider is out of sight
  const seen = new IntersectionObserver(([en]) => root.classList.toggle('is-away', !en.isIntersecting));
  seen.observe(root);
  return () => { seen.disconnect(); wide.removeEventListener('change', still); };
}

function renderPromos() {
  const sf = CONFIG.storefront || {};
  const f = CONFIG.festival;
  const strip = $('#promoStrip');
  strip.hidden = !sf.announcement;
  strip.textContent = sf.announcement || '';
  const fb = $('#festBlock');
  const mins = area ? etaMins() : null;
  const offerSmall = f ? `Taken off at checkout automatically${f.minOrder ? ` on orders of ${inr(f.minOrder)} or more` : ''}${f.maxDiscount ? `, up to ${inr(f.maxDiscount)}` : ''}${f.endsOn ? `. Ends ${new Date(f.endsOn + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}.` : '';
  const slides = [];
  if (SEASON && window.KripFestive) {
    const lead = window.KripFestive.tabs(SEASON.id).find(id => deptById[id] && byDept[id].length) || freshTab();
    slides.push(window.KripFestive.banner(SEASON, {
      kicker: mins ? `Delivery in ${fmtEta(mins)}` : 'Delivered across Chennai',
      tabAttr: f ? 'data-tab="offers"' : lead ? `data-tab="${esc(lead)}"` : 'data-nav="cats"',
      pics: ['veg', 'fruits', 'dairy'].map(id => deptById[id]?.img).filter(Boolean),
      cta: f ? 'See offers' : 'Shop now',
      offer: f ? { name: f.name, big: `FLAT ${f.pct}% OFF`, sub: f.banner || `${f.pct}% off every order`, small: offerSmall } : null,
    }));
  } else if (f) {
    slides.push(posterHtml({
      theme: 'offer', cls: 'banner-fest', go: 'data-tab="offers"', style: `--oc:${esc(f.color || '#e8590c')}`,
      kicker: esc(f.name), head: `FLAT ${f.pct}%<br>OFF`, sub: esc(f.banner || `${f.pct}% off every order`), small: esc(offerSmall),
      cta: 'See offers', art: pPics(['munchies', 'staples', 'fruits'].filter(id => byDept[id]?.length).slice(0, 2), 'offer') + pTag(`${f.pct}%<small>OFF</small>`),
    }));
  }
  slides.push(...posterList(mins));
  mountPosters(fb, slides);
  // the chip at the right of the search box: the fresh store (fruits and vegetables)
  const fresh = freshTab();
  const tx = TXT();
  $('#searchChip').hidden = !fresh || !tx.chip.show;
  $('#searchChipText').innerHTML = br(tx.chip.label);
  // bottom bar names and the home sections the admin switched off
  $$('.bnav-item').forEach(b => { const n = tx.nav[b.dataset.nav]; if (n) b.querySelector('span').textContent = n; });
  $('#home').dataset.off = Object.keys(tx.sections).filter(k => !tx.sections[k]).join(' ');
  if (fresh) {
    $('#searchChip').dataset.tab = fresh;
    $('#searchChipPic').innerHTML = `<img src="${esc(freshDept(freshDepts()[0]).img)}" alt="">`;
  }
  renderExplore();
  renderOfferCards();
  const tel = n => String(n).replace(/[^0-9+]/g, '');
  $('#contactMore').innerHTML = [sf.phone && `Call <a href="tel:${esc(tel(sf.phone))}">${esc(sf.phone)}</a>`,
    sf.whatsapp && `WhatsApp <a href="${waLink(sf.whatsapp)}" rel="noopener" target="_blank">${esc(sf.whatsapp)}</a>`, sf.email && `Email <a href="mailto:${esc(sf.email)}">${esc(sf.email)}</a>`, sf.hours && `Open ${esc(sf.hours)}`]
    .filter(Boolean).map(x => `<p>${x}</p>`).join('');
}
/** The shop's words, as the admin set them (Admin portal → Shop text), over the defaults in data/shop-text.js. */
const TXT = () => CONFIG.content || SHOP_TEXT;
const br = s => esc(s).replace(/\n/g, '<br>');
/** {free} is the free-delivery amount; a sentence with it is left out when delivery is never free. */
function freeText(s) {
  const t = CONFIG.freeDeliveryThreshold;
  if (t) return s.replaceAll('{free}', inr(t));
  return s.split(/(?<=[.!?])\s+/).filter(x => !x.includes('{free}')).join(' ');
}
// The Fresh store: only fresh produce and eggs. No bread, snacks, juices or anything packaged or cooked.
const FRESH = ['veg', 'fruits', 'exotics', 'eggs'];
const NOT_FRESH = /\b(bread|bun|buns|burger|sandwich|pizza|cake|cakes|biscuits?|cookies?|chips|wafers?|juice|jam|pickle|sauce|ketchup|frozen|dried|dry|powder|mix|noodles?|nood|pasta|roll|rolls|samosa|puffs?|fries|nuggets|candied|canned|tinned|syrup|squash|crush|chutney|papad|namkeen|snacks?)\b/i;
// Eggs to cook with (hen, country, quail…), wherever they are listed; not egg masala, egg noodles or an egg shampoo.
const isEgg = p => /\beggs?\b/i.test(p.name) && deptById[p.dept]?.group === 'grocery'
  && !/eggless|masala|curry|nood|milk|white|chik|kim'?s/i.test(p.name) && !NOT_FRESH.test(p.name);
const freshOf = id => (id === 'eggs' ? PRODUCTS.filter(isEgg) : (byDept[id] || []).filter(p => !NOT_FRESH.test(p.name) && !isEgg(p)));
const freshDept = id => deptById[id] || { id, name: 'Eggs', short: 'Eggs', img: deptById.dairy?.img };
const freshDepts = () => FRESH.filter(id => freshOf(id).length);
/** How customers can pay: online, cash on delivery, or both. */
const PAYS = () => {
  const on = CONFIG.payments.online, cod = !on || CONFIG.payments.cod !== false;
  return { on, cod, both: on && cod, text: on && cod ? 'Pay online or cash on delivery' : on ? 'Pay online: UPI, cards or net banking' : 'Cash on delivery' };
};
const freshTab = () => (freshDepts().length ? 'fresh' : '');
const waLink = n => `https://wa.me/${esc(String(n).replace(/[^0-9]/g, '').replace(/^(91)?/, '91'))}`;

/** The end of the home page: what shopping here gives you, in four cards. */
function renderStoreLine() {
  const t = CONFIG.freeDeliveryThreshold;
  const cards = [
    ['scooter', 'Delivered by bike', 'From local shops near you, straight to your door.'],
    ['gift', t ? 'Free delivery' : 'Low delivery charge', t ? `On orders of ${inr(t)} or more.` : 'One small charge per order, shown before you pay.'],
    ['wallet', PAYS().both ? 'Pay your way' : PAYS().on ? 'Easy online payment' : 'Cash on delivery', PAYS().both ? 'UPI, cards and net banking, or cash on delivery.' : PAYS().on ? 'UPI, cards and net banking.' : 'Pay the rider by cash or UPI.'],
    ['headset', 'Help when you need it', 'Call, WhatsApp or email us about any order.', 'data-act="help"'],
  ];
  $('#promiseGrid').innerHTML = cards.map(([ic, title, sub, act]) => `<${act ? `button type="button" ${act}` : 'div'} class="promise-card">
      <span class="promise-ic">${icon(ic)}</span><span class="promise-t"><b>${esc(title)}</b><small>${esc(sub)}</small></span>
      ${act ? `<span class="promise-go">${icon('chevron-right', 'ic-sm')}</span>` : ''}</${act ? 'button' : 'div'}>`).join('');
}

// ---------- Delivery instructions ----------

// Delivery preferences at checkout: drop-off, a note for the rider, and change for a cash note.
let dropOff = store.get('krip.dropOff', '');
let riderNote = store.get('krip.riderNote', '');
let cashFor = 0;
let ifMissing = store.get('krip.ifMissing', 'call');
let slotId = 'now';
const MISSING_OPTS = [['call', 'Call me'], ['similar', 'Send a similar item'], ['remove', 'Leave it out and refund']];
const DROP_OPTS = [['', 'Hand it to me'], ['call', 'Call when you arrive'], ['door', 'Leave at the door'], ['security', 'Leave with security'], ['no_bell', "Don't ring the bell"]];
const CASH_NOTES = [100, 200, 500, 2000];

/** When to deliver (only when the shop turned on delivery slots): as soon as possible, or a 2-hour slot. */
function slotSection() {
  const slots = CONFIG.slots;
  if (!slots || !slots.length) return '';
  if (slotId !== 'now' && !slots.some(s => s.id === slotId)) slotId = 'now';
  const days = [...new Set(slots.map(s => s.label.split(',')[0]))];
  return `
    <section class="sec">
      <h3 class="sec-title">When should we deliver?</h3>
      <div class="chips"><button type="button" class="chip ${slotId === 'now' ? 'on' : ''}" data-slot="now" aria-pressed="${slotId === 'now'}">As soon as possible</button></div>
      ${days.map(d => `<p class="field-label slot-day">${esc(d)}</p><div class="chips">${slots.filter(s => s.label.startsWith(d + ',')).map(s =>
        `<button type="button" class="chip ${slotId === s.id ? 'on' : ''}" data-slot="${esc(s.id)}" aria-pressed="${slotId === s.id}">${esc(s.label.split(', ')[1])}</button>`).join('')}</div>`).join('')}
    </section>`;
}

function prefsSection() {
  return `
    <section class="sec">
      <h3 class="sec-title">Delivery instructions</h3>
      <div class="chips">${DROP_OPTS.map(([v, l]) =>
        `<button type="button" class="chip ${dropOff === v ? 'on' : ''}" data-drop="${v}" aria-pressed="${dropOff === v}">${esc(l)}</button>`).join('')}</div>
      <label class="field rider-note"><span class="field-label">Note for the rider (optional)</span>
        <input id="riderNote" class="input" maxlength="140" placeholder="e.g. Blue gate, second floor" value="${esc(riderNote)}"></label>
      <p class="field-label if-missing">If an item is not available</p>
      <div class="chips">${MISSING_OPTS.map(([v, l]) =>
        `<button type="button" class="chip ${ifMissing === v ? 'on' : ''}" data-missing="${v}" aria-pressed="${ifMissing === v}">${esc(l)}</button>`).join('')}</div>
    </section>`;
}

function cashChips(total) {
  const notes = CASH_NOTES.filter(n => n >= total);
  if (cashFor && !notes.includes(cashFor)) cashFor = 0;
  return `
    <div class="cash-for">
      <p class="field-label">Paying in cash? Tell the rider which note, so they bring change</p>
      <div class="chips">
        <button type="button" class="chip ${!cashFor ? 'on' : ''}" data-cash="0" aria-pressed="${!cashFor}">Exact amount / UPI</button>
        ${notes.map(n => `<button type="button" class="chip ${cashFor === n ? 'on' : ''}" data-cash="${n}" aria-pressed="${cashFor === n}">${inr(n)} note</button>`).join('')}
      </div>
      ${cashFor ? `<p class="cash-change">The rider will bring <b>${inr(round2(cashFor - total))}</b> change.</p>` : ''}
    </div>`;
}

// ---------- Search ----------
// Search: every word must appear. Ranking: the query as whole word(s) → name starts with it → a word starts
// with it → anywhere; ties keep catalogue order (products with photos first).
function searchProducts(text) {
  const q = norm(text);
  const words = q.split(' ');
  const hits = [];
  PRODUCTS.forEach((p, i) => {
    if (!words.every(w => p.key.includes(w))) return;
    const rank = p.key.includes(` ${q} `) ? 0 : p.key.startsWith(' ' + q) ? 1 : p.key.includes(' ' + q) ? 2 : 3;
    hits.push([rank, i, p]);
  });
  return hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(h => h[2]);
}

// The search box shows a rotating example ("Search “milk”") until the customer types.
let hintIx = 0;
function syncSearchHint() { $('#searchPh').classList.toggle('off', !!$('#search').value); }
function rotateHint() {
  const el = $('#phWord');
  if (!el || $('#searchPh').classList.contains('off') || document.hidden) return;
  hintIx = (hintIx + 1) % SEARCH_HINTS.length;
  el.classList.remove('in');
  el.classList.add('out');
  setTimeout(() => {
    el.textContent = SEARCH_HINTS[hintIx];
    el.classList.remove('out');
    void el.offsetWidth;
    el.classList.add('in');
  }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 320);
}

// Voice search where the browser supports it (the browser asks for microphone permission).
function setupVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $('#micBtn');
  if (!SR) return;
  btn.hidden = false;
  let rec = null;
  btn.addEventListener('click', e => {
    e.preventDefault();
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    btn.classList.add('listening');
    toast('Listening… say a product name');
    rec.onresult = ev => {
      const said = ev.results[0][0].transcript.trim();
      $('#search').value = said;
      syncSearchHint();
      runSearch(said);
    };
    rec.onerror = ev => toast(ev.error === 'not-allowed' ? 'Microphone permission is off' : "Didn't catch that. Please try again.");
    rec.onend = () => { btn.classList.remove('listening'); rec = null; };
    rec.start();
  });
}

function runSearch(text) {
  query = text;
  if (query.trim()) { tab = 'all'; searching = false; } // the search box searches the whole shop
  renderView();
}
/** Remember a finished search (shown under "Recent searches"). */
function rememberSearch(text) {
  const q = String(text || '').trim();
  if (q.length < 2) return;
  recents = [q, ...recents.filter(r => r.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  store.set('krip.recent', recents);
}
/** The search screen before typing: recent searches, popular searches and categories. */
function renderSearchPanel() {
  const cats = DEPTS.filter(d => byDept[d.id].length).slice(0, 8);
  $('#searchPanel').innerHTML = `
    ${recents.length ? `<div class="sp-sec"><div class="sp-head"><h3>Recent searches</h3><button type="button" class="text-btn" data-act="recent-clear">Clear</button></div>
      <div class="sp-chips">${recents.map(r => `<button type="button" class="sp-chip" data-q="${esc(r)}">${icon('timer', 'ic-xs')}${esc(r)}</button>`).join('')}</div></div>` : ''}
    <div class="sp-sec"><h3>Popular searches</h3>
      <div class="sp-chips">${SEARCH_HINTS.map(r => `<button type="button" class="sp-chip" data-q="${esc(r)}">${icon('search', 'ic-xs')}${esc(r)}</button>`).join('')}</div></div>
    <div class="sp-sec"><h3>Shop by category</h3>
      <div class="cat-grid">${cats.map(sectionTile).join('')}</div></div>`;
}
function openSearch() {
  searching = true;
  renderView();
  $('#search').focus();
}

// ---------- Category pages, offers and search results ----------
let listed = [];  // products in the current category / search listing
let shown = 0;    // how many of them are on screen

function listingFor() {
  const q = query.trim();
  if (tab === 'again') return { list: boughtList(), title: 'Buy again', side: null };
  if (tab === 'fresh' || tab.startsWith('fresh:')) {
    const scope = tab.split(':')[1];
    let list = (scope ? [scope] : freshDepts()).flatMap(freshOf);
    if (q) { const hits = new Set(searchProducts(q)); list = list.filter(p => hits.has(p)); }
    return { list, title: scope ? freshDept(scope).name : 'Fresh store', side: 'fresh' };
  }
  if (tab.startsWith('under:')) {
    const n = +tab.split(':')[1];
    return { list: q ? underList(n).filter(p => searchProducts(q).includes(p)) : underList(n), title: `Under ${inr(n)}`, side: null };
  }
  if (tab.startsWith('offers')) {
    const scope = tab.split(':')[1];
    const list = PRODUCTS.filter(p => pct(p) >= 5 && (!scope || p.dept === scope || deptById[p.dept].group === scope))
      .sort((a, b) => pct(b) - pct(a));
    const name = !scope ? 'All offers' : `Offers on ${(deptById[scope] || groupById[scope] || {}).name || ''}`;
    return { list, title: name, side: null };
  }
  let list = q ? searchProducts(q) : PRODUCTS;
  if (tab !== 'all') list = list.filter(p => p.dept === tab);
  if (!q) list = [...list].sort((a, b) => !a.img - !b.img); // browsing: products with a photo first
  const d = deptById[tab];
  return { list, title: q ? `Results for “${q}”` : d?.name || 'All products', side: !q && d ? d.group : null };
}

const SORTS = [['rel', 'Relevance'], ['low', 'Price: low to high'], ['high', 'Price: high to low'], ['off', 'Discount']];
const PRICES = [[0, 'Any price'], [49, 'Under ₹49'], [99, 'Under ₹99'], [199, 'Under ₹199'], [499, 'Under ₹499']];
const OFFS = [[0, 'Any'], [10, '10% off or more'], [20, '20% off or more'], [30, '30% off or more']];
function applyFilters(base, f = filters) {
  let list = base.filter(p => (!f.under || p.price <= f.under) && (!f.off || pct(p) >= f.off));
  if (f.sort !== 'rel') {
    list = [...list];
    if (f.sort === 'low') list.sort((a, b) => a.price - b.price);
    if (f.sort === 'high') list.sort((a, b) => b.price - a.price);
    if (f.sort === 'off') list.sort((a, b) => pct(b) - pct(a));
  }
  return list;
}
function renderFilterChips() {
  const n = (filters.sort !== 'rel') + !!filters.under + !!filters.off;
  const sortName = SORTS.find(s => s[0] === filters.sort)[1];
  $('#fchips').innerHTML = `
    <button type="button" class="fchip${n ? ' on' : ''}" data-act="filter" aria-label="Filters">${icon('filter', 'ic-xs')}Filters${n ? `<span class="fchip-n">${n}</span>` : ''}</button>
    <button type="button" class="fchip${filters.sort !== 'rel' ? ' on' : ''}" data-act="filter" data-sec="sort">${filters.sort === 'rel' ? 'Sort' : esc(sortName)}${icon('chevron-down', 'ic-xs')}</button>
    <button type="button" class="fchip${filters.under ? ' on' : ''}" data-act="filter" data-sec="price">${filters.under ? `Under ${inr(filters.under)}` : 'Price'}${icon('chevron-down', 'ic-xs')}</button>
    <button type="button" class="fchip${filters.off ? ' on' : ''}" data-quick-off="${filters.off ? 0 : 10}">${filters.off ? `${filters.off}% off+` : '10% off+'}${filters.off ? icon('x', 'ic-xs') : ''}</button>`;
}
function renderListing() {
  const { list: base, title, side } = listingFor();
  const list = applyFilters(base);
  listed = list;
  shown = Math.min(PAGE, list.length);
  $('#listTitle').textContent = title;
  $('#hdrTitle').textContent = title;
  $('#listCount').textContent = plural(list.length, 'product');
  $('#grid').innerHTML = list.slice(0, shown).map(p => card(p)).join('');
  $('#empty').hidden = list.length > 0;
  $('#emptyText').textContent = base.length && !list.length ? 'No products match these filters. Try clearing them.'
    : tab === 'again' ? 'Items you order appear here, so you can order them again in one tap.'
    : 'Check the spelling, or try a shorter word such as “dal” or “soap”.';
  $('#listing').classList.toggle('no-side', !side);
  renderFilterChips();
  if (side === 'fresh') {
    const link = (id, name, pic, n) => `
      <button type="button" class="side-link${id === tab ? ' on' : ''}" data-tab="${id}" aria-current="${id === tab ? 'page' : 'false'}">
        <span class="sl-pic">${pic}</span><span class="sl-name">${esc(name)}</span><span class="sl-count">${n.toLocaleString('en-IN')}</span>
      </button>`;
    const ids = freshDepts();
    $('#sideNav').innerHTML = link('fresh', 'All fresh', catPic(freshDept(ids[0])), ids.reduce((s, id) => s + freshOf(id).length, 0)) +
      ids.map(id => link(`fresh:${id}`, freshDept(id).short || freshDept(id).name, catPic(freshDept(id)), freshOf(id).length)).join('');
  } else if (side) {
    $('#sideNav').innerHTML = deptsIn(side).filter(d => byDept[d.id].length).map(d => `
      <button type="button" class="side-link${d.id === tab ? ' on' : ''}" data-tab="${d.id}" aria-current="${d.id === tab ? 'page' : 'false'}">
        <span class="sl-pic">${catPic(d)}</span><span class="sl-name">${esc(d.short || d.name)}</span><span class="sl-count">${byDept[d.id].length.toLocaleString('en-IN')}</span>
      </button>`).join('');
    $('#sideNav .side-link.on')?.scrollIntoView({ block: 'nearest' });
  }
  renderMore();
}

/** The filter sheet: Sort, Price and Discount, with "Show N products". */
let draft = null;
function openFilters(sec) {
  draft = { ...filters };
  renderFilterSheet();
  const dlg = $('#filterDialog');
  if (!dlg.open) dlg.showModal();
  if (sec) $(`#filterBody [data-fsec="${sec}"]`)?.scrollIntoView({ block: 'start' });
}
function renderFilterSheet() {
  const group = (key, title, opts) => `
    <fieldset class="fsec" data-fsec="${key === 'under' ? 'price' : key}"><legend>${title}</legend>
      ${opts.map(([v, name]) => `<label class="fopt"><input type="radio" name="f-${key}" value="${v}" ${String(draft[key]) === String(v) ? 'checked' : ''}><span>${esc(name)}</span></label>`).join('')}
    </fieldset>`;
  $('#filterBody').innerHTML = group('sort', 'Sort by', SORTS) + group('under', 'Price', PRICES) + group('off', 'Discount', OFFS);
  const n = applyFilters(listingFor().list, draft).length;
  $('#filterApply').textContent = n ? `Show ${plural(n, 'product')}` : 'No products match';
  $('#filterApply').disabled = !n;
}
document.addEventListener('change', e => {
  const m = /^f-(sort|under|off)$/.exec(e.target.name || '');
  if (!m || !draft) return;
  draft[m[1]] = m[1] === 'sort' ? e.target.value : +e.target.value;
  renderFilterSheet();
});
function setFilters(f) {
  filters = f;
  renderListing();
  scrollTo({ top: 0 });
}

function renderMore() {
  const left = listed.length - shown;
  $('#moreWrap').innerHTML = left > 0
    ? `<button type="button" class="btn btn-secondary" data-act="more">Show more (${left.toLocaleString('en-IN')} left)</button>` : '';
}

function showMore() {
  const next = listed.slice(shown, shown + PAGE);
  $('#grid').insertAdjacentHTML('beforeend', next.map(p => card(p)).join(''));
  shown += next.length;
  renderMore();
}

function renderView() {
  const listing = !!query.trim() || tab !== 'all';
  const search = searching && !listing;
  $('#home').hidden = listing || search || page !== 'home';
  $('#catsPage').hidden = listing || search || page !== 'cats';
  $('#listing').hidden = !listing;
  $('#searchPanel').hidden = !search;
  if (search) renderSearchPanel();
  document.body.classList.toggle('listing-view', listing || search);
  // a category page has a title bar (← name ♡ 🔍); search keeps the search box
  document.body.classList.toggle('cat-view', listing && !query.trim());
  document.body.classList.toggle('search-view', search || (listing && !!query.trim()));
  if (listing) renderListing();
  if (!listing && page === 'cats' && !$('#catsAll').innerHTML) renderCatsPage();
  const nav = tab.startsWith('fresh') ? 'fresh' : tab.startsWith('offers') ? 'offers' : listing && !query.trim() ? 'cats' : page === 'cats' ? 'cats' : 'home';
  $$('.bnav-item').forEach(b => { b.classList.toggle('on', b.dataset.nav === nav); b.setAttribute('aria-current', b.dataset.nav === nav ? 'page' : 'false'); });
  layoutVars();
  syncHistory();
  emit('krip:rendered');
}

// ---------- Back button ----------
const viewState = () => ({ v: 1, tab, page, query: query.trim(), qtab, s: searching ? 1 : 0 });
const sameView = (a, b) => a.tab === b.tab && a.page === b.page && (a.query || '') === (b.query || '') && a.qtab === b.qtab && !!a.s === !!b.s;
// each page stacked in the panel counts as one overlay, so Back goes from Help to Profile to the shop
const overlaysOpen = () => [...($('#drawer')?.classList.contains('open') ? drawerStack.map(() => $('#drawer')) : []), ...$$('dialog[open]')];

/** Called after each screen change: a new screen is a new step (refining a search replaces it). */
function syncHistory() {
  if (histRestoring) return;
  const s = viewState();
  const cur = history.state || {};
  if (histDepth > 0) {
    if (overlaysOpen().length) { history.replaceState({ ...cur, ...s }, ''); return; }
    // an overlay was closed to show another screen (e.g. a category from the product page): reuse its step
    const n = cur.n || 0;
    histDepth = 0;
    if (sameView(cur, s)) { histSkipPop++; history.back(); } else history.replaceState({ ...s, n }, '');
    return;
  }
  if (!cur.v) { history.replaceState({ ...s, n: 0 }, ''); return; }
  if (sameView(cur, s)) return;
  if (cur.query && s.query && cur.tab === s.tab) { history.replaceState({ ...cur, ...s }, ''); return; } // still typing
  if (cur.s && !cur.query && s.query) { history.replaceState({ ...cur, ...s }, ''); return; } // the search screen becomes its results
  history.replaceState({ ...cur, y: scrollY }, ''); // come back to the same place on this screen
  history.pushState({ ...s, n: (cur.n || 0) + 1 }, '');
}

/** Opening the cart, the product page or a dialog adds a step; closing it removes the step. */
function syncOverlays() {
  if (histRestoring) return;
  const open = overlaysOpen().length;
  while (histDepth < open) {
    histDepth++;
    const cur = history.state || {};
    history.pushState({ ...viewState(), n: (cur.n || 0) + 1, overlay: histDepth }, '');
  }
  if (open < histDepth) {
    const k = histDepth - open;
    histDepth = open;
    histSkipPop++;
    history.go(-k);
  }
}

function closeTopOverlay() {
  const dialogs = $$('dialog[open]');
  if (dialogs.length) dialogs[dialogs.length - 1].close();
  else if (drawerStack.length > 1) popDrawer();
  else closeDrawer();
}

addEventListener('popstate', e => {
  if (histSkipPop) { histSkipPop--; return; }
  const st = e.state || {};
  histRestoring = true;
  try {
    const want = st.overlay || 0;
    let open = overlaysOpen().length;
    while (open > want) { closeTopOverlay(); open--; }
    histDepth = Math.min(want, open);
    if (st.v && !sameView(st, viewState())) {
      qtab = st.qtab || 'all';
      page = st.page || 'home';
      tab = st.tab || 'all';
      query = st.query || '';
      searching = !!st.s;
      $('#search').value = query;
      syncSearchHint();
      renderQtabs();
      renderHome();
      renderView();
      requestAnimationFrame(() => scrollTo(0, st.y || 0));
    }
  } finally {
    histRestoring = false;
  }
});

/** The ← in the header: one step back inside the shop, or home if this was the first screen. */
function goBack() {
  if ((history.state?.n || 0) > 0) history.back();
  else goHome();
}

function setTab(id) {
  if (id !== tab) filters = { sort: 'rel', under: 0, off: 0 };
  tab = id;
  searching = false;
  renderView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function goHome() {
  query = '';
  $('#search').value = '';
  syncSearchHint();
  page = 'home';
  setTab('all');
}

function navTo(where) {
  if (where === 'help') { openDrawer('help'); return; }
  closeDrawer();
  query = '';
  $('#search').value = '';
  syncSearchHint();
  if (where === 'offers') { setTab('offers'); return; }
  if (where === 'fresh') { setTab(freshTab() || 'veg'); return; }
  page = where === 'cats' ? 'cats' : 'home';
  setTab('all');
}

function updateRailButtons() {
  $$('.rail-box').forEach(s => {
    const rail = $('.rail', s);
    const [back, fwd] = $$('.rail-btn', s);
    if (!rail || !back) return;
    back.disabled = rail.scrollLeft < 8;
    fwd.disabled = rail.scrollLeft + rail.clientWidth > rail.scrollWidth - 8;
  });
}

// ---------- Cart ----------
function cartItems() {
  const ids = [...cartOrder.filter(id => cart[id]), ...Object.keys(cart).filter(id => !cartOrder.includes(id))];
  return ids.map(id => ({ p: byId[id], qty: cart[id] })).filter(x => x.p && x.qty > 0);
}

let couponCode = store.get('krip.coupon', ''); // a coupon the customer typed (checked by the server with each quote)
const quoteKeyFor = subtotal => [area?.id, addrPin, addrGeo?.lat, subtotal, payMethod, couponCode].join('|');

function totals() {
  const items = cartItems();
  const count = items.reduce((s, x) => s + (x.p.kg ? 1 : x.qty), 0); // a loose item counts once, whatever it weighs
  const subtotal = round2(items.reduce((s, x) => s + lineTotal(x.p, x.qty), 0));
  const mrp = round2(items.reduce((s, x) => s + lineTotal(x.p, x.qty, x.p.mrp), 0));
  // One delivery charge, worked out by the server (delivery cost + store fee, or ₹0 with free delivery).
  const q = count && area && quote && quote.key === quoteKeyFor(subtotal) ? quote : null;
  const delivery = q ? q.deliveryCharge : 0;
  const discount = q?.discount?.total || 0; // festival offer + coupon, worked out by the server
  return { items, count, subtotal, mrp, quote: q, delivery, discount, total: round2(subtotal - discount + delivery) };
}

let quoteTimer;
function refreshQuote() {
  clearTimeout(quoteTimer);
  const t = totals();
  if (!ONLINE || !area || !t.count || t.quote) return;
  const key = quoteKeyFor(t.subtotal);
  quoteTimer = setTimeout(async () => {
    try {
      const q = await api('/api/quote', {
        method: 'POST',
        body: {
          areaId: area.id, pin: addrPin, lat: addrGeo?.lat, lon: addrGeo?.lon, payment: payMethod,
          items: t.items.map(x => ({ id: x.p.id, qty: x.qty })), coupon: couponCode || undefined, phone: user()?.phone || undefined,
        },
      });
      quote = { ...q, key };
    } catch (e) {
      quote = { error: e.message, key: 'error' };
    }
    renderCartSummary();
    if ($('#drawer').classList.contains('open') && drawerMode === 'cart') renderCart();
  }, 150);
}

// The shop can mark items out of stock at any time; check again when the cart opens and every two minutes.
async function refreshStock() {
  if (!ONLINE) return;
  try {
    const { outOfStock } = await api('/api/stock');
    const next = new Set(outOfStock);
    if (next.size === OUT.size && [...next].every(id => OUT.has(id))) return;
    OUT = next;
    renderAll();
  } catch { /* keep what we know */ }
}

// Photos the shop uploaded from its portal replace the catalogue photo ('' = the shop hid a poor photo).
function applyPhotos(list) {
  const ids = Object.keys(list || {}).filter(id => byId[id]);
  ids.forEach(id => { byId[id].img = list[id] ? `api/photos/${encodeURIComponent(id)}?v=${list[id]}` : ''; if (!byId[id].img) unlist(id); });
  if (ids.length) renderAll();
}

function removeOutOfStock() {
  const gone = cartItems().filter(x => OUT.has(x.p.id));
  gone.forEach(x => { delete cart[x.p.id]; });
  saveCart();
  renderAll();
  toast(gone.length === 1 ? `Removed ${gone[0].p.name}` : `Removed ${gone.length} items`);
}

function change(id, delta, from) {
  const p = byId[id];
  if (!p) return;
  const before = cart[id] || 0;
  if (delta > 0 && OUT.has(id)) return toast('Sorry, this item is out of stock');
  const q = before + delta;
  if (q > p.max) return toast(p.stock !== null && p.max < (p.kg ? 20 : 10) ? `Only ${qtyText(p, p.max)} left of this item` : `You can add up to ${qtyText(p, p.max)} of this item`);
  if (q <= 0) delete cart[id];
  else cart[id] = q;
  saveCart();
  renderAll();
  if (delta > 0) emit('krip:add', { id, first: before === 0, from });
}

function saveCart() {
  cartOrder = [...cartOrder.filter(id => cart[id]), ...Object.keys(cart).filter(id => !cartOrder.includes(id))];
  store.set('krip.cart', cart);
  store.set('krip.cartOrder', cartOrder);
}

function refreshControls() {
  $$('[data-ctl]').forEach(el => { el.innerHTML = control(byId[el.dataset.ctl]); });
}

/** The coupon field in the bill: type a code, or see the one applied (and why it does not work, if it does not). */
function couponBox(q) {
  if (!CONFIG.coupons && !couponCode) return '';
  if (couponCode) {
    const err = q?.couponError;
    return `<div class="coupon-box ${err ? 'bad' : 'ok'}">${icon('offer', 'ic-sm')}
      <span><b>${esc(couponCode)}</b> ${err ? `<small>${esc(err)}</small>` : q?.discount?.coupon ? `<small>You save ${inr(q.discount.coupon.amount)}</small>` : '<small>Checking…</small>'}</span>
      <button type="button" class="text-btn" data-act="coupon-remove">Remove</button></div>`;
  }
  return `<form class="coupon-form" id="couponForm"><input id="couponInput" class="input" placeholder="Have a coupon code?" autocapitalize="characters" maxlength="20" aria-label="Coupon code" />
    <button type="submit" class="btn btn-secondary">Apply</button></form>`;
}
function setCoupon(code) {
  couponCode = String(code || '').trim().toUpperCase();
  store.set('krip.coupon', couponCode);
  quote = null;
  renderCart();
  refreshQuote();
}
document.addEventListener('submit', e => {
  if (e.target.id !== 'couponForm') return;
  e.preventDefault();
  const v = $('#couponInput').value.trim();
  if (v) setCoupon(v);
});

function renderCartSummary() {
  const t = totals();
  $('#cartCount').hidden = !t.count;
  $('#cartCount').textContent = t.count;
  $('#cartLabel').textContent = t.count ? `${plural(t.count, 'item')} · ${inr(t.total)}` : 'My Cart';
  $('#cartBtn').setAttribute('aria-label', t.count ? `Open cart, ${plural(t.count, 'item')}, ${inr(t.total)}` : 'Open cart');
  $('#cartBar').hidden = !t.count;
  $('#cbThumbs').innerHTML = t.items.slice(0, 3).map(({ p }) => `<span>${photo(p, '')}</span>`).join('');
  $('#cbCount').textContent = t.count;
  $('#cartBar').setAttribute('aria-label', `View cart, ${plural(t.count, 'item')}, ${inr(t.total)}`);
  $('#cbInfo').textContent = `${plural(t.count, 'item')} · ${inr(t.total)}`;
  renderDealBar(t);
  $('#fbar').hidden = !t.count && $('#dealBar').hidden;
  document.body.classList.toggle('has-fbar', !$('#fbar').hidden);
  layoutVars();
}

// Free-delivery bar (bottom of the screen): shown when the owner has set a free-delivery amount.
function renderDealBar(t = totals()) {
  const bar = $('#dealBar');
  const threshold = CONFIG.freeDeliveryThreshold;
  if (!threshold) { bar.hidden = true; return; }
  const wasHidden = bar.hidden;
  bar.hidden = false;
  const need = t.quote ? t.quote.amountToFreeDelivery : round2(threshold - t.subtotal);
  const progress = $('#dealProgress');
  const done = t.count && need <= 0;
  bar.classList.toggle('done', !!done);
  $('#dealIc').innerHTML = icon(done ? 'check' : 'scooter', 'ic-sm');
  if (!t.count) {
    $('#dealTitle').textContent = `Shop for ${inr(threshold)}`;
    $('#dealSub').textContent = 'Unlock FREE delivery';
    progress.hidden = true;
  } else if (need > 0) {
    $('#dealTitle').textContent = `Shop for ${inr(need)} more`;
    $('#dealSub').textContent = 'Unlock FREE delivery';
    progress.hidden = false;
    progress.firstElementChild.style.width = `${Math.min(100, (t.subtotal / threshold) * 100)}%`;
  } else {
    $('#dealTitle').textContent = 'FREE delivery unlocked!';
    $('#dealSub').textContent = 'on this order';
    progress.hidden = true;
  }
  if (wasHidden) emit('krip:dealbar');
}

function renderAll() {
  renderCartSummary();
  refreshControls();
  refreshQuote();
  if ($('#drawer').classList.contains('open') && drawerMode === 'cart') renderCart();
}

// ---------- Layout measurements used by the CSS ----------
const desktop = matchMedia('(min-width: 1024px)');
function layoutVars() {
  const root = document.documentElement.style;
  const listing = document.body.classList.contains('listing-view');
  const collapse = !desktop.matches && !listing ? $('#hdrTop').offsetHeight : 0;
  root.setProperty('--hdr-collapse', `${collapse}px`);
  root.setProperty('--sticky-top', `${Math.max(0, $('#hdr').offsetHeight - collapse)}px`);
  root.setProperty('--dock-h', `${desktop.matches ? 0 : $('#dock').offsetHeight}px`);
}

// ---------- Drawer ----------
let lastFocus = null;

const PAGE_TITLES = { cart: 'My Cart', orders: 'Your orders', profile: 'Profile', help: 'Help & Support', wish: 'Your wishlist',
  addresses: 'Saved addresses', edit: 'Your information', policies: 'Policies' };
/** Open a page in the panel. push: on top of the page already open (its ← goes back to it). */
function openDrawer(mode = 'cart', push = false) {
  const drawer = $('#drawer');
  const isOpen = drawer.classList.contains('open');
  if (!isOpen || !push) drawerStack = [mode];
  else if (drawerStack.at(-1) !== mode) drawerStack = [...drawerStack.filter(m => m !== mode), mode];
  drawerMode = mode;
  if (mode === 'cart') refreshStock();
  renderDrawer();
  if (!isOpen) lastFocus = document.activeElement;
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  $('#overlay').hidden = false;
  document.body.classList.add('lock');
  $('#drawerBody').scrollTop = 0;
  drawer.focus({ preventScroll: true });
  if (isOpen) syncOverlays();
}
/** ← in the panel: the page under this one, or close. */
function drawerBack() {
  if (drawerStack.length > 1) history.back();
  else closeDrawer();
}
function popDrawer() {
  clearTimeout(trackTimer);
  drawerStack.pop();
  drawerMode = drawerStack.at(-1);
  renderDrawer();
  $('#drawerBody').scrollTop = 0;
}

function closeDrawer() {
  clearTimeout(trackTimer);
  const drawer = $('#drawer');
  const wasOpen = drawer.classList.contains('open');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  drawerStack = [];
  $('#overlay').hidden = true;
  document.body.classList.remove('lock');
  if (wasOpen && lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
}

function renderDrawer() {
  const body = $('#drawerBody');
  if (drawerMode !== 'track') delete body.dataset.track;
  $('#drawer').dataset.mode = drawerMode;
  $('#drawerTitle').textContent = PAGE_TITLES[drawerMode] || '';
  $('#drawerSub').textContent = '';
  $('#drawerSub').hidden = true;
  $('#drawerTools').innerHTML = '';
  $('#drawerFoot').innerHTML = '';
  ({ orders: renderOrders, track: renderTracking, profile: renderProfile, help: renderHelp, wish: renderWish,
    addresses: renderAddresses, edit: renderEditProfile, policies: renderPolicies }[drawerMode] || renderCart)();
}

function emptyPanel(art, title, text, action = 'Browse products') {
  return `<div class="empty-panel">${art}<h3>${title}</h3><p>${text}</p>
    <button type="button" class="btn btn-primary" data-act="close">${action}</button></div>`;
}
const cartArt = () => (deptById.veg ? `<img class="empty-art" src="${esc(deptById.veg.img)}" alt="">` : icon('bag', 'ic-xl'));

// Kripfresh wallet: store credit from refunds. Proved by this phone's earlier orders (id + token).
let wallet = null;
let mySummary = null;   // the customer's totals and favourites, from their own orders
async function loadSummary() {
  if (!ONLINE || !myOrders.length) return;
  try {
    mySummary = await api('/api/my/summary', { method: 'POST', body: { proofs: myOrders.slice(0, 30), phone: user()?.phone || '' } });
    if ($('#drawer').classList.contains('open') && drawerMode === 'profile') renderDrawer();
  } catch { /* optional */ }
}
function summaryHtml() {
  const s = mySummary;
  if (!s?.orders || !user() || s.phone !== user().phone) return '';
  const fav = s.favourites.filter(f => f.inShop && byId[f.id]);
  return `<section class="my-sum"><h3>Your Kripfresh</h3>
    <div class="my-sum-row"><div><b>${s.orders}</b><small>order${s.orders === 1 ? '' : 's'}</small></div><div><b>${inr(Math.round(s.spent))}</b><small>spent</small></div>${s.saved >= 1 ? `<div><b>${inr(Math.round(s.saved))}</b><small>saved</small></div>` : ''}</div>
    <p class="muted small">Ordering since ${new Date(s.since).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}${Date.now() - Date.parse(s.since) > 45 * 864e5 ? ` · about ${inr(Math.round(s.perMonth))} a month` : ''}</p>
    ${fav.length ? `<h4>You buy these most</h4><div class="grid wish-grid">${fav.slice(0, 4).map(f => card(byId[f.id], { mini: true })).join('')}</div>` : ''}
  </section>`;
}
let useWallet = true;
function showWallet() {
  if (!wallet) return;
  const last = (wallet.log || []).slice(0, 3).map(e => `${e.amount > 0 ? '+' : '−'}${inr(Math.abs(e.amount))} ${e.why}`).join(' · ');
  toast(`Wallet: ${inr(wallet.balance)}. It is used at checkout automatically.${last ? ` Recent: ${last}` : ''}`);
}
async function loadWallet() {
  if (!ONLINE || !myOrders.length) return;
  try {
    wallet = await api('/api/wallet', { method: 'POST', body: { proofs: myOrders.slice(0, 30), phone: user()?.phone || '' } });
    if ($('#drawer').classList.contains('open')) renderDrawer();
  } catch { /* the wallet is optional */ }
}
const walletFor = total => (wallet && useWallet && user() && wallet.phone === user().phone && wallet.balance > 0 ? round2(Math.min(wallet.balance, total)) : 0);

function renderCart() {
  $('#drawerTitle').textContent = 'My Cart';
  const t = totals();
  const body = $('#drawerBody');
  const foot = $('#drawerFoot');
  delete body.dataset.track;
  const sub = $('#drawerSub');
  sub.hidden = false;
  sub.innerHTML = addressReady()
    ? `<button type="button" class="sub-addr" data-act="addr"><b>${esc(addrLabel)}</b> · ${esc(fullAddress())}${icon('chevron-down', 'ic-xs')}</button>`
    : '<button type="button" class="sub-addr" data-act="addr">Add a delivery address' + icon('chevron-down', 'ic-xs') + '</button>';

  if (!t.count) {
    body.innerHTML = emptyPanel(cartArt(), 'Your cart is empty', "Let's fill it with something fresh.", 'Browse products') + suggestRail([]);
    return;
  }

  const q = t.quote;
  const quoteError = quote?.key === 'error' ? quote.error : '';
  const itemSave = round2(t.mrp - t.subtotal);
  const saved = round2(itemSave + t.discount + (q && q.free ? q.paidDelivery : 0));
  const threshold = CONFIG.freeDeliveryThreshold;
  const need = q ? q.amountToFreeDelivery : threshold ? round2(threshold - t.subtotal) : null;
  const deliveryCell = !area
    ? '<button type="button" class="text-btn" data-act="addr">Add address</button>'
    : !ONLINE ? '<span class="muted">At checkout</span>'
    : !q ? `<span class="muted">${quoteError ? 'Unavailable' : 'Calculating…'}</span>`
    : q.free ? `<span><s>${inr(q.paidDelivery)}</s> <span class="free">FREE</span></span>` : inr(q.deliveryCharge);
  const { on: online, both: payChoice } = PAYS();
  if (!online) payMethod = 'cod';
  else if (!payChoice) payMethod = 'online';
  const inCart = new Set(t.items.map(x => x.p.id));

  const typing = document.activeElement?.id === 'riderNote' ? document.activeElement.selectionStart : null;
  body.innerHTML = `
    ${saved > 0 ? `<p class="saving-banner">${icon('sparkle', 'ic-sm')}<span>Yay! You saved <b>${inr(saved)}</b> on this order</span></p>` : ''}
    ${CONFIG.coupons || couponCode ? `<section class="sec"><h3 class="sec-title">${icon('tag', 'ic-sm')}Coupons &amp; offers</h3>${couponBox(q)}</section>` : ''}
    <section class="sec">
      <div class="eta"><span class="eta-ic">${icon('timer')}</span>
        <div><b>${area ? `Delivery in ${fmtEta(etaMins())}` : 'Add an address to see the delivery time'}</b><small>Shipment of ${plural(t.count, 'item')}</small></div>
      </div>
      ${t.items.map(({ p, qty }) => `
        <div class="line">
          <div class="mini">${photo(p)}</div>
          <div class="line-info"><p>${esc(p.name)}</p><small>${p.kg ? `${inr(p.price)} per kg` : esc(p.size)}</small>${OUT.has(p.id) ? '<small class="out-note">Out of stock</small>' : ''}
            <button type="button" class="line-wish" data-wish="${esc(p.id)}">${wished(p.id) ? 'In wishlist' : 'Move to wishlist'}</button></div>
          <div class="line-r"><div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div>
            <div class="line-price">${inr(lineTotal(p, qty))}${p.mrp > p.price ? `<s>${inr(lineTotal(p, qty, p.mrp))}</s>` : ''}</div></div>
        </div>`).join('')}
      <button type="button" class="add-more" data-act="close"><span>Missed something?</span><b>${icon('plus', 'ic-xs')}Add more items</b></button>
    </section>
    ${need !== null && need > 0 && threshold ? `
      <section class="sec hint">
        <p class="progress-note">${icon('scooter', 'ic-sm')}<span>Add <b>${inr(need)}</b> more to get <b>FREE delivery</b></span></p>
        <div class="bar"><i style="width:${Math.min(100, (t.subtotal / threshold) * 100)}%"></i></div>
      </section>` : ''}
    ${suggestRail([...inCart])}
    <section class="sec bill">
      <h3 class="sec-title">Bill summary</h3>
      <div class="bill-row"><span>${icon('receipt')}Item total</span><span>${t.mrp > t.subtotal ? `<s>${inr(t.mrp)}</s> ` : ''}${inr(t.subtotal)}</span></div>
      ${q?.discount?.festival ? `<div class="bill-row disc"><span>${icon('offer')}${esc(q.discount.festival.name)} (${q.discount.festival.pct}% off)</span><span>−${inr(q.discount.festival.amount)}</span></div>` : ''}
      ${q?.discount?.coupon ? `<div class="bill-row disc"><span>${icon('offer')}Coupon ${esc(q.discount.coupon.code)}</span><span>−${inr(q.discount.coupon.amount)}</span></div>` : ''}
      <div class="bill-row"><span>${icon('scooter')}Delivery fee</span>${deliveryCell}</div>
      ${q && CONFIG.referral?.friend && store.get('krip.ref', '') && !myOrders.length ? `<div class="bill-row ref-row"><span>Friend's invite ${esc(store.get('krip.ref', ''))}</span><span>${inr(CONFIG.referral.friend)} after delivery</span></div>` : ''}
      ${q && wallet?.balance > 0 && user() && wallet.phone === user().phone ? `<label class="bill-row wallet-row"><span><input type="checkbox" data-act="wallet-toggle" ${useWallet ? 'checked' : ''} />Kripfresh wallet <small>(${inr(wallet.balance)})</small></span><span>${useWallet ? `−${inr(walletFor(t.total))}` : ''}</span></label>` : ''}
      <div class="bill-row total"><span>To pay</span><span>${inr(round2(t.total - (q ? walletFor(t.total) : 0)))}</span></div>
      ${quoteError ? `<p class="bill-note err">${esc(quoteError)}</p>` : q ? '' : '<p class="bill-note">The delivery fee is added once you choose your area.</p>'}
    </section>
    ${saved > 0 ? `<section class="sec savings-card"><b>${inr(saved)}</b><span>Your total savings on this order</span></section>` : ''}
    ${slotSection()}
    ${prefsSection()}
    <section class="sec" id="paySec">
      <h3 class="sec-title">Payment method</h3>
      ${payChoice ? `
        <label class="pay-opt"><input type="radio" name="pay" value="online" ${payMethod === 'online' ? 'checked' : ''}>
          ${icon('card')}<span><b>Pay online</b><small>UPI, cards or net banking</small></span></label>
        <label class="pay-opt"><input type="radio" name="pay" value="cod" ${payMethod === 'cod' ? 'checked' : ''}>
          ${icon('cash')}<span><b>Cash on delivery</b><small>Pay the rider by cash or UPI</small></span></label>`
      : online ? `<p class="pay-only">${icon('card')}<span><b>Pay online</b><small>UPI, cards or net banking</small></span></p>`
      : '<p class="muted">Cash on delivery. Pay the rider when your order arrives.</p>'}
      ${payMethod === 'cod' && q ? cashChips(t.total) : ''}
    </section>
    <section class="sec">
      <h3 class="sec-title">Cancellation policy</h3>
      <p class="muted small">You can cancel your order until the shop starts packing it. If you paid online, the money goes back to the same payment method.</p>
    </section>`;

  let btn;
  const go = text => `<span class="go">${text}${icon('chevron-right', 'ic-sm')}</span>`;
  const outItems = t.items.filter(x => OUT.has(x.p.id)).length;
  const short = CONFIG.minOrder && t.subtotal < CONFIG.minOrder ? round2(CONFIG.minOrder - t.subtotal) : 0;
  if (short) btn = `<button type="button" class="pay-cta pay center" data-act="close">Add ${inr(short)} more to order (minimum ${inr(CONFIG.minOrder)})</button>`;
  else if (outItems) btn = `<button type="button" class="pay-cta pay center" data-act="remove-out">Remove ${outItems === 1 ? 'the item' : `${outItems} items`} that ${outItems === 1 ? 'is' : 'are'} out of stock</button>`;
  else if (!user()) btn = `<button type="button" class="pay-cta pay" data-act="login-checkout"><span>${inr(t.total)}<small>TO PAY</small></span>${go('Login to proceed')}</button>`;
  else if (!addressReady()) btn = '<button type="button" class="pay-cta pay center" data-act="addr">Add delivery address</button>';
  else if (!ONLINE) btn = '<button type="button" class="pay-cta pay center" disabled>Ordering is offline</button>';
  else if (!q) btn = `<button type="button" class="pay-cta pay center" disabled>${quoteError ? 'Delivery unavailable' : 'Calculating delivery…'}</button>`;
  else {
    const due = round2(t.total - walletFor(t.total));
    btn = `<button type="button" class="pay-cta pay" data-act="pay"><span>${inr(due)}<small>TO PAY</small></span>${go(due <= 0 ? 'Place order' : payMethod === 'online' ? 'Pay and place order' : 'Place order')}</button>`;
  }

  foot.innerHTML = `
    <div class="pay-row">
      ${payChoice ? `<button type="button" class="pay-using" data-act="pay-method"><small>PAY USING ${icon('chevron-down', 'ic-xs')}</small><b>${payMethod === 'online' ? 'Online (UPI / card)' : 'Cash on delivery'}</b></button>` : ''}
      ${btn}
    </div>`;
  if (typing !== null) { const el = $('#riderNote'); el.focus(); el.setSelectionRange(typing, typing); }
}

/** "You might also like": popular items from the same categories as the cart (or the deals when it is empty). */
function suggestRail(skip) {
  const depts = new Set(skip.map(id => byId[id]?.dept));
  let list = PRODUCTS.filter(p => p.img && !skip.includes(p.id) && !OUT.has(p.id) && depts.has(p.dept)).sort((a, b) => pct(b) - pct(a));
  if (list.length < 6) list = [...list, ...PRODUCTS.filter(p => p.img && !skip.includes(p.id) && !OUT.has(p.id) && pct(p) >= 10 && !list.includes(p))];
  list = list.slice(0, 10);
  return list.length ? `<section class="sec suggest"><h3 class="sec-title">You might also like</h3>${rail(list, '', { title: 'You might also like', mini: true })}</section>` : '';
}

async function placeOrder() {
  if (!user()) return startLogin(true);
  if (!addressReady()) return askAddress();
  const t = totals();
  if (!t.count || !t.quote) return;
  const btn = $('#drawerFoot .pay');
  btn.disabled = true;
  btn.innerHTML = '<span>Placing your order…</span>';
  const u = user();
  try {
    const res = await api('/api/orders', {
      method: 'POST',
      body: {
        customer: { phone: u.phone, name: u.name, email: u.email || '' },
        address: { areaId: area.id, line: addrLine, pin: addrPin, lat: addrGeo?.lat, lon: addrGeo?.lon },
        items: t.items.map(x => ({ id: x.p.id, qty: x.qty })),
        payment: CONFIG.payments.online ? payMethod : 'cod',
        expectedTotal: t.total,
        ...(walletFor(t.total) > 0 ? { useWallet: true, proofs: myOrders.slice(0, 30) } : {}),
        ...(store.get('krip.ref', '') ? { referral: store.get('krip.ref', '') } : {}),
        ...(couponCode ? { coupon: couponCode } : {}),
        dropOff, riderNote, ifMissing,
        ...(slotId !== 'now' ? { slot: slotId } : {}),
        ...(payMethod === 'cod' && cashFor ? { cashFor } : {}),
      },
    });
    myOrders = [{ id: res.order.id, token: res.token }, ...myOrders.filter(o => o.id !== res.order.id)].slice(0, 30);
    if (res.order.walletUsed) loadWallet();
    store.set('krip.ref', '');
    store.set('krip.myOrders', myOrders);
    bought = [...new Set([...t.items.map(x => x.p.id), ...bought])].slice(0, 60);
    store.set('krip.bought', bought);
    cart = {};
    cashFor = 0;
    quote = null;
    couponCode = '';
    store.set('krip.coupon', '');
    saveCart();
    renderCartSummary();
    refreshControls();
    showTracking(res.order.id);
    if (!res.payment) emit('krip:ordered', { id: res.order.id });
    if (res.payment) await payOnline(res.order.id, res.payment);
  } catch (e) {
    if (e.data?.outOfStock) e.data.outOfStock.forEach(id => OUT.add(id)); // sold out since the page loaded
    else if (e.status === 409) quote = null; // prices changed: fetch a fresh quote
    else if (e.data?.couponError) quote = null; // the coupon stopped working: show why
    refreshControls();
    toast(e.message);
    renderCart();
    refreshQuote();
  }
}

// ---------- Online payment ----------
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not open the payment page. Please check your connection.'));
    document.head.appendChild(s);
  });
}

async function razorpayCheckout(orderId, payment) {
  await loadScript('https://checkout.razorpay.com/v1/checkout.js');
  const u = user() || {};
  return new Promise((resolve, reject) => {
    const rzp = new window.Razorpay({
      key: payment.keyId, order_id: payment.orderId, amount: payment.amountPaise, currency: payment.currency || 'INR',
      name: CONFIG.store.name || 'Kripfresh', description: `Order ${orderId}`,
      prefill: { name: u.name, contact: u.phone, email: u.email || undefined },
      theme: { color: '#11873c' },
      handler: resolve,
      modal: { ondismiss: () => reject(new Error('dismissed')) },
    });
    rzp.on('payment.failed', r => reject(new Error(r.error?.description || 'Payment failed')));
    rzp.open();
  });
}

// Cashfree opens its payment page over the shop. The browser gets no proof of payment, so afterwards the
// server asks Cashfree whether the order is paid. (Cashfree also tells the server directly.)
async function cashfreeCheckout(payment) {
  await loadScript('https://sdk.cashfree.com/js/v3/cashfree.js');
  if (typeof window.Cashfree !== 'function') throw new Error('Could not open the payment page. Please try again.');
  const cashfree = window.Cashfree({ mode: payment.mode === 'production' ? 'production' : 'sandbox' });
  const result = await cashfree.checkout({ paymentSessionId: payment.sessionId, redirectTarget: '_modal' });
  return result || {};
}

// Test gateway (development only): the server signs the payment the same way Razorpay does.
function testCheckout(payment) {
  return new Promise((resolve, reject) => {
    const dlg = $('#payDialog');
    let settled = false;
    $('#payAmount').textContent = inr(payment.amountPaise / 100);
    const finish = async ok => {
      if (settled) return;
      settled = true;
      if (dlg.open) dlg.close();
      if (!ok) return reject(new Error('dismissed'));
      try { resolve(await api('/api/mock/pay', { method: 'POST', body: { orderId: payment.orderId } })); } catch (e) { reject(e); }
    };
    $('#payConfirm').onclick = () => finish(true);
    $('#payCancel').onclick = () => finish(false);
    dlg.onclose = () => finish(false); // Esc, a backdrop click or any other way of closing
    dlg.showModal();
  });
}

async function payOnline(orderId, payment) {
  const ref = myOrders.find(o => o.id === orderId);
  const verify = body => api(`/api/orders/${orderId}/pay/verify`, { method: 'POST', body: { token: ref.token, ...body } });
  try {
    if (payment.provider === 'cashfree') {
      const out = await cashfreeCheckout(payment);
      const { paid } = await verify({ check: true });
      if (!paid) throw new Error(out.error ? `Payment not completed${out.error.message ? `: ${out.error.message}` : ''}. You can pay from this screen.` : 'dismissed');
    } else {
      const result = payment.provider === 'razorpay' ? await razorpayCheckout(orderId, payment) : await testCheckout(payment);
      await verify(result);
    }
    toast('Payment received');
    emit('krip:ordered', { id: orderId });
  } catch (e) {
    toast(e.message === 'dismissed' ? 'Payment not completed. You can pay from this screen.' : e.message);
  }
  if (drawerMode === 'track' && trackId === orderId) renderTracking();
}

// ---------- Tracking ----------
const STEPS = [
  ['placed', 'Order placed', 'We sent it to the store'],
  ['accepted', 'Store accepted', 'Your items are being picked'],
  ['packed', 'Packed', 'Ready for the delivery partner'],
  ['rider_assigned', 'Delivery partner assigned', 'On the way to the store'],
  ['picked_up', 'On the way to you', 'Your order has left the store'],
  ['delivered', 'Delivered', 'Enjoy your order'],
];
const STEP_OF = { dispatched: 'picked_up', issue: 'picked_up' }; // older courier orders; a delivery problem happens on the way
let trackTimer;

function showTracking(id) {
  trackId = id;
  openDrawer('track', true);
}

const fmtTime = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const PAY_NOTE = { paid: 'Paid online', pending: 'Online payment pending', cod_due: 'Cash on delivery', cod_collected: 'Paid in cash', refund_due: 'Refund due' };

function trackingHtml(o) {
  const reached = new Map(o.timeline.map(t => [STEP_OF[t.status] || t.status, t.at]));
  if (o.acceptedAt) reached.set('accepted', o.acceptedAt);
  let rank = STEPS.findIndex(([s]) => s === (STEP_OF[o.status] || o.status));
  if (o.status === 'placed' && o.acceptedAt) rank = 1;
  const head = {
    awaiting_payment: ['Waiting for payment', 'Pay to confirm your order.', ''],
    cancelled: ['Order cancelled', o.payment.status === 'refund_due' ? 'Your payment will be refunded to the original method.' : 'This order will not be delivered.', 'bad'],
    issue: ['Delivery problem', 'The shop will call you shortly.', 'bad'],
    delivered: ['Delivered', `Delivered on ${fmtTime(reached.get('delivered'))}`, 'good'],
  }[o.status] || [o.statusLabel, o.slot ? `Arriving ${o.slot.label}` : area ? `Arriving in about ${fmtEta(etaMins())}` : '', ''];
  const r = o.rider;
  const showSteps = !['cancelled', 'awaiting_payment'].includes(o.status);
  return `
    <section class="sec">
      <div class="status-head ${head[2]}"><h3>${esc(head[0])}</h3>${head[1] ? `<p>${esc(head[1])}</p>` : ''}</div>
      ${showSteps && o.status !== 'delivered' ? `<div class="trk-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${STEPS.length - 1}" aria-valuenow="${rank}"><span style="width:${Math.max(4, rank / (STEPS.length - 1) * 100)}%"></span></div>` : ''}
      ${showSteps ? trackMapHtml(o) : ''}
      ${showSteps ? `<ol class="timeline">${STEPS.map(([s, label, sub], i) => `
        <li class="${i <= rank ? 'done' : i === rank + 1 && o.status !== 'issue' ? 'now' : ''}">
          <span class="t-dot">${i <= rank ? icon('check') : ''}</span>
          <span class="t-text"><span>${label}${i === rank + 1 && o.status !== 'issue' ? `<small>${esc(sub)}</small>` : ''}</span>${reached.has(s) ? `<time>${fmtTime(reached.get(s))}</time>` : ''}</span>
        </li>`).join('')}</ol>` : ''}
    </section>
    ${o.status !== 'delivered' && o.status !== 'cancelled' ? whoBrings(o) : ''}
    <section class="sec bill">
      <h3 class="sec-title">Order ${esc(o.id)} · ${fmtTime(o.createdAt)}</h3>
      ${o.items.map(i => `<div class="bill-row"><span>${esc(i.name)} × ${esc(i.qtyText)}</span><span>${inr(i.total)}</span></div>`).join('')}
      ${o.discount?.festival ? `<div class="bill-row disc"><span>${esc(o.discount.festival.name)}</span><span>−${inr(o.discount.festival.amount)}</span></div>` : ''}
      ${o.discount?.coupon ? `<div class="bill-row disc"><span>Coupon ${esc(o.discount.coupon.code)}</span><span>−${inr(o.discount.coupon.amount)}</span></div>` : ''}
      <div class="bill-row"><span>Delivery charge</span><span>${o.deliveryFree ? '<span class="free">FREE</span>' : inr(o.deliveryCharge)}</span></div>
      ${o.tip ? `<div class="bill-row"><span>Delivery partner tip</span><span>${inr(o.tip)}</span></div>` : ''}
      ${o.walletUsed ? `<div class="bill-row disc"><span>Paid from Kripfresh wallet</span><span>−${inr(o.walletUsed)}</span></div>` : ''}
      <div class="bill-row total"><span>${o.payment.status === 'paid' || o.payment.wallet ? 'Order total' : 'To pay'}</span><span>${o.originalTotal ? `<s>${inr(o.originalTotal)}</s>` : ''}${inr(o.total)}</span></div>
      ${o.originalTotal ? `<p class="bill-note edited">The shop updated your order because some items were short.${o.payment.refundDue
        ? ` You paid ${inr(o.originalTotal)}; ${inr(o.payment.refundDue)} will be refunded to the same payment method.` : ''}</p>` : ''}
      <p class="bill-note">${PAY_NOTE[o.payment.status] || ''}</p>
    </section>
    <section class="sec"><div class="deliver-to">${icon('pin')}<div><small>Delivering to</small><p>${esc(`${o.address.line}, ${o.address.area} ${o.address.pin}`)}</p></div></div></section>`;
}

/** Who is bringing the order: name, Call, the live tracking link (Rapido, Porter…) and our rider's live map. */
function whoBrings(o) {
  const people = o.deliveries?.length ? o.deliveries : o.rider ? [{ name: o.rider.name, phone: o.rider.phone, via: 'Delivery rider', link: '' }] : [];
  if (!people.length && !o.live) return '';
  const l = o.live;
  return `
      <section class="sec partner">
        <h3 class="sec-title">${people.length > 1 ? 'Who is bringing your order' : 'Your delivery partner'}</h3>
        ${people.map(p => `<div class="dp-card">
          <div class="dp-who">${icon('scooter')}<div><b>${esc(p.name || p.via)}</b><small>${esc(p.name ? p.via : 'On the way to you')}${p.from ? ` · ${esc(p.from)}` : ''}</small></div></div>
          <div class="dp-acts">
            ${p.phone ? `<a href="tel:+91${esc(p.phone)}" class="btn btn-secondary btn-sm">${icon('phone', 'ic-sm')}Call</a>` : ''}
            ${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">${icon('pin', 'ic-sm')}Track live</a>` : ''}
          </div></div>`).join('')}
        ${l ? `<p class="live-note"><span class="live-dot"></span>Live location · updated ${esc(new Date(l.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }))}
            <a href="https://www.google.com/maps?q=${l.lat},${l.lon}" target="_blank" rel="noopener">Open in Google Maps</a></p>` : ''}
        ${people.some(p => p.link) && !l ? '<p class="muted small">Track live opens the delivery app\'s map, where you can watch your order move.</p>' : ''}
      </section>`;
}

/** A map slot when there is something to show: the store, the home pin, the rider. */
function trackMapHtml(o) {
  if (o.status === 'delivered' || !(o.stores?.length || o.home || o.live)) return '';
  return `<div class="trk-map" id="trkMap" aria-label="Map of your delivery"></div>
    <div class="trk-legend"><span><i class="lg-store"></i>Store</span>${o.live ? '<span><i class="lg-rider"></i>Delivery partner</span>' : ''}${o.home ? '<span><i class="lg-home"></i>You</span>' : ''}</div>`;
}

/** Draws (or moves) the tracking map. The same map is kept between refreshes so it does not flicker. */
let trkMap = null, trkMapEl = null, trkLayers = null;
async function placeTrackMap(o) {
  const slot = $('#trkMap');
  if (!slot) return;
  try {
    await loadAsset('link', { rel: 'stylesheet', href: 'assets/leaflet/leaflet.css' });
    await loadAsset('script', { src: 'assets/leaflet/leaflet.js' });
  } catch { slot.remove(); return; }
  if (!$('#trkMap')) return;
  const pin = (cls, html) => L.divIcon({ className: `trk-pin ${cls}`, html, iconSize: [34, 34], iconAnchor: [17, 17] });
  if (trkMap && trkMapEl && trkMapEl.dataset.order === o.id) {
    slot.replaceWith(trkMapEl);
    trkLayers.clearLayers();
  } else {
    trkMap?.remove();
    slot.dataset.order = o.id;
    trkMapEl = slot;
    trkMap = L.map(slot, { scrollWheelZoom: false, zoomControl: false, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(trkMap);
    trkLayers = L.layerGroup().addTo(trkMap);
    trkMapEl.dataset.fitted = '';
  }
  const pts = [];
  for (const s of o.stores || []) { L.marker([s.lat, s.lon], { icon: pin('store', icon('bag')), title: 'Store' }).addTo(trkLayers); pts.push([s.lat, s.lon]); }
  if (o.home) { L.marker([o.home.lat, o.home.lon], { icon: pin('home', icon('pin')), title: 'You' }).addTo(trkLayers); pts.push([o.home.lat, o.home.lon]); }
  const l = o.live;
  if (l) {
    const to = ['picked_up', 'dispatched', 'issue'].includes(o.status) ? o.home : o.stores?.[0];
    if (to) L.polyline([[l.lat, l.lon], [to.lat, to.lon]], { color: '#0c831f', weight: 3, dashArray: '6 8', opacity: .8 }).addTo(trkLayers);
    L.marker([l.lat, l.lon], { icon: pin('rider', icon('scooter')), title: 'Delivery partner', zIndexOffset: 1000 }).addTo(trkLayers);
    pts.push([l.lat, l.lon]);
  } else if (o.stores?.[0] && o.home) {
    L.polyline([[o.stores[0].lat, o.stores[0].lon], [o.home.lat, o.home.lon]], { color: '#0c831f', weight: 3, dashArray: '2 8', opacity: .55 }).addTo(trkLayers);
  }
  const key = pts.map(p => p.join()).join('|');
  if (trkMapEl.dataset.fitted !== key) {
    trkMapEl.dataset.fitted = key;
    if (pts.length > 1) trkMap.fitBounds(pts, { padding: [36, 36], maxZoom: 16 });
    else if (pts.length) trkMap.setView(pts[0], 15);
  }
  setTimeout(() => trkMap?.invalidateSize(), 60);
}

/** Tells the customer when their order moves on: a message on screen, and a phone notification if they allowed it. */
const STATUS_NEWS = {
  packed: ['Your order is packed', 'A delivery partner will pick it up soon.'],
  rider_assigned: ['Delivery partner assigned', 'They are on the way to the store.'],
  picked_up: ['Your order is on the way', 'Track your delivery partner on the map.'],
  dispatched: ['Your order is on the way', 'Track it from your order page.'],
  delivered: ['Delivered!', 'Enjoy your order. Thank you for shopping with Kripfresh.'],
  cancelled: ['Order cancelled', 'Open your order for details.'],
  issue: ['Delivery problem', 'The shop will call you shortly.'],
};
function newsFor(o) {
  const k = `krip.seen.${o.id}`;
  let seen = null;
  try { seen = localStorage.getItem(k); localStorage.setItem(k, o.status); } catch {}
  if (seen === o.status) return;
  if (seen) {
    const n = STATUS_NEWS[o.status];
    if (n) {
      toast(`${n[0]}${/[.!]$/.test(n[0]) ? '' : '.'} ${n[1]}`);
      try { if (window.Notification?.permission === 'granted') navigator.serviceWorker?.ready.then(r => r.showNotification(n[0], { body: n[1], icon: 'assets/brand/app-192.png', tag: `order-${o.id}` })).catch(() => new Notification(n[0], { body: n[1] })); } catch {}
    }
  }
  if (o.status === 'delivered' && seen && seen !== 'delivered') celebrate(o);
}
function celebrate(o) {
  const el = document.createElement('div');
  el.className = 'celebrate';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Order delivered');
  el.innerHTML = `<div class="cel-card">
      <div class="cel-burst">${Array.from({ length: 14 }, (_, i) => `<i style="--a:${i * 360 / 14}deg;--d:${(i % 3) * 40}ms"></i>`).join('')}<span>${icon('check')}</span></div>
      <h3>Congratulations, it's delivered!</h3>
      <p>Order ${esc(o.id)} has reached you. Enjoy your fresh groceries.</p>
      <button type="button" class="btn btn-primary btn-block">Rate your order</button>
    </div>`;
  const close = () => el.remove();
  el.addEventListener('click', e => { if (e.target === el || e.target.closest('button')) { close(); $('#rateBox, .rate-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } });
  document.body.append(el);
  setTimeout(close, 9000);
}

async function renderTracking() {
  clearTimeout(trackTimer);
  if (drawerMode !== 'track' || !trackId) return;
  const id = trackId;
  const ref = myOrders.find(o => o.id === id);
  const body = $('#drawerBody');
  $('#drawerTitle').textContent = `Order ${id}`;
  if (body.dataset.track !== id) {
    body.innerHTML = '<section class="sec"><p class="muted">Loading your order…</p></section>';
    $('#drawerFoot').innerHTML = '';
    body.dataset.track = id;
  }
  let o;
  try {
    o = (await api(`/api/orders/${encodeURIComponent(id)}?token=${encodeURIComponent(ref?.token || '')}`)).order;
  } catch (e) {
    body.innerHTML = `<section class="sec"><p>${esc(e.message)}</p></section>`;
    $('#drawerFoot').innerHTML = '<button type="button" class="btn btn-secondary btn-block" data-act="close">Close</button>';
    return;
  }
  if (drawerMode !== 'track' || trackId !== id) return;
  if (trkMapEl?.isConnected) trkMapEl.remove(); // kept aside, put back by placeTrackMap
  trackOrder = o;
  body.innerHTML = trackingHtml(o) + notifyAskHtml(o) + problemHtml(o) + rateHtml(o);
  placeTrackMap(o);
  newsFor(o);
  $('#drawerFoot').innerHTML = `
    ${o.status === 'awaiting_payment' ? `<button type="button" class="btn btn-primary btn-lg btn-block" data-act="pay-now">Pay ${inr(o.total)}</button>` : ''}
    <div class="actions-row split">
      ${['awaiting_payment', 'placed'].includes(o.status) ? '<button type="button" class="btn btn-danger" data-act="cancel-order">Cancel order</button>' : ''}
      <button type="button" class="btn btn-secondary" data-act="orders">My orders</button>
      ${['delivered', 'cancelled'].includes(o.status) ? `<button type="button" class="btn btn-tint" data-reorder="${esc(o.id)}">Order again</button>` : '<button type="button" class="btn btn-secondary" data-act="close">Keep shopping</button>'}
    </div>`;
  if (!['delivered', 'cancelled'].includes(o.status)) trackTimer = setTimeout(renderTracking, 10000);
}

/** Offers phone notifications for order updates while an order is on its way. */
function notifyAskHtml(o) {
  if (['delivered', 'cancelled', 'awaiting_payment'].includes(o.status) || !window.Notification || Notification.permission !== 'default') return '';
  return `<section class="sec notify-ask">${icon('bell')}<div><b>Get updates on your phone</b><small>We'll tell you when it's packed, on the way and delivered.</small></div>
    <button type="button" class="btn btn-tint btn-sm" data-act="notify-on">Turn on</button></section>`;
}

// ---------- Invite friends (referral codes) ----------
function pickUpReferral() {
  const params = new URLSearchParams(location.search);
  const code = (params.get('ref') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  if (!code) return;
  params.delete('ref');
  history.replaceState(history.state, '', location.pathname + (params.size ? `?${params}` : '') + location.hash);
  if (myOrders.length) return; // only for a first order
  store.set('krip.ref', code);
  const r = CONFIG.referral;
  if (r?.friend) toast(`A friend invited you. You get ${inr(r.friend)} in your Kripfresh wallet after your first order is delivered.`);
}
async function showInvite() {
  const dlg = $('#inviteDialog');
  const body = $('#inviteBody');
  body.innerHTML = '<p class="muted">Loading…</p>';
  dlg.showModal();
  let r;
  try { r = await api('/api/referral', { method: 'POST', body: { proofs: myOrders.slice(0, 30), phone: user()?.phone || '' } }); }
  catch (e) { body.innerHTML = `<p>${esc(e.message)}</p>`; return; }
  if (!r.on) { body.innerHTML = '<p>Inviting friends is not open right now.</p>'; return; }
  if (!r.code) { body.innerHTML = `<p>Place your first order, then come back here for your invite code.</p>`; return; }
  const link = `${location.origin}/?ref=${r.code}`;
  const msg = `Get groceries delivered from shops near you with Kripfresh.${r.friend ? ` Use my link and get ${inr(r.friend)} off your next order, after your first one is delivered:` : ''} ${link}`;
  body.innerHTML = `
    <p>${r.referrer ? `You get <b>${inr(r.referrer)}</b>` : 'Share Kripfresh'}${r.friend ? `${r.referrer ? ' and' : ','} your friend gets <b>${inr(r.friend)}</b>` : ''} in the Kripfresh wallet when their first order is delivered.</p>
    <div class="invite-code"><span>Your code</span><b>${esc(r.code)}</b></div>
    <a class="btn btn-primary btn-block" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Share on WhatsApp</a>
    <button type="button" class="btn btn-secondary btn-block" data-act="invite-copy" data-link="${esc(link)}">Copy invite link</button>
    ${r.invited ? `<p class="muted small">${r.invited} friend${r.invited === 1 ? '' : 's'} used your code · ${r.joined} got their first order${r.earned ? ` · you earned ${inr(r.earned)}` : ''}</p>` : ''}`;
}

/** Back from the payment page (?paid=<order>): check the payment and show the order. */
async function returnFromPayment() {
  const params = new URLSearchParams(location.search);
  const id = params.get('paid');
  if (!id) return;
  params.delete('paid');
  history.replaceState(history.state, '', location.pathname + (params.size ? `?${params}` : '') + location.hash);
  const ref = myOrders.find(o => o.id === id);
  if (!ref || !ONLINE) return;
  try {
    const { paid } = await api(`/api/orders/${id}/pay/verify`, { method: 'POST', body: { token: ref.token, check: true } });
    toast(paid ? 'Payment received' : 'Payment not completed. You can pay from this screen.');
    if (paid) emit('krip:ordered', { id });
  } catch { /* the order screen shows the payment's state */ }
  showTracking(id);
}

async function payNow() {
  const ref = myOrders.find(o => o.id === trackId);
  try {
    const { payment } = await api(`/api/orders/${trackId}/pay`, { method: 'POST', body: { token: ref.token } });
    await payOnline(trackId, payment);
  } catch (e) {
    toast(e.message);
  }
}

// Rating a delivered order: stars and an optional comment, changeable for a week.
let rateStars = 0;
let rateRider = 0;
function rateHtml(o) {
  if (o.status !== 'delivered') return '';
  const done = o.rating;
  if (done && Date.now() - Date.parse(done.at) > 7 * 864e5) {
    return `<section class="sec rate"><h3 class="sec-title">Your rating</h3>
      <p class="stars-text" aria-label="${done.stars} of 5 stars">${'★'.repeat(done.stars)}${'☆'.repeat(5 - done.stars)}</p>
      ${done.comment ? `<p class="muted">${esc(done.comment)}</p>` : ''}</section>`;
  }
  rateStars = done?.stars || 0;
  rateRider = done?.rider || 0;
  return `
    <section class="sec rate">
      <h3 class="sec-title">${done ? 'Your rating' : 'How was your order?'}</h3>
      <div class="stars" role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map(n =>
        `<button type="button" class="star ${n <= rateStars ? 'on' : ''}" data-star="${n}" aria-pressed="${n <= rateStars}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>
      ${o.rider ? `<p class="rate-sub">How was the delivery${o.rider.name ? ` by ${esc(o.rider.name)}` : ''}?</p>
      <div class="stars stars-sm" role="group" aria-label="Delivery rating">${[1, 2, 3, 4, 5].map(n =>
        `<button type="button" class="star ${n <= rateRider ? 'on' : ''}" data-rstar="${n}" aria-pressed="${n <= rateRider}" aria-label="Delivery ${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>` : ''}
      <label class="field"><span class="field-label">Anything to tell the shop? (optional)</span>
        <textarea id="rateComment" class="input" maxlength="300" rows="2" placeholder="Fresh, on time, missing item…">${esc(done?.comment || '')}</textarea></label>
      <button type="button" class="btn btn-tint" data-act="rate-order">${done ? 'Update rating' : 'Send rating'}</button>
    </section>`;
}

const PROBLEM_TYPES = [['damaged', 'Damaged or leaking'], ['missing', 'Item missing'], ['wrong', 'Wrong item'], ['quality', 'Spoilt / not fresh'], ['not_received', "Order didn't reach me"], ['other', 'Something else']];
let problemOpen = false;
function problemHtml(o) {
  if (o.status !== 'delivered') return '';
  const p = o.problem;
  if (p) {
    return `<section class="sec problem ${p.status}"><h3 class="sec-title">${p.status === 'resolved' ? 'Problem sorted' : 'Problem reported'}</h3>
      <p><b>${esc(p.label)}</b>${p.note ? ` · “${esc(p.note)}”` : ''}</p>
      ${p.status === 'resolved' ? `<p class="problem-fix">${icon('check', 'ic-xs')} ${esc(p.resolution)}</p>` : '<p class="muted small">We have your report and will call you soon.</p>'}</section>`;
  }
  const delivered = [...(o.timeline || [])].reverse().find(t => t.status === 'delivered')?.at || o.createdAt;
  const pol = CONFIG.refunds || { hours: 48, to: 'original' };
  if (Date.now() - Date.parse(delivered) > pol.hours * 3600e3) return '';
  if (!problemOpen) return '<section class="sec problem"><button type="button" class="link-btn" data-act="problem-open">Something wrong with this order? Report a problem</button></section>';
  return `<section class="sec problem"><h3 class="sec-title">Report a problem</h3>
    <div class="problem-types" role="radiogroup" aria-label="What went wrong">${PROBLEM_TYPES.map(([k, t], n) =>
      `<label class="chip-radio"><input type="radio" name="ptype" value="${k}" ${n === 0 ? 'checked' : ''} /><span>${esc(t)}</span></label>`).join('')}</div>
    <p class="field-label">Which items?</p>
    <div class="problem-items">${o.items.map(i => `<label class="check-row"><input type="checkbox" name="pitem" value="${esc(i.id)}" /><span>${esc(i.name)} × ${esc(i.qtyText)}</span></label>`).join('')}</div>
    <p class="muted small">Groceries can't be returned. We refund damaged, missing, wrong or spoilt items, or an order that didn't reach you, ${pol.to === 'wallet' ? 'to your Kripfresh wallet' : 'to the way you paid'}, after checking.</p>
    <label class="field"><span class="field-label">Tell us more (optional)</span><textarea id="problemNote" class="input" rows="2" maxlength="500" placeholder="For example: the milk packet was leaking"></textarea></label>
    <div class="actions-row"><button type="button" class="btn btn-primary" data-act="problem-send">Send report</button>
      <button type="button" class="btn btn-secondary" data-act="problem-cancel">Cancel</button></div></section>`;
}

async function sendProblem() {
  const ref = myOrders.find(o => o.id === trackId);
  const type = document.querySelector('[name=ptype]:checked')?.value;
  const items = [...document.querySelectorAll('[name=pitem]:checked')].map(x => x.value);
  try {
    await api(`/api/orders/${trackId}/problem`, { method: 'POST', body: { token: ref?.token, type, items, note: $('#problemNote')?.value || '' } });
    problemOpen = false;
    toast("Thanks. We'll call you about it soon.");
    renderTracking();
  } catch (e) {
    toast(e.message);
  }
}

async function rateOrder() {
  if (!rateStars) { toast('Tap the stars to rate'); return; }
  const ref = myOrders.find(o => o.id === trackId);
  try {
    await api(`/api/orders/${trackId}/rate`, { method: 'POST', body: { token: ref?.token, stars: rateStars, comment: $('#rateComment')?.value || '', ...(rateRider ? { riderStars: rateRider } : {}) } });
    toast('Thanks for rating your order');
    renderTracking();
  } catch (e) {
    toast(e.message);
  }
}

/** "Tell me when you deliver here": the phone number is optional. */
/** On an out-of-stock product: ask for it back (optional phone for a call). */
function wantBox(p) {
  if (store.get(`krip.want.${p.id}`)) return `<p class="pdp-want done">${icon('check', 'ic-xs')} We've noted it. We'll tell the store you want it back.</p>`;
  return `<div class="pdp-want"><p><b>Want this back?</b> Tell us and we'll ask the store to restock it.</p>
    <div class="pdp-want-row"><input id="wantPhone" class="input" inputmode="tel" maxlength="14" placeholder="Mobile number (optional)" aria-label="Mobile number, optional" />
    <button type="button" class="btn btn-secondary" data-act="want" data-id="${esc(p.id)}">Tell me when it's back</button></div></div>`;
}

async function wantBack(id) {
  const phone = ($('#wantPhone')?.value || '').trim();
  try {
    await api('/api/wants', { method: 'POST', body: { id, phone } });
    store.set(`krip.want.${id}`, 1);
    const box = document.querySelector('.pdp-want');
    if (box) box.outerHTML = `<p class="pdp-want done">${icon('check', 'ic-xs')} We've noted it. We'll tell the store you want it back.</p>`;
    toast(phone ? "Thanks, we'll call you when it's back" : "Thanks, we've noted it");
  } catch (e) {
    toast(e.message);
  }
}

async function notifyArea() {
  if (!area) return;
  const phone = ($('#notifyPhone')?.value || '').trim();
  try {
    await api('/api/demand', { method: 'POST', body: { areaId: area.id, phone } });
    store.set(`krip.asked.${area.id}`, 1);
    renderHome();
    toast(phone ? "Thanks, we'll call you when we deliver here" : "Thanks, we've noted your area");
  } catch (e) {
    toast(e.message);
  }
}

async function cancelOrder() {
  if (!window.confirm('Cancel this order?')) return;
  const ref = myOrders.find(o => o.id === trackId);
  try {
    await api(`/api/orders/${trackId}/cancel`, { method: 'POST', body: { token: ref.token } });
    toast('Order cancelled');
  } catch (e) {
    toast(e.message);
  }
  renderTracking();
}

// ---------- My orders (placed on this device) ----------
let lastOrders = [];

async function renderOrders() {
  $('#drawerTitle').textContent = 'Your orders';
  const body = $('#drawerBody');
  delete body.dataset.track;
  const empty = emptyPanel(`<span class="empty-ic">${icon('box', 'ic-xl')}</span>`, 'No orders yet', 'Orders you place on this device appear here, ready to order again.', 'Start shopping');
  if (!myOrders.length || !ONLINE) { body.innerHTML = empty; return; }
  body.innerHTML = '<section class="sec"><p class="muted">Loading your orders…</p></section>';
  let list;
  try {
    list = (await api('/api/orders/lookup', { method: 'POST', body: { orders: myOrders } })).orders;
  } catch (e) {
    body.innerHTML = `<section class="sec"><p>${esc(e.message)}</p></section>`;
    return;
  }
  if (drawerMode !== 'orders') return;
  lastOrders = list;
  body.innerHTML = list.length ? list.map(o => `
    <section class="sec order-row">
      <div class="order-top">
        <span class="order-ic s-${esc(o.status)}">${icon(o.status === 'delivered' ? 'check' : o.status === 'cancelled' ? 'x' : 'box', 'ic-sm')}</span>
        <div><b>${esc(o.statusLabel)}</b><small>${inr(o.total)} · ${fmtTime(o.createdAt)}</small></div>
        <button type="button" class="icon-btn" data-track="${esc(o.id)}" aria-label="Open order ${esc(o.id)}">${icon('chevron-right', 'ic-sm')}</button>
      </div>
      <div class="order-thumbs">
        ${o.items.slice(0, 5).map(i => (byId[i.id] ? `<span>${photo(byId[i.id])}</span>` : '')).join('')}
        ${o.items.length > 5 ? `<span class="more">+${o.items.length - 5}</span>` : ''}
      </div>
      <div class="order-bot">
        <span class="muted small">Order ${esc(o.id)} · ${plural(o.items.length, 'item')}</span>
        <span class="order-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-track="${esc(o.id)}">Track</button>
          <button type="button" class="btn btn-tint btn-sm" data-reorder="${esc(o.id)}">Order again</button>
        </span>
      </div>
    </section>`).join('') : empty;
}

let trackOrder = null;
function reorder(id) {
  const o = lastOrders.find(x => x.id === id) || (trackOrder?.id === id ? trackOrder : null);
  if (!o) return;
  let added = 0;
  const missing = [];
  o.items.filter(i => i.qty > 0).forEach(i => {
    const p = byId[i.id];
    if (!p || OUT.has(i.id) || p.max <= 0) { missing.push(i.name); return; }
    cart[i.id] = Math.min(p.max, (cart[i.id] || 0) + i.qty);
    added += 1;
  });
  if (!added) { toast('None of these items are available right now'); return; }
  saveCart();
  renderAll();
  openDrawer('cart', true);
  toast(missing.length ? `Added ${added} item${added === 1 ? '' : 's'}. Not available now: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}` : 'Items added to your cart');
}

// ---------- Profile, help, wishlist, addresses ----------
const tel = n => String(n).replace(/[^0-9+]/g, '');
const listRow = (ic, label, attrs, note = '') => { const tag = attrs.startsWith('href') ? 'a' : 'button'; return `<${tag}${tag === 'button' ? ' type="button"' : ''} class="prow" ${attrs}><span class="prow-ic">${icon(ic, 'ic-sm')}</span><span class="prow-t">${label}${note ? `<small>${note}</small>` : ''}</span>${icon('chevron-right', 'ic-sm')}</${tag}>`; };

function renderProfile() {
  const u = user();
  $('#drawerBody').innerHTML = `
    <section class="profile-card">
      ${u ? `<span class="pf-avatar">${esc(u.name.trim()[0] || 'K').toUpperCase()}</span>
        <div class="pf-who"><b>${esc(u.name)}</b><small>${fmtPhone(u.phone)}</small></div>
        <button type="button" class="text-btn" data-page="edit">Edit</button>`
      : `<span class="pf-avatar">${icon('user')}</span>
        <div class="pf-who"><b>Your account</b><small>Log in to place orders and see them here</small></div>
        <button type="button" class="btn btn-primary btn-sm" data-act="login">Log in</button>`}
    </section>
    <div class="pf-tiles">
      <button type="button" class="pf-tile" data-page="orders">${icon('box')}<span>Your orders</span></button>
      <button type="button" class="pf-tile" data-page="help">${icon('headset')}<span>Help &amp; support</span></button>
      <button type="button" class="pf-tile" data-page="wish">${icon('heart')}<span>Your wishlist</span></button>
    </div>
    ${summaryHtml()}
    ${canInstall() ? `<button type="button" class="pf-banner" data-act="install">${icon('download')}<span><b>Install the Kripfresh app</b><small>Order in two taps from your home screen</small></span>${icon('chevron-right', 'ic-sm')}</button>` : ''}
    <section class="plist"><h3>Your information</h3>
      ${listRow('pin', 'Address book', 'data-page="addresses"', area ? esc(`${addrLabel}: ${withArea(addrLine, area)}`) : 'Add where we deliver')}
      ${listRow('receipt', 'Your orders', 'data-page="orders"')}
      ${wallet?.phone ? listRow('wallet', 'Kripfresh wallet', 'data-act="wallet-info"', `${inr(wallet.balance)} to spend`) : ''}
      ${CONFIG.referral ? listRow('gift', 'Invite friends', 'data-act="invite"', CONFIG.referral.referrer ? `Get ${inr(CONFIG.referral.referrer)} for each friend` : 'Share your code') : ''}
      ${bought.length ? listRow('reorder', 'Buy again', 'data-tab="again"', 'Items you ordered before') : ''}
      ${listRow('heart', 'Your wishlist', 'data-page="wish"', wish.length ? plural(wish.length, 'item') + (wishDrops().length ? ` · ${wishDrops().length} price drop${wishDrops().length === 1 ? '' : 's'}` : '') : '')}
      ${u ? listRow('edit', 'Edit profile', 'data-page="edit"') : ''}
    </section>
    <section class="plist"><h3>Other information</h3>
      ${listRow('headset', 'Help &amp; support', 'data-page="help"', 'Call, WhatsApp or email us')}
      ${listRow('doc', 'Policies', 'data-page="policies"', 'Delivery, cancellation, refunds, privacy')}
      ${listRow('info', 'About Kripfresh', 'data-act="about"')}
      ${listRow('store', 'Sell on Kripfresh', 'data-href="/seller"')}
      ${listRow('star', 'Image and map credits', 'data-act="credits"')}
      ${u ? `<button type="button" class="prow logout" data-act="logout"><span class="prow-ic">${icon('logout', 'ic-sm')}</span><span class="prow-t">Log out</span></button>` : ''}
    </section>
`;
}

/** Help & support: the shop's own customer care (call, WhatsApp, email), help with the latest order, and answers. */
function renderHelp() {
  const sf = CONFIG.storefront || {};
  const h = TXT().help;
  const name = CONFIG.store?.name || 'Kripfresh';
  const canWrite = !!(sf.whatsapp || sf.email);
  const tile = (ic, title, sub, attrs, cls = '') => `<${attrs.startsWith('href') ? 'a' : 'button type="button"'} class="help-tile ${cls}" ${attrs}>
      <span class="ht-ic">${icon(ic)}</span><b>${esc(title)}</b><small>${esc(sub)}</small></${attrs.startsWith('href') ? 'a' : 'button'}>`;
  const tiles = [
    h.showCall && sf.phone && tile('phone', 'Call the shop', sf.phone, `href="tel:${esc(tel(sf.phone))}"`),
    h.showWhatsapp && sf.whatsapp && tile('chat', 'WhatsApp us', sf.whatsapp, `href="${waLink(sf.whatsapp)}" rel="noopener" target="_blank"`),
    !(h.showCall && sf.phone) && !(h.showWhatsapp && sf.whatsapp) && sf.email && tile('mail', 'Email us', sf.email, `href="mailto:${esc(sf.email)}"`),
    h.showAsk && tile('help', h.askTitle, h.askSub, canWrite ? 'data-ask="question"' : 'data-act="contact"'),
    h.showSuggest && tile('pencil', h.suggestTitle, h.suggestSub, canWrite ? 'data-ask="suggest"' : 'data-act="contact"'),
  ].filter(Boolean);
  const PAY = SHOP_TEXT.help.faqs[3]?.a;
  const faq = h.faqs.map(({ q, a }) => [q, a === PAY && !PAYS().both ? (PAYS().on ? 'Online with UPI, a card or net banking.' : 'Cash on delivery: pay the rider by cash or UPI.') : freeText(a)]).filter(([, a]) => a);
  const sub = h.sub || `${name}${sf.hours ? ` · ${sf.hours}` : ''}`;
  $('#drawerTitle').textContent = 'Help & Support';
  $('#drawerBody').innerHTML = `
    <section class="help-hero">
      <div><h3>${esc(h.title)}</h3><p>${esc(sub)}</p></div>
      <span class="help-hero-ic">${icon('headset')}</span>
    </section>
    ${tiles.length ? `<div class="help-tiles">${tiles.join('')}</div>` : ''}
    <section class="plist help-links">
      ${listRow('bag', 'Your Orders', 'data-page="orders"', myOrders.length ? 'Track or order again' : 'Orders you place appear here')}
      ${listRow('pin', 'Saved Addresses', 'data-page="addresses"', 'Where your orders go')}
      ${listRow('phone', 'Contact us', 'data-act="contact"', sf.hours ? `Open ${esc(sf.hours)}` : 'Call, WhatsApp or email')}
    </section>
    ${faq.length ? `<section class="plist faq"><h3>Frequently asked questions</h3>
      ${faq.map(([q, a]) => `<details><summary>${esc(q)}${icon('chevron-down', 'ic-sm')}</summary><p>${br(a)}</p></details>`).join('')}
    </section>` : ''}`;
}

/** Ask the shop / Suggest a product: the customer writes it here; it opens in WhatsApp (or email) ready to send. */
let askKind = 'question';
function openAsk(kind) {
  askKind = kind;
  const q = kind === 'question';
  const h = TXT().help;
  $('#askTitle').textContent = q ? h.askTitle : h.suggestTitle;
  $('#askHint').textContent = q ? h.askHint : h.suggestHint;
  $('#askLabel').textContent = q ? 'Your question' : 'Product or brand';
  $('#askText').placeholder = q ? 'e.g. Do you have fresh curry leaves today?' : 'e.g. Aavin full cream milk 1 L';
  $('#askText').value = '';
  $('#askErr').textContent = '';
  const sf = CONFIG.storefront || {};
  $('#askSend').textContent = sf.whatsapp ? 'Send on WhatsApp' : 'Send by email';
  $('#askDialog').showModal();
  $('#askText').focus();
}
$('#askForm').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('#askText').value.trim();
  if (text.length < 3) { $('#askErr').textContent = askKind === 'question' ? 'Please type your question' : 'Please type the product name'; return; }
  const sf = CONFIG.storefront || {};
  const u = user();
  const msg = `${askKind === 'question' ? 'Question' : 'Product suggestion'}: ${text}${u ? `\n— ${u.name}, ${fmtPhone(u.phone)}` : ''}`;
  const url = sf.whatsapp ? `${waLink(sf.whatsapp)}?text=${encodeURIComponent(msg)}`
    : `mailto:${sf.email}?subject=${encodeURIComponent(askKind === 'question' ? 'Question for the shop' : 'Product suggestion')}&body=${encodeURIComponent(msg)}`;
  window.open(url, '_blank', 'noopener');
  $('#askDialog').close();
  toast(sf.whatsapp ? 'Opening WhatsApp…' : 'Opening your email…');
});

function wishDrops() {
  let added = false;                                  // items saved before prices were tracked start from today's price
  wish.forEach(id => { if (byId[id] && wishPrice[id] == null) { wishPrice[id] = byId[id].price; added = true; } });
  if (added) store.set('krip.wishPrice', wishPrice);
  return wish.map(id => byId[id]).filter(p => p && wishPrice[p.id] && p.price < wishPrice[p.id]);
}
function renderWish() {
  const list = wish.map(id => byId[id]).filter(Boolean);
  const drops = wishDrops();
  $('#drawerBody').innerHTML = list.length
    ? `${drops.length ? `<div class="wish-drop"><b>Price dropped on ${plural(drops.length, 'item')}</b>${drops.map(p => `<span>${esc(p.name)}: <s>${inr(wishPrice[p.id])}</s> ${inr(p.price)}</span>`).join('')}</div>` : ''}<p class="muted small wish-note">${plural(list.length, 'item')} you saved. Tap ADD to put one in your cart.</p><div class="grid wish-grid">${list.map(p => card(p, { mini: true })).join('')}</div>`
    : emptyPanel(`<span class="empty-ic">${icon('heart', 'ic-xl')}</span>`, 'Your wishlist is empty', 'Tap the ♡ on any product to save it here for later.');
}
function toggleWish(id) {
  const on = !wish.includes(id);
  wish = on ? [id, ...wish] : wish.filter(x => x !== id);
  store.set('krip.wish', wish);
  if (on && byId[id]) wishPrice[id] = byId[id].price; else delete wishPrice[id];
  store.set('krip.wishPrice', wishPrice);
  $$(`[data-wish="${CSS.escape(id)}"]`).forEach(b => {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    if (b.classList.contains('line-wish')) b.textContent = on ? 'In wishlist' : 'Move to wishlist';
  });
  toast(on ? 'Added to your wishlist' : 'Removed from your wishlist');
  if (drawerMode === 'wish' && $('#drawer').classList.contains('open')) renderWish();
}

function renderAddresses() {
  const cur = area ? { label: addrLabel, areaId: area.id, line: addrLine, pin: addrPin } : null;
  const others = savedAddrs.filter(a => areaById.get(a.areaId) && !(cur && a.areaId === cur.areaId && a.line === cur.line));
  const row = (a, i) => {
    const ar = areaById.get(a.areaId);
    return `<div class="addr-row${i < 0 ? ' on' : ''}">
      <span class="prow-ic">${icon(a.label === 'Work' ? 'store' : a.label === 'Home' ? 'home' : 'pin', 'ic-sm')}</span>
      <div><b>${esc(a.label)}</b>${i < 0 ? '<span class="sel-badge">Selected</span>' : ''}<p>${esc([withArea(a.line, ar), `Chennai ${a.pin}`].join(', '))}</p></div>
      ${i < 0 ? '<button type="button" class="text-btn" data-act="addr">Edit</button>'
        : `<span class="addr-acts"><button type="button" class="text-btn" data-use-addr="${i}">Deliver here</button><button type="button" class="icon-btn" data-del-addr="${i}" aria-label="Delete this address">${icon('trash', 'ic-sm')}</button></span>`}
    </div>`;
  };
  $('#drawerBody').innerHTML = `
    <section class="plist">
      <button type="button" class="prow" data-act="addr-new"><span class="prow-ic">${icon('plus', 'ic-sm')}</span><span class="prow-t">Add a new address</span>${icon('chevron-right', 'ic-sm')}</button>
      <button type="button" class="prow" data-act="addr-detect"><span class="prow-ic">${icon('locate', 'ic-sm')}</span><span class="prow-t">Use my current location</span>${icon('chevron-right', 'ic-sm')}</button>
    </section>
    <section class="plist"><h3>Saved addresses</h3>
      ${cur ? row(cur, -1) : ''}
      ${others.map(a => row(a, savedAddrs.indexOf(a))).join('')}
      ${!cur && !others.length ? '<p class="muted small pad">No saved addresses yet.</p>' : ''}
    </section>`;
}
/** Keep the address being replaced in the address book, so the customer can switch back. */
function keepCurrentAddress() {
  if (!area || !addrLine) return;
  savedAddrs = [{ label: addrLabel, areaId: area.id, line: addrLine, pin: addrPin, geo: addrGeo },
    ...savedAddrs.filter(a => !(a.areaId === area.id && a.line === addrLine))].slice(0, 8);
  store.set('krip.addrs', savedAddrs);
}
function useAddress(i) {
  const a = savedAddrs[i];
  const ar = a && areaById.get(a.areaId);
  if (!ar) return;
  keepCurrentAddress();
  savedAddrs = savedAddrs.filter(x => !(x.areaId === a.areaId && x.line === a.line));
  store.set('krip.addrs', savedAddrs);
  const changed = area?.id !== ar.id;
  area = ar; addrLine = a.line; addrPin = a.pin; addrGeo = a.geo || null; addrLabel = a.label || 'Home';
  saveAddress();
  if (changed) renderHome();
  toast(`Delivering to ${addrLabel}`);
  renderDrawer();
}
function saveAddress() {
  store.set('krip.area', area.id);
  followArea();
  store.set('krip.addrLine', addrLine);
  store.set('krip.addrPin', addrPin);
  store.set('krip.addrGeo', addrGeo);
  store.set('krip.addrLabel', addrLabel);
  quote = null;
  renderHeader();
  if (ONLINE) renderPromos();
  refreshQuote();
}

function renderEditProfile() {
  const u = user();
  if (!u) { $('#drawerBody').innerHTML = emptyPanel(icon('user', 'ic-xl'), 'You are not logged in', 'Log in to see and change your details.', 'Close'); return; }
  $('#drawerBody').innerHTML = `
    <form class="form pad" id="profileForm" novalidate>
      <label class="field"><span class="field-label">Name</span><input class="input" id="pfName" value="${esc(u.name)}" maxlength="60" autocomplete="name" required></label>
      <label class="field"><span class="field-label">Mobile number</span><input class="input" value="${fmtPhone(u.phone)}" disabled></label>
      <label class="field"><span class="field-label">Email (for order receipts)</span><input class="input" id="pfEmail" type="email" value="${esc(u.email || '')}" maxlength="100" autocomplete="email"></label>
      <p class="field-err" id="pfErr" role="alert"></p>
      <button type="submit" class="btn btn-primary btn-block">Save</button>
    </form>
    <section class="plist danger"><h3>Your data on this device</h3>
      <p class="muted small pad">Your cart, addresses and wishlist are kept on this device. Deleting them logs you out here; orders you placed are kept by the shop for its records.</p>
      <button type="button" class="prow logout" data-act="forget-me"><span class="prow-ic">${icon('trash', 'ic-sm')}</span><span class="prow-t">Delete my data from this device</span></button>
    </section>`;
}
document.addEventListener('submit', e => {
  if (e.target.id !== 'profileForm') return;
  e.preventDefault();
  const name = $('#pfName').value.trim().replace(/\s+/g, ' ');
  const email = $('#pfEmail').value.trim();
  if (name.length < 2) { $('#pfErr').textContent = 'Please enter your name'; return; }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('#pfErr').textContent = 'Please check the email address'; return; }
  users[session] = { ...users[session], name, email };
  store.set('krip.users', users);
  renderHeader();
  toast('Your details are saved');
  drawerBack();
});
function forgetMe() {
  if (!confirm('Delete your cart, addresses, wishlist and login from this device?')) return;
  ['krip.users', 'krip.session', 'krip.cart', 'krip.cartOrder', 'krip.wish', 'krip.wishPrice', 'krip.recent', 'krip.addrs', 'krip.bought', 'krip.myOrders', 'krip.coupon']
    .forEach(k => { try { localStorage.removeItem(k); } catch { /* storage blocked */ } });
  location.replace('/');
}

function renderPolicies() {
  const sec = (title, text) => `<details><summary>${esc(title)}${icon('chevron-down', 'ic-sm')}</summary><p>${br(text)}</p></details>`;
  $('#drawerBody').innerHTML = `<section class="plist faq">
    ${TXT().policies.map(p => sec(p.title, freeText(p.text))).join('')}
  </section>`;
}

// ---------- Login (simulated OTP) ----------
const loginDlg = $('#loginDialog');
const otpBoxes = $$('#otpBoxes input');
let otpCode = null;
let otpFor = null;
let resendTimer = null;

function showStep(id) {
  ['stepPhone', 'stepOtp', 'stepName'].forEach(s => { $('#' + s).hidden = s !== id; });
}

function startLogin(forCheckout = false) {
  pendingCheckout = forCheckout;
  showStep('stepPhone');
  $('#phoneInput').value = '';
  $('#phoneErr').textContent = '';
  if (!loginDlg.open) loginDlg.showModal();
  $('#phoneInput').focus();
}

function sendOtp() {
  otpCode = String(Math.floor(1000 + Math.random() * 9000));
  $('#demoOtp').textContent = otpCode;
  otpBoxes.forEach(b => { b.value = ''; });
  $('#otpErr').textContent = '';
  let s = 30;
  $('#resendSec').textContent = s;
  $('#resendWrap').hidden = false;
  $('#resendBtn').hidden = true;
  clearInterval(resendTimer);
  resendTimer = setInterval(() => {
    s -= 1;
    $('#resendSec').textContent = s;
    if (s <= 0) {
      clearInterval(resendTimer);
      $('#resendWrap').hidden = true;
      $('#resendBtn').hidden = false;
    }
  }, 1000);
}

$('#phoneInput').addEventListener('input', e => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 10);
  $('#phoneErr').textContent = '';
});

$('#stepPhone').addEventListener('submit', e => {
  e.preventDefault();
  const phone = $('#phoneInput').value;
  if (!/^[6-9]\d{9}$/.test(phone)) {
    $('#phoneErr').textContent = 'Please enter a valid 10-digit mobile number';
    return;
  }
  otpFor = phone;
  $('#otpPhone').textContent = fmtPhone(phone);
  showStep('stepOtp');
  sendOtp();
  otpBoxes[0].focus();
});

otpBoxes.forEach((box, i) => {
  box.addEventListener('input', () => {
    box.value = box.value.replace(/\D/g, '').slice(-1);
    $('#otpErr').textContent = '';
    if (box.value && i < otpBoxes.length - 1) otpBoxes[i + 1].focus();
    checkOtp();
  });
  box.addEventListener('keydown', e => {
    if (e.key === 'Backspace' && !box.value && i > 0) {
      e.preventDefault();
      otpBoxes[i - 1].value = '';
      otpBoxes[i - 1].focus();
    }
  });
  box.addEventListener('paste', e => {
    const digits = (e.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, otpBoxes.length);
    if (!digits) return;
    e.preventDefault();
    otpBoxes.forEach((b, k) => { b.value = digits[k] || ''; });
    otpBoxes[Math.min(digits.length, otpBoxes.length) - 1].focus();
    checkOtp();
  });
});
$('#stepOtp').addEventListener('submit', e => { e.preventDefault(); checkOtp(); });

function checkOtp() {
  const entered = otpBoxes.map(b => b.value).join('');
  if (entered.length < otpBoxes.length) return;
  if (entered !== otpCode) {
    $('#otpErr').textContent = 'Incorrect OTP. Please try again.';
    const row = $('#otpBoxes');
    row.classList.remove('shake');
    void row.offsetWidth; // restart the animation
    row.classList.add('shake');
    otpBoxes.forEach(b => { b.value = ''; });
    otpBoxes[0].focus();
    return;
  }
  clearInterval(resendTimer);
  if (users[otpFor]) {
    finishLogin(otpFor);
  } else {
    showStep('stepName');
    $('#nameInput').value = '';
    $('#emailInput').value = '';
    $('#nameErr').textContent = '';
    $('#nameInput').focus();
  }
}

$('#stepName').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#nameInput').value.trim().replace(/\s+/g, ' ');
  const email = $('#emailInput').value.trim();
  if (name.length < 2) { $('#nameErr').textContent = 'Please enter your name'; return; }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('#nameErr').textContent = 'Please enter a valid email, or leave it blank'; return; }
  users[otpFor] = { name, email, joined: Date.now() };
  store.set('krip.users', users);
  finishLogin(otpFor);
});

function finishLogin(phone) {
  session = phone;
  store.set('krip.session', session);
  otpCode = null;
  const resume = pendingCheckout;
  loginDlg.close();
  renderHeader();
  toast(`Logged in as ${users[phone].name.split(' ')[0]}`);
  if (resume) openDrawer('cart');
  else if ($('#drawer').classList.contains('open')) renderDrawer();
}

loginDlg.addEventListener('close', () => {
  clearInterval(resendTimer);
  pendingCheckout = false;
});

function logout() {
  session = null;
  store.set('krip.session', null);
  renderHeader();
  if ($('#drawer').classList.contains('open')) {
    if (drawerMode === 'orders') closeDrawer();
    else renderDrawer();
  }
  toast('You have been logged out');
}

// ---------- Header & account menu ----------
function renderHeader() {
  const u = user();
  $('#accountLabel').textContent = u ? u.name.split(' ')[0] : 'Login';
  $('#accountBtn').setAttribute('aria-label', u ? `Your profile, ${u.name}` : 'Your profile and log in');
  const mins = area ? etaMins() : null;
  const eta = $('#locEta');
  const text = mins ? fmtEta(mins) : 'Set location';
  if (eta.textContent !== text) {
    eta.textContent = text;
    eta.classList.remove('roll');
    void eta.offsetWidth;
    eta.classList.add('roll');
  }
  eta.classList.toggle('no-eta', !mins);
  $('#locKicker').textContent = mins ? 'Delivery in' : 'Delivery to';
  $('#addrArea').textContent = area ? area.name : 'Chennai';
  $('#address').textContent = area ? addrLine : '';
  $('#locationBtn').setAttribute('aria-label', area ? `Delivery in ${fmtEtaLong(mins)} to ${fullAddress()}. Change address` : 'Set your delivery address');
}

// ---------- Install as an app ----------
// Chrome, Edge and Samsung Internet offer their own install prompt; on iPhone and iPad it is Share → Add to Home Screen.
let installPrompt = null;
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isPhone = () => matchMedia('(pointer: coarse)').matches; // phones and tablets: they can always add to the home screen
// Chrome only offers its install prompt after the visitor has tapped the page and stayed a little while, so on
// phones the bar shows anyway: Install then uses the prompt if it has arrived, or shows the steps for the menu.
const canInstall = () => !isInstalled() && Boolean(installPrompt || isIOS() || isPhone());
let installReady = false; // the page has settled (opening animation done); the bar may show

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); // show our own Install button instead of the browser's mini bar
  installPrompt = e;
  syncInstallLinks();
  if (installReady) offerInstall(); // arrived late (e.g. on a computer): show the bar now
});
addEventListener('appinstalled', () => {
  installPrompt = null;
  hideInstallBar(false);
  syncInstallLinks();
  toast('Kripfresh is installed. Find it on your home screen.');
});

function syncInstallLinks() {
  $('#getAppBtn').hidden = isInstalled(); // on a computer: Install, or the steps to add it to a phone
}

/** The bar at the bottom: once a visit, not again for a week after "Not now", never once installed. */
function offerInstall() {
  installReady = true;
  if (!canInstall() || Date.now() < store.get('krip.installLater', 0) || !$('#installBar').hidden) return;
  if ($$('dialog[open]').length || $('#drawer').classList.contains('open')) { setTimeout(offerInstall, 3000); return; }
  $('#installBar').hidden = false;
}
function hideInstallBar(later) {
  $('#installBar').hidden = true;
  if (later) store.set('krip.installLater', Date.now() + 7 * 24 * 3600 * 1000);
}

async function installApp() {
  if (installPrompt) {
    const p = installPrompt;
    installPrompt = null;
    p.prompt();
    const { outcome } = await p.userChoice.catch(() => ({ outcome: 'dismissed' }));
    hideInstallBar(outcome !== 'accepted');
    syncInstallLinks();
    return;
  }
  hideInstallBar(false);
  const share = '<svg class="ic ic-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
  $('#installHelp').innerHTML = isInstalled()
    ? '<p>Kripfresh is already installed on this device. Open it from your home screen.</p>'
    : isIOS()
      ? `<ol class="install-steps">
           <li>Open this page in <b>Safari</b> (or Chrome).</li>
           <li>Tap the <b>Share</b> button ${share} at the bottom of the screen.</li>
           <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
         </ol>`
      : `<ol class="install-steps">
           <li>Open the browser menu (<b>⋮</b> at the top right).</li>
           <li>Tap <b>Install app</b> or <b>Add to Home screen</b>.</li>
         </ol>
         <p class="muted small">On a computer, use the install icon at the right end of the address bar in Chrome or Edge.</p>`;
  $('#installDialog').showModal();
}
syncInstallLinks();

// ---------- Delivery address: detect automatically, or search the Chennai areas ----------
const locDlg = $('#locDialog');
let pickedArea = null;  // area chosen in the open dialog; saved on submit
let detected = null;    // { lat, lon } found by "Detect my location" in the open dialog
let areaMatches = [];
let areaActive = -1;

const SEARCH_INDEX = AREAS.map(a => ({ a, key: norm(`${a.name} ${a.alt || ''}`) }));

function searchAreas(text) {
  const q = norm(text);
  if (!q) return [];
  const hits = [];
  for (const { a, key } of SEARCH_INDEX) {
    // exact name → whole-word prefix ("anna" → Anna Nagar) → prefix (Annai…) → later word → anywhere
    const rank = norm(a.name) === q ? 0 : (key + ' ').startsWith(q + ' ') ? 1 : key.startsWith(q) ? 2
      : key.includes(' ' + q) ? 3 : key.includes(q) ? 4 : -1;
    if (rank >= 0) hits.push([rank, a.km, a]);
  }
  return hits.sort((x, y) => x[0] - y[0] || x[1] - y[1]).slice(0, 8).map(h => h[2]);
}

function renderAreaList() {
  const list = $('#areaList');
  const input = $('#areaInput');
  const typed = input.value.trim();
  if (areaMatches.length) {
    list.innerHTML = areaMatches.map((a, i) => `
      <li role="option" id="area-opt-${i}" class="area-opt ${i === areaActive ? 'on' : ''}" data-area="${esc(a.id)}" aria-selected="${i === areaActive}">
        <b>${esc(a.name)}</b><small>${esc(zoneLabel(a))} · ${a.km.toFixed(1)} km away</small>
      </li>`).join('');
  } else {
    list.innerHTML = typed && !pickedArea ? '<li class="area-empty">No matching area. Try a nearby locality name.</li>' : '';
  }
  list.hidden = !list.innerHTML;
  input.setAttribute('aria-expanded', String(!list.hidden));
  if (areaActive >= 0) input.setAttribute('aria-activedescendant', `area-opt-${areaActive}`);
  else input.removeAttribute('aria-activedescendant');
}

let areaQuoteSeq = 0;
async function renderAreaQuote() {
  const box = $('#areaQuote');
  box.hidden = !pickedArea;
  if (!pickedArea) return;
  const a = pickedArea;
  const base = `<b>${esc(a.name)}</b> <small>${esc(zoneLabel(a))}</small><span>Delivery in about ${fmtEta(etaMins(a))}`;
  box.innerHTML = `${base}</span>`;
  if (!ONLINE) return;
  const seq = ++areaQuoteSeq;
  const pin = $('#pinInput').value.trim();
  try {
    const q = await api('/api/quote', {
      method: 'POST',
      body: { areaId: a.id, pin: /^6\d{5}$/.test(pin) ? pin : '', lat: detected?.lat, lon: detected?.lon, items: cartItems().map(x => ({ id: x.p.id, qty: x.qty })) },
    });
    if (seq === areaQuoteSeq && pickedArea === a) box.innerHTML = `${base} · Delivery charge ${q.free ? 'FREE' : inr(q.deliveryCharge)}</span>`;
  } catch { /* the estimate line is enough */ }
}

function pickArea(a, { fromSearch = true } = {}) {
  pickedArea = a;
  if (fromSearch) detected = null; // a hand-picked area replaces a detected location
  $('#areaInput').value = a.name;
  areaMatches = [];
  areaActive = -1;
  renderAreaList();
  renderAreaQuote();
  $('#locErr').textContent = '';
  if (fromSearch) $('#addrInput').focus();
}

$('#areaInput').addEventListener('input', e => {
  pickedArea = null;
  renderAreaQuote();
  areaMatches = searchAreas(e.target.value);
  areaActive = areaMatches.length ? 0 : -1;
  renderAreaList();
});
$('#areaInput').addEventListener('keydown', e => {
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && areaMatches.length) {
    e.preventDefault();
    areaActive = (areaActive + (e.key === 'ArrowDown' ? 1 : -1) + areaMatches.length) % areaMatches.length;
    renderAreaList();
  } else if (e.key === 'Enter' && areaMatches[areaActive]) {
    e.preventDefault();
    pickArea(areaMatches[areaActive]);
  }
});
$('#areaList').addEventListener('click', e => {
  const li = e.target.closest('[data-area]');
  if (li) pickArea(areaById.get(li.dataset.area));
});
$('#pinInput').addEventListener('input', e => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  if (e.target.value.length === 6) renderAreaQuote();
});
locDlg.addEventListener('click', e => {
  if (!e.target.closest('.area-search')) { areaMatches = []; renderAreaList(); }
});

function haversineKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const h = Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

function nearestArea(lat, lon) {
  let best = null;
  let bestKm = Infinity;
  for (const a of AREAS) {
    const d = haversineKm(lat, lon, a.lat, a.lon);
    if (d < bestKm) { best = a; bestKm = d; }
  }
  return { area: best, km: bestKm };
}

function geoStatus(text, isError = false) {
  const el = $('#geoStatus');
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('err', isError);
}

/**
 * Detects the customer's address: browser location → nearest of our Chennai areas → street and PIN code
 * looked up by the server (OpenStreetMap). The customer only adds their house / flat number.
 */
async function detectAddress() {
  const label = $('#geoText');
  if (!navigator.geolocation) { geoStatus('Location is not available on this device. Please search for your area.', true); return false; }
  geoStatus('Finding your location…');
  label.textContent = 'Detecting…';
  let pos;
  try {
    pos = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject,
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 120000 }));
  } catch (e) {
    geoStatus(e.code === 1 ? 'Location permission is off. Search for your area instead.' : "Couldn't get your location. Search for your area instead.", true);
    return false;
  } finally {
    label.textContent = 'Detect my location';
  }
  const { latitude: lat, longitude: lon } = pos.coords;
  const { area: a, km } = nearestArea(lat, lon);
  if (!a || km > 3) { geoStatus("Sorry, we don't deliver to your location yet. Search for a nearby area instead.", true); return false; }
  detected = { lat, lon };
  pickArea(a, { fromSearch: false });
  geoStatus(`Found you near ${a.name}. Looking up your street…`);
  if (CONFIG.addressLookup && ONLINE) {
    try {
      const g = await api(`/api/geo/reverse?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`);
      if (g.line && !$('#addrInput').value.trim()) $('#addrInput').value = g.line;
      if (g.pin && !$('#pinInput').value.trim()) $('#pinInput').value = g.pin;
      renderAreaQuote();
      // Found a street and PIN code: save it straight away. The customer can edit it any time (tap the address).
      if ($('#addrInput').value.trim().length >= 5 && /^6\d{5}$/.test($('#pinInput').value.trim()) && locDlg.open) {
        autoSaved = true;
        $('#locForm').requestSubmit();
        return true;
      }
      geoStatus(`Found: ${g.display || a.name}. Add your house or flat number, then save.`);
    } catch {
      geoStatus(`You are near ${a.name}. Add your house or flat number, street and PIN code.`);
    }
  } else {
    geoStatus(`You are near ${a.name}. Add your house or flat number, street and PIN code.`);
  }
  $('#addrInput').focus();
  return true;
}

// ---------- Map pin: an exact drop point for riders ----------
let pinMap = null;
let pinMarker = null;
// One load per file: a second caller waits for the same load instead of running before the file has arrived
// (the tracking map is drawn again on each refresh, sometimes while the map script is still loading).
const assetLoads = new Map();
function loadAsset(tag, attrs) {
  const url = tag === 'link' ? attrs.href : attrs.src;
  if (assetLoads.has(url)) return assetLoads.get(url);
  const sel = tag === 'link' ? `link[href="${url}"]` : `script[src="${url}"]`;
  if (document.querySelector(sel)) return Promise.resolve(); // already in the page's own HTML
  const load = new Promise((ok, fail) => {
    const el = document.createElement(tag);
    Object.assign(el, attrs);
    el.onload = ok;
    el.onerror = () => {
      assetLoads.delete(url); el.remove(); // let the next try load it again
      fail(new Error('The map did not load. Please check your connection.'));
    };
    document.head.append(el);
  });
  assetLoads.set(url, load);
  return load;
}
async function openPinMap() {
  const box = $('#pinMap');
  const start = detected || (pickedArea ? { lat: pickedArea.lat, lon: pickedArea.lon } : null);
  if (!start) { $('#locErr').textContent = 'Choose your area first, then pin the spot'; $('#areaInput').focus(); return; }
  $('#locErr').textContent = '';
  try {
    await loadAsset('link', { rel: 'stylesheet', href: 'assets/leaflet/leaflet.css' });
    await loadAsset('script', { src: 'assets/leaflet/leaflet.js' });
  } catch (e) { toast(e.message); return; }
  box.hidden = false;
  const note = $('#pinMapNote');
  note.hidden = false;
  note.textContent = 'Drag the pin, or tap the map, to the gate or door the rider should come to.';
  const place = (lat, lon) => {
    if (pickedArea && haversineKm(lat, lon, pickedArea.lat, pickedArea.lon) > 6) {
      note.textContent = `That spot is far from ${pickedArea.name}. Move the pin closer, or choose a different area.`;
      return false;
    }
    detected = { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
    note.textContent = 'Pinned. Riders will come to this spot. Save the address to keep it.';
    renderAreaQuote();
    return true;
  };
  if (!pinMap) {
    pinMap = L.map(box, { scrollWheelZoom: false, zoomControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(pinMap);
    pinMarker = L.marker([start.lat, start.lon], { draggable: true, keyboard: true, title: 'Delivery spot', icon: L.divIcon({ className: 'drop-pin', html: '<span></span>', iconSize: [30, 40], iconAnchor: [15, 40] }) }).addTo(pinMap);
    let last = [start.lat, start.lon];
    pinMarker.on('dragend', () => { const p = pinMarker.getLatLng(); if (place(p.lat, p.lng)) last = [p.lat, p.lng]; else pinMarker.setLatLng(last); });
    pinMap.on('click', e => { if (place(e.latlng.lat, e.latlng.lng)) { pinMarker.setLatLng(e.latlng); last = [e.latlng.lat, e.latlng.lng]; } });
  } else {
    pinMarker.setLatLng([start.lat, start.lon]);
  }
  pinMap.setView([start.lat, start.lon], detected ? 18 : 16);
  setTimeout(() => pinMap.invalidateSize(), 50);
  if (!detected) place(start.lat, start.lon);
}

let addingNew = false; // the dialog adds another address (the current one is kept in the address book)
let autoSaved = false;  // the address was saved from the customer's location, without them pressing Save
function askAddress({ detect = false, fresh = false } = {}) {
  addingNew = fresh && !!area;
  pickedArea = fresh ? null : area;
  detected = fresh ? null : addrGeo;
  areaMatches = [];
  areaActive = -1;
  $('#areaInput').value = pickedArea ? pickedArea.name : '';
  $('#addrInput').value = fresh ? '' : addrLine;
  $('#pinInput').value = fresh ? '' : addrPin;
  const label = fresh ? (addrLabel === 'Home' ? 'Work' : 'Home') : addrLabel;
  $$('input[name=addrLabel]').forEach(r => { r.checked = r.value === label; });
  $('#locErr').textContent = '';
  $('#pinMap').hidden = true;
  $('#pinMapNote').hidden = true;
  geoStatus('');
  renderAreaList();
  renderAreaQuote();
  if (!locDlg.open) locDlg.showModal();
  (pickedArea ? $('#addrInput') : $('#areaInput')).focus();
  if (detect) detectAddress();
}

$('#locForm').addEventListener('submit', e => {
  e.preventDefault();
  const line = $('#addrInput').value.trim().replace(/\s+/g, ' ');
  const pin = $('#pinInput').value.trim();
  if (!pickedArea) { $('#locErr').textContent = 'Please choose your area from the list'; $('#areaInput').focus(); return; }
  if (line.length < 5) { $('#locErr').textContent = 'Please enter your house / flat number and street'; $('#addrInput').focus(); return; }
  if (!/^6\d{5}$/.test(pin)) { $('#locErr').textContent = 'Please enter your 6-digit PIN code'; $('#pinInput').focus(); return; }
  const areaChanged = area?.id !== pickedArea.id;
  if (addingNew || (area && (areaChanged || line !== addrLine))) keepCurrentAddress();
  savedAddrs = savedAddrs.filter(a => !(a.areaId === pickedArea.id && a.line === line));
  store.set('krip.addrs', savedAddrs);
  area = pickedArea;
  addrLine = line;
  addrPin = pin;
  addrGeo = detected;
  addrLabel = $('input[name=addrLabel]:checked')?.value || 'Home';
  locDlg.close();
  saveAddress();
  if (areaChanged) { renderHome(); if (!$('#listing').hidden) renderListing(); } // cards show the delivery time
  if (autoSaved) showAddrAdded(line, pin);
  else toast('Delivery address saved');
  autoSaved = false;
  if ($('#drawer').classList.contains('open') && ['cart', 'addresses', 'profile'].includes(drawerMode)) renderDrawer();
});

/** After the address was added from the customer's location: shows it, with Edit to change it or add a flat number. */
function showAddrAdded(line, pin) {
  $('#addrAdded')?.remove();
  const el = document.createElement('div');
  el.id = 'addrAdded';
  el.className = 'addr-added';
  el.setAttribute('role', 'status');
  el.innerHTML = `${icon('pin', 'ic-sm')}<div><b>Address added from your location</b><span>${esc(line)}, ${esc(pin)}</span></div>
    <button type="button" class="btn btn-tint btn-sm" data-act="addr-edit">Edit</button>
    <button type="button" class="icon-btn" data-act="addr-added-close" aria-label="Close">${icon('x', 'ic-sm')}</button>`;
  document.body.append(el);
  setTimeout(() => el.remove(), 12000);
}

// ---------- Free delivery rules ----------
function showFreeRules() {
  const t = CONFIG.freeDeliveryThreshold;
  if (!t) return;
  $('#rulesBody').innerHTML = `
    <p>Delivery is <b>free</b> when the items in your cart add up to <b>${inr(t)}</b> or more.</p>
    <p>Below that, one delivery charge is added at checkout. It depends on how far you are from the shop, and you see the exact amount in your cart before you pay.</p>`;
  $('#rulesDialog').showModal();
}

// ---------- Toast ----------
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

// ---------- Events ----------
// A product photo that fails to load, or is too small to look sharp, is replaced by a neutral placeholder,
// and the product is taken off the shelves: its card disappears now and later lists are drawn without it.
const dropPhoto = img => {
  const id = img.closest('[data-pid]')?.dataset.pid;
  img.insertAdjacentHTML('afterend', FALLBACK); img.remove();
  if (id && unlist(id)) {
    document.querySelectorAll(`.card[data-pid="${CSS.escape(id)}"]`).forEach(c => c.remove());
  }
};
document.addEventListener('error', e => {
  if (e.target.tagName === 'IMG' && e.target.hasAttribute('data-ph')) dropPhoto(e.target);
}, true);
document.addEventListener('load', e => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.hasAttribute('data-ph') && Math.max(img.naturalWidth, img.naturalHeight) < 150) dropPhoto(img);
}, true);

function act(name, el) {
  switch (name) {
    case 'close': closeDrawer(); break;
    case 'close-dialog': el.closest('dialog')?.close(); break;
    case 'login-checkout': startLogin(true); break;
    case 'pay': placeOrder(); break;
    case 'pin-map': openPinMap(); break;
    case 'invite': showInvite(); break;
    case 'notify-on': Notification.requestPermission().then(p => { toast(p === 'granted' ? "Done. We'll tell you as your order moves." : 'Notifications are off. You can still follow your order here.'); renderTracking(); }); break;
    case 'invite-copy': navigator.clipboard?.writeText(el.dataset.link).then(() => toast('Invite link copied'), () => toast(el.dataset.link)); break;
    case 'wallet-toggle': useWallet = el.checked; renderCart(); break;
    case 'wallet-info': showWallet(); break;
    case 'addr': askAddress(); break;
    case 'orders': openDrawer('orders', true); break;
    case 'logout': logout(); break;
    case 'otp-back': clearInterval(resendTimer); showStep('stepPhone'); $('#phoneInput').focus(); break;
    case 'resend': sendOtp(); otpBoxes[0].focus(); break;
    case 'credits': $('#creditsDialog').showModal(); break;
    case 'about': $('#aboutDialog').showModal(); break;
    case 'install': installApp(); break;
    case 'install-later': hideInstallBar(true); break;
    case 'contact': $('#contactDialog').showModal(); break;
    case 'coupon-remove': setCoupon(''); break;
    case 'geo': detectAddress(); break;
    case 'pay-now': payNow(); break;
    case 'cancel-order': cancelOrder(); break;
    case 'rate-order': rateOrder(); break;
    case 'problem-open': problemOpen = true; renderTracking(); break;
    case 'problem-cancel': problemOpen = false; renderTracking(); break;
    case 'problem-send': sendProblem(); break;
    case 'notify-area': notifyArea(); break;
    case 'want': wantBack(el.dataset.id); break;
    case 'more': showMore(); break;
    case 'home': if (searching && !query.trim()) { searching = false; $('#search').blur(); renderView(); } else goBack(); break;
    case 'free-rules': showFreeRules(); break;
    case 'remove-out': removeOutOfStock(); break;
    case 'login': startLogin(); break;
    case 'help': openDrawer('help', $('#drawer').classList.contains('open')); break;
    case 'cart': openDrawer('cart', $('#drawer').classList.contains('open')); break;
    case 'drawer-back': drawerBack(); break;
    case 'filter': openFilters(el.dataset.sec); break;
    case 'filter-clear': draft = { sort: 'rel', under: 0, off: 0 }; renderFilterSheet(); break;
    case 'filter-apply': $('#filterDialog').close(); setFilters({ ...draft }); break;
    case 'wishlist': openDrawer('wish'); break;
    case 'search-open': openSearch(); break;
    case 'recent-clear': recents = []; store.set('krip.recent', []); renderSearchPanel(); break;
    case 'addr-new': askAddress({ fresh: true }); break;
    case 'addr-edit': $('#addrAdded')?.remove(); askAddress(); break;
    case 'addr-added-close': $('#addrAdded')?.remove(); break;
    case 'addr-detect': askAddress({ fresh: true, detect: true }); break;
    case 'forget-me': forgetMe(); break;
    case 'pay-method': $('#paySec')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); break;
  }
}

// ---------- Product page: every detail before buying ----------
let pdId = null;
const detailCache = {};
function detailRow(label, value, pre = false) {
  return value ? `<div class="pd-row"><dt>${esc(label)}</dt><dd${pre ? ' class="pre"' : ''}>${esc(value)}</dd></div>` : '';
}
function renderProductPage(p, info) {
  const d = deptById[p.dept];
  const off = pct(p);
  const out = OUT.has(p.id);
  const x = info?.product || {};
  const left = p.stock;
  const low = left !== null && left > 0 && left <= (p.kg ? 5 : 5);
  const similar = byDept[p.dept].filter(q => q.id !== p.id && !OUT.has(q.id)).slice(0, 12);
  $('#pdTitle').textContent = p.name;
  $('#pdBody').innerHTML = `
    <div class="pdp">
      <div class="pdp-media">${photo(p)}${off >= 5 ? `<span class="tag-off">${off}%<small>off</small></span>` : ''}</div>
      <div class="pdp-main">
        <button type="button" class="pdp-cat" data-tab="${esc(p.dept)}">${esc(d.name)} ${icon('chevron-right', 'ic-xs')}</button>
        ${x.brand ? `<p class="pdp-brand">${esc(x.brand)}</p>` : ''}
        <h3 class="pdp-name">${esc(p.name)}</h3>
        <p class="pdp-size">${esc(p.kg ? 'Sold loose by weight · price per kg' : p.size || '')}</p>
        <div class="pdp-price">
          <b>${inr(p.price)}${p.kg ? '<small> /kg</small>' : ''}</b>
          ${p.mrp > p.price ? `<span class="pdp-mrp">MRP <s>${inr(p.mrp)}</s></span><span class="pdp-off">${off}% off · you save ${inr(p.mrp - p.price)}</span>` : ''}
        </div>
        <p class="pdp-tax">${p.mrp > p.price ? '' : 'MRP · '}Inclusive of all taxes</p>
        <div class="pdp-buy">
          <div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div>
          ${out ? '<span class="pdp-stock out">Out of stock right now</span>' : low ? `<span class="pdp-stock low">Only ${esc(qtyText(p, p.max))} left</span>` : '<span class="pdp-stock ok">In stock</span>'}
        </div>
        ${out ? wantBox(p) : ''}
        ${p.kg ? `<p class="pdp-note">${icon('info', 'ic-xs')} Add 250 g at a time; the price is for 1 kg.</p>` : ''}
        <ul class="pdp-promises">
          <li>${icon('scooter', 'ic-xs')} ${area ? `Delivery in about ${esc(fmtEta(etaMins()))}` : 'Fast delivery across Chennai'}</li>
          <li>${icon(PAYS().cod ? 'cash' : 'card', 'ic-xs')} ${PAYS().text}</li>
          <li>${icon('check', 'ic-xs')} Sealed, fresh stock from local shops</li>
        </ul>
      </div>
    </div>
    ${x.features?.length ? `<section class="pdp-sec"><h4>Key features</h4><ul class="pdp-feats">${x.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul></section>` : ''}
    ${x.description ? `<section class="pdp-sec"><h4>About this product</h4><p class="pre">${esc(x.description)}</p></section>` : ''}
    <section class="pdp-sec"><h4>Product details</h4>
      <dl class="pd-list">
        ${detailRow('Name', p.name)}
        ${detailRow('Brand', x.brand)}
        ${detailRow('Category', d.name)}
        ${detailRow(p.kg ? 'Sold as' : 'Pack size', p.kg ? 'Loose, by weight (250 g steps)' : p.size)}
        ${detailRow('Price', `${inr(p.price)}${p.kg ? ' per kg' : ''}`)}
        ${p.mrp > p.price ? detailRow('MRP', `${inr(p.mrp)}${p.kg ? ' per kg' : ''} (inclusive of all taxes)`) : ''}
        ${detailRow('Shelf life', x.shelfLife)}
        ${detailRow('Country of origin', x.origin)}
        ${detailRow('Ingredients', x.ingredients, true)}
        ${detailRow('Manufacturer', x.manufacturer, true)}
        ${info ? '' : '<div class="pd-row"><dt>More details</dt><dd class="muted">Loading…</dd></div>'}
      </dl>
    </section>
    <section class="pdp-sec pdp-help"><h4>Returns and help</h4>
      <p>Check your items when they arrive. If anything is damaged, wrong or missing, tell us from <b>My orders</b> or call the shop and we will replace or refund it.</p>
      <p class="muted small">Please read the pack label before use.</p>
    </section>
    ${similar.length ? `<section class="pdp-sec"><h4>More in ${esc(d.name)}</h4><div class="rail pdp-rail">${similar.map(card).join('')}</div></section>` : ''}`;
}
async function openProductPage(id) {
  const p = byId[id];
  if (!p) return;
  pdId = id;
  const dlg = $('#productDialog');
  renderProductPage(p, detailCache[id]);
  if (!dlg.open) dlg.showModal();
  $('#pdBody').scrollTop = 0;
  if (!detailCache[id]) {
    try {
      detailCache[id] = await api(`/api/products/${encodeURIComponent(id)}`);
    } catch {
      detailCache[id] = { product: {}, seller: null };
    }
    if (pdId === id && dlg.open) renderProductPage(p, detailCache[id]);
  }
}
// Tap a product's picture or name to see its page (the ADD and +/- buttons keep working as before).
document.addEventListener('click', e => {
  const open = e.target.closest('[data-open]');
  const media = !open && e.target.closest('.card .card-media') && !e.target.closest('button, a');
  const id = open?.dataset.open || (media ? e.target.closest('.card').dataset.pid : null);
  if (!id) return;
  e.preventDefault();
  e.stopPropagation();
  openProductPage(id);
}, true);
document.addEventListener('click', e => { // leaving the page for a category closes it
  if (e.target.closest('#productDialog [data-tab]')) $('#productDialog').close();
});
$('#productDialog')?.addEventListener('close', () => { pdId = null; });

/** Where an added product's picture starts its flight to the cart (motion.js). */
function flightSource(btn) {
  const box = btn.closest('.card, .line')?.querySelector('.card-media, .mini');
  const img = box?.querySelector('img');
  return box ? { rect: box.getBoundingClientRect(), src: img?.currentSrc || img?.src || '' } : null;
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, a');
  if (!t) return;
  const d = t.dataset;
  if (d.inc) change(d.inc, 1, flightSource(t));
  else if (d.dec) change(d.dec, -1);
  else if (d.wish) toggleWish(d.wish);
  else if (d.ask) openAsk(d.ask);
  else if (d.page) openDrawer(d.page, true);
  else if (d.href) location.href = d.href;
  else if (d.q) { $('#search').value = d.q; syncSearchHint(); rememberSearch(d.q); runSearch(d.q); }
  else if (d.quickOff !== undefined) setFilters({ ...filters, off: +d.quickOff });
  else if (d.useAddr !== undefined) useAddress(+d.useAddr);
  else if (d.delAddr !== undefined) { savedAddrs.splice(+d.delAddr, 1); store.set('krip.addrs', savedAddrs); renderAddresses(); }
  else if (d.again !== undefined) { againCat = d.again; renderHome(); }
  else if (d.steal !== undefined) { stealAt = d.steal ? +d.steal : null; stealCat = 'all'; renderHome(); }
  else if (d.stealCat) { stealCat = d.stealCat; renderHome(); }
  else if (d.themeCat) { themeCat = d.themeCat; renderHome(); }
  else if (d.rail) {
    const rail = t.closest('.rail-box').querySelector('.rail');
    rail.scrollBy({ left: Number(d.rail) * rail.clientWidth * 0.9, behavior: 'smooth' });
  }
  else if (d.qtab) setQtab(d.qtab);
  else if (d.nav) navTo(d.nav);
  else if (d.tab) {
    e.preventDefault();
    closeDrawer();
    query = '';
    $('#search').value = '';
    syncSearchHint();
    setTab(d.tab);
  }
  else if (d.drop !== undefined) { dropOff = d.drop; store.set('krip.dropOff', dropOff); renderCart(); }
  else if (d.cash !== undefined) { cashFor = +d.cash; renderCart(); }
  else if (d.slot) { slotId = d.slot; renderCart(); }
  else if (d.missing) { ifMissing = d.missing; store.set('krip.ifMissing', ifMissing); renderCart(); }
  else if (d.rstar) {
    rateRider = +d.rstar;
    $$('[data-rstar]').forEach(b => { const on = +b.dataset.rstar <= rateRider; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  }
  else if (d.star) {
    rateStars = +d.star;
    $$('[data-star]').forEach(b => { const on = +b.dataset.star <= rateStars; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  }
  else if (d.reorder) reorder(d.reorder);
  else if (d.track) showTracking(d.track);
  else if (d.act) act(d.act, t);
  else if (t.id === 'cartBtn' || t.id === 'cartBar') openDrawer('cart');
  else if (t.id === 'accountBtn') openDrawer('profile');
  else if (t.id === 'backTop') scrollTo({ top: 0, behavior: 'smooth' });
  else if (t.id === 'locationBtn') askAddress();
  else if (t.id === 'logo') { e.preventDefault(); setQtab('all'); }
});

document.addEventListener('scroll', e => {
  if (e.target.classList?.contains('rail')) updateRailButtons();
}, true);

// Clicking the dimmed backdrop closes a dialog.
$$('dialog').forEach(dlg => dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); }));
$('#overlay').addEventListener('click', closeDrawer);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!document.querySelector('dialog[open]')) closeDrawer();
});
let searchTimer;
$('#search').addEventListener('input', e => {
  syncSearchHint();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => runSearch(e.target.value), 120); // wait for a pause in typing
});
$('#search').addEventListener('focus', () => { if (!query.trim() && !searching) openSearch(); });
$('#search').addEventListener('keydown', e => { if (e.key === 'Enter') { rememberSearch(e.target.value); e.target.blur(); } });
$('#search').addEventListener('change', e => rememberSearch(e.target.value));
// "Back to top" once the customer has scrolled a few screens down
addEventListener('scroll', () => { $('#backTop').hidden = scrollY < innerHeight * 2.5; }, { passive: true });
document.addEventListener('input', e => {
  if (e.target.id !== 'riderNote') return;
  riderNote = e.target.value.slice(0, 140);
  store.set('krip.riderNote', riderNote);
});
document.addEventListener('change', e => {
  if (e.target.name !== 'pay') return;
  payMethod = e.target.value;
  store.set('krip.payMethod', payMethod);
  renderAll();
});
window.addEventListener('resize', () => { layoutVars(); updateRailButtons(); });
if (window.ResizeObserver) new ResizeObserver(() => layoutVars()).observe($('#hdr'));

// ---------- Init ----------
renderQtabs();
renderHome();
followArea();
renderView();
renderHeader();
renderCartSummary();
setupVoice();
setInterval(rotateHint, 2600);
// Watch the cart drawer and every dialog, so opening one adds a Back step and closing it removes the step.
{
  const watch = new MutationObserver(syncOverlays);
  $$('dialog').forEach(d => watch.observe(d, { attributes: true, attributeFilter: ['open'] }));
  watch.observe($('#drawer'), { attributes: true, attributeFilter: ['class'] });
  // The screen the visit starts on is the first step (after a reload, the steps before it still work).
  history.replaceState({ ...viewState(), n: history.state?.n || 0 }, '');
}

(async () => {
  if (ONLINE) {
    try {
      CONFIG = await api(`/api/config${SEASON_PREVIEW ? `?festival=${encodeURIComponent(SEASON_PREVIEW)}` : ''}`);
      OUT = new Set(CONFIG.outOfStock || []);
      if (OUT.size) refreshControls();
      applyPhotos(CONFIG.photos);
    } catch { /* browsing still works; ordering shows a clear message */ }
    setInterval(() => { if (!document.hidden) refreshStock(); }, 120000);
    renderStoreLine();
    renderPromos();
    renderDealBar();
    setSeason(CONFIG.season || null);
    if (!SEASON_PREVIEW) store.set('krip.season', { on: todayIst(), season: CONFIG.season || null });
    layoutVars();
    refreshQuote();
    if ($('#drawer').classList.contains('open')) renderDrawer();
  }
  await (window.kripIntro || Promise.resolve()); // let the opening animation finish first
  returnFromPayment();
  pickUpReferral();
  loadWallet();
  loadSummary();
  setTimeout(offerInstall, 2000);
  // First visit: ask for the address once and try to detect it (the browser asks the customer's permission).
  if (!addressReady() && !store.get('krip.locAsked', false)) {
    store.set('krip.locAsked', true);
    askAddress({ detect: true });
  }
})();
