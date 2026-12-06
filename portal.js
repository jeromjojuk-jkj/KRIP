// KRIP portals. One script for both:
//   admin portal  (admin.html, the owner): orders, stock, vendor accounts and links, settings, delivery report
//   vendor portal (vendor.html, the shop staff): orders (pack, dispatch with Shiprocket Quick, track, cash), stock
// The server decides what each portal may do; this page only shows what its portal has.
const PORTAL = document.body.dataset.portal === 'admin' ? 'admin' : 'vendor';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => {
  const v = Number(n || 0);
  return (v < 0 ? '−' : '') + '₹' + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
};
const fmtTime = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const norm = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();

const PAY = {
  cod_due: ['Cash on delivery', 'pay-due'], cod_collected: ['Cash collected', 'pay-ok'], paid: ['Paid online', 'pay-ok'],
  pending: ['Not paid yet', 'pay-bad'], refund_due: ['Refund due', 'pay-bad'],
};
const VIEWS = $$('#staffNav [data-view]').map(b => b.dataset.view);

let me = null;
let filter = 'active';
let search = '';
let orders = [];
const expanded = new Set(); // order ids with details open
const quotes = {};          // order id → rider quotes
const busy = new Set();
let refreshTimer;
let reportDays = 7;

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('No connection to the KRIP server');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/staff/login') { showLogin(); throw new Error('Please sign in again'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------- Sign in ----------
function showLogin() {
  me = null;
  clearTimeout(refreshTimer);
  VIEWS.forEach(v => { $(`#${v}View`).hidden = true; });
  $('#staffNav').hidden = true;
  $('#signOut').hidden = true;
  $('#staffUser').textContent = '';
  $('#loginView').hidden = false;
  ($('#loginUser').value ? $('#loginPass') : $('#loginUser')).focus();
}

function signedIn(user) {
  me = user;
  $('#loginView').hidden = true;
  $('#staffNav').hidden = false;
  $('#signOut').hidden = false;
  $('#staffUser').textContent = PORTAL === 'admin' ? `Admin · ${me.user}` : `Vendor · ${me.user}`;
  show(VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'orders');
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    signedIn(await api('/api/staff/login', { method: 'POST', body: { username: $('#loginUser').value.trim(), password: $('#loginPass').value } }));
    $('#loginPass').value = '';
  } catch (err) {
    $('#loginErr').textContent = err.message;
  }
});

$('#signOut').addEventListener('click', async () => {
  await api('/api/staff/logout', { method: 'POST', body: {} }).catch(() => {});
  showLogin();
});

// ---------- Views ----------
function show(view) {
  $$('#staffNav .tab').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  VIEWS.forEach(v => { $(`#${v}View`).hidden = v !== view; });
  history.replaceState(null, '', view === 'orders' ? location.pathname : `#${view}`);
  clearTimeout(refreshTimer);
  if (view === 'orders') loadOrders();
  if (view === 'stock') loadStock();
  if (view === 'vendors') loadVendors();
  if (view === 'settings') loadSettings();
  if (view === 'report') loadReport();
}

$('#staffNav').addEventListener('click', e => {
  const b = e.target.closest('[data-view]');
  if (b) show(b.dataset.view);
});

// ---------- Orders ----------
$('#orderFilter').addEventListener('click', e => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  filter = b.dataset.filter;
  $$('#orderFilter button').forEach(x => x.classList.toggle('on', x === b));
  loadOrders();
});
$('#orderSearch').addEventListener('input', e => { search = e.target.value.trim().toLowerCase(); renderOrders(); });
$('#refreshBtn').addEventListener('click', () => loadOrders());

