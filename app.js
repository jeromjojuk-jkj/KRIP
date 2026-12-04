// KRIP — quick-commerce storefront for Eageto.
// Delivery charges, orders, payment and tracking come from the KRIP server (server/). The browser never sees the
// store fee or courier costs. Customer login is still simulated (the OTP is shown on screen; no SMS is sent).
// Visual 3D motion lives in motion.js; this file tells it what happened through 'krip:*' events.

// The catalogue is built from the store's spreadsheets by tools/build_products.py (data/products.js).
const CATALOG = window.KRIP_CATALOG || { groups: [], departments: [], products: [] };
const GROUPS = CATALOG.groups || [];               // home-page sections: { id, name }
const DEPTS = CATALOG.departments;                 // 29 categories: { id, name, short, group, img }
const deptById = Object.fromEntries(DEPTS.map(d => [d.id, d]));
const groupById = Object.fromEntries(GROUPS.map(g => [g.id, g]));
const deptsIn = g => DEPTS.filter(d => d.group === g);
const KG_STEP = 0.25;                              // loose items sold per kg are added 250 g at a time
const PRODUCTS = CATALOG.products.map(([id, name, d, price, mrp, size, img, kg]) => ({
  id: String(id), name, dept: DEPTS[d].id, price, mrp: mrp || price, size, img,
  kg: !!kg, step: kg ? KG_STEP : 1, max: kg ? 20 : 10, // up to 5 kg, or 10 packs, of one item
}));
const byId = Object.fromEntries(PRODUCTS.map(p => [p.id, p]));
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
// Product images are links from the store's product list; most live on other websites. If one fails to load,
// a neutral placeholder takes its place (see the 'error' listener below).
const photo = (p, alt = p.name) => (p.img
  ? `<img data-ph src="${esc(p.img)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
  : FALLBACK);
// Category pictures ship with the shop (assets/categories).
const catPic = (d, lazy = true) => `<img src="${esc(d.img)}" alt="" ${lazy ? 'loading="lazy" ' : ''}decoding="async">`;
PRODUCTS.forEach(p => { p.key = ' ' + norm(p.name) + ' '; });

// ---------- State ----------
let cart = store.get('krip.cart', {});        // { productId: qty } — qty is packs, or 250 g steps for loose items
let cartOrder = store.get('krip.cartOrder', []); // product ids in the order they were added (object keys that look
                                                 // like numbers are always listed in numeric order, not insertion order)
let area = areaById.get(store.get('krip.area', null)) || null;          // chosen Chennai locality
let addrLine = store.get('krip.addrLine', store.get('krip.addr', ''));  // house / street (older versions kept one free-text address)
let addrPin = store.get('krip.addrPin', '');                            // 6-digit PIN code (the courier needs it)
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
let sortBy = 'rel';
let tip = 0;
let drawerMode = 'cart';                      // cart | orders | track
let pendingCheckout = false;
let dealClosed = session$.get('krip.dealClosed') === '1';

const user = () => (session && users[session] ? { phone: session, ...users[session] } : null);
const fmtPhone = p => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;
// The detected street often already names the area; don't repeat it.
const withArea = (line, a) => (!a ? line : !line ? a.name : line.toLowerCase().includes(a.name.toLowerCase()) ? line : `${line}, ${a.name}`);
const fullAddress = () => (area ? [withArea(addrLine, area), `Chennai ${addrPin}`.trim()].join(', ') : '');
const addressReady = () => !!(area && addrLine && /^6\d{5}$/.test(addrPin));
// Same rule as the server: about 10 min packing + 3 min per road km, rounded up to 5 minutes.
const etaMins = (a = area) => (a ? Math.max(10, Math.ceil((10 + a.km * 3) / 5) * 5) : null);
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
  kitchen: { kicker: 'Eageto specials', title: 'South Indian Kitchen', sub: 'Idli, dosa and filter coffee essentials', cats: ['staples', 'breakfast', 'masala', 'dairy', 'tea', 'veg'] },
  snacks: { kicker: 'Tea time', title: 'Evening Snacks', sub: 'Murukku, biscuits and something to sip', cats: ['munchies', 'biscuits', 'tea', 'freshjuice', 'sweets', 'drinks'] },
  care: { kicker: 'Self care', title: 'Glow & Groom', sub: 'Everything for your daily routine', cats: ['skin', 'hair', 'bath', 'fragrance', 'grooming', 'oral'] },
  pooja: { kicker: 'Home & pooja', title: 'Clean Home, Happy Home', sub: 'Pooja needs and cleaning essentials', cats: ['pooja', 'cleaning', 'laundry', 'fresheners', 'kitchen', 'kids'] },
};
// Featured tile colours: shades of the shop's green, plus two light ones with dark text.
const FEAT_COLORS = [['#0a7f3f', '#19b35d'], ['#05502a', '#0c8a44'], ['#e0f5e8', '#b9e8cb', 1], ['#0b6b5e', '#12a58c'], ['#ecf8dc', '#cdeca8', 1], ['#0f5132', '#1f9d55']];
const SEARCH_HINTS = ['milk', 'atta', 'onion', 'bread', 'eggs', 'dal', 'chips', 'shampoo', 'agarbatti', 'coffee', 'detergent', 'biscuits'];

// ---------- Products ----------
const byDept = Object.fromEntries(DEPTS.map(d => [d.id, []]));
PRODUCTS.forEach(p => byDept[p.dept].push(p)); // catalogue order: products with photos first
const known = ids => ids.filter(id => deptById[id] && byDept[id].length);

function control(p) {
  const q = cart[p.id] || 0;
  const id = esc(p.id);
  const unit = p.kg ? '250 g' : 'one';
  const out = OUT.has(p.id);
  if (!q && out) return '<span class="sold-out">Out of stock</span>';
  return q
    ? `<div class="stepper${p.kg ? ' wide' : ''}">
        <button type="button" data-dec="${id}" aria-label="Remove ${unit} of ${esc(p.name)}">${icon('minus')}</button>
        <span>${qtyText(p, q)}</span>
        <button type="button" data-inc="${id}" aria-label="Add ${unit} more of ${esc(p.name)}" ${out ? 'disabled' : ''}>${icon('plus')}</button>
      </div>`
    : `<button type="button" class="add" data-inc="${id}" aria-label="Add ${esc(p.name)} to cart">ADD</button>`;
}

const etaChip = () => (area ? `<span class="eta-chip">${icon('timer')}${fmtEta(etaMins())}</span>` : '');

function card(p) {
  const off = pct(p);
  const d = deptById[p.dept];
  const size = p.kg ? 'By weight' : p.size;
  return `
    <article class="card" data-pid="${esc(p.id)}">
      <div class="card-media">${photo(p)}${off >= 5 ? `<span class="tag-off">${off}%<small>off</small></span>` : ''}
        <div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div>
      </div>
      <div class="card-chips">${size ? `<span class="chip-s">${esc(size)}</span>` : ''}<span class="chip-s">${esc(d.short)}</span></div>
      <h4 class="card-name">${esc(p.name)}</h4>
      ${etaChip()}
      <div class="card-foot">
        <div class="price"><b>${inr(p.price)}${p.kg ? '<small> /kg</small>' : ''}</b>${p.mrp > p.price ? `<s>${inr(p.mrp)}</s>` : ''}</div>
      </div>
    </article>`;
}

// ---------- Header tabs, footer and side rail ----------
function renderQtabs() {
  $('#qtabs').innerHTML = QTABS.map(t => `
    <button type="button" class="qtab${t.id === qtab ? ' on' : ''}" data-qtab="${t.id}" aria-pressed="${t.id === qtab}">
      ${icon(t.icon)}<span>${esc(t.label)}</span>
    </button>`).join('');
  $('#ftrCats').innerHTML = DEPTS.map(d => `<button type="button" data-tab="${d.id}">${esc(d.name)}</button>`).join('');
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
  return `<button type="button" class="tile" data-tab="${d.id}" data-tilt>
      <span class="tile-pic">${catPic(d)}</span><span class="tile-name">${esc(d.name)}</span>
      <span class="tile-count">${plural(byDept[d.id].length, 'item')}</span>
    </button>`;
}

function categorySections(groupIds) {
  return groupIds.map(g => `
    <section class="cat-section" aria-label="${esc(groupById[g].name)}" data-reveal>
      <h2 class="block-title">${esc(groupById[g].name)}</h2>
      <div class="cat-grid">${deptsIn(g).filter(d => byDept[d.id].length).map(sectionTile).join('')}</div>
    </section>`).join('');
}

const maxOff = list => list.reduce((m, p) => Math.max(m, pct(p)), 0);

function renderHome() {
  const cfg = HOME[qtab] || HOME.all;
  const groups = qtab === 'all' ? GROUPS.map(g => g.id) : [qtab];
  const inScope = p => qtab === 'all' || deptById[p.dept].group === qtab;

  // Featured tiles
  $('#featRail').innerHTML = known(cfg.featured).map((id, i) => {
    const d = deptById[id];
    const list = byDept[id];
    const off = maxOff(list);
    const sub = id === 'veg' ? 'Sold by weight' : off >= 10 ? `Up to ${off}% off` : plural(list.length, 'item');
    const [c1, c2, light] = FEAT_COLORS[i % FEAT_COLORS.length];
    return `
      <button type="button" class="feat" data-tab="${id}" data-tilt ${light ? 'data-light ' : ''}style="--c1:${c1};--c2:${c2};${light ? '--fg:var(--ink);' : ''}">
        <span class="feat-in"></span>
        <span class="feat-text"><span class="feat-title">${esc(d.short)}</span><span class="feat-sub">${esc(sub)}</span></span>
        <img class="feat-img" src="${esc(d.img)}" alt="" decoding="async" ${i > 3 ? 'loading="lazy"' : ''}>
        <span class="feat-notch">Featured</span>
      </button>`;
  }).join('');

  // Top picks: four product photos per category
  $('#picks').innerHTML = known(cfg.picks).map(id => {
    const d = deptById[id];
    const list = byDept[id];
    const four = list.filter(p => p.img).slice(0, 4);
    while (four.length < 4 && list[four.length]) four.push(list[four.length]);
    return `
      <button type="button" class="pick" data-tab="${id}" data-tilt>
        <span class="pick-imgs">${four.map(p => `<span>${photo(p, '')}</span>`).join('')}</span>
        ${list.length > 4 ? `<span class="pick-more">+${(list.length - 4).toLocaleString('en-IN')} more</span>` : ''}
        <span class="pick-name">${esc(d.name)}</span>
      </button>`;
  }).join('');

  // Theme banner with category cards inside
  const theme = THEMES[cfg.theme];
  const themeCats = known(theme.cats);
  $('#themeBlock').innerHTML = themeCats.length ? `
    <div class="theme" aria-label="${esc(theme.title)}">
      <div class="theme-head">
        <p class="theme-kicker">${esc(theme.kicker)}</p>
        <h2 class="theme-title">${esc(theme.title)}</h2>
        <p class="theme-sub">${esc(theme.sub)}</p>
      </div>
      <div class="theme-rail">${themeCats.map(id => `
        <button type="button" class="theme-card" data-tab="${id}" data-tilt><b>${esc(deptById[id].name)}</b>${catPic(deptById[id])}</button>`).join('')}
      </div>
      <p class="theme-foot">From Eageto, Manapakkam</p>
    </div>` : '';

  // Deals: biggest discounts today, per section (all tab) or per category (a section tab)
  const scopes = qtab === 'all'
    ? groups.map(g => ({ key: g, name: QTABS.find(t => t.id === g)?.label || groupById[g].name, list: PRODUCTS.filter(p => deptById[p.dept].group === g) }))
    : deptsIn(qtab).map(d => ({ key: d.id, name: d.short, list: byDept[d.id] }));
  const deals = scopes
    .map(s => ({ ...s, off: maxOff(s.list), top: s.list.filter(p => p.img && pct(p) >= 5).sort((a, b) => pct(b) - pct(a)).slice(0, 2) }))
    .filter(s => s.off >= 5 && s.top.length)
    .sort((a, b) => b.off - a.off).slice(0, 4);
  $('#dealsBlock').hidden = !deals.length;
  $('#deals').innerHTML = deals.map((s, i) => {
    const [c1, c2, light] = FEAT_COLORS[(i + 1) % FEAT_COLORS.length];
    return `
      <button type="button" class="deal" data-tab="offers:${s.key}" data-tilt ${light ? 'data-light ' : ''}style="--c1:${c1};--c2:${c2}">
        <span class="deal-kicker">Deals on</span>
        <span class="deal-title">${esc(s.name)}</span>
        <span class="deal-off">${s.off}%<small>OFF</small></span>
        <span class="deal-imgs">${s.top.map(p => `<span>${photo(p, '')}</span>`).join('')}</span>
      </button>`;
  }).join('');
  $('#dealsBlock .see-all').dataset.tab = qtab === 'all' ? 'offers' : `offers:${qtab}`;

  // Picture grid for every category in the section(s)
  $('#catGrid').innerHTML = categorySections(groups);

  // Product rows
  const shelf = (title, list, tabId, total) => `
    <section class="shelf" aria-label="${esc(title)}" data-reveal>
      <div class="block-head">
        <h2 class="block-title">${esc(title)}</h2>
        ${tabId ? `<button type="button" class="see-all" data-tab="${tabId}">See all${total ? ` (${total.toLocaleString('en-IN')})` : ''}</button>` : ''}
      </div>
      <div class="rail-box">
        <button type="button" class="rail-btn" data-rail="-1" aria-label="Scroll ${esc(title)} back">${icon('chevron-left')}</button>
        <div class="rail">${list.map(card).join('')}</div>
        <button type="button" class="rail-btn" data-rail="1" aria-label="Scroll ${esc(title)} forward">${icon('chevron-right')}</button>
      </div>
    </section>`;
  const offers = PRODUCTS.filter(p => inScope(p) && p.img && pct(p) >= 5).sort((a, b) => pct(b) - pct(a)).slice(0, 12);
  $('#shelves').innerHTML = (offers.length ? shelf('Top deals', offers, qtab === 'all' ? 'offers' : `offers:${qtab}`) : '') +
    known(cfg.rails).map(id => shelf(deptById[id].name, byDept[id].slice(0, 12), id, byDept[id].length)).join('');
  renderFestival();
  renderRates();
  renderListBlock();
  updateRailButtons();
  emit('krip:rendered');
}

function renderCatsPage() {
  $('#catsAll').innerHTML = categorySections(GROUPS.map(g => g.id));
}

function renderStoreLine() {
  const t = CONFIG.freeDeliveryThreshold;
  const pay = CONFIG.payments.online ? 'Pay online or cash on delivery.' : 'Cash on delivery.';
  $('#storeLine .store-text').innerHTML = `<b>${esc(CONFIG.store.name || 'Eageto')}</b>, Manapakkam Main Road. Delivered across Chennai by bike. ${pay}` +
    (t ? ` <span class="free-note">Free delivery on orders of ${inr(t)} or more.</span>` : '');
}

// ---------- Neighbourhood features: festival shelf, today's rates, write-your-list, monthly list ----------

// Tamil festivals, with what people buy for them. The shelf shows from `from` to `to`, counting down to `day`.
// Dates from Tamil panchangam calendars; check each year and add the next one here.
const FESTIVALS = [
  { name: 'Christmas', from: '2026-12-04', day: '2026-12-25', to: '2026-12-25', sub: 'Cakes, cookies, candles and treats for the season',
    terms: ['cake', 'cookies', 'chocolate', 'badam mix', 'cashew', 'nut raisin', 'candle'], depts: ['sweets', 'biscuits'] },
  { name: 'Pongal', from: '2026-12-26', day: '2027-01-15', to: '2027-01-16', sub: 'Bhogi, Thai Pongal and Mattu Pongal · 14 to 16 January',
    terms: ['raw rice', 'moong', 'jaggery', 'ghee', 'cashew', 'sugar cane', 'turmeric leaf', 'coconut', 'banana leaf', 'kumkum', 'karpuram'], depts: ['pooja'] },
  { name: 'Tamil New Year', from: '2027-03-25', day: '2027-04-14', to: '2027-04-14', sub: 'Puthandu · 14 April · mango, jaggery and pooja needs',
    terms: ['mango raw', 'banganapalli', 'jaggery', 'neem', 'coconut', 'banana leaf', 'kumkum', 'karpuram'], depts: ['pooja', 'fruits'] },
  { name: 'Vinayagar Chathurthi', from: '2027-08-15', day: '2027-09-04', to: '2027-09-04', sub: '4 September · for kozhukattai and the pooja',
    terms: ['rice flour', 'jaggery', 'coconut', 'sesame', 'banana leaf', 'karpuram', 'sambrani', 'kumkum'], depts: ['pooja'] },
  { name: 'Deepavali', from: '2027-10-09', day: '2027-10-29', to: '2027-10-29', sub: 'Oil bath, sweets, savouries and lamps',
    terms: ['gingelly oil', 'ghee', 'gram flour', 'sugar', 'cashew', 'badam', 'candle', 'match box', 'sambrani'], depts: ['sweets', 'pooja'] },
];
// ?today=2027-01-10 previews the shelf for another day.
const todayIso = () => (/^\?(?:.*&)?today=(\d{4}-\d{2}-\d{2})/.exec(location.search)?.[1]
  || new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)); // Chennai date
const festivalNow = () => FESTIVALS.find(f => f.from <= todayIso() && todayIso() <= f.to) || null;

function festivalProducts(f) {
  const seen = new Set();
  const pick = p => p && !seen.has(p.id) && !OUT.has(p.id) && (seen.add(p.id), true);
  const list = [];
  f.terms.forEach(t => searchProducts(t).filter(p => p.img).slice(0, 2).forEach(p => pick(p) && list.push(p)));
  f.depts.filter(id => byDept[id]).forEach(id => byDept[id].filter(p => p.img).slice(0, 4).forEach(p => pick(p) && list.push(p)));
  return list.slice(0, 16);
}

function renderFestival() {
  const f = qtab === 'all' || qtab === 'grocery' || qtab === 'household' ? festivalNow() : null;
  const list = f ? festivalProducts(f) : [];
  const el = $('#festBlock');
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ''; return; }
  const days = Math.round((Date.parse(f.day) - Date.parse(todayIso())) / 864e5);
  el.innerHTML = `
    <div class="fest">
      <div class="fest-head">
        <span class="fest-kicker">${days > 1 ? `${days} days to go` : days === 1 ? 'Tomorrow' : days === 0 ? 'Today' : 'On now'}</span>
        <h2 class="fest-title">${esc(f.name)} shelf</h2>
        <p class="fest-sub">${esc(f.sub)}</p>
      </div>
      <div class="rail-box"><div class="rail fest-rail">${list.map(card).join('')}</div></div>
    </div>`;
}

// Today's rates: the loose vegetables and fruits, per kg, like the board at a market stall.
// Everyday items first (the cheapest of each kind), then the rest in catalogue order.
const RATE_FIRST = {
  veg: ['tomato', 'onion', 'potato', 'carrot', 'beans', 'brinjal', 'cabbage', 'ladies finger', 'beetroot', 'green chilli', 'drumstick', 'cauliflower'],
  fruits: ['banana', 'apple', 'orange', 'pomegranate', 'grapes', 'papaya', 'guava', 'mango', 'watermelon', 'sweet lime'],
};
function rateRows(dept, n) {
  const loose = (byDept[dept] || []).filter(p => p.kg && !OUT.has(p.id));
  const rows = [];
  const add = p => { if (p && !rows.includes(p)) rows.push(p); };
  (RATE_FIRST[dept] || []).forEach(w => add(loose.filter(p => p.key.startsWith(' ' + w)).sort((a, b) => a.price - b.price)[0]));
  const seen = new Set(rows.map(p => norm(p.name).split(' ')[0]));
  loose.forEach(p => { const k = norm(p.name).split(' ')[0]; if (!seen.has(k)) { seen.add(k); add(p); } });
  return rows.slice(0, n);
}

function renderRates() {
  const el = $('#ratesBlock');
  const show = qtab === 'all' || qtab === 'grocery';
  const cols = show ? [['veg', 'Vegetables'], ['fruits', 'Fruits']].map(([id, label]) => [id, label, rateRows(id, 8)]).filter(c => c[2].length) : [];
  el.hidden = !cols.length;
  if (!cols.length) { el.innerHTML = ''; return; }
  const day = new Date(Date.parse(todayIso())).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  el.innerHTML = `
    <div class="board">
      <div class="board-head">
        <h2 class="board-title">Today's rates</h2>
        <p class="board-date">${esc(day)} · per kg · added 250 g at a time</p>
      </div>
      <div class="board-cols">${cols.map(([id, label, rows]) => `
        <div class="board-col">
          <h3>${esc(label)}</h3>
          <ul>${rows.map(p => `
            <li><span class="board-name">${esc(p.name.trim())}</span><i aria-hidden="true"></i><b>${inr(p.price)}</b>
              <span class="ctl" data-ctl="${esc(p.id)}">${control(p)}</span></li>`).join('')}
          </ul>
          <button type="button" class="board-all" data-tab="${id}">All ${esc(label.toLowerCase())} ${icon('chevron-right', 'ic-xs')}</button>
        </div>`).join('')}
      </div>
    </div>`;
}

// Write your list: type or paste a shopping list the way it would be written on paper.
const LIST_WORDS = {
  thakkali: 'tomato', vengayam: 'onion', urulai: 'potato', urulaikizhangu: 'potato', kizhangu: 'potato', paal: 'milk', muttai: 'egg',
  arisi: 'rice', paruppu: 'dhal', dal: 'dhal', dall: 'dhal', sakkarai: 'sugar', sarkarai: 'sugar', uppu: 'salt', ennai: 'oil', nei: 'ghee',
  thayir: 'curd', elumichai: 'lemon', inji: 'ginger', poondu: 'garlic', kothamalli: 'coriander', karuveppilai: 'curry', milagai: 'chilli',
  thengai: 'coconut', manjal: 'turmeric', vellam: 'jaggery', karpooram: 'karpuram', camphor: 'karpuram', vazhaipazham: 'banana',
  chillies: 'chilli', chilies: 'chilli', chili: 'chilli',
};
const LIST_SKIP = new Set(['and', 'of', 'the', 'a', 'some', 'pack', 'packs', 'packet', 'packets', 'pkt', 'pkts', 'nos', 'no', 'pcs', 'pc', 'piece', 'pieces', 'x', 'big', 'small']);
const UNIT = { kg: 1, kgs: 1, kilo: 1, kilos: 1, g: 0.001, gm: 0.001, gms: 0.001, gram: 0.001, grams: 0.001, l: 1, ltr: 1, litre: 1, liter: 1, lit: 1, ml: 0.001 };

/** One line of a list → { text, kg (weight or volume, if given), count, words }. */
function parseListLine(raw) {
  let s = ' ' + raw.toLowerCase().replace(/[•*\-–]+\s/g, ' ').replace(/½/g, '0.5').replace(/\bhalf\b/g, '0.5').replace(/\bquarter\b/g, '0.25')
    .replace(/(\d)\s*\/\s*(\d)/g, (m, a, b) => String(+a / +b)).replace(/\bdozen\b/g, '12') + ' ';
  let kg = null;
  let count = null;
  s = s.replace(/(\d+(?:\.\d+)?)\s*(kgs?|kilos?|grams?|gms?|g|ltr|litre|liter|lit|l|ml)\b/g, (m, n, u) => { kg = +n * UNIT[u]; return ' '; });
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:x|nos|no|pcs|pc|pieces|packets?|pkts?)?\b/g, (m, n) => { if (count === null) count = +n; return ' '; });
  const words = norm(s).split(' ').filter(w => w && !LIST_SKIP.has(w)).map(w => LIST_WORDS[w] || w);
  return { text: raw.trim(), kg, count, words };
}

/** A pack's weight or volume in kg (or litres) from its size or name, e.g. "5 kg", "500ml", "Atta 1Kg". */
function packKg(p) {
  if (p.kg) return null;
  const m = /(\d+(?:\.\d+)?)\s*(kgs?|grams?|gms?|g|ltr|litre|liter|lit|l|ml)\b/i.exec(`${p.size || ''} ${p.name}`);
  return m ? +m[1] * UNIT[m[2].toLowerCase()] : null;
}

/**
 * Best matches for a parsed line. Candidates: every word, then singular forms, then the longest single word.
 * Ranked: closest name (fewest extra words), then a pack of the size asked for, then products with photos.
 */
function listMatches(line) {
  const words = line.words;
  const tryQ = ws => (ws.length ? searchProducts(ws.join(' ')).filter(p => !OUT.has(p.id)) : []);
  let hits = tryQ(words);
  if (!hits.length) hits = tryQ(words.map(w => w.replace(/(?:es|s)$/, '')));
  for (let n = words.length - 1; !hits.length && n > 0; n--) {
    for (const w of [...words].sort((a, b) => b.length - a.length).slice(0, n)) { hits = tryQ([w]); if (hits.length) break; }
  }
  const qw = words.map(w => w.replace(/(?:es|s)$/, ''));
  const score = (p, i) => {
    const extra = p.key.trim().split(' ').filter(t => !/\d/.test(t) && !qw.some(w => t.startsWith(w))).length;
    const kg = packKg(p);
    const size = !line.kg ? 0 : p.kg ? -3 : !kg ? 0 : Math.abs(kg - line.kg) < 1e-6 ? -3 : line.kg % kg < 1e-6 ? -1 : 0;
    const produce = p.kg && (p.dept === 'veg' || p.dept === 'fruits') && qw.some(w => p.key.startsWith(' ' + w)) ? -1.5 : 0; // "tomato", "coriander": the fresh one
    const count = p.kg && line.kg === null && line.count !== null && line.count > 5 ? 3 : 0; // "eggs 6" is a count, not 6 kg
    return extra + size + produce + count + (p.img ? 0 : 0.5) + i / 1000;
  };
  return hits.slice(0, 60).map((p, i) => [score(p, i), p]).sort((a, b) => a[0] - b[0]).slice(0, 5).map(x => x[1]);
}

/** How many cart steps a line asks for, for one product. */
function listQty(p, line) {
  if (p.kg) {
    const kg = line.kg ?? (line.count === null ? 0.5 : line.count <= 5 ? line.count : line.count / 1000);
    return Math.min(p.max, Math.max(1, Math.round(kg / p.step)));
  }
  const kg = packKg(p);
  if (line.kg && kg) return Math.min(p.max, Math.max(1, Math.round(line.kg / kg))); // "atta 5kg" → five 1 kg packs, or one 5 kg pack
  return Math.min(p.max, Math.max(1, Math.round(line.count ?? 1)));
}

let listRows = []; // [{ line, matches, pick, on }]
const listDlg = $('#listDialog');

function openList() {
  $('#listText').value = store.get('krip.listText', '');
  showListStep('write');
  listDlg.showModal();
  $('#listText').focus();
}

function showListStep(step) {
  $('#listWrite').hidden = step !== 'write';
  $('#listCheck').hidden = step !== 'check';
}

function readList() {
  const text = $('#listText').value;
  store.set('krip.listText', text);
  const lines = text.split(/\n|,|;/).map(l => l.trim()).filter(l => /[a-z]/i.test(l)).slice(0, 40);
  if (!lines.length) { $('#listErr').textContent = 'Write at least one item, one per line or separated by commas.'; return; }
  $('#listErr').textContent = '';
  listRows = lines.map(l => {
    const line = parseListLine(l);
    const matches = listMatches(line);
    return { line, matches, pick: 0, on: matches.length > 0 };
  });
  renderListRows();
  showListStep('check');
}

function renderListRows() {
  const found = listRows.filter(r => r.matches.length).length;
  $('#listSummary').textContent = `Found ${found} of ${plural(listRows.length, 'item')}. Check each one, then add them to your cart.`;
  $('#listRows').innerHTML = listRows.map((r, i) => {
    if (!r.matches.length) return `<li class="lr lr-miss"><span class="lr-text">${esc(r.line.text)}</span><small>Not found. Try another word, or search for it.</small></li>`;
    const p = r.matches[r.pick];
    return `
      <li class="lr${r.on ? '' : ' lr-off'}">
        <label class="lr-check"><input type="checkbox" data-lr="${i}" ${r.on ? 'checked' : ''} aria-label="Add ${esc(p.name)}"></label>
        <div class="lr-main">
          <span class="lr-text">${esc(r.line.text)}</span>
          <select class="lr-pick" data-lrpick="${i}" aria-label="Product for ${esc(r.line.text)}">${r.matches.map((m, j) =>
            `<option value="${j}" ${j === r.pick ? 'selected' : ''}>${esc(m.name.trim())}${m.kg ? '' : m.size ? ` · ${esc(m.size)}` : ''} · ${inr(m.price)}${m.kg ? '/kg' : ''}</option>`).join('')}</select>
        </div>
        <b class="lr-qty">${qtyText(p, listQty(p, r.line))}</b>
      </li>`;
  }).join('');
  const n = listRows.filter(r => r.on && r.matches.length).length;
  $('#listAdd').disabled = !n;
  $('#listAdd').textContent = n ? `Add ${plural(n, 'item')} to cart` : 'Nothing to add';
}

function addListToCart() {
  let n = 0;
  listRows.filter(r => r.on && r.matches.length).forEach(r => {
    const p = r.matches[r.pick];
    cart[p.id] = Math.min(p.max, (cart[p.id] || 0) + listQty(p, r.line));
    if (!cartOrder.includes(p.id)) cartOrder.push(p.id); // the cart keeps the list's order
    n++;
  });
  saveCart();
  renderAll();
  listDlg.close();
  openDrawer('cart');
  toast(`${plural(n, 'item')} from your list added`);
}

// Monthly list: the household's regular provisions, saved from the cart and added back in one tap.
let monthly = store.get('krip.monthly', null); // { items: [[id, qty], …] in cart order, savedAt }
const monthlyItems = () => (monthly ? (Array.isArray(monthly.items) ? monthly.items : Object.entries(monthly.items)) : []);

function saveMonthly() {
  const items = cartItems().map(x => [x.p.id, x.qty]);
  if (!items.length) return;
  monthly = { items, savedAt: new Date().toISOString() };
  store.set('krip.monthly', monthly);
  renderListBlock();
  if (drawerMode === 'cart') renderCart();
  toast('Saved as your monthly list');
}

function useMonthly() {
  if (!monthly) return;
  let added = 0;
  let skipped = 0;
  monthlyItems().forEach(([id, qty]) => {
    const p = byId[id];
    if (!p || OUT.has(id)) { skipped++; return; }
    cart[id] = Math.min(p.max, Math.max(cart[id] || 0, qty));
    if (!cartOrder.includes(id)) cartOrder.push(id);
    added++;
  });
  saveCart();
  renderAll();
  openDrawer('cart');
  toast(skipped ? `${plural(added, 'item')} added · ${skipped} not available today` : `Your monthly list is in the cart`);
}

function renderListBlock() {
  const items = monthlyItems().filter(([id]) => byId[id]);
  const saved = monthly ? new Date(monthly.savedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
  $('#listBlock').innerHTML = `
    <div class="helpers">
      <button type="button" class="helper" data-act="write-list">
        <span class="helper-ic">${icon('receipt')}</span>
        <span class="helper-text"><b>Write your list</b><small>Type it like you would on paper: “1 kg tomato, milk 2, atta 5kg”. We fill the cart.</small></span>
        ${icon('chevron-right', 'ic-sm')}
      </button>
      ${items.length ? `
      <button type="button" class="helper" data-act="use-list">
        <span class="helper-ic">${icon('reorder')}</span>
        <span class="helper-text"><b>Your monthly list</b><small>${plural(items.length, 'item')} · saved ${esc(saved)}. Add them all in one tap.</small></span>
        ${icon('chevron-right', 'ic-sm')}
      </button>` : `
      <div class="helper helper-muted">
        <span class="helper-ic">${icon('reorder')}</span>
        <span class="helper-text"><b>Monthly list</b><small>Fill your cart once, then “Save as my monthly list”. Next month, add it all back in one tap.</small></span>
      </div>`}
    </div>`;
}

// Delivery preferences at checkout: drop-off, a note for the rider, and change for a cash note.
let dropOff = store.get('krip.dropOff', '');
let riderNote = store.get('krip.riderNote', '');
let cashFor = 0;
const DROP_OPTS = [['', 'Hand it to me'], ['call', 'Call when you arrive'], ['door', 'Leave at the door'], ['security', 'Leave with security'], ['no_bell', "Don't ring the bell"]];
const CASH_NOTES = [100, 200, 500, 2000];

function prefsSection() {
  return `
    <section class="sec">
      <h3 class="sec-title">Delivery instructions</h3>
      <div class="chips">${DROP_OPTS.map(([v, l]) =>
        `<button type="button" class="chip ${dropOff === v ? 'on' : ''}" data-drop="${v}" aria-pressed="${dropOff === v}">${esc(l)}</button>`).join('')}</div>
      <label class="field rider-note"><span class="field-label">Note for the rider (optional)</span>
        <input id="riderNote" class="input" maxlength="140" placeholder="e.g. Blue gate, second floor" value="${esc(riderNote)}"></label>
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
  if (query.trim()) tab = 'all'; // the search box searches the whole shop
  renderView();
}

