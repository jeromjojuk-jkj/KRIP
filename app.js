// KRIP — quick commerce demo. Front-end only: the cart, login and orders live in localStorage.
// Login is simulated (the OTP is shown on screen, no SMS is sent); a real store needs a backend.

const CATEGORIES = [
  { id: 'fruits',  name: 'Fruits & Vegetables',   short: 'Fresh',         emoji: '🥦', hero: 5,  tint: '#eaf6e3' },
  { id: 'dairy',   name: 'Dairy, Bread & Eggs',   short: 'Dairy & Bread', emoji: '🥛', hero: 9,  tint: '#fdf4dc' },
  { id: 'snacks',  name: 'Snacks & Munchies',     short: 'Snacks',        emoji: '🍿', hero: 12, tint: '#fde9e7' },
  { id: 'drinks',  name: 'Cold Drinks & Juices',  short: 'Drinks',        emoji: '🥤', hero: 17, tint: '#e4f0fd' },
  { id: 'staples', name: 'Atta, Rice & Dal',      short: 'Staples',       emoji: '🌾', hero: 21, tint: '#f5eee2' },
  { id: 'instant', name: 'Instant & Frozen Food', short: 'Instant Food',  emoji: '🍜', hero: 23, tint: '#fff0e1' },
  { id: 'sweets',  name: 'Sweet Cravings',        short: 'Sweets',        emoji: '🍫', hero: 27, tint: '#f8e8f4' },
  { id: 'care',    name: 'Personal Care',         short: 'Personal Care', emoji: '🧴', hero: 29, tint: '#ede9fc' },
  { id: 'home',    name: 'Cleaning Essentials',   short: 'Home',          emoji: '🧽', hero: 34, tint: '#e3f5f2' },
];

// [id, name, unit, price, mrp, category, emoji fallback]
const PRODUCTS = [
  [1, 'Banana Robusta', '6 pcs (approx 1kg)', 49, 65, 'fruits', '🍌'],
  [2, 'Shimla Apple', '4 pcs (approx 600g)', 129, 160, 'fruits', '🍎'],
  [3, 'Fresh Tomato', '500 g', 24, 32, 'fruits', '🍅'],
  [4, 'Onion', '1 kg', 39, 50, 'fruits', '🧅'],
  [5, 'Strawberry Box', '200 g', 99, 140, 'fruits', '🍓'],
  [6, 'Avocado Hass', '1 pc', 119, 149, 'fruits', '🥑'],
  [7, 'Toned Milk', '500 ml', 28, 28, 'dairy', '🥛'],
  [8, 'Brown Bread', '400 g', 45, 50, 'dairy', '🍞'],
  [9, 'Farm Eggs', '6 pcs', 54, 66, 'dairy', '🥚'],
  [10, 'Salted Butter', '100 g', 58, 60, 'dairy', '🧈'],
  [11, 'Cheese Slices', '10 slices', 140, 165, 'dairy', '🧀'],
  [12, 'Masala Chips', '52 g', 20, 20, 'snacks', '🥔'],
  [13, 'Butter Popcorn', '90 g', 45, 55, 'snacks', '🍿'],
  [14, 'Salted Peanuts', '200 g', 60, 75, 'snacks', '🥜'],
  [15, 'Cream Biscuits', '120 g', 30, 35, 'snacks', '🍪'],
  [16, 'Cola Can', '300 ml', 40, 40, 'drinks', '🥤'],
  [17, 'Orange Juice', '1 L', 110, 135, 'drinks', '🧃'],
  [18, 'Cold Coffee', '200 ml', 55, 65, 'drinks', '🧋'],
  [19, 'Coconut Water', '200 ml', 49, 60, 'drinks', '🥥'],
  [20, 'Whole Wheat Atta', '5 kg', 249, 310, 'staples', '🌾'],
  [21, 'Basmati Rice', '1 kg', 139, 185, 'staples', '🍚'],
  [22, 'Toor Dal', '1 kg', 165, 199, 'staples', '🫘'],
  [23, 'Instant Noodles', 'Pack of 4', 56, 60, 'instant', '🍜'],
  [24, 'Frozen Pizza', '300 g', 179, 220, 'instant', '🍕'],
  [25, 'Ready-to-eat Curry', '300 g', 95, 120, 'instant', '🍛'],
  [26, 'Milk Chocolate', '50 g', 50, 50, 'sweets', '🍫'],
  [27, 'Vanilla Ice Cream', '700 ml', 199, 260, 'sweets', '🍨'],
  [28, 'Gummy Bears', '100 g', 65, 80, 'sweets', '🍬'],
  [29, 'Herbal Shampoo', '180 ml', 145, 190, 'care', '🧴'],
  [30, 'Toothpaste', '150 g', 89, 105, 'care', '🪥'],
  [31, 'Hand Wash Refill', '750 ml', 99, 135, 'care', '🧼'],
  [32, 'Dishwash Liquid', '500 ml', 105, 125, 'home', '🧽'],
  [33, 'Floor Cleaner', '1 L', 179, 219, 'home', '🧹'],
  [34, 'Tissue Roll', 'Pack of 4', 120, 160, 'home', '🧻'],
].map(([id, name, unit, price, mrp, cat, emoji]) =>
  ({ id, name, unit, price, mrp, cat, emoji, img: `assets/products/${id}.jpg` }));