async function loadOrders() {
  clearTimeout(refreshTimer);
  try {
    orders = (await api(`/api/staff/orders?view=${filter}`)).orders;
    renderOrders();
    $('#refreshedAt').textContent = `Updated ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
  } catch (e) {
    if (me) $('#orderList').innerHTML = `<p class="empty-state">${esc(e.message)}</p>`;
  }
  if (me && !$('#ordersView').hidden) refreshTimer = setTimeout(loadOrders, 15000);
}

function nextAction(o) {
  const unpaid = o.payment.method === 'online' && o.payment.status !== 'paid';
  if (['placed', 'packed'].includes(o.status) && !unpaid) return ['quote', 'Dispatch'];
  if (['dispatched', 'rider_assigned', 'picked_up', 'issue'].includes(o.status)) return ['track', 'Refresh tracking'];
  if (o.status === 'delivered' && o.payment.status === 'cod_due') return ['cash', 'Cash collected'];
  return null;
}

const btn = (o, act, label, cls = 'btn-secondary') =>
  `<button type="button" class="btn btn-sm ${cls}" data-act="${act}" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>${label}</button>`;

function economics(o) {
  const e = o.economics; // only the admin portal receives these
  if (!e) return '';
  const cost = e.courierActual ?? e.courierEstimate;
  return `
    <div class="econ">
      <div><span>Delivery charge paid by customer</span><b>${inr(e.deliveryCharge)}</b></div>
      <div><span>of which store fee</span><b>${inr(e.storeFee)}</b></div>
      <div><span>Courier cost${e.courierActual != null ? '' : ' (estimate)'}</span><b>${inr(cost)}</b></div>
      <div><span>Delivery margin</span><b class="${e.contribution < 0 ? 'neg' : 'pos'}">${inr(e.contribution)}</b></div>
    </div>`;
}

function deliveryPanel(o) {
  const c = o.courier;
  const q = quotes[o.id];
  if (c) {
    return `<h3>Rider</h3>
      <div class="courier-line">
        <span><b>${esc(c.courierName)}</b> · AWB ${esc(c.awb)}</span>
        <span class="muted">${esc(c.rawStatus || '')}</span>
        ${c.rider?.name ? `<span>${esc(c.rider.name)}${c.rider.phone ? ` · <a href="tel:${esc(c.rider.phone)}">${esc(c.rider.phone)}</a>` : ''}</span>` : ''}
        ${c.trackUrl ? `<a href="${esc(c.trackUrl)}" target="_blank" rel="noopener">Shiprocket tracking page</a>` : ''}
        ${c.cancelledAt ? '<span class="pay-bad">Rider booking cancelled</span>' : ''}
      </div>${economics(o)}`;
  }
  if (q) {
    return `<h3>Choose a Shiprocket Quick rider</h3>
      <div class="riders">
        ${q.couriers.map((r, i) => `
          <label class="rider-opt"><input type="radio" name="rider-${esc(o.id)}" value="${esc(r.id)}" ${i === 0 ? 'checked' : ''}>
            <span><b>${esc(r.name)}</b>${r.etd ? ` · ${esc(r.etd)}` : ''}</span><b>${inr(r.rate)}</b></label>`).join('')}
        <div class="actions-row">
          ${btn(o, 'unquote', 'Not now')}
          ${btn(o, 'book', 'Book rider', 'btn-primary')}
        </div>
      </div>${economics(o)}`;
  }
  return `<h3>Delivery</h3><p class="muted">Not dispatched yet.</p>${economics(o)}`;
}

/** What the customer asked for at the door: drop-off, a note for the rider, change for a cash note. */
function prefsBox(o) {
  const p = o.prefs || {};
  const rows = [];
  if (p.cashFor) rows.push(`<li class="pref-cash">${icon('cash', 'ic-sm')}<span>Paying with a <b>${inr(p.cashFor)}</b> note: carry <b>${inr(p.change)}</b> change</span></li>`);
  if (p.dropOff) rows.push(`<li>${icon('box', 'ic-sm')}<span>${esc(p.dropOff)}</span></li>`);
  if (p.riderNote) rows.push(`<li>${icon('info', 'ic-sm')}<span>“${esc(p.riderNote)}”</span></li>`);
  return rows.length ? `<ul class="prefs">${rows.join('')}</ul>` : '';
}

/** One item line; on a new order, with − qty + to change it (a paid online order can only go down). */
function itemRow(o, i) {
  const gone = i.qty === 0;
  const changed = i.qty !== i.ordered;
  const label = `${esc(i.name)}${changed ? ` <span class="was">ordered ${esc(String(i.ordered))}</span>` : ''}`;
  if (o.status !== 'placed') return gone ? '' : `<tr><td>${esc(i.name)} × ${esc(i.qtyText)}</td><td>${inr(i.total)}</td></tr>`;
  const step = (q, sign, name) => `<button type="button" data-act="qty" data-id="${esc(o.id)}" data-item="${esc(i.id)}" data-q="${q}"
    aria-label="${name} ${esc(i.name)}" ${busy.has(o.id) || q < 0 || q > (o.payment.method === 'online' ? i.ordered : i.max) ? 'disabled' : ''}>${icon(sign, 'ic-xs')}</button>`;
  return `
    <tr class="${gone ? 'gone' : ''}">
      <td><div class="item-edit"><span class="item-name">${label}</span>
        <span class="qstep">${step(i.qty - 1, 'minus', 'Less')}<b>${gone ? '0' : esc(i.qtyText)}</b>${step(i.qty + 1, 'plus', 'More')}</span></div></td>
      <td>${inr(i.total)}</td>
    </tr>`;
}

function detail(o) {
  const a = o.address;
  const more = [];
  if (o.status === 'placed') more.push(btn(o, 'pack', 'Mark packed'));
  if (['dispatched', 'rider_assigned', 'picked_up', 'issue'].includes(o.status)) more.push(btn(o, 'delivered', 'Mark delivered'));
  if (o.payment.status === 'cod_due' && o.status === 'picked_up') more.push(btn(o, 'cash', 'Cash collected'));
  return `
    <div class="odetail">
      <div>
        <h3>Deliver to</h3>
        <p>${esc(a.line)}</p>
        <p>${esc(a.areaName)}, Chennai ${esc(a.pin)}</p>
        <p class="muted small">${a.exact ? 'Exact location shared by the customer' : 'Area centre: the customer did not share an exact location'}</p>
        ${prefsBox(o)}
        <div class="link-row">
          <a href="tel:+91${esc(o.customer.phone)}">${icon('phone', 'ic-sm')}Call ${esc(o.customer.phone)}</a>
          <a href="https://www.google.com/maps?q=${a.lat},${a.lon}" target="_blank" rel="noopener">${icon('pin', 'ic-sm')}Open map</a>
        </div>
      </div>
      <div>
        <h3>Items</h3>
        ${o.status === 'placed' ? '<p class="muted small">Change a quantity if something is short; the total updates.</p>' : ''}
        <table class="items-table">
          ${o.items.map(i => itemRow(o, i)).join('')}
          <tr><td>Delivery charge${o.deliveryFree ? ' (free)' : ''}</td><td>${inr(o.deliveryCharge)}</td></tr>
          ${o.tip ? `<tr><td>Rider tip</td><td>${inr(o.tip)}</td></tr>` : ''}
          <tr class="tot"><td>Total</td><td>${o.originalTotal !== undefined ? `<s>${inr(o.originalTotal)}</s> ` : ''}${inr(o.total)}</td></tr>
          ${o.payment.refundDue ? `<tr class="refund"><td>Refund to the customer</td><td>${inr(o.payment.refundDue)}</td></tr>` : ''}
        </table>
      </div>
      <div>${deliveryPanel(o)}</div>
      <div class="detail-actions">
        ${more.join('')}
        <span class="spacer"></span>
        ${!['delivered', 'cancelled'].includes(o.status) ? btn(o, 'cancel', 'Cancel order', 'btn-danger') : ''}
      </div>
    </div>`;
}

function row(o) {
  const open = expanded.has(o.id);
  const next = nextAction(o);
  const [payLabel, payCls] = PAY[o.payment.status] || [o.payment.status, ''];
  return `
    <div class="orow ${open ? 'open' : ''}" role="listitem">
      <div class="orow-main" data-toggle="${esc(o.id)}">
        <div class="c-id"><span class="cell-strong">${esc(o.id)}</span><span class="cell-sub">${fmtTime(o.createdAt)}</span></div>
        <div class="c-cust"><span class="cell-strong">${esc(o.customer.name)}</span><span class="cell-sub">${esc(o.address.areaName)} · ${esc(o.customer.phone)}${o.prefs?.cashFor ? ` · <b>Change for ${inr(o.prefs.cashFor)}</b>` : ''}</span></div>
        <div class="c-items cell-num">${o.items.filter(i => i.qty > 0).length} item${o.items.filter(i => i.qty > 0).length === 1 ? '' : 's'}<span class="cell-sub">${o.weightKg} kg</span></div>
        <div class="c-total"><span class="cell-strong cell-num">${inr(o.total)}</span><span class="cell-sub ${payCls}">${payLabel}</span></div>
        <div class="c-state"><span class="state s-${esc(o.status)}">${esc(o.statusLabel)}</span></div>
        <div class="c-action">${next ? btn(o, next[0], next[1], 'btn-primary') : ''}</div>
        <button type="button" class="expand" data-toggle="${esc(o.id)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} details for ${esc(o.id)}">${icon('chevron-down')}</button>
      </div>
      ${open ? detail(o) : ''}
    </div>`;
}

function renderOrders() {
  const list = search
    ? orders.filter(o => [o.id, o.customer.name, o.customer.phone].some(v => String(v).toLowerCase().includes(search)))
    : orders;
  const empty = search ? 'No orders match your search.'
    : { active: 'No orders to handle right now.', unpaid: 'No orders are waiting for payment.', done: 'No completed orders yet.' }[filter];
  $('#orderList').innerHTML = list.length
    ? `<div class="orders-head" aria-hidden="true"><span>Order</span><span>Customer</span><span>Items</span><span>Total</span><span>Status</span><span>Next step</span><span></span></div>
       ${list.map(row).join('')}`
    : `<p class="empty-state">${empty}</p>`;
}

async function orderAction(act, id, data = {}) {
  const run = (path, body = {}) => api(`/api/staff/orders/${encodeURIComponent(id)}/${path}`, { method: 'POST', body });
  if (act === 'delivered' && !window.confirm(`Mark ${id} as delivered?`)) return;
  let reason = null;
  if (act === 'cancel') {
    reason = window.prompt(`Cancel order ${id}? Give a reason (any rider booking is cancelled too):`, 'Out of stock');
    if (reason === null) return;
  }
  if (act === 'unquote') { delete quotes[id]; return renderOrders(); }
  busy.add(id);
  renderOrders();
  try {
    if (act === 'pack') { await run('pack'); toast(`${id} marked packed`); }
    if (act === 'qty') {
      const { order } = await run('items', { id: data.item, qty: Number(data.q) });
      toast(`${id}: new total ${inr(order.total)}`);
    }
    if (act === 'quote') { quotes[id] = await run('courier-quote'); expanded.add(id); }
    if (act === 'book') {
      const picked = $(`input[name="rider-${CSS.escape(id)}"]:checked`);
      const { order } = await run('dispatch', { courierId: picked ? picked.value : undefined });
      delete quotes[id];
      toast(`${id} booked with ${order.courier.courierName}, AWB ${order.courier.awb}`);
    }
    if (act === 'track') { const { order } = await run('track'); toast(`${id}: ${order.statusLabel}`); }
    if (act === 'delivered') await run('delivered');
    if (act === 'cash') { await run('cash-collected'); toast(`Cash for ${id} recorded`); }
    if (act === 'cancel') { await run('cancel', { reason }); toast(`${id} cancelled`); }
  } catch (e) {
    toast(e.message);
  }
  busy.delete(id);
  await loadOrders();
}

$('#orderList').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b) {
    if (!b.disabled) orderAction(b.dataset.act, b.dataset.id, b.dataset);
    return;
  }
  if (e.target.closest('a, input, label')) return;
  const t = e.target.closest('[data-toggle]');
  if (!t) return;
  const id = t.dataset.toggle;
  if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
  renderOrders();
});

// ---------- Stock: mark products out of stock / back in stock ----------
let catalogue = null;   // products from data/products.js, loaded the first time the Stock page opens
let outOfStock = [];    // [{ id, name, at, by }]

function loadCatalogue() {
  if (catalogue) return Promise.resolve(catalogue);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'data/products.js';
    s.onload = () => {
      const c = window.KRIP_CATALOG;
      catalogue = c.products.map(([id, name, d, price, , size, img, kg]) => ({
        id: String(id), name, img, size: kg ? 'per kg' : size, price, dept: c.departments[d].name, key: ' ' + norm(name) + ' ',
      }));
      resolve(catalogue);
    };
    s.onerror = () => reject(new Error('Could not load the product list'));
    document.head.appendChild(s);
  });
}

function stockRow(p, out) {
  const src = photoOf(p);
  return `
    <div class="stock-row${out ? ' is-out' : ''}">
      <button type="button" class="stock-photo${src ? '' : ' none'}" data-photo="${esc(p.id)}" title="Change the photo" aria-label="Photo of ${esc(p.name)}">
        ${src ? `<img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon('box')}
      </button>
      <div class="stock-name"><b>${esc(p.name)}</b><span class="cell-sub">${esc([p.dept, p.size, p.price ? inr(p.price) : ''].filter(Boolean).join(' · '))}${out?.at ? ` · marked by ${esc(out.by)}, ${fmtTime(out.at)}` : ''}</span></div>
      <span class="stock-state ${out ? 'pay-bad' : 'pay-ok'}">${out ? 'Out of stock' : 'In stock'}</span>
      <button type="button" class="btn btn-sm ${out ? 'btn-tint' : 'btn-secondary'}" data-stock="${esc(p.id)}" data-in="${out ? '1' : '0'}">${out ? 'Back in stock' : 'Mark out of stock'}</button>
    </div>`;
}

function renderStock() {
  const outIds = new Map(outOfStock.map(o => [o.id, o]));
  const byId = catalogue ? new Map(catalogue.map(p => [p.id, p])) : new Map();
  $('#outCount').textContent = outOfStock.length;
  $('#outList').innerHTML = outOfStock.length
    ? outOfStock.map(o => stockRow({ ...(byId.get(o.id) || { id: o.id, name: o.name }) }, o)).join('')
    : '<p class="empty-state">Everything is in stock.</p>';
  const q = norm($('#stockSearch').value);
  $('#stockResultsWrap').hidden = !q;
  if (!q) return;
  if (!catalogue) { $('#stockResults').innerHTML = '<p class="empty-state">Loading products…</p>'; return; }
  const words = q.split(' ');
  const hits = catalogue.filter(p => words.every(w => p.key.includes(w))).slice(0, 30);
  $('#stockResults').innerHTML = hits.length ? hits.map(p => stockRow(p, outIds.get(p.id))).join('') : '<p class="empty-state">No products match.</p>';
}

function renderNoPhoto() {
  if (!catalogue) return;
  const list = catalogue.filter(p => !photoOf(p));
  $('#noPhotoCount').textContent = list.length;
  $('#noPhotoList').innerHTML = list.length
    ? list.slice(0, noPhotoShown).map(p => stockRow(p)).join('') +
      (list.length > noPhotoShown ? `<button type="button" class="btn btn-sm btn-secondary more-btn" data-more-photos>Show more</button>` : '')
    : '<p class="empty-state">Every product has a photo.</p>';
}

async function loadStock() {
  try {
    [outOfStock, photos] = await Promise.all([api('/api/staff/stock').then(r => r.out), api('/api/staff/photos').then(r => r.photos)]);
    renderStock();
    await loadCatalogue();
    renderStock();
    renderNoPhoto();
  } catch (e) {
    toast(e.message);
  }
}

let stockTimer;
$('#stockSearch').addEventListener('input', () => {
  clearTimeout(stockTimer);
  stockTimer = setTimeout(renderStock, 120);
});
$('#stockView').addEventListener('click', async e => {
  const ph = e.target.closest('[data-photo]');
  if (ph) return openPhoto(ph.dataset.photo);
  if (e.target.closest('[data-more-photos]')) { noPhotoShown += 40; return renderNoPhoto(); }
  const b = e.target.closest('[data-stock]');
  if (!b || b.disabled) return;
  b.disabled = true;
  try {
    const inStock = b.dataset.in === '1';
    await api('/api/staff/stock', { method: 'PUT', body: { id: b.dataset.stock, inStock } });
    outOfStock = (await api('/api/staff/stock')).out;
    toast(inStock ? 'Back in stock' : 'Marked out of stock');
    renderStock();
  } catch (err) {
    toast(err.message);
    b.disabled = false;
  }
});

// ---------- Product photos ----------
// The shop can replace a poor catalogue photo (an empty bottle, a busy table, a blurry picture) with its own. The
// photo is cleaned up here before upload, the same way tools/build_images.py does for the catalogue: a plain
// background becomes white, and the product is centred on a white square with the same margin as every other.
let photos = {};        // shop's own photos: { id: { v, hidden, at, by } }
let noPhotoShown = 40;
let photoFor = null;    // product being edited
let photoNew = null;    // { blob, type }

function photoOf(p) {
  const o = photos[p.id];
  if (o) return o.hidden ? '' : `api/photos/${encodeURIComponent(p.id)}?v=${o.v}`;
  return p.img || '';
}

const PHOTO_SIZE = 600, PHOTO_FILL = 0.8, BG_TOL = 26;

async function cleanPhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bmp) throw new Error('That file is not a photo');
  const notes = [];
  if (Math.min(bmp.width, bmp.height) < 300) notes.push('This photo is small, so it may look soft. Use your phone camera for a sharper one.');
  const s = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h), d = img.data;

  // The background colour: the most common colour around the edge (median of each channel).
  const band = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const edge = [];
  for (let y = 0; y < h; y++) {
    const inner = y >= band && y < h - band;
    for (let x = 0; x < w; x++) {
      if (inner && x === band) x = w - band; // skip the middle of the row
      edge.push((y * w + x) * 4);
    }
  }
  const median = ch => { const hist = new Uint32Array(256); edge.forEach(i => hist[d[i + ch]]++); let n = 0; for (let v = 0; v < 256; v++) if ((n += hist[v]) * 2 >= edge.length) return v; return 255; };
  const bg = [median(0), median(1), median(2)];
  const near = i => Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2])) <= BG_TOL;
  const plain = edge.filter(near).length / edge.length >= 0.8;

  let x0 = 0, y0 = 0, x1 = w, y1 = h;
  if (plain) {
    // Background = background-coloured pixels joined to the edge (a white label inside the pack stays).
    const seen = new Uint8Array(w * h), stack = new Int32Array(w * h);
    let top = 0;
    const push = p => { if (!seen[p] && near(p * 4)) { seen[p] = 1; stack[top++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (top) {
      const p = stack[--top], x = p % w;
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (p >= w) push(p - w);
      if (p < w * (h - 1)) push(p + w);
    }
    x0 = w; y0 = h; x1 = 0; y1 = 0;
    let lum = 0, n = 0;
    for (let p = 0; p < w * h; p++) {
      if (seen[p]) { d[p * 4 + 3] = 0; continue; }
      const x = p % w, y = (p - x) / w;
      if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
      lum += d[p * 4] * 0.3 + d[p * 4 + 1] * 0.59 + d[p * 4 + 2] * 0.11; n++;
    }
    if (!n || Math.max(x1 - x0, y1 - y0) < 60) throw new Error('Could not find the product in this photo. Fill more of the frame with it.');
    if (lum / n < 50) notes.push('The photo looks dark. Shoot near a window in daylight.');
    ctx.putImageData(img, 0, 0);
  } else {
    notes.push('The background is busy, so it was kept. For the cleanest look, put the product on a white sheet and shoot again.');
  }

  const out = document.createElement('canvas');
  out.width = out.height = PHOTO_SIZE;
  const o = out.getContext('2d');
  o.fillStyle = '#fff'; o.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  o.imageSmoothingQuality = 'high';
  const k = PHOTO_SIZE * (plain ? PHOTO_FILL : 1) / Math.max(x1 - x0, y1 - y0);
  const dw = (x1 - x0) * k, dh = (y1 - y0) * k;
  o.drawImage(c, x0, y0, x1 - x0, y1 - y0, (PHOTO_SIZE - dw) / 2, (PHOTO_SIZE - dh) / 2, dw, dh);

  const encode = (type, q) => new Promise(r => out.toBlob(r, type, q));
  let blob = await encode('image/webp', 0.82);
  if (!blob || blob.type !== 'image/webp') blob = await encode('image/jpeg', 0.86); // older Safari can't make WebP
  if (blob.size > 280 * 1024) blob = await encode(blob.type, 0.7);
  return { blob, type: blob.type, notes };
}

function photoDialog() {
  let dlg = $('#photoDlg');
  if (dlg) return dlg;
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="photoDlg" class="modal photo-dlg" aria-labelledby="phTitle">
      <div class="modal-head"><h2 id="phTitle">Product photo</h2>
        <button type="button" class="icon-btn" data-ph="close" aria-label="Close">${icon('x')}</button></div>
      <div class="modal-body">
        <p class="ph-name" id="phName"></p>
        <div class="ph-compare">
          <figure><span class="ph-tile" id="phNow"></span><figcaption>In the shop now</figcaption></figure>
          <figure><span class="ph-tile ph-new" id="phNew"><span class="ph-empty">Take or choose a photo</span></span><figcaption>New photo</figcaption></figure>
        </div>
        <p class="ph-notes" id="phNotes" hidden></p>
        <details class="ph-tips"><summary>Tips for a good photo</summary>
          <ul><li>Use a full, sealed pack: not an empty or opened one.</li>
          <li>Put it on a white sheet or a plain wall, away from other things.</li>
          <li>Shoot in daylight, label facing the camera, phone held straight.</li>
          <li>Fill most of the frame with the product. No hands or fingers.</li></ul></details>
        <div class="ph-actions">
          <label class="btn btn-secondary ph-pick">Take or choose photo<input type="file" id="phFile" accept="image/*" hidden></label>
          <button type="button" class="btn btn-primary" id="phSave" data-ph="save" disabled>Use this photo</button>
        </div>
        <div class="ph-more">
          <button type="button" class="link-btn" data-ph="hide" id="phHide">Hide the current photo</button>
          <button type="button" class="link-btn" data-ph="reset" id="phReset">Go back to the catalogue photo</button>
        </div>
      </div>
    </dialog>`);
  dlg = $('#photoDlg');
  $('#phFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    $('#phSave').disabled = true;
    $('#phNew').innerHTML = '<span class="ph-empty">Cleaning up…</span>';
    try {
      photoNew = await cleanPhoto(file);
      $('#phNew').innerHTML = `<img src="${URL.createObjectURL(photoNew.blob)}" alt="New photo">`;
      $('#phNotes').hidden = !photoNew.notes.length;
      $('#phNotes').textContent = photoNew.notes.join(' ');
      $('#phSave').disabled = false;
    } catch (err) {
      photoNew = null;
      $('#phNew').innerHTML = '<span class="ph-empty">Take or choose a photo</span>';
      $('#phNotes').hidden = false;
      $('#phNotes').textContent = err.message;
    }
  });
  dlg.addEventListener('click', async e => {
    const a = e.target.closest('[data-ph]')?.dataset.ph;
    if (!a || !photoFor) return;
    if (a === 'close') return dlg.close();
    const id = photoFor.id;
    const busyBtn = e.target.closest('button');
    busyBtn.disabled = true;
    try {
      if (a === 'save' && photoNew) {
        const image = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(photoNew.blob); });
        await api(`/api/staff/photos/${encodeURIComponent(id)}`, { method: 'PUT', body: { image, type: photoNew.type } });
        toast('Photo updated in the shop');
      } else if (a === 'hide') {
        await api(`/api/staff/photos/${encodeURIComponent(id)}`, { method: 'PUT', body: { hidden: true } });
        toast('Photo hidden. The shop shows a plain tile until you add a new one.');
      } else if (a === 'reset') {
        await api(`/api/staff/photos/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Back to the catalogue photo');
      }
      photos = (await api('/api/staff/photos')).photos;
      dlg.close();
      renderStock();
      renderNoPhoto();
    } catch (err) {
      toast(err.message);
    } finally {
      busyBtn.disabled = a === 'save' && !photoNew;
    }
  });
  return dlg;
}