// ---------- Category pages, offers and search results ----------
let listed = [];  // products in the current category / search listing
let shown = 0;    // how many of them are on screen

function listingFor() {
  const q = query.trim();
  if (tab.startsWith('offers')) {
    const scope = tab.split(':')[1];
    const list = PRODUCTS.filter(p => pct(p) >= 5 && (!scope || p.dept === scope || deptById[p.dept].group === scope))
      .sort((a, b) => pct(b) - pct(a));
    const name = !scope ? 'All offers' : `Offers on ${(deptById[scope] || groupById[scope] || {}).name || ''}`;
    return { list, title: name, side: null };
  }
  let list = q ? searchProducts(q) : PRODUCTS;
  if (tab !== 'all') list = list.filter(p => p.dept === tab);
  const d = deptById[tab];
  return { list, title: q ? `Results for “${q}”` : d?.name || 'All products', side: !q && d ? d.group : null };
}

function renderListing() {
  const { list: base, title, side } = listingFor();
  let list = base;
  if (sortBy !== 'rel') {
    list = [...list];
    if (sortBy === 'low') list.sort((a, b) => a.price - b.price);
    if (sortBy === 'high') list.sort((a, b) => b.price - a.price);
    if (sortBy === 'off') list.sort((a, b) => pct(b) - pct(a));
  }
  listed = list;
  shown = Math.min(PAGE, list.length);
  $('#listTitle').textContent = title;
  $('#listCount').textContent = plural(list.length, 'product');
  $('#grid').innerHTML = list.slice(0, shown).map(card).join('');
  $('#empty').hidden = list.length > 0;
  $('#listing').classList.toggle('no-side', !side);
  if (side) {
    $('#sideNav').innerHTML = deptsIn(side).filter(d => byDept[d.id].length).map(d => `
      <button type="button" class="side-link${d.id === tab ? ' on' : ''}" data-tab="${d.id}" aria-current="${d.id === tab ? 'page' : 'false'}">
        <span class="sl-pic">${catPic(d)}</span><span>${esc(d.name)}</span><span class="sl-count">${byDept[d.id].length.toLocaleString('en-IN')}</span>
      </button>`).join('');
    $('#sideNav .side-link.on')?.scrollIntoView({ block: 'nearest' });
  }
  renderMore();
}

