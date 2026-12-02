// KRIP — quick-commerce storefront for Madhuram Super Market.
// Delivery charges, orders, payment and tracking come from the KRIP server (server/). The browser never sees the
// store fee or courier costs. Customer login is still simulated (the OTP is shown on screen; no SMS is sent).

// The catalogue is built from the store's spreadsheets by tools/build_products.py (data/products.js).
const CATALOG = window.KRIP_CATALOG || { departments: [], products: [] };
const DEPTS = CATALOG.departments;                 // { id, name, short }
const deptById = Object.fromEntries(DEPTS.map(d => [d.id, d]));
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
/** Icons come from icons.js (one consistent line style). */
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const FALLBACK = `<span class="img-fallback" aria-hidden="true">${icon('box')}</span>`;
// Product images are links from the store's product list; most live on other websites. If one fails to load,
// a neutral placeholder takes its place (see the 'error' listener below).
const photo = (p, alt = p.name) => (p.img
  ? `<img data-ph src="${esc(p.img)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
  : FALLBACK);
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
let tab = 'all';
let query = '';
let sortBy = 'rel';
let tip = 0;
let drawerMode = 'cart';                      // cart | orders | track
let pendingCheckout = false;

const user = () => (session && users[session] ? { phone: session, ...users[session] } : null);
const fmtPhone = p => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;
// The detected street often already names the area; don't repeat it.
const withArea = (line, a) => (!a ? line : !line ? a.name : line.toLowerCase().includes(a.name.toLowerCase()) ? line : `${line}, ${a.name}`);
const fullAddress = () => (area ? [withArea(addrLine, area), `Chennai ${addrPin}`.trim()].join(', ') : '');
const addressReady = () => !!(area && addrLine && /^6\d{5}$/.test(addrPin));
// Same rule as the server: about 10 min packing + 3 min per road km, rounded up to 5 minutes.
const etaMins = (a = area) => (a ? Math.max(10, Math.ceil((10 + a.km * 3) / 5) * 5) : null);
const fmtEta = m => (m < 60 ? `${m} mins` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const zoneLabel = a => (a.insideGcc ? `${a.zone} · Ward ${a.ward}` : 'Near Chennai');

// ---------- Products ----------
function control(p) {
  const q = cart[p.id] || 0;
  const id = esc(p.id);
  const unit = p.kg ? '250 g' : 'one';
  return q
    ? `<div class="stepper${p.kg ? ' wide' : ''}">
        <button type="button" data-dec="${id}" aria-label="Remove ${unit} of ${esc(p.name)}">${icon('minus')}</button>
        <span>${qtyText(p, q)}</span>
        <button type="button" data-inc="${id}" aria-label="Add ${unit} more of ${esc(p.name)}">${icon('plus')}</button>
      </div>`
    : `<button type="button" class="add" data-inc="${id}" aria-label="Add ${esc(p.name)} to cart">Add</button>`;
}

function card(p) {
  const off = pct(p);
  return `
    <article class="card">
      <div class="card-media">${photo(p)}${off >= 5 ? `<span class="tag-off">${off}% off</span>` : ''}</div>
      <p class="card-size">${esc(p.size)}</p>
      <h4 class="card-name">${esc(p.name)}</h4>
      <div class="card-foot">
        <div class="price"><b>${inr(p.price)}${p.kg ? '<small> /kg</small>' : ''}</b>${p.mrp > p.price ? `<s>${inr(p.mrp)}</s>` : ''}</div>
        <div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div>
      </div>
    </article>`;
}

const deptCounts = {};
PRODUCTS.forEach(p => { deptCounts[p.dept] = (deptCounts[p.dept] || 0) + 1; });

function renderTabs() {
  $('#tabs').innerHTML = [{ id: 'all', short: 'All' }, ...DEPTS]
    .map(d => `<button type="button" class="tab" data-tab="${d.id}">${esc(d.short)}</button>`).join('');
  $('#sideNav').innerHTML = [{ id: 'all', name: 'All products' }, ...DEPTS]
    .map(d => `<button type="button" class="side-link" data-tab="${d.id}"><span>${esc(d.name)}</span>
      <span>${(d.id === 'all' ? PRODUCTS.length : deptCounts[d.id] || 0).toLocaleString('en-IN')}</span></button>`).join('');
  $('#ftrCats').innerHTML = DEPTS.map(d => `<button type="button" data-tab="${d.id}">${esc(d.name)}</button>`).join('');
}

function renderHome() {
  const byDept = Object.fromEntries(DEPTS.map(d => [d.id, []]));
  PRODUCTS.forEach(p => byDept[p.dept].push(p)); // catalogue order: products with photos first

  // Department tiles: name and size first; one real product photo when it loads (removed if it fails).
  $('#catGrid').innerHTML = DEPTS.map(d => {
    const pic = byDept[d.id].find(p => p.img);
    return `
      <button type="button" class="tile" data-tab="${d.id}">
        <span class="tile-text"><span class="tile-name">${esc(d.name)}</span><span class="tile-count">${plural(byDept[d.id].length, 'item')}</span></span>
        ${pic ? `<span class="tile-pic">${photo(pic, '')}</span>` : ''}
      </button>`;
  }).join('');

  const shelf = (title, list, tabId, total) => `
    <section class="shelf" aria-label="${esc(title)}">
      <div class="block-head">
        <h2>${esc(title)}${total ? `<span class="count">${total.toLocaleString('en-IN')}</span>` : ''}</h2>
        <div class="head-actions">
          <button type="button" class="rail-btn" data-rail="-1" aria-label="Scroll ${esc(title)} back">${icon('chevron-left', 'ic-sm')}</button>
          <button type="button" class="rail-btn" data-rail="1" aria-label="Scroll ${esc(title)} forward">${icon('chevron-right', 'ic-sm')}</button>
          ${tabId ? `<button type="button" class="text-btn see-all" data-tab="${tabId}">See all${icon('chevron-right', 'ic-sm')}</button>` : ''}
        </div>
      </div>
      <div class="rail">${list.map(card).join('')}</div>
    </section>`;
  const offers = PRODUCTS.filter(p => p.img && pct(p) >= 10).sort((a, b) => pct(b) - pct(a)).slice(0, 12);
  $('#shelves').innerHTML = (offers.length ? shelf('Offers', offers) : '') +
    DEPTS.map(d => shelf(d.name, byDept[d.id].slice(0, 12), d.id, byDept[d.id].length)).join('');
}

function renderStoreLine() {
  const t = CONFIG.freeDeliveryThreshold;
  const pay = CONFIG.payments.online ? 'Pay online or cash on delivery.' : 'Cash on delivery.';
  $('#storeLine span').innerHTML = `<b>${esc(CONFIG.store.name || 'Madhuram Super Market')}</b>, Manapakkam Main Road. Delivered across Chennai by bike. ${pay}` +
    (t ? ` <span class="free-note">Free delivery on orders of ${inr(t)} or more.</span>` : '');
}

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

let listed = [];  // products in the current department / search listing
let shown = 0;    // how many of them are on screen

function renderListing() {
  const q = query.trim();
  let list = q ? searchProducts(q) : PRODUCTS;
  if (tab !== 'all') list = list.filter(p => p.dept === tab);
  if (sortBy !== 'rel') {
    list = [...list];
    if (sortBy === 'low') list.sort((a, b) => a.price - b.price);
    if (sortBy === 'high') list.sort((a, b) => b.price - a.price);
    if (sortBy === 'off') list.sort((a, b) => pct(b) - pct(a));
  }
  listed = list;
  shown = Math.min(PAGE, list.length);
  const where = tab === 'all' ? '' : ` in ${deptById[tab].name}`;
  $('#listTitle').textContent = q ? `Results for “${q}”${where}` : deptById[tab]?.name || 'All products';
  $('#listCount').textContent = plural(list.length, 'product');
  $('#grid').innerHTML = list.slice(0, shown).map(card).join('');
  $('#empty').hidden = list.length > 0;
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
  $('#home').hidden = listing;
  $('#listing').hidden = !listing;
  if (listing) renderListing();
  $$('.tab, .side-link').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

function setTab(id) {
  tab = id;
  renderView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $(`.tab[data-tab="${id}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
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

function change(id, delta) {
  const p = byId[id];
  if (!p) return;
  const q = (cart[id] || 0) + delta;
  if (q > p.max) return toast(`You can add up to ${qtyText(p, p.max)} of this item`);
  if (q <= 0) delete cart[id];
  else cart[id] = q;
  saveCart();
  renderAll();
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
  $('#cartLabel').innerHTML = t.count ? `${plural(t.count, 'item')}<small>${inr(t.total)}</small>` : 'Cart';
  $('#cartBtn').setAttribute('aria-label', t.count ? `Open cart, ${plural(t.count, 'item')}, ${inr(t.total)}` : 'Open cart');
  $('#cartBar').hidden = !t.count;
  $('#cbThumbs').innerHTML = t.items.slice(0, 3).map(({ p }) => `<span>${photo(p, '')}</span>`).join('');
  $('#cbInfo').textContent = `${plural(t.count, 'item')} · ${inr(t.total)}`;
}

function renderAll() {
  renderCartSummary();
  refreshControls();
  refreshQuote();
  if ($('#drawer').classList.contains('open') && drawerMode === 'cart') renderCart();
}

// ---------- Drawer ----------
let lastFocus = null;

function openDrawer(mode = 'cart') {
  drawerMode = mode;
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

function emptyPanel(iconName, title, text, action = 'Browse products') {
  return `<div class="empty-panel">${icon(iconName, 'ic-xl')}<h3>${title}</h3><p>${text}</p>
    <button type="button" class="btn btn-primary" data-act="close">${action}</button></div>`;
}

function renderCart() {
  $('#drawerTitle').textContent = 'Cart';
  const t = totals();
  const body = $('#drawerBody');
  const foot = $('#drawerFoot');
  delete body.dataset.track;

  if (!t.count) {
    body.innerHTML = emptyPanel('bag', 'Your cart is empty', 'Add products to see the delivery time and charge.');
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
    : q.free ? `<span><s>${inr(q.paidDelivery)}</s><span class="free">Free</span></span>` : inr(q.deliveryCharge);
  const online = CONFIG.payments.online;
  if (!online) payMethod = 'cod';

  body.innerHTML = `
    ${saved > 0 ? `<p class="saving">You save ${inr(saved)} on this order</p>` : ''}
    <section class="sec">
      <div class="eta">${icon('clock')}
        <div><b>${area ? `Delivery in about ${fmtEta(etaMins())}` : 'Add an address to see the delivery time'}</b><small>${plural(t.count, 'item')}</small></div>
      </div>
      ${t.items.map(({ p, qty }) => `
        <div class="line">
          <div class="mini">${photo(p)}</div>
          <div class="line-info"><p>${esc(p.name)}</p><small>${p.kg ? `${inr(p.price)} per kg` : esc(p.size)}</small></div>
          <div class="line-r">
            <div class="ctl" data-ctl="${esc(p.id)}">${control(p)}</div>
            <div class="line-price">${p.mrp > p.price ? `<s>${inr(lineTotal(p, qty, p.mrp))}</s>` : ''}${inr(lineTotal(p, qty))}</div>
          </div>
        </div>`).join('')}
      <button type="button" class="add-more" data-act="close">${icon('plus', 'ic-sm')}Add more items</button>
    </section>
    ${need !== null && need > 0 && threshold ? `
      <section class="sec hint">
        <p class="progress-note">Add items worth <b>${inr(need)}</b> more for free delivery</p>
        <div class="bar"><i style="width:${Math.min(100, (t.subtotal / threshold) * 100)}%"></i></div>
      </section>` : ''}
    <section class="sec">
      <h3 class="sec-title">Tip your delivery partner</h3>
      <div class="chips">${[0, 10, 20, 30, 50].map(v =>
        `<button type="button" class="chip ${tip === v ? 'on' : ''}" data-tip="${v}" aria-pressed="${tip === v}">${v ? '₹' + v : 'No tip'}</button>`).join('')}</div>
    </section>
    <section class="sec bill">
      <h3 class="sec-title">Bill details</h3>
      <div class="bill-row"><span>Item total</span><span>${t.mrp > t.subtotal ? `<s>${inr(t.mrp)}</s>` : ''}${inr(t.subtotal)}</span></div>
      <div class="bill-row"><span>Delivery charge</span>${deliveryCell}</div>
      ${t.tip ? `<div class="bill-row"><span>Delivery partner tip</span><span>${inr(t.tip)}</span></div>` : ''}
      <div class="bill-row total"><span>To pay</span><span>${inr(t.total)}</span></div>
      ${quoteError ? `<p class="bill-note err">${esc(quoteError)}</p>` : q ? '' : '<p class="bill-note">The delivery charge is added once you choose your area.</p>'}
    </section>
    <section class="sec">
      <h3 class="sec-title">Payment</h3>
      ${online ? `
        <label class="pay-opt"><input type="radio" name="pay" value="online" ${payMethod === 'online' ? 'checked' : ''}>
          ${icon('card')}<span><b>Pay online</b><small>UPI, cards or net banking</small></span></label>
        <label class="pay-opt"><input type="radio" name="pay" value="cod" ${payMethod === 'cod' ? 'checked' : ''}>
          ${icon('cash')}<span><b>Cash on delivery</b><small>Pay the rider by cash or UPI</small></span></label>`
      : '<p class="muted">Cash on delivery. Pay the rider when your order arrives.</p>'}
    </section>`;

  let btn;
  if (!user()) btn = '<button type="button" class="pay-cta pay center" data-act="login-checkout">Log in to continue</button>';
  else if (!addressReady()) btn = '<button type="button" class="pay-cta pay center" data-act="addr">Add delivery address</button>';
  else if (!ONLINE) btn = '<button type="button" class="pay-cta pay center" disabled>Ordering is offline</button>';
  else if (!q) btn = `<button type="button" class="pay-cta pay center" disabled>${quoteError ? 'Delivery unavailable' : 'Calculating delivery…'}</button>`;
  else btn = `<button type="button" class="pay-cta pay" data-act="pay"><span>${inr(t.total)}<small>Total</small></span><span>${payMethod === 'online' ? 'Pay and place order' : 'Place order'}</span></button>`;

  foot.innerHTML = `
    <div class="deliver-to">${icon('pin')}
      <div><small>Delivering to</small><p>${addressReady() ? esc(fullAddress()) : 'No delivery address yet'}</p></div>
      <button type="button" class="text-btn" data-act="addr">${addressReady() ? 'Change' : 'Add'}</button>
    </div>
    ${btn}`;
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
      },
    });
    myOrders = [{ id: res.order.id, token: res.token }, ...myOrders.filter(o => o.id !== res.order.id)].slice(0, 30);
    store.set('krip.myOrders', myOrders);
    cart = {};
    tip = 0;
    quote = null;
    saveCart();
    renderCartSummary();
    refreshControls();
    showTracking(res.order.id);
    if (res.payment) await payOnline(res.order.id, res.payment);
  } catch (e) {
    if (e.status === 409) quote = null; // prices changed: fetch a fresh quote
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
      name: CONFIG.store.name || 'KRIP', description: `Order ${orderId}`,
      prefill: { name: u.name, contact: u.phone, email: u.email || undefined },
      theme: { color: '#4c1d95' },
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
      <div class="bill-row"><span>Delivery charge</span><span>${o.deliveryFree ? '<span class="free">Free</span>' : inr(o.deliveryCharge)}</span></div>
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
  const empty = emptyPanel('receipt', 'No orders yet', 'Orders you place on this device appear here.');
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
          <button type="button" class="btn btn-secondary btn-sm" data-reorder="${esc(o.id)}">Reorder</button>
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
  $('#accountLabel').textContent = u ? u.name.split(' ')[0] : 'Log in';
  $('#accountBtn').setAttribute('aria-label', u ? 'Account menu' : 'Log in');
  if (u) {
    $('#acctName').textContent = `Hi, ${u.name}`;
    $('#acctPhone').textContent = fmtPhone(u.phone);
  }
  $('#locEta').textContent = area ? `Delivery in ${fmtEta(etaMins())}` : 'Set delivery address';
  $('#address').textContent = area ? withArea(addrLine, area) : 'Chennai';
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
  toast('Delivery address saved');
  refreshQuote();
  if ($('#drawer').classList.contains('open') && drawerMode === 'cart') renderCart();
});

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
  const decorative = img.closest('.tile-pic'); // a department tile simply drops its photo
  if (decorative) { decorative.remove(); return; }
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
  }
}