function openPhoto(id) {
  const p = catalogue?.find(x => x.id === id);
  if (!p) return;
  const dlg = photoDialog();
  photoFor = p;
  photoNew = null;
  const src = photoOf(p);
  $('#phName').textContent = `${p.name}${p.size ? ' · ' + p.size : ''}`;
  $('#phNow').innerHTML = src ? `<img src="${esc(src)}" alt="Current photo" referrerpolicy="no-referrer">` : `<span class="ph-empty">No photo</span>`;
  $('#phNew').innerHTML = '<span class="ph-empty">Take or choose a photo</span>';
  $('#phNotes').hidden = true;
  $('#phSave').disabled = true;
  $('#phHide').hidden = !src;
  $('#phReset').hidden = !photos[id];
  dlg.showModal();
}

// A product photo that does not load shows the plain placeholder instead of a broken picture.
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.closest('.stock-photo, .ph-tile')) return;
  const box = img.parentElement;
  box.classList.add('none');
  img.replaceWith(document.createRange().createContextualFragment(box.classList.contains('ph-tile') ? '<span class="ph-empty">No photo</span>' : icon('box')));
}, true);

// ---------- Admin portal only ----------
const val = id => $('#' + id).value.trim();

async function loadVendors() {
  try {
    const [{ users }, links] = await Promise.all([api('/api/staff/users'), api('/api/staff/links')]);
    const missing = name => `Not set yet: add ${name} in your hosting settings`;
    $('#vendorLink').textContent = links.vendor || missing('VENDOR_HOST');
    $('#shopLink').textContent = links.shop || missing('SHOP_HOST');
    $('#adminLink').textContent = links.admin || missing('ADMIN_HOST');
    renderUsers(users);
  } catch (e) {
    toast(e.message);
  }
}