const byId = Object.fromEntries(PRODUCTS.map(p => [p.id, p]));
const catById = Object.fromEntries(CATEGORIES.map(c => [c.id, c]));
const MAX_QTY = 10;

// Delivery areas and pricing come from data/Chennai_Delivery_Estimates.xlsx (built by tools/build_areas.py).
const DELIVERY = window.CHENNAI_DELIVERY || { store: {}, pricingDefaults: {}, areas: [] };
const AREAS = DELIVERY.areas;
const areaById = new Map(AREAS.map(a => [a.id, a]));
// Owner settings (free-delivery threshold — off by default — store fee, ₹/km, courier minimum).
// The store fee is folded into the one "Delivery charge" customers see; it is never shown on its own.
const PRICING = KripPricing.settings(DELIVERY.pricingDefaults);

// ---------- Helpers ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const inr = n => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = p => Math.round((1 - p.price / p.mrp) * 100);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const photo = (p, alt = p.name) => `<img src="${p.img}" alt="${esc(alt)}" loading="lazy" data-emoji="${p.emoji}">`;
const ICON = {
  bolt: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>',
};

// ---------- State ----------
let cart = store.get('krip.cart', {});        // { productId: qty }
let area = areaById.get(store.get('krip.area', null)) || null;          // chosen Chennai locality
let addrLine = store.get('krip.addrLine', store.get('krip.addr', ''));  // house / street (older versions kept one free-text address)
let users = store.get('krip.users', {});      // { phone: { name, email, joined } }
let session = store.get('krip.session', null); // logged-in phone number
let tab = 'all';
let query = '';
let sortBy = 'rel';
let tip = 0;
let drawerMode = 'cart';                      // cart | orders | track
let pendingCheckout = false;