function renderMore() {
  const left = listed.length - shown;
  $('#moreWrap').innerHTML = left > 0
    ? `<button type="button" class="btn btn-secondary" data-act="more">Show more (${left.toLocaleString('en-IN')} left)</button>` : '';
}

function showMore() {
  const next = listed.slice(shown, shown + PAGE);
  $('#grid').insertAdjacentHTML('beforeend', next.map(card).join(''));
  shown += next.length;
  renderMore();
}

function renderView() {
  const listing = !!query.trim() || tab !== 'all';
  $('#home').hidden = listing || page !== 'home';
  $('#catsPage').hidden = listing || page !== 'cats';
  $('#listing').hidden = !listing;
  document.body.classList.toggle('listing-view', listing);
  if (listing) renderListing();
  if (!listing && page === 'cats' && !$('#catsAll').innerHTML) renderCatsPage();
  const nav = tab.startsWith('offers') ? 'offers' : listing && !query.trim() ? 'cats' : page === 'cats' ? 'cats' : 'home';
  $$('.bnav-item').forEach(b => b.classList.toggle('on', b.dataset.nav === nav));
  layoutVars();
  emit('krip:rendered');
}

function setTab(id) {
  tab = id;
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
  closeDrawer();
  if (where === 'again') { openDrawer('orders'); return; }
  query = '';
  $('#search').value = '';
  syncSearchHint();
  if (where === 'offers') { setTab('offers'); return; }
  page = where === 'cats' ? 'cats' : 'home';
  setTab('all');
}