document.addEventListener('click', e => {
  if (!e.target.closest('.acct')) closeMenu();
  const t = e.target.closest('button, a');
  if (!t) return;
  const d = t.dataset;
  if (d.inc) change(d.inc, 1);
  else if (d.dec) change(d.dec, -1);
  else if (d.rail) {
    const rail = t.closest('.shelf').querySelector('.rail');
    rail.scrollBy({ left: Number(d.rail) * rail.clientWidth * 0.9, behavior: 'smooth' });
  }
  else if (d.tab) {
    e.preventDefault();
    closeDrawer();
    query = '';
    $('#search').value = '';
    setTab(d.tab);
  }
  else if (d.tip !== undefined) { tip = +d.tip; renderAll(); }
  else if (d.reorder) reorder(d.reorder);
  else if (d.track) showTracking(d.track);
  else if (d.act) act(d.act, t);
  else if (t.id === 'cartBtn' || t.id === 'cartBar') openDrawer('cart');
  else if (t.id === 'accountBtn') (user() ? toggleMenu() : startLogin());
  else if (t.id === 'locationBtn') askAddress();
  else if (t.id === 'logo') { e.preventDefault(); query = ''; $('#search').value = ''; setTab('all'); }
});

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
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { query = e.target.value; renderView(); }, 120); // wait for a pause in typing
});
$('#sort').addEventListener('change', e => { sortBy = e.target.value; renderListing(); });
document.addEventListener('change', e => {
  if (e.target.name !== 'pay') return;
  payMethod = e.target.value;
  store.set('krip.payMethod', payMethod);
  renderAll();
});

// ---------- Init ----------
renderTabs();
renderHome();
renderView();
renderHeader();
renderCartSummary();

(async () => {
  if (ONLINE) {
    try {
      CONFIG = await api('/api/config');
    } catch { /* browsing still works; ordering shows a clear message */ }
    renderStoreLine();
    refreshQuote();
    if ($('#drawer').classList.contains('open')) renderDrawer();
  }
  // First visit: ask for the address once and try to detect it (the browser asks the customer's permission).
  if (!addressReady() && !store.get('krip.locAsked', false)) {
    store.set('krip.locAsked', true);
    askAddress({ detect: true });
  }
})();