function renderUsers(users) {
  $('#userList').innerHTML = `
    <div class="user-row user-head" aria-hidden="true"><span>Username</span><span>Portal</span><span>Added</span><span></span></div>
    ${users.map(u => `
      <div class="user-row">
        <b>${esc(u.user)}</b>
        <span class="portal-tag ${u.portal}">${u.portal === 'admin' ? 'Admin' : 'Vendor'}</span>
        <span class="muted small">${u.createdAt ? fmtTime(u.createdAt) : 'At first start'}</span>
        <span class="user-actions">
          ${u.portal === 'vendor' ? `<button type="button" class="btn btn-sm btn-secondary" data-user="${esc(u.user)}" data-uact="reset">Reset password</button>
            <button type="button" class="btn btn-sm btn-danger" data-user="${esc(u.user)}" data-uact="remove">Remove</button>` : '<span class="muted small">You</span>'}
        </span>
      </div>`).join('')}`;
}

if (PORTAL === 'admin') {
  $('#newVendorForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#nvErr').textContent = '';
    try {
      const { users } = await api('/api/staff/users', { method: 'POST', body: { username: val('nvUser'), password: $('#nvPass').value } });
      toast(`Vendor account "${val('nvUser').toLowerCase()}" added`);
      $('#nvUser').value = '';
      $('#nvPass').value = '';
      renderUsers(users);
    } catch (err) {
      $('#nvErr').textContent = err.message;
    }
  });

  $('#userList').addEventListener('click', async e => {
    const b = e.target.closest('[data-uact]');
    if (!b) return;
    const user = b.dataset.user;
    try {
      if (b.dataset.uact === 'reset') {
        const password = window.prompt(`New password for "${user}" (8 or more characters). They will be signed out.`);
        if (!password) return;
        await api('/api/staff/password', { method: 'POST', body: { user, password } });
        toast(`Password for "${user}" changed`);
      } else {
        if (!window.confirm(`Remove the vendor account "${user}"? They are signed out straight away.`)) return;
        const { users } = await api(`/api/staff/users/${encodeURIComponent(user)}`, { method: 'DELETE' });
        renderUsers(users);
        toast(`"${user}" removed`);
      }
    } catch (err) {
      toast(err.message);
    }
  });

  $('#vendorsView').addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const text = $('#' + b.dataset.copy).textContent;
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied');
    } catch {
      toast(text);
    }
  });

  $('#settingsForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#settingsErr').textContent = '';
    try {
      await api('/api/staff/settings', {
        method: 'PUT',
        body: {
          pricing: { freeDeliveryThreshold: val('setFree'), storeFee: val('setStoreFee'), ratePerKm: val('setRate'), courierMinimum: val('setMin') },
          liveQuotes: $('#setLive').checked,
          pickup: {
            name: val('pkName'), phone: val('pkPhone'), address: val('pkAddress'), pin: val('pkPin'), email: val('pkEmail'),
            lat: val('pkLat'), lon: val('pkLon'), shiprocketLocation: val('pkSrLoc'),
          },
        },
      });
      toast('Settings saved');
      loadSettings();
    } catch (err) {
      $('#settingsErr').textContent = err.message;
    }
  });

  $('#passwordForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#pwErr').textContent = '';
    try {
      await api('/api/staff/password', { method: 'POST', body: { user: me.user, password: $('#pwNew').value } });
      $('#pwNew').value = '';
      toast('Password changed. Please sign in again.');
      showLogin();
    } catch (err) {
      $('#pwErr').textContent = err.message;
    }
  });

  $('#reportDays').addEventListener('click', e => {
    const b = e.target.closest('[data-days]');
    if (!b) return;
    reportDays = Number(b.dataset.days);
    $$('#reportDays button').forEach(x => x.classList.toggle('on', x === b));
    loadReport();
  });
}