function updateRailButtons() {
  $$('.shelf').forEach(s => {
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

const quoteKeyFor = subtotal => [area?.id, addrPin, addrGeo?.lat, subtotal, payMethod].join('|');

function totals() {
  const items = cartItems();
  const count = items.reduce((s, x) => s + (x.p.kg ? 1 : x.qty), 0); // a loose item counts once, whatever it weighs
  const subtotal = round2(items.reduce((s, x) => s + lineTotal(x.p, x.qty), 0));
  const mrp = round2(items.reduce((s, x) => s + lineTotal(x.p, x.qty, x.p.mrp), 0));
  // One delivery charge, worked out by the server (courier cost + store fee, or ₹0 with free delivery).
  const q = count && area && quote && quote.key === quoteKeyFor(subtotal) ? quote : null;
  const delivery = q ? q.deliveryCharge : 0;
  const tipAmt = count ? tip : 0;
  return { items, count, subtotal, mrp, quote: q, delivery, tip: tipAmt, total: round2(subtotal + delivery + tipAmt) };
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
          items: t.items.map(x => ({ id: x.p.id, qty: x.qty })),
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
  if (q > p.max) return toast(`You can add up to ${qtyText(p, p.max)} of this item`);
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

function renderCartSummary() {
  const t = totals();
  $('#cartCount').hidden = !t.count;
  $('#cartCount').textContent = t.count;
  $('#cartLabel').innerHTML = t.count ? `${plural(t.count, 'item')}<small>${inr(t.total)}</small>` : 'My Cart';
  $('#cartBtn').setAttribute('aria-label', t.count ? `Open cart, ${plural(t.count, 'item')}, ${inr(t.total)}` : 'Open cart');
  $('#cartBar').hidden = !t.count;
  $('#cbThumbs').innerHTML = t.items.slice(0, 3).map(({ p }) => `<span>${photo(p, '')}</span>`).join('');
  $('#cbInfo').textContent = `${plural(t.count, 'item')} · ${inr(t.total)}`;
  renderDealBar(t);
  layoutVars();
}

// Free-delivery bar (bottom of the screen): shown when the owner has set a free-delivery amount.
function renderDealBar(t = totals()) {
  const bar = $('#dealBar');
  const threshold = CONFIG.freeDeliveryThreshold;
  if (!threshold || dealClosed) { bar.hidden = true; return; }
  const wasHidden = bar.hidden;
  bar.hidden = false;
  const need = t.quote ? t.quote.amountToFreeDelivery : round2(threshold - t.subtotal);
  const progress = $('#dealProgress');
  if (!t.count) {
    $('#dealTitle').textContent = 'Get FREE delivery';
    $('#dealSub').textContent = `on orders of ${inr(threshold)} or more`;
    progress.hidden = true;
  } else if (need > 0) {
    $('#dealTitle').textContent = `Add ${inr(need)} more for FREE delivery`;
    $('#dealSub').textContent = `Free on orders of ${inr(threshold)} or more`;
    progress.hidden = false;
    progress.firstElementChild.style.width = `${Math.min(100, (t.subtotal / threshold) * 100)}%`;
  } else {
    $('#dealTitle').textContent = 'You get FREE delivery';
    $('#dealSub').textContent = 'on this order';
    progress.hidden = false;
    progress.firstElementChild.style.width = '100%';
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

function openDrawer(mode = 'cart') {
  drawerMode = mode;
  if (mode === 'cart') refreshStock();
  renderDrawer();
  const drawer = $('#drawer');
  if (!drawer.classList.contains('open')) lastFocus = document.activeElement;
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  $('#overlay').hidden = false;
  document.body.classList.add('lock');
  drawer.focus({ preventScroll: true });
}

function closeDrawer() {
  clearTimeout(trackTimer);
  const drawer = $('#drawer');
  const wasOpen = drawer.classList.contains('open');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  $('#overlay').hidden = true;
  document.body.classList.remove('lock');
  if (wasOpen && lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
}

function renderDrawer() {
  if (drawerMode === 'orders') renderOrders();
  else if (drawerMode === 'track') renderTracking();
  else renderCart();
}

function emptyPanel(art, title, text, action = 'Browse products') {
  return `<div class="empty-panel">${art}<h3>${title}</h3><p>${text}</p>
    <button type="button" class="btn btn-primary" data-act="close">${action}</button></div>`;
}
const cartArt = () => (deptById.veg ? `<img class="empty-art" src="${esc(deptById.veg.img)}" alt="">` : icon('bag', 'ic-xl'));

function renderCart() {
  $('#drawerTitle').textContent = 'My Cart';
  const t = totals();
  const body = $('#drawerBody');
  const foot = $('#drawerFoot');
  delete body.dataset.track;

  if (!t.count) {
    body.innerHTML = emptyPanel(cartArt(), "You don't have any items in your cart", 'Your favourite items are just a click away.');
    foot.innerHTML = '';
    return;
  }

  const q = t.quote;
  const quoteError = quote?.key === 'error' ? quote.error : '';
  const saved = round2(t.mrp - t.subtotal + (q && q.free ? q.paidDelivery : 0));
  const threshold = CONFIG.freeDeliveryThreshold;
  const need = q ? q.amountToFreeDelivery : threshold ? round2(threshold - t.subtotal) : null;
  const deliveryCell = !area
    ? '<button type="button" class="text-btn" data-act="addr">Add address</button>'
    : !ONLINE ? '<span class="muted">At checkout</span>'
    : !q ? `<span class="muted">${quoteError ? 'Unavailable' : 'Calculating…'}</span>`
    : q.free ? `<span><s>${inr(q.paidDelivery)}</s><span class="free">FREE</span></span>` : inr(q.deliveryCharge);
  const online = CONFIG.payments.online;
  if (!online) payMethod = 'cod';

  const typing = document.activeElement?.id === 'riderNote' ? document.activeElement.selectionStart : null;
  body.innerHTML = `
    ${saved > 0 ? `<p class="saving green"><span>Your total savings</span><span>${inr(saved)}</span></p>` : ''}
    <section class="sec">
      <div class="eta"><span class="eta-ic">${icon('timer')}</span>
        <div><b>${area ? `Delivery in ${fmtEtaLong(etaMins())}` : 'Add an address to see the delivery time'}</b><small>Shipment of ${plural(t.count, 'item')}</small></div>
      </div>
      ${t.items.map(({ p, qty }) => `
        <div class="line">
          <div class="mini">${photo(p)}</div>
          <div class="line-info"><p>${esc(p.name)}</p><small>${p.kg ? `${inr(p.price)} per kg` : esc(p.size)}</small>${OUT.has(p.id) ? '<small class="out-note">Out of stock</small>' : ''}
            <div class="line-price">${p.mrp > p.price ? `<s>${inr(lineTotal(p, qty, p.mrp))}</s>` : ''}${inr(lineTotal(p, qty))}</div></div>
          <div class="line-r"><div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div></div>
        </div>`).join('')}
      <div class="cart-tools">
        <button type="button" class="add-more" data-act="close">${icon('plus', 'ic-sm')}Add more items</button>
        <button type="button" class="text-btn save-list" data-act="save-list">${icon('reorder', 'ic-sm')}${monthly ? 'Update my monthly list' : 'Save as my monthly list'}</button>
      </div>
    </section>
    ${need !== null && need > 0 && threshold ? `
      <section class="sec hint">
        <p class="progress-note">Add items worth <b>${inr(need)}</b> more for free delivery</p>
        <div class="bar"><i style="width:${Math.min(100, (t.subtotal / threshold) * 100)}%"></i></div>
      </section>` : ''}
    <section class="sec bill">
      <h3 class="sec-title">Bill details</h3>
      <div class="bill-row"><span>${icon('receipt')}Items total</span><span>${t.mrp > t.subtotal ? `<s>${inr(t.mrp)}</s>` : ''}${inr(t.subtotal)}</span></div>
      <div class="bill-row"><span>${icon('scooter')}Delivery charge</span>${deliveryCell}</div>
      ${t.tip ? `<div class="bill-row"><span>${icon('user')}Delivery partner tip</span><span>${inr(t.tip)}</span></div>` : ''}
      <div class="bill-row total"><span>Grand total</span><span>${inr(t.total)}</span></div>
      ${quoteError ? `<p class="bill-note err">${esc(quoteError)}</p>` : q ? '' : '<p class="bill-note">The delivery charge is added once you choose your area.</p>'}
    </section>
    <section class="sec">
      <h3 class="sec-title">Tip your delivery partner</h3>
      <div class="chips">${[0, 10, 20, 30, 50].map(v =>
        `<button type="button" class="chip ${tip === v ? 'on' : ''}" data-tip="${v}" aria-pressed="${tip === v}">${v ? '₹' + v : 'No tip'}</button>`).join('')}</div>
    </section>
    <section class="sec">
      <h3 class="sec-title">Payment</h3>
      ${online ? `
        <label class="pay-opt"><input type="radio" name="pay" value="online" ${payMethod === 'online' ? 'checked' : ''}>
          ${icon('card')}<span><b>Pay online</b><small>UPI, cards or net banking</small></span></label>
        <label class="pay-opt"><input type="radio" name="pay" value="cod" ${payMethod === 'cod' ? 'checked' : ''}>
          ${icon('cash')}<span><b>Cash on delivery</b><small>Pay the rider by cash or UPI</small></span></label>`
      : '<p class="muted">Cash on delivery. Pay the rider when your order arrives.</p>'}
      ${payMethod === 'cod' && q ? cashChips(t.total) : ''}
    </section>
    ${prefsSection()}
    <section class="sec">
      <h3 class="sec-title">Cancellation policy</h3>
      <p class="muted small">You can cancel your order until the shop starts packing it. If you paid online, the money goes back to the same payment method.</p>
    </section>`;

  let btn;
  const go = text => `<span class="go">${text}${icon('chevron-right', 'ic-sm')}</span>`;
  const outItems = t.items.filter(x => OUT.has(x.p.id)).length;
  if (outItems) btn = `<button type="button" class="pay-cta pay center" data-act="remove-out">Remove ${outItems === 1 ? 'the item' : `${outItems} items`} that ${outItems === 1 ? 'is' : 'are'} out of stock</button>`;
  else if (!user()) btn = `<button type="button" class="pay-cta pay" data-act="login-checkout"><span>${inr(t.total)}<small>TOTAL</small></span>${go('Login to proceed')}</button>`;
  else if (!addressReady()) btn = '<button type="button" class="pay-cta pay center" data-act="addr">Add delivery address</button>';
  else if (!ONLINE) btn = '<button type="button" class="pay-cta pay center" disabled>Ordering is offline</button>';
  else if (!q) btn = `<button type="button" class="pay-cta pay center" disabled>${quoteError ? 'Delivery unavailable' : 'Calculating delivery…'}</button>`;
  else btn = `<button type="button" class="pay-cta pay" data-act="pay"><span>${inr(t.total)}<small>TOTAL</small></span>${go(payMethod === 'online' ? 'Pay and place order' : 'Place order')}</button>`;

  foot.innerHTML = `
    <div class="deliver-to">${icon('pin')}
      <div><small>Delivering to</small><p>${addressReady() ? esc(fullAddress()) : 'No delivery address yet'}</p></div>
      <button type="button" class="text-btn" data-act="addr">${addressReady() ? 'Change' : 'Add'}</button>
    </div>
    ${btn}`;
  if (typing !== null) { const el = $('#riderNote'); el.focus(); el.setSelectionRange(typing, typing); }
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
        tip: t.tip,
        payment: CONFIG.payments.online ? payMethod : 'cod',
        expectedTotal: t.total,
        dropOff, riderNote,
        ...(payMethod === 'cod' && cashFor ? { cashFor } : {}),
      },
    });
    myOrders = [{ id: res.order.id, token: res.token }, ...myOrders.filter(o => o.id !== res.order.id)].slice(0, 30);
    store.set('krip.myOrders', myOrders);
    cart = {};
    tip = 0;
    cashFor = 0;
    quote = null;
    saveCart();
    renderCartSummary();
    refreshControls();
    showTracking(res.order.id);
    if (!res.payment) emit('krip:ordered', { id: res.order.id });
    if (res.payment) await payOnline(res.order.id, res.payment);
  } catch (e) {
    if (e.data?.outOfStock) e.data.outOfStock.forEach(id => OUT.add(id)); // sold out since the page loaded
    else if (e.status === 409) quote = null; // prices changed: fetch a fresh quote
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
      name: CONFIG.store.name || 'Eageto', description: `Order ${orderId}`,
      prefill: { name: u.name, contact: u.phone, email: u.email || undefined },
      theme: { color: '#0a7f3f' },
      handler: resolve,
      modal: { ondismiss: () => reject(new Error('dismissed')) },
    });
    rzp.on('payment.failed', r => reject(new Error(r.error?.description || 'Payment failed')));
    rzp.open();
  });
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
  try {
    const result = payment.provider === 'razorpay' ? await razorpayCheckout(orderId, payment) : await testCheckout(payment);
    await api(`/api/orders/${orderId}/pay/verify`, { method: 'POST', body: { token: ref.token, ...result } });
    toast('Payment received');
    emit('krip:ordered', { id: orderId });
  } catch (e) {
    toast(e.message === 'dismissed' ? 'Payment not completed. You can pay from this screen.' : e.message);
  }
  if (drawerMode === 'track' && trackId === orderId) renderTracking();
}