const user = () => (session && users[session] ? { phone: session, ...users[session] } : null);
const ordersKey = () => 'krip.orders.' + session;
const fmtPhone = p => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;
const fullAddress = () => (area ? [addrLine, area.name, 'Chennai'].filter(Boolean).join(', ') : '');
const addressReady = () => !!(area && addrLine);
const etaMins = (a = area) => (a ? KripPricing.etaMinutes(a.km) : null);
const fmtEta = m => (m < 60 ? `${m} mins` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const zoneLabel = a => (a.insideGcc ? `${a.zone} · Ward ${a.ward}` : 'Near Chennai');

// ---------- Products ----------
function control(p) {
  const q = cart[p.id] || 0;
  return q
    ? `<div class="stepper"><button type="button" data-dec="${p.id}" aria-label="Remove one ${esc(p.name)}">−</button><span>${q}</span><button type="button" data-inc="${p.id}" aria-label="Add one more ${esc(p.name)}">+</button></div>`
    : `<button type="button" class="add" data-inc="${p.id}" aria-label="Add ${esc(p.name)} to cart">ADD</button>`;
}

function card(p) {
  const off = pct(p);
  return `
    <article class="card">
      <div class="pimg">
        ${photo(p)}
        ${off > 0 ? `<span class="off">${off}% OFF</span>` : ''}
        <div class="ctl" data-ctl="${p.id}">${control(p)}</div>
      </div>
      <div class="pinfo">
        <div class="prow"><b>${inr(p.price)}</b>${p.mrp > p.price ? `<s>${inr(p.mrp)}</s>` : ''}</div>
        <h4>${p.name}</h4>
        <div class="unit">${p.unit}</div>
      </div>
    </article>`;
}

function renderTabs() {
  $('#tabs').innerHTML = [{ id: 'all', short: 'All' }, ...CATEGORIES]
    .map(c => `<button type="button" class="tab" data-tab="${c.id}">${c.short}</button>`).join('');
  $('#ftrCats').innerHTML = CATEGORIES
    .map(c => `<button type="button" data-tab="${c.id}">${c.name}</button>`).join('');
}

function renderHome() {
  $('#catGrid').innerHTML = CATEGORIES.map(c => `
    <button type="button" class="tile" data-tab="${c.id}" style="--tint:${c.tint}">
      <span class="tile-img">${photo(byId[c.hero], '')}</span>
      <span class="tile-name">${c.name}</span>
    </button>`).join('');

  const shelf = (title, list, tabId) => `
    <section class="shelf">
      <div class="shelf-head"><h2>${title}</h2>${tabId ? `<button type="button" class="see-all" data-tab="${tabId}">See all ›</button>` : ''}</div>
      <div class="rail">${list.map(card).join('')}</div>
    </section>`;
  const deals = [...PRODUCTS].sort((a, b) => pct(b) - pct(a)).slice(0, 10);
  $('#shelves').innerHTML = shelf('Top deals for you', deals) +
    CATEGORIES.map(c => shelf(c.name, PRODUCTS.filter(p => p.cat === c.id), c.id)).join('');
}

function renderListing() {
  const q = query.trim().toLowerCase();
  const list = PRODUCTS.filter(p => (tab === 'all' || p.cat === tab) &&
    (!q || p.name.toLowerCase().includes(q) || catById[p.cat].name.toLowerCase().includes(q)));
  if (sortBy === 'low') list.sort((a, b) => a.price - b.price);
  if (sortBy === 'high') list.sort((a, b) => b.price - a.price);
  if (sortBy === 'off') list.sort((a, b) => pct(b) - pct(a));

  const where = tab === 'all' ? '' : ` in ${catById[tab].short}`;
  $('#listTitle').textContent = q ? `Results for “${query.trim()}”${where}` : catById[tab].name;
  $('#listCount').textContent = plural(list.length, 'item');
  $('#grid').innerHTML = list.map(card).join('');
  $('#empty').hidden = list.length > 0;
}

function renderView() {
  const listing = !!query.trim() || tab !== 'all';
  $('#home').hidden = listing;
  $('#listing').hidden = !listing;
  if (listing) renderListing();
  $$('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

function setTab(id) {
  tab = id;
  renderView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $(`.tab[data-tab="${id}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}

// ---------- Cart ----------
function totals() {
  const items = Object.entries(cart).map(([id, qty]) => ({ p: byId[id], qty })).filter(x => x.p);
  const count = items.reduce((s, x) => s + x.qty, 0);
  const subtotal = items.reduce((s, x) => s + x.p.price * x.qty, 0);
  const mrp = items.reduce((s, x) => s + x.p.mrp * x.qty, 0);
  // One delivery charge = courier estimate + store fee (or ₹0 under the owner's free-delivery rule).
  const quote = count && area ? KripPricing.deliveryQuote({ km: area.km, merchandise: subtotal }, PRICING) : null;
  const delivery = quote ? quote.deliveryCharge : 0;
  const tipAmt = count ? tip : 0;
  return { items, count, subtotal, mrp, quote, delivery, tip: tipAmt, total: KripPricing.round2(subtotal + delivery + tipAmt) };
}

function change(id, delta) {
  const q = (cart[id] || 0) + delta;
  if (q > MAX_QTY) return toast(`You can add up to ${MAX_QTY} of this item`);
  if (q <= 0) delete cart[id];
  else cart[id] = q;
  store.set('krip.cart', cart);
  renderAll();
}

function refreshControls() {
  $$('[data-ctl]').forEach(el => { el.innerHTML = control(byId[el.dataset.ctl]); });
}

function renderCartSummary() {
  const t = totals();
  $('#cartCount').hidden = !t.count;
  $('#cartCount').textContent = t.count;
  $('#cartBar').hidden = !t.count;
  $('#cbThumbs').innerHTML = t.items.slice(0, 3).map(({ p }) => `<span>${photo(p, '')}</span>`).join('');
  $('#cbInfo').textContent = `${plural(t.count, 'item')} · ${inr(t.total)}`;
}

function renderAll() {
  renderCartSummary();
  refreshControls();
  if ($('#drawer').classList.contains('open')) renderDrawer();
}

// ---------- Drawer ----------
function openDrawer(mode = 'cart') {
  drawerMode = mode;
  renderDrawer();
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#overlay').hidden = false;
  document.body.classList.add('lock');
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#overlay').hidden = true;
  document.body.classList.remove('lock');
}

function renderDrawer() {
  if (drawerMode === 'orders') renderOrders();
  else if (drawerMode === 'cart') renderCart();
  // 'track' is drawn once by placeOrder and animates itself
}

function renderCart() {
  $('#drawerTitle').textContent = 'Your Cart';
  const t = totals();
  const body = $('#drawerBody');
  const foot = $('#drawerFoot');

  if (!t.count) {
    body.innerHTML = `
      <div class="empty-cart">
        <div class="ec-icon">🛒</div>
        <h3>Your cart is empty</h3>
        <p>Add items from the store to get them delivered in minutes.</p>
        <button type="button" class="btn-pink" data-act="close">Start shopping</button>
      </div>`;
    foot.innerHTML = '';
    return;
  }

  const q = t.quote;
  const saved = KripPricing.round2(t.mrp - t.subtotal + (q && q.free ? q.paidDelivery : 0));
  const need = KripPricing.amountToFreeDelivery(t.subtotal, PRICING);
  const deliveryCell = !q
    ? '<button type="button" class="link-btn" data-act="addr">Add address</button>'
    : q.free ? `<s>${inr(q.paidDelivery)}</s><span class="free">FREE</span>` : inr(q.deliveryCharge);
  body.innerHTML = `
    ${saved > 0 ? `<div class="saved-strip">🎉 You're saving <b>${inr(saved)}</b> on this order</div>` : ''}
    <div class="box">
      <div class="eta-row">
        <span class="eta-ic">${ICON.bolt}</span>
        <div><b>${area ? `Delivery in ${fmtEta(etaMins())}` : 'Add your area to see the delivery time'}</b><small>Shipment of ${plural(t.count, 'item')}</small></div>
      </div>
      ${t.items.map(({ p, qty }) => `
        <div class="line">
          <div class="mini">${photo(p)}</div>
          <div class="info"><p>${p.name}</p><small>${p.unit}</small></div>
          <div class="line-r">
            <div class="ctl" data-ctl="${p.id}">${control(p)}</div>
            <div class="lp"><b>${inr(p.price * qty)}</b>${p.mrp > p.price ? `<s>${inr(p.mrp * qty)}</s>` : ''}</div>
          </div>
        </div>`).join('')}
      <button type="button" class="add-more" data-act="close">+ Add more items</button>
    </div>
    ${need !== null ? `
      <div class="hint">Add items worth <b>${inr(need)}</b> more to get <b>FREE delivery</b>
        <div class="meter"><i style="width:${Math.min(100, (t.subtotal / PRICING.freeDeliveryThreshold) * 100)}%"></i></div>
      </div>` : ''}
    <div class="box">
      <h4>Tip your delivery partner</h4>
      <div class="tips">${[0, 10, 20, 30, 50].map(v =>
        `<button type="button" class="tip ${tip === v ? 'on' : ''}" data-tip="${v}">${v ? '₹' + v : 'No tip'}</button>`).join('')}</div>
    </div>
    <div class="box bill">
      <h4>Bill summary</h4>
      <div class="bill-row"><span>Item total</span><span>${t.mrp > t.subtotal ? `<s>${inr(t.mrp)}</s>` : ''}${inr(t.subtotal)}</span></div>
      <div class="bill-row"><span>Delivery charge</span><span>${deliveryCell}</span></div>
      ${t.tip ? `<div class="bill-row"><span>Delivery partner tip</span><span>${inr(t.tip)}</span></div>` : ''}
      <div class="bill-row total"><span>To pay</span><span>${inr(t.total)}</span></div>
      ${q ? '' : '<p class="bill-note">The delivery charge is added once you choose your area.</p>'}
    </div>`;

  let btn;
  if (!user()) btn = `<button type="button" class="btn-pink pay center" data-act="login-checkout">Login to proceed</button>`;
  else if (!addressReady()) btn = `<button type="button" class="btn-pink pay center" data-act="addr">Add delivery address</button>`;
  else btn = `<button type="button" class="btn-pink pay" data-act="pay"><span>${inr(t.total)}<small>TOTAL</small></span><span>Place order ›</span></button>`;

  foot.innerHTML = `
    <div class="deliver-to">${ICON.pin}
      <div><small>Delivering to</small><p>${addressReady() ? esc(fullAddress()) : 'No delivery address yet'}</p></div>
      <button type="button" class="link-btn" data-act="addr">${addressReady() ? 'Change' : 'Add'}</button>
    </div>
    ${btn}`;
}

function placeOrder() {
  if (!user()) return startLogin(true);
  if (!addressReady()) return askAddress();
  const t = totals();
  if (!t.count || !t.quote) return;

  const q = t.quote;
  const order = {
    id: 'KR' + Date.now().toString().slice(-8),
    at: Date.now(),
    items: t.items.map(({ p, qty }) => ({ id: p.id, qty, price: p.price })),
    count: t.count,
    merchandise: t.subtotal,
    // Customers see delivery.charge only; the breakdown is for the shop's records.
    delivery: {
      charge: q.deliveryCharge, paidDelivery: q.paidDelivery, free: q.free, source: q.source,
      courierEstimate: q.courierCost, storeFee: q.storeFee, areaId: area.id, area: area.name, km: area.km,
    },
    tip: t.tip,
    total: t.total,
    address: fullAddress(),
    payment: 'cod',
  };
  store.set(ordersKey(), [order, ...store.get(ordersKey(), [])].slice(0, 50));

  cart = {};
  tip = 0;
  store.set('krip.cart', cart);
  renderCartSummary();
  refreshControls();

  drawerMode = 'track';
  const steps = ['Order confirmed', 'Packing your items', 'Rider picked up your order', 'Arriving at your door', 'Delivered 🎉'];
  $('#drawerTitle').textContent = 'Order placed';
  $('#drawerBody').innerHTML = `
    <div class="box track">
      <div class="track-hero">🛵</div>
      <h3>Order #${order.id}</h3>
      <small>${plural(order.count, 'item')} · ${inr(order.total)} · Cash on delivery</small>
      <div class="progress"><i id="prog"></i></div>
      <ul class="steps" id="steps">${steps.map(s => `<li><span class="dot">✓</span>${s}</li>`).join('')}</ul>
    </div>
    <div class="box"><div class="deliver-to">${ICON.pin}<div><small>Delivering to</small><p>${esc(order.address)}</p></div></div></div>`;
  $('#drawerFoot').innerHTML = `
    <button type="button" class="btn-ghost block" data-act="orders">View my orders</button>
    <button type="button" class="btn-pink block" data-act="close">Continue shopping</button>`;

  let i = 0;
  const tick = () => {
    if (drawerMode !== 'track') return;
    const lis = $$('#steps li');
    if (!lis.length) return;
    lis.forEach((li, k) => { li.className = k < i ? 'done' : k === i ? 'now' : ''; });
    $('#prog').style.width = (i / (steps.length - 1)) * 100 + '%';
    if (i === steps.length - 1) { lis[i].className = 'done'; return; }
    i++;
    setTimeout(tick, 1800);
  };
  tick();
}

function renderOrders() {
  $('#drawerTitle').textContent = 'My Orders';
  $('#drawerFoot').innerHTML = '';
  const list = session ? store.get(ordersKey(), []) : [];
  if (!list.length) {
    $('#drawerBody').innerHTML = `
      <div class="empty-cart">
        <div class="ec-icon">📦</div>
        <h3>No orders yet</h3>
        <p>Your past orders will show up here.</p>
        <button type="button" class="btn-pink" data-act="close">Start shopping</button>
      </div>`;
    return;
  }
  $('#drawerBody').innerHTML = list.map(o => {
    const items = o.items.filter(i => byId[i.id]);
    const when = new Date(o.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `
      <div class="box order">
        <div class="order-top">
          <div><b>Order #${esc(o.id)}</b><small>${when}</small></div>
          <span class="status">Delivered</span>
        </div>
        <div class="order-thumbs">
          ${items.slice(0, 5).map(i => `<span>${photo(byId[i.id])}</span>`).join('')}
          ${items.length > 5 ? `<span>+${items.length - 5}</span>` : ''}
        </div>
        <div class="order-bot">
          <span>${plural(o.count, 'item')} · <b>${inr(o.total)}</b></span>
          <button type="button" class="btn-outline-pink" data-reorder="${esc(o.id)}">Reorder</button>
        </div>
      </div>`;
  }).join('');
}

function reorder(id) {
  const o = store.get(ordersKey(), []).find(x => x.id === id);
  if (!o) return;
  o.items.forEach(i => { if (byId[i.id]) cart[i.id] = Math.min(MAX_QTY, (cart[i.id] || 0) + i.qty); });
  store.set('krip.cart', cart);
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
  toast(`Welcome, ${users[phone].name.split(' ')[0]}! You're logged in`);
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
  $('#locEta').textContent = area ? `Delivery in ${fmtEta(etaMins())}` : 'Select delivery area';
  $('#address').textContent = area ? [addrLine, area.name].filter(Boolean).join(', ') : 'Chennai';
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

// ---------- Delivery address (Chennai areas from the spreadsheet) ----------
const locDlg = $('#locDialog');
let pickedArea = null; // area chosen in the open dialog; saved on submit
let areaMatches = [];
let areaActive = -1;

const norm = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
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

function renderAreaQuote() {
  const box = $('#areaQuote');
  box.hidden = !pickedArea;
  if (!pickedArea) return;
  const q = KripPricing.deliveryQuote({ km: pickedArea.km, merchandise: totals().subtotal }, PRICING);
  box.innerHTML = `<b>${esc(pickedArea.name)}</b> <small>${esc(zoneLabel(pickedArea))}</small>
    <span>Delivery in about ${fmtEta(etaMins(pickedArea))} · Delivery charge ${q.free ? 'FREE' : inr(q.deliveryCharge)}</span>`;
}

function pickArea(a) {
  pickedArea = a;
  $('#areaInput').value = a.name;
  areaMatches = [];
  areaActive = -1;
  renderAreaList();
  renderAreaQuote();
  $('#locErr').textContent = '';
  $('#addrInput').focus();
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

function useMyLocation() {
  const err = $('#locErr');
  const label = $('#geoText');
  if (!navigator.geolocation) { err.textContent = 'Location is not available here. Please search for your area.'; return; }
  err.textContent = '';
  label.textContent = 'Finding your location…';
  navigator.geolocation.getCurrentPosition(pos => {
    label.textContent = 'Use my current location';
    const { area: a, km } = nearestArea(pos.coords.latitude, pos.coords.longitude);
    if (!a || km > 3) { err.textContent = "Sorry, we don't deliver to your location yet. Search for a nearby area instead."; return; }
    pickArea(a);
  }, () => {
    label.textContent = 'Use my current location';
    err.textContent = "Couldn't get your location. Please search for your area.";
  }, { timeout: 10000, maximumAge: 300000 });
}

function askAddress() {
  closeMenu();
  pickedArea = area;
  areaMatches = [];
  areaActive = -1;
  $('#areaInput').value = area ? area.name : '';
  $('#addrInput').value = addrLine;
  $('#locErr').textContent = '';
  renderAreaList();
  renderAreaQuote();
  if (!locDlg.open) locDlg.showModal();
  (area ? $('#addrInput') : $('#areaInput')).focus();
}

$('#locForm').addEventListener('submit', e => {
  e.preventDefault();
  const line = $('#addrInput').value.trim().replace(/\s+/g, ' ');
  if (!pickedArea) { $('#locErr').textContent = 'Please choose your area from the list'; $('#areaInput').focus(); return; }
  if (line.length < 5) { $('#locErr').textContent = 'Please enter your house / flat number and street'; $('#addrInput').focus(); return; }
  area = pickedArea;
  addrLine = line;
  store.set('krip.area', area.id);
  store.set('krip.addrLine', addrLine);
  locDlg.close();
  renderHeader();
  toast('Delivery address saved');
  if ($('#drawer').classList.contains('open')) renderDrawer();
});

// ---------- Photo credits ----------
function openCredits() {
  const credits = window.PHOTO_CREDITS || {};
  const rows = PRODUCTS.filter(p => credits[p.id]).map(p => {
    const c = credits[p.id];
    const license = c.license_url ? `<a href="${esc(c.license_url)}" target="_blank" rel="noopener">${esc(c.license)}</a>` : esc(c.license);
    return `<li>${photo(p, '')}<div><b>${p.name}</b><small>
      <a href="${esc(c.page)}" target="_blank" rel="noopener">${esc(c.title.replace(/^File:/, ''))}</a>
      by ${esc(c.author || 'unknown author')} · ${license}</small></div></li>`;
  }).join('');
  $('#creditsBody').innerHTML = rows
    ? `<p class="muted-sm">Product photos come from Wikimedia Commons and are used under the licenses listed below.</p><ul class="credit-list">${rows}</ul>`
    : '<p class="muted-sm">No photo credits available.</p>';
  $('#creditsDialog').showModal();
}

// ---------- Banner carousel ----------
function initCarousel() {
  const banners = $('#banners');
  const slides = $$('.slide', banners);
  const dots = $('#dots');
  let idx = 0;
  let paused = false;
  dots.innerHTML = slides.map((_, i) => `<button type="button" data-dot="${i}" aria-label="Show banner ${i + 1}"></button>`).join('');
  const mark = () => $$('button', dots).forEach((d, k) => d.classList.toggle('on', k === idx));
  window.goSlide = i => {
    idx = (i + slides.length) % slides.length;
    banners.scrollTo({ left: idx * banners.clientWidth, behavior: 'smooth' });
    mark();
  };
  banners.addEventListener('scroll', () => {
    const i = Math.round(banners.scrollLeft / banners.clientWidth);
    if (i !== idx) { idx = i; mark(); }
  }, { passive: true });
  banners.addEventListener('pointerenter', () => { paused = true; });
  banners.addEventListener('pointerleave', () => { paused = false; });
  mark();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    setInterval(() => { if (!paused && !document.hidden && !$('#home').hidden) window.goSlide(idx + 1); }, 5000);
  }
}

// ---------- Rotating search hint ----------
const HINTS = ['milk', 'bread', 'chips', 'bananas', 'ice cream', 'atta', 'eggs', 'coffee'];
let hintIdx = 0;
setInterval(() => {
  const s = $('#search');
  if (document.activeElement === s || s.value) return;
  hintIdx = (hintIdx + 1) % HINTS.length;
  s.placeholder = `Search for "${HINTS[hintIdx]}"`;
}, 2500);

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
// Swap any product photo that fails to load for its emoji.
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.emoji) return;
  const span = document.createElement('span');
  span.className = 'emoji-fallback';
  span.textContent = img.dataset.emoji;
  span.setAttribute('role', 'img');
  span.setAttribute('aria-label', img.alt || '');
  img.replaceWith(span);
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
    case 'credits': openCredits(); break;
    case 'geo': useMyLocation(); break;
    case 'shop': $('#shopByCat').scrollIntoView({ behavior: 'smooth' }); break;
  }
}

document.addEventListener('click', e => {
  if (!e.target.closest('.acct')) closeMenu();
  const t = e.target.closest('button, a');
  if (!t) return;
  const d = t.dataset;
  if (d.inc) change(+d.inc, 1);
  else if (d.dec) change(+d.dec, -1);
  else if (d.tab) {
    e.preventDefault();
    closeDrawer();
    query = '';
    $('#search').value = '';
    setTab(d.tab);
  }
  else if (d.dot) window.goSlide(+d.dot);
  else if (d.tip !== undefined) { tip = +d.tip; renderAll(); }
  else if (d.reorder) reorder(d.reorder);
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
$('#search').addEventListener('input', e => { query = e.target.value; renderView(); });
$('#sort').addEventListener('change', e => { sortBy = e.target.value; renderListing(); });

// ---------- Init ----------
renderTabs();
renderHome();
renderView();
renderHeader();
renderCartSummary();
initCarousel();