async function loadSettings() {
  try {
    const { settings: s, courier, payments } = await api('/api/staff/settings');
    $('#setFree').value = s.pricing.freeDeliveryThreshold ?? '';
    $('#setStoreFee').value = s.pricing.storeFee ?? '';
    $('#setRate').value = s.pricing.ratePerKm ?? '';
    $('#setMin').value = s.pricing.courierMinimum ?? '';
    $('#setLive').checked = Boolean(s.liveQuotes);
    $('#pkName').value = s.pickup.name || '';
    $('#pkPhone').value = s.pickup.phone || '';
    $('#pkAddress').value = s.pickup.address || '';
    $('#pkPin').value = s.pickup.pin || '';
    $('#pkEmail').value = s.pickup.email || '';
    $('#pkLat').value = s.pickup.lat ?? '';
    $('#pkLon').value = s.pickup.lon ?? '';
    $('#pkSrLoc').value = s.pickup.shiprocketLocation || '';
    $('#providerInfo').textContent = `Courier: ${courier === 'shiprocket' ? 'Shiprocket Quick (live)' : 'test courier'}. Online payments: ${
      { razorpay: 'Razorpay (live)', mock: 'test gateway', none: 'off (cash on delivery only)' }[payments]}.`;
  } catch (e) {
    toast(e.message);
  }
}

async function loadReport() {
  try {
    const r = await api(`/api/staff/report?days=${reportDays}`);
    const stat = (label, value, note = '') => `<div class="stat"><small>${label}</small><b>${value}</b>${note ? `<p>${note}</p>` : ''}</div>`;
    $('#reportBody').innerHTML = [
      stat('Orders', r.orders.toLocaleString('en-IN')),
      stat('Item sales', inr(r.sales)),
      stat('Delivery charges', inr(r.deliveryCharges), `${r.freeDeliveries} free deliveries`),
      stat('Courier costs', inr(r.courierCosts), 'Shiprocket fares, or estimates before dispatch'),
      stat('Delivery margin', inr(r.deliveryContribution), 'Delivery charges minus courier costs'),
      stat('Rider tips', inr(r.tips)),
      stat('Cash still to collect', inr(r.cashToCollect)),
    ].join('');
  } catch (e) {
    toast(e.message);
  }
}

// ---------- Start ----------
api('/api/staff/me').then(signedIn).catch(() => showLogin());