// ---------- Tracking ----------
const STEPS = [
  ['placed', 'Order placed'], ['packed', 'Packed'], ['dispatched', 'Rider booked'],
  ['rider_assigned', 'Rider on the way to the shop'], ['picked_up', 'On the way to you'], ['delivered', 'Delivered'],
];
let trackTimer;

function showTracking(id) {
  trackId = id;
  openDrawer('track');
}

const fmtTime = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const PAY_NOTE = { paid: 'Paid online', pending: 'Online payment pending', cod_due: 'Cash on delivery', cod_collected: 'Paid in cash', refund_due: 'Refund due' };

function trackingHtml(o) {
  const reached = new Map(o.timeline.map(t => [t.status, t.at]));
  const rank = STEPS.findIndex(([s]) => s === o.status);
  const head = {
    awaiting_payment: ['Waiting for payment', 'Pay to confirm your order.', ''],
    cancelled: ['Order cancelled', o.payment.status === 'refund_due' ? 'Your payment will be refunded to the original method.' : 'This order will not be delivered.', 'bad'],
    issue: ['Delivery problem', 'The shop will call you shortly.', 'bad'],
    delivered: ['Delivered', `Delivered on ${fmtTime(reached.get('delivered'))}`, 'good'],
  }[o.status] || [o.statusLabel, area ? `Arriving in about ${fmtEta(etaMins())}` : '', ''];
  const c = o.courier;
  const showSteps = !['cancelled', 'awaiting_payment'].includes(o.status);
  return `
    <section class="sec">
      <div class="status-head ${head[2]}"><h3>${esc(head[0])}</h3>${head[1] ? `<p>${esc(head[1])}</p>` : ''}</div>
      ${showSteps ? `<ol class="timeline">${STEPS.map(([s, label], i) => `
        <li class="${i <= rank ? 'done' : i === rank + 1 && o.status !== 'issue' ? 'now' : ''}">
          <span class="t-dot">${i <= rank ? icon('check') : ''}</span>
          <span class="t-text"><span>${label}</span>${reached.has(s) ? `<time>${fmtTime(reached.get(s))}</time>` : ''}</span>
        </li>`).join('')}</ol>` : ''}
    </section>
    ${c ? `
      <section class="sec partner">
        <h3 class="sec-title">Delivery partner</h3>
        <div class="row">${icon('scooter')}<span>${esc(c.name || 'Shiprocket Quick')}${c.awb ? ` · AWB ${esc(c.awb)}` : ''}</span></div>
        ${c.rider?.name ? `<div class="row">${icon('user')}<span>Rider: ${esc(c.rider.name)}</span>
          ${c.rider.phone ? `<a href="tel:${esc(c.rider.phone)}" class="track-link">${icon('phone', 'ic-sm')}Call</a>` : ''}</div>` : ''}
        ${c.trackUrl ? `<a class="track-link" href="${esc(c.trackUrl)}" target="_blank" rel="noopener">${icon('external', 'ic-sm')}Live tracking map</a>` : ''}
      </section>` : ''}
    <section class="sec bill">
      <h3 class="sec-title">Order ${esc(o.id)} · ${fmtTime(o.createdAt)}</h3>
      ${o.items.map(i => `<div class="bill-row"><span>${esc(i.name)} × ${esc(i.qtyText)}</span><span>${inr(i.total)}</span></div>`).join('')}
      <div class="bill-row"><span>Delivery charge</span><span>${o.deliveryFree ? '<span class="free">FREE</span>' : inr(o.deliveryCharge)}</span></div>
      ${o.tip ? `<div class="bill-row"><span>Delivery partner tip</span><span>${inr(o.tip)}</span></div>` : ''}
      <div class="bill-row total"><span>${o.payment.status === 'paid' ? 'Paid' : 'To pay'}</span><span>${inr(o.total)}</span></div>
      <p class="bill-note">${PAY_NOTE[o.payment.status] || ''}</p>
    </section>
    <section class="sec"><div class="deliver-to">${icon('pin')}<div><small>Delivering to</small><p>${esc(`${o.address.line}, ${o.address.area} ${o.address.pin}`)}</p></div></div></section>`;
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
  body.innerHTML = trackingHtml(o);
  $('#drawerFoot').innerHTML = `
    ${o.status === 'awaiting_payment' ? `<button type="button" class="btn btn-primary btn-lg btn-block" data-act="pay-now">Pay ${inr(o.total)}</button>` : ''}
    <div class="actions-row split">
      ${['awaiting_payment', 'placed'].includes(o.status) ? '<button type="button" class="btn btn-danger" data-act="cancel-order">Cancel order</button>' : ''}
      <button type="button" class="btn btn-secondary" data-act="orders">My orders</button>
      <button type="button" class="btn btn-secondary" data-act="close">Keep shopping</button>
    </div>`;
  if (!['delivered', 'cancelled'].includes(o.status)) trackTimer = setTimeout(renderTracking, 10000);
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
  $('#drawerTitle').textContent = 'My orders';
  $('#drawerFoot').innerHTML = '';
  const body = $('#drawerBody');
  delete body.dataset.track;
  const empty = emptyPanel(icon('receipt', 'ic-xl'), 'No orders yet', 'Orders you place on this device appear here, ready to order again.');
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
        <div><b>Order ${esc(o.id)}</b><small>${fmtTime(o.createdAt)}</small></div>
        <span class="status-text s-${esc(o.status)}">${esc(o.statusLabel)}</span>
      </div>
      <div class="order-thumbs">
        ${o.items.slice(0, 5).map(i => (byId[i.id] ? `<span>${photo(byId[i.id])}</span>` : '')).join('')}
        ${o.items.length > 5 ? `<span>+${o.items.length - 5}</span>` : ''}
      </div>
      <div class="order-bot">
        <span>${plural(o.items.length, 'item')} · <b>${inr(o.total)}</b></span>
        <span class="order-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-track="${esc(o.id)}">Track</button>
          <button type="button" class="btn btn-tint btn-sm" data-reorder="${esc(o.id)}">Order again</button>
        </span>
      </div>
    </section>`).join('') : empty;
}

function reorder(id) {
  const o = lastOrders.find(x => x.id === id);
  if (!o) return;
  o.items.forEach(i => { if (byId[i.id]) cart[i.id] = Math.min(byId[i.id].max, (cart[i.id] || 0) + i.qty); });
  saveCart();
  renderAll();
  openDrawer('cart');
  toast('Items added to your cart');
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
  closeMenu();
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
  closeMenu();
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
  $('#accountBtn').setAttribute('aria-label', u ? 'Account menu' : 'Log in');
  if (u) {
    $('#acctName').textContent = `Hi, ${u.name}`;
    $('#acctPhone').textContent = fmtPhone(u.phone);
  }
  const mins = area ? etaMins() : null;
  const eta = $('#locEta');
  const text = mins ? fmtEtaLong(mins) : 'Set location';
  if (eta.textContent !== text) {
    eta.textContent = text;
    eta.classList.remove('roll');
    void eta.offsetWidth;
    eta.classList.add('roll');
  }
  eta.classList.toggle('no-eta', !mins);
  $('#locKicker').textContent = mins ? 'Eageto in' : 'Eageto';
  $('#addrArea').textContent = area ? area.name : 'Chennai';
  $('#address').textContent = area ? addrLine : '';
  $('#locationBtn').setAttribute('aria-label', area ? `Delivery in ${fmtEtaLong(mins)} to ${fullAddress()}. Change address` : 'Set your delivery address');
}

function toggleMenu() {
  const m = $('#acctMenu');
  m.hidden = !m.hidden;
  $('#accountBtn').setAttribute('aria-expanded', String(!m.hidden));
}
function closeMenu() {
  $('#acctMenu').hidden = true;
  $('#accountBtn').setAttribute('aria-expanded', 'false');
}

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
      geoStatus(`Found: ${g.display || a.name}. Add your house or flat number, then save.`);
      renderAreaQuote();
    } catch {
      geoStatus(`You are near ${a.name}. Add your house or flat number, street and PIN code.`);
    }
  } else {
    geoStatus(`You are near ${a.name}. Add your house or flat number, street and PIN code.`);
  }
  $('#addrInput').focus();
  return true;
}

function askAddress({ detect = false } = {}) {
  closeMenu();
  pickedArea = area;
  detected = addrGeo;
  areaMatches = [];
  areaActive = -1;
  $('#areaInput').value = area ? area.name : '';
  $('#addrInput').value = addrLine;
  $('#pinInput').value = addrPin;
  $('#locErr').textContent = '';
  geoStatus('');
  renderAreaList();
  renderAreaQuote();
  if (!locDlg.open) locDlg.showModal();
  (area ? $('#addrInput') : $('#areaInput')).focus();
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
  area = pickedArea;
  addrLine = line;
  addrPin = pin;
  addrGeo = detected;
  store.set('krip.area', area.id);
  store.set('krip.addrLine', addrLine);
  store.set('krip.addrPin', addrPin);
  store.set('krip.addrGeo', addrGeo);
  locDlg.close();
  quote = null;
  renderHeader();
  if (areaChanged) { renderHome(); if (!$('#listing').hidden) renderListing(); } // cards show the delivery time
  toast('Delivery address saved');
  refreshQuote();
  if ($('#drawer').classList.contains('open') && drawerMode === 'cart') renderCart();
});

// ---------- Free delivery rules ----------
function showFreeRules() {
  const t = CONFIG.freeDeliveryThreshold;
  if (!t) return;
  $('#rulesBody').innerHTML = `
    <p>Delivery is <b>free</b> when the items in your cart add up to <b>${inr(t)}</b> or more.</p>
    <p>Below that, one delivery charge is added at checkout. It depends on how far you are from the shop in Manapakkam, and you see the exact amount in your cart before you pay.</p>
    <p>Tips for the delivery partner are optional and don't count towards free delivery.</p>`;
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
// A product photo that fails to load is replaced by a neutral placeholder.
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.hasAttribute('data-ph')) return;
  img.insertAdjacentHTML('afterend', FALLBACK);
  img.remove();
}, true);

function act(name, el) {
  switch (name) {
    case 'close': closeDrawer(); break;
    case 'close-dialog': el.closest('dialog')?.close(); break;
    case 'login-checkout': startLogin(true); break;
    case 'pay': placeOrder(); break;
    case 'addr': askAddress(); break;
    case 'orders': closeMenu(); openDrawer('orders'); break;
    case 'logout': logout(); break;
    case 'otp-back': clearInterval(resendTimer); showStep('stepPhone'); $('#phoneInput').focus(); break;
    case 'resend': sendOtp(); otpBoxes[0].focus(); break;
    case 'credits': $('#creditsDialog').showModal(); break;
    case 'geo': detectAddress(); break;
    case 'pay-now': payNow(); break;
    case 'cancel-order': cancelOrder(); break;
    case 'more': showMore(); break;
    case 'home': goHome(); break;
    case 'free-rules': showFreeRules(); break;
    case 'remove-out': removeOutOfStock(); break;
    case 'write-list': openList(); break;
    case 'read-list': readList(); break;
    case 'list-back': showListStep('write'); $('#listText').focus(); break;
    case 'list-add': addListToCart(); break;
    case 'save-list': saveMonthly(); break;
    case 'use-list': useMonthly(); break;
    case 'deal-close':
      dealClosed = true;
      session$.set('krip.dealClosed', '1');
      $('#dealBar').hidden = true;
      layoutVars();
      break;
  }
}

/** Where an added product's picture starts its flight to the cart (motion.js). */
function flightSource(btn) {
  const box = btn.closest('.card, .line')?.querySelector('.card-media, .mini');
  const img = box?.querySelector('img');
  return box ? { rect: box.getBoundingClientRect(), src: img?.currentSrc || img?.src || '' } : null;
}

document.addEventListener('click', e => {
  if (!e.target.closest('.acct')) closeMenu();
  const t = e.target.closest('button, a');
  if (!t) return;
  const d = t.dataset;
  if (d.inc) change(d.inc, 1, flightSource(t));
  else if (d.dec) change(d.dec, -1);
  else if (d.rail) {
    const rail = t.closest('.shelf').querySelector('.rail');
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
  else if (d.tip !== undefined) { tip = +d.tip; renderAll(); }
  else if (d.drop !== undefined) { dropOff = d.drop; store.set('krip.dropOff', dropOff); renderCart(); }
  else if (d.cash !== undefined) { cashFor = +d.cash; renderCart(); }
  else if (d.reorder) reorder(d.reorder);
  else if (d.track) showTracking(d.track);
  else if (d.act) act(d.act, t);
  else if (t.id === 'cartBtn' || t.id === 'cartBar') openDrawer('cart');
  else if (t.id === 'accountBtn') (user() ? toggleMenu() : startLogin());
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
  closeMenu();
  if (!document.querySelector('dialog[open]')) closeDrawer();
});
let searchTimer;
$('#search').addEventListener('input', e => {
  syncSearchHint();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => runSearch(e.target.value), 120); // wait for a pause in typing
});
$('#sort').addEventListener('change', e => { sortBy = e.target.value; renderListing(); });
document.addEventListener('input', e => {
  if (e.target.id !== 'riderNote') return;
  riderNote = e.target.value.slice(0, 140);
  store.set('krip.riderNote', riderNote);
});
document.addEventListener('change', e => {
  const d = e.target.dataset;
  if (d.lr !== undefined) { listRows[+d.lr].on = e.target.checked; renderListRows(); return; }
  if (d.lrpick !== undefined) { listRows[+d.lrpick].pick = +e.target.value; renderListRows(); return; }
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
renderView();
renderHeader();
renderCartSummary();
setupVoice();
setInterval(rotateHint, 2600);

(async () => {
  if (ONLINE) {
    try {
      CONFIG = await api('/api/config');
      OUT = new Set(CONFIG.outOfStock || []);
      if (OUT.size) refreshControls();
    } catch { /* browsing still works; ordering shows a clear message */ }
    setInterval(() => { if (!document.hidden) refreshStock(); }, 120000);
    renderStoreLine();
    renderDealBar();
    layoutVars();
    refreshQuote();
    if ($('#drawer').classList.contains('open')) renderDrawer();
  }
  await (window.kripIntro || Promise.resolve()); // let the opening animation finish first
  // First visit: ask for the address once and try to detect it (the browser asks the customer's permission).
  if (!addressReady() && !store.get('krip.locAsked', false)) {
    store.set('krip.locAsked', true);
    askAddress({ detect: true });
  }
})();
