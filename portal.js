// KRIP portals. One script for both:
//   admin portal  (admin.html, the owner): orders, stock, vendor accounts and links, settings, delivery report
//   seller portal (vendor.html): the shop staff handle orders (pack, send out with a rider, delivered, cash) and
//                 stock; sellers register (one-time fee), list their own products with a photo and see their part of each order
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
  pending: ['Not paid yet', 'pay-bad'], refund_due: ['Refund due', 'pay-bad'], refunded: ['Refunded', 'pay-ok'],
};
const ALL_VIEWS = $$('#staffNav [data-view]').map(b => b.dataset.view);
let VIEWS = ALL_VIEWS; // the views this account may open (sellers and shop staff see different tabs)

let me = null;
let commInfo = null; // the commission the admin set: { none, range, rule }
const commShort = () => (!commInfo || commInfo.none ? '0% commission' : `${commInfo.range} commission`);
/** Elements with data-comm-alt get that text (with {range} and {rule} filled in) when there is a commission. */
function applyCommission(c) {
  commInfo = c || commInfo;
  if (!commInfo || commInfo.none) return;
  $$('[data-comm-alt]').forEach(el => { el.innerHTML = el.dataset.commAlt.replace(/\{range\}/g, esc(commInfo.range)).replace(/\{rule\}/g, esc(commInfo.rule)); });
}
// Browser history: each tab is a step and each open dialog is a step, so Back stays inside the portal.
let currentView = '';
/** Extra pages (admin.js): view name → loader; '_any' runs on every page change. */
const VIEW_HOOKS = {};
let overlayDepth = 0;   // dialog steps added on top of the current tab
let skipPops = 0;       // our own history.go() calls, which are not a Back press
let signupPushed = false;
let filter = 'active';
let search = '';
let orders = [];
const expanded = new Set(); // order ids with details open
const sending = new Map();  // order id → { name, phone } typed in the 'Out for delivery' form
const busy = new Set();
let refreshTimer;
let reportDays = 7;

// The seller portal is also served by the shop at /seller/portal/; its API calls go to the same place.
const BASE = location.pathname.startsWith('/seller/portal') ? '/seller/portal' : '';

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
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
  clearInterval(alertTimer);
  if ($('#alertBtn')) $('#alertBtn').hidden = true;
  currentView = '';
  clearTimeout(refreshTimer);
  ALL_VIEWS.forEach(v => { $(`#${v}View`).hidden = true; });
  if ($('#signupView')) $('#signupView').hidden = true;
  $('#staffNav').hidden = true;
  $('#signOut').hidden = true;
  $('#staffUser').textContent = '';
  if ($('#signupView') && location.hash === '#signup') {
    $('#loginView').hidden = true;
    $('#signupView').hidden = false;
    $('#suShop').focus();
    return;
  }
  $('#loginView').hidden = false;
  ($('#loginUser').value ? $('#loginPass') : $('#loginUser')).focus();
}

function signedIn(user) {
  me = user;
  $('#loginView').hidden = true;
  $('#staffNav').hidden = false;
  $('#signOut').hidden = false;
  $('#staffUser').textContent = PORTAL === 'admin' ? (me.role === 'manager' ? `${me.name || me.user} · Team` : `Admin · ${me.user}`) : me.role === 'seller' ? (me.shopName || me.user) : `Shop staff · ${me.user}`;
  $$('#staffNav [data-view]').forEach(b => { b.hidden = Boolean(b.dataset.role) && b.dataset.role !== me.role; });
  if (me.perms && !me.perms.includes('all')) { // an admin team member: only the areas the owner gave them
    $$('#staffNav [data-view]').forEach(b => { if (b.dataset.area !== 'self' && !me.perms.includes(b.dataset.area)) b.hidden = true; });
  }
  $$('#staffNav .nav-group').forEach(g => { g.hidden = !g.querySelector('[data-view]:not([hidden])'); });
  VIEWS = $$('#staffNav [data-view]').filter(b => !b.hidden).map(b => b.dataset.view);
  if ($('#signupView')) $('#signupView').hidden = true;
  if (me.role === 'seller' && new URLSearchParams(location.search).get('fee') === 'paid') feeReturned();
  if (me.role === 'seller') startOrderAlerts();
  const want = location.hash.slice(1);
  show(VIEWS.includes(want) ? want : VIEWS[0], 'replace');
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    const codeBox = $('#loginCodeWrap');
    const code = codeBox && !codeBox.hidden ? $('#loginCode').value.trim() : undefined;
    const r = await api('/api/staff/login', { method: 'POST', body: { username: $('#loginUser').value.trim(), password: $('#loginPass').value, code } });
    if (r.needCode) { // two-step sign-in: ask for the code from the authenticator app
      codeBox.hidden = false;
      $('#loginCode').value = '';
      $('#loginCode').focus();
      return;
    }
    if (codeBox) { codeBox.hidden = true; $('#loginCode').value = ''; }
    signedIn(r);
    $('#loginPass').value = '';
  } catch (err) {
    $('#loginErr').textContent = err.message;
  }
});

$('#signOut').addEventListener('click', async () => {
  if (me?.role === 'seller') { // this phone stops getting the store's order notifications
    try {
      const reg = await Promise.race([navigator.serviceWorker?.ready, new Promise(r => setTimeout(r, 1500))]);
      const sub = await reg?.pushManager?.getSubscription();
      if (sub) { await api('/api/seller/push', { method: 'DELETE', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }
    } catch { /* signing out still works */ }
  }
  await api('/api/staff/logout', { method: 'POST', body: {} }).catch(() => {});
  showLogin();
});

// ---------- Views ----------
const viewUrl = view => (view === VIEWS[0] ? location.pathname : `#${view}`);
/** how: 'push' (the person chose a tab: a Back step), 'replace' (no new step) or 'none' (Back restored it). */
function show(view, how = 'push') {
  if (how === 'push' && view !== currentView) history.pushState({ view }, '', viewUrl(view));
  else if (how !== 'none') history.replaceState({ view }, '', viewUrl(view));
  currentView = view;
  $$('#staffNav .tab').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $('#staffNav .tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // phones: keep the chosen tab in sight
  ALL_VIEWS.forEach(v => { $(`#${v}View`).hidden = v !== view; });
  clearTimeout(refreshTimer);
  if (view === 'orders') loadOrders();
  if (view === 'products') loadMyProducts();
  if (view === 'sorders') loadSellerOrders();
  if (view === 'sriders') loadSellerRiders();
  if (view === 'shome') loadSellerHome();
  if (view === 'earn') loadEarnings();
  if (view === 'account') loadAccount();
  if (view === 'stock') loadStock();
  if (view === 'vendors') loadVendors();
  if (view === 'settings') loadSettings();
  if (view === 'report') loadReport();
  VIEW_HOOKS[view]?.();
  VIEW_HOOKS._any?.(view);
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

const OUT = ['picked_up', 'dispatched', 'rider_assigned', 'issue']; // out for delivery (older orders: courier stages)

function nextAction(o) {
  const unpaid = o.payment.method === 'online' && o.payment.status !== 'paid';
  if (['placed', 'packed'].includes(o.status) && !unpaid) return ['out', 'Out for delivery'];
  if (OUT.includes(o.status)) return ['delivered', 'Mark delivered'];
  if (o.status === 'delivered' && o.payment.status === 'cod_due') return ['cash', 'Cash collected'];
  return null;
}

const btn = (o, act, label, cls = 'btn-secondary') =>
  `<button type="button" class="btn btn-sm ${cls}" data-act="${act}" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>${label}</button>`;

function economics(o) {
  const e = o.economics; // only the admin portal receives these
  if (!e) return '';
  return `
    <div class="econ">
      <div><span>Delivery charge paid by customer</span><b>${inr(e.deliveryCharge)}</b></div>
      <div><span>of which platform fee</span><b>${inr(e.storeFee)}</b></div>
      <div><span>Delivery cost</span><b>${inr(e.deliveryCost ?? e.courierEstimate)}</b></div>
      <div><span>Delivery margin</span><b class="${e.contribution < 0 ? 'neg' : 'pos'}">${inr(e.contribution)}</b></div>
    </div>`;
}

function deliveryPanel(o) {
  const r = o.rider;
  const hs = o.handoffs || [];
  const live = o.live ? `<p class="muted small">${icon('pin', 'ic-xs')} Rider's live location, ${fmtTime(o.live.at)}:
    <a href="https://www.google.com/maps?q=${o.live.lat},${o.live.lon}" target="_blank" rel="noopener">open on the map</a></p>` : '';
  if (handoffEditing.has(o.id) && !['delivered', 'cancelled'].includes(o.status)) {
    return `<h3>Delivery person</h3>${handoffForm(o, hs.find(h => h.from === 'shop') || {}, 'staff')}${economics(o)}`;
  }
  if (OUT.includes(o.status) || o.status === 'delivered') {
    const who = hs.length ? `<div class="courier-line">${hs.map(h => `${hs.length > 1 || h.from !== 'shop' ? `<p class="muted small">${esc(h.from === 'shop' ? 'Shop' : h.fromName || h.from)}</p>` : ''}${handoffSummary(h)}`).join('')}</div>`
      : r && (r.name || r.phone) ? `<div class="courier-line"><span>${icon('scooter', 'ic-sm')} <b>${esc(r.name || 'Rider')}</b>${r.phone ? ` · <a href="tel:+91${esc(r.phone)}">${esc(r.phone)}</a>` : ''}</span></div>`
        : '<div class="courier-line"><span class="muted">No rider name was added.</span></div>';
    const change = o.status !== 'delivered' ? `<button type="button" class="btn btn-sm btn-secondary" data-act="handoff" data-id="${esc(o.id)}">Change delivery person or link</button>` : '';
    return `<h3>Delivery person</h3>${who}${live}${change}${economics(o)}`;
  }
  const partial = hs.filter(h => h.from !== 'shop');
  const sellerParts = partial.length ? `<p class="muted small">Sent by the seller:</p>${partial.map(h => handoffSummary(h)).join('')}` : '';
  const f = sending.get(o.id);
  if (f) {
    return `<h3>Out for delivery</h3>
      <div class="riders">
        <label class="field"><span class="field-label">Rider's name (optional)</span>
          <input class="input" data-rider="name" data-id="${esc(o.id)}" maxlength="60" value="${esc(f.name)}" autocomplete="off"></label>
        <label class="field"><span class="field-label">Rider's mobile (optional)</span>
          <input class="input" data-rider="phone" data-id="${esc(o.id)}" inputmode="tel" maxlength="14" value="${esc(f.phone)}" autocomplete="off"></label>
        <label class="field"><span class="field-label">Sent with</span>
          <select class="input" data-rider="via" data-id="${esc(o.id)}">${VIA_OPTIONS.map(([k, l]) => `<option value="${k}" ${(f.via || 'own') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">Live tracking link (optional)</span>
          <input class="input" data-rider="link" data-id="${esc(o.id)}" inputmode="url" maxlength="500" value="${esc(f.link || '')}" autocomplete="off" placeholder="Paste the Rapido / Porter tracking link"></label>
        <p class="muted small">The customer sees the name, can call this number and open the tracking link.</p>
        <div class="actions-row">
          ${btn(o, 'unsend', 'Not now')}
          ${btn(o, 'send', 'Send out', 'btn-primary')}
        </div>
      </div>${economics(o)}`;
  }
  return `<h3>Delivery</h3>${sellerParts || '<p class="muted">Not sent out yet.</p>'}${economics(o)}`;
}

const stars = n => `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`;

/** What the customer asked for at the door: drop-off, a note for the rider, change for a cash note. */
function prefsBox(o) {
  const p = o.prefs || {};
  const rows = [];
  if (p.cashFor) rows.push(`<li class="pref-cash">${icon('cash', 'ic-sm')}<span>Paying with a <b>${inr(p.cashFor)}</b> note: carry <b>${inr(p.change)}</b> change</span></li>`);
  if (p.dropOff) rows.push(`<li>${icon('box', 'ic-sm')}<span>${esc(p.dropOff)}</span></li>`);
  if (p.riderNote) rows.push(`<li>${icon('info', 'ic-sm')}<span>“${esc(p.riderNote)}”</span></li>`);
  if (p.ifMissing) rows.push(`<li>${icon('box', 'ic-sm')}<span>If an item is not available: <b>${esc(p.ifMissing)}</b></span></li>`);
  if (o.slot) rows.push(`<li class="pref-cash">${icon('clock', 'ic-sm')}<span>Deliver <b>${esc(o.slot.label)}</b></span></li>`);
  for (const r of o.reroutes || []) rows.push(`<li>${icon('info', 'ic-sm')}<span>${esc(r.item)}: moved from ${esc(r.fromName)} to <b>${esc(r.toName)}</b> (${esc(r.why)})</span></li>`);
  if (o.late?.length) rows.push(`<li class="pref-late">${icon('info', 'ic-sm')}<span><b>${esc(o.late.join(', '))}</b> has not accepted and no other store has the items. Call the store.</span></li>`);
  if (o.problem) rows.push(`<li class="pref-late">${icon('info', 'ic-sm')}<span><b>${o.problem.status === 'resolved' ? 'Problem sorted' : 'Problem reported'}: ${esc(o.problem.label)}</b>${o.problem.items.length ? ` · ${esc(o.items.filter(i => o.problem.items.includes(i.id)).map(i => i.name).join(', '))}` : ''}${o.problem.note ? ` · “${esc(o.problem.note)}”` : ''}${o.problem.resolution ? `<br>What we did: ${esc(o.problem.resolution)}` : ''}</span></li>`);
  if (o.rating) rows.push(`<li class="pref-rating"><span class="stars-sm">${stars(o.rating.stars)}</span><span>${o.rating.comment ? `“${esc(o.rating.comment)}”` : 'Rated by the customer'}</span></li>`);
  return rows.length ? `<ul class="prefs">${rows.join('')}</ul>` : '';
}

/** One item line; on a new order, with − qty + to change it (a paid online order can only go down). */
function itemRow(o, i) {
  const gone = i.qty === 0;
  const changed = i.qty !== i.ordered;
  const by = i.sellerName ? `<span class="seller-by">${esc(i.sellerName)}${i.ready ? ' · ready' : ''}</span>` : '';
  const label = `${esc(i.name)}${changed ? ` <span class="was">ordered ${esc(String(i.ordered))}</span>` : ''}${by}`;
  if (o.status !== 'placed') return gone ? '' : `<tr><td>${esc(i.name)} × ${esc(i.qtyText)}${by}</td><td>${inr(i.total)}</td></tr>`;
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
  if (o.payment.status === 'cod_due' && o.status === 'picked_up') more.push(btn(o, 'cash', 'Cash collected'));
  if (PORTAL === 'admin') {
    if (o.payment.status === 'refund_due' || (o.payment.refundDue && !o.payment.refundedAt)) more.push(btn(o, 'refunded', 'Refund paid'));
    more.push(btn(o, 'print', 'Print invoice', 'btn-secondary'));
    if (o.problem?.status === 'open' && me.role === 'owner') more.push(btn(o, 'resolve', 'Problem sorted', 'btn-tint'));
    const stores = [...new Set(o.items.filter(i => i.qty > 0).map(i => i.sellerName || 'Kripfresh'))];
    if (stores.length > 1) stores.forEach(s => more.push(btn(o, 'packlist', `Packing list: ${s}`, 'btn-secondary').replace('data-act', `data-store="${esc(s)}" data-act`)));
  }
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
          ${o.payment.refundDue ? `<tr class="refund"><td>Refund to the customer${o.payment.refundedAt ? ' (paid)' : ''}</td><td>${inr(o.payment.refundDue)}</td></tr>` : ''}
          ${o.payment.refundedAt ? `<tr><td colspan="2" class="muted small">Refund paid ${fmtTime(o.payment.refundedAt)}${o.payment.refundRef ? ` · ${esc(o.payment.refundRef)}` : ''}</td></tr>` : ''}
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
        <div class="c-id">${o.status === 'placed' ? `<label class="pick" title="Select"><input type="checkbox" data-pick="${esc(o.id)}" ${picked.has(o.id) ? 'checked' : ''} aria-label="Select ${esc(o.id)}" /></label>` : ''}<span class="cell-strong">${esc(o.id)}</span><span class="cell-sub">${fmtTime(o.createdAt)}</span></div>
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

const picked = new Set();   // new orders ticked for "Mark packed"
function paintBulk() {
  for (const id of picked) if (!orders.some(o => o.id === id && o.status === 'placed')) picked.delete(id);
  const bar = $('#bulkBar');
  if (!bar) return;
  bar.hidden = !picked.size;
  $('#bulkCount').textContent = `${picked.size} order${picked.size === 1 ? '' : 's'} selected`;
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
  paintBulk();
}

async function orderAction(act, id, data = {}) {
  const run = (path, body = {}) => api(`/api/staff/orders/${encodeURIComponent(id)}/${path}`, { method: 'POST', body });
  if (act === 'delivered' && !window.confirm(`Mark ${id} as delivered?`)) return;
  let reason = null;
  if (act === 'cancel') {
    reason = window.prompt(`Cancel order ${id}? Give a reason:`, 'Out of stock');
    if (reason === null) return;
  }
  if (act === 'unsend') { sending.delete(id); return renderOrders(); }
  if (act === 'print') return printInvoice(orders.find(o => o.id === id));
  if (act === 'resolve') {
    const credit = window.prompt('Add money to the customer\'s Kripfresh wallet? Type an amount in ₹, or leave empty for none.', '');
    if (credit === null) return;
    const amount = Number(credit.trim() || 0);
    if (!(amount >= 0)) return toast('Type an amount in rupees, like 40');
    const resolution = window.prompt('What did you do? The customer sees this, e.g. "Sent a new packet"' + (amount ? ' (leave empty for "Added ₹' + amount + ' to your Kripfresh wallet")' : ''), '');
    if (resolution === null || (!amount && !resolution.trim())) return;
    try { await api(`/api/staff/orders/${encodeURIComponent(id)}/problem/resolve`, { method: 'POST', body: { resolution, ...(amount ? { credit: amount } : {}) } }); toast(amount ? `Sorted. ₹${amount} added to their wallet.` : 'Marked sorted. The customer sees what you did.'); } catch (e) { toast(e.message); }
    return loadOrders();
  }
  if (act === 'packlist') { const o = orders.find(x => x.id === id); return o && printPacking(o, o.items.filter(i => (i.sellerName || 'Kripfresh') === data.store), data.store); }
  let ref = '';
  if (act === 'refunded') {
    ref = window.prompt(`Refund for ${id}: type the UPI or bank reference (optional), or type WALLET to give it as Kripfresh wallet credit instead:`, '');
    if (ref === null) return;
    if (ref.trim().toLowerCase() === 'wallet') {
      try { await run('refunded', { wallet: true }); toast(`Refund for ${id} added to the customer's wallet`); } catch (e) { toast(e.message); }
      return loadOrders();
    }
  }
  if (act === 'out') { sending.set(id, sending.get(id) || { name: '', phone: '', via: 'own', link: '' }); expanded.add(id); return renderOrders(); }
  if (act === 'handoff') {
    const o = orders.find(x => x.id === id);
    const h = (o.handoffs || []).find(x => x.from === 'shop') || (o.handoffs || [])[0] || { from: 'shop', via: 'own', name: o.rider?.name || '', phone: o.rider?.phone || '', link: '' };
    handoffEditing.set(id, { from: h.from, via: h.via, name: h.name, phone: h.phone, link: h.link });
    expanded.add(id);
    return renderOrders();
  }
  if (act === 'hcancel') { handoffEditing.delete(id); return renderOrders(); }
  if (act === 'hsave') {
    try {
      await api(`/api/staff/orders/${encodeURIComponent(id)}/delivery`, { method: 'PUT', body: { from: handoffEditing.get(id)?.from || 'shop', ...readHandoff(id) } });
      handoffEditing.delete(id);
      toast('Delivery person saved');
      await loadOrders();
    } catch (e) {
      const box = document.querySelector(`[data-hform="${CSS.escape(id)}"] .field-err`);
      if (box) box.textContent = e.message; else toast(e.message);
    }
    return;
  }
  busy.add(id);
  renderOrders();
  try {
    if (act === 'pack') { await run('pack'); toast(`${id} marked packed`); }
    if (act === 'qty') {
      const { order } = await run('items', { id: data.item, qty: Number(data.q) });
      toast(`${id}: new total ${inr(order.total)}`);
    }
    if (act === 'send') {
      const f = sending.get(id) || {};
      await run('out-for-delivery', { riderName: f.name, riderPhone: f.phone, via: f.via || 'own', link: f.link || '' });
      sending.delete(id);
      toast(`${id} is out for delivery${f.name ? ` with ${f.name}` : ''}`);
    }
    if (act === 'delivered') await run('delivered');
    if (act === 'cash') { await run('cash-collected'); toast(`Cash for ${id} recorded`); }
    if (act === 'cancel') { await run('cancel', { reason }); toast(`${id} cancelled`); }
    if (act === 'refunded') { await run('refunded', { ref }); toast(`Refund for ${id} recorded`); }
  } catch (e) {
    toast(e.message);
  }
  busy.delete(id);
  await loadOrders();
}

/** A printable invoice / packing slip for one order (opens the browser's print window). */
/** A packing list for one store's part of an order: what to pick, no prices. */
function printPacking(o, items, storeName) {
  const w = window.open('', '_blank');
  if (!w) { toast('Allow pop-ups for this site to print'); return; }
  const rows = items.filter(i => i.qty > 0).map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.name)}</td><td>${esc(i.qtyText)}</td><td class="box"></td></tr>`).join('');
  const area = o.address?.areaName || o.area || '';
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Packing ${esc(o.id)}</title><style>
    body{font:15px/1.45 system-ui,sans-serif;color:#111;margin:28px;max-width:680px}h1{font-size:20px;margin:0}.muted{color:#555}
    table{width:100%;border-collapse:collapse;margin-top:16px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #ccc}
    td.box{width:28px}td.box::after{content:"";display:inline-block;width:16px;height:16px;border:1.5px solid #111}
    @media print{body{margin:10mm}button{display:none}}</style></head><body>
    <h1>Packing list · ${esc(o.id)}</h1>
    <p><b>${esc(storeName)}</b> · ${items.length} item${items.length === 1 ? '' : 's'}${area ? ' · for ' + esc(area) : ''}<br>
    <span class="muted">${new Date(o.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}${o.slot?.label ? ' · Deliver ' + esc(o.slot.label) : ''}</span></p>
    ${o.prefs?.ifMissing ? `<p>If an item is not available: <b>${esc(o.prefs.ifMissing)}</b></p>` : ''}
    <table><thead><tr><th>#</th><th>Item</th><th>Qty</th><th>Packed</th></tr></thead><tbody>${rows}</tbody></table>
    <button onclick="print()">Print</button></body></html>`);
  w.document.close();
  w.focus();
  w.print();
}

function printInvoice(o) {
  if (!o) return;
  const w = window.open('', '_blank');
  if (!w) { toast('Allow pop-ups for this site to print'); return; }
  const a = o.address;
  const rows = o.items.filter(i => i.qty > 0).map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.name)}</td><td>${esc(i.qtyText)}</td><td class="r">${inr(i.total)}</td></tr>`).join('');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${esc(o.id)}</title><style>
    body{font:14px/1.45 system-ui,sans-serif;color:#111;margin:32px;max-width:720px}h1{font-size:22px;margin:0}.top{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #1e9b26;padding-bottom:12px}
    .muted{color:#555}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{text-align:left;padding:7px 6px;border-bottom:1px solid #ddd}.r{text-align:right}
    .tot td{font-weight:700;border-top:2px solid #111}.two{display:flex;gap:40px;margin-top:18px}.foot{margin-top:28px;font-size:12px;color:#555}
    @media print{body{margin:12mm}button{display:none}}</style></head><body>
    <div class="top"><div><h1>Kripfresh</h1></div>
    <div class="r"><b>Invoice ${esc(o.id)}</b><div class="muted">${new Date(o.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</div></div></div>
    <div class="two"><div><b>Deliver to</b><div>${esc(o.customer.name)} · ${esc(o.customer.phone)}</div><div>${esc(a.line)}</div><div>${esc(a.areaName)}, Chennai ${esc(a.pin)}</div></div>
    <div><b>Payment</b><div>${o.payment.method === 'online' ? 'Paid online' : 'Cash on delivery'}</div><div class="muted">${esc((PAY[o.payment.status] || [o.payment.status])[0])}</div></div></div>
    <table><thead><tr><th>#</th><th>Item</th><th>Qty</th><th class="r">Amount</th></tr></thead><tbody>${rows}
    ${o.discount?.total ? `<tr><td></td><td colspan="2">Discount${o.discount.coupon ? ` (${esc(o.discount.coupon.code)})` : ''}</td><td class="r">−${inr(o.discount.total)}</td></tr>` : ''}
    <tr><td></td><td colspan="2">Delivery${o.deliveryFree ? ' (free)' : ''}</td><td class="r">${inr(o.deliveryCharge)}</td></tr>
    ${o.tip ? `<tr><td></td><td colspan="2">Rider tip</td><td class="r">${inr(o.tip)}</td></tr>` : ''}
    <tr class="tot"><td></td><td colspan="2">Total</td><td class="r">${inr(o.total)}</td></tr></tbody></table>
    <p class="foot">Prices include taxes. Thank you for shopping with Kripfresh.</p>
    <button onclick="print()">Print</button></body></html>`);
  w.document.close();
  w.focus();
  w.print();
}

// Keep what is typed in the rider form across the list's automatic refresh.
$('#orderList').addEventListener('change', e => {
  const c = e.target.closest('[data-pick]');
  if (!c) return;
  if (c.checked) picked.add(c.dataset.pick); else picked.delete(c.dataset.pick);
  paintBulk();
});
$('#bulkAll')?.addEventListener('click', () => {
  orders.filter(o => o.status === 'placed').forEach(o => picked.add(o.id));
  renderOrders();
});
$('#bulkClear')?.addEventListener('click', () => { picked.clear(); renderOrders(); });
$('#bulkPack')?.addEventListener('click', async () => {
  const ids = [...picked];
  if (!ids.length || !window.confirm(`Mark ${ids.length} order${ids.length === 1 ? '' : 's'} as packed?`)) return;
  try {
    const r = await api('/api/staff/orders/bulk', { method: 'POST', body: { action: 'pack', ids } });
    picked.clear();
    toast(`${r.done.length} marked packed${r.skipped.length ? `; ${r.skipped.length} skipped (no longer new)` : ''}`);
  } catch (err) { toast(err.message); }
  loadOrders();
});
$('#orderList').addEventListener('input', e => {
  const el = e.target.closest('[data-rider]');
  const f = el && sending.get(el.dataset.id);
  if (f) f[el.dataset.rider] = el.value;
});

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
      catalogue = c.products.map(([id, name, d, price, , size, img, kg, seller]) => ({
        id: String(id), name, img, seller, size: kg ? 'per kg' : size, price, dept: c.departments[d].name, key: ' ' + norm(name + ' ' + (seller || '')) + ' ',
      }));
      resolve(catalogue);
    };
    s.onerror = () => reject(new Error('Could not load the product list'));
    document.head.appendChild(s);
  });
}

function stockRow(p, out) {
  const src = p.img || '';
  return `
    <div class="stock-row${out ? ' is-out' : ''}">
      <span class="stock-photo${src ? '' : ' none'}">${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : icon('box')}</span>
      <div class="stock-name"><b>${esc(p.name)}</b><span class="cell-sub">${esc([p.seller, p.dept, p.size, p.price ? inr(p.price) : ''].filter(Boolean).join(' · '))}${out?.at ? ` · marked by ${esc(out.by)}, ${fmtTime(out.at)}` : ''}</span></div>
      <span class="stock-state ${out ? 'pay-bad' : 'pay-ok'}">${out ? 'Out of stock' : 'In stock'}</span>
      <span class="row-btns"><button type="button" class="btn btn-sm ${out ? 'btn-tint' : 'btn-secondary'}" data-stock="${esc(p.id)}" data-in="${out ? '1' : '0'}">${out ? 'Back in stock' : 'Mark out of stock'}</button>
      ${PORTAL === 'admin' && p.price ? `<button type="button" class="btn btn-sm btn-danger" data-premove="${esc(p.id)}">Remove</button>` : ''}</span>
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

async function loadWants() {
  const box = $('#wantList');
  if (!box) return;
  if (me.role !== 'owner') { box.closest('.panel').hidden = true; return; }
  try {
    const { wants } = await api('/api/staff/wants');
    $('#wantCount').textContent = wants.length;
    box.innerHTML = wants.length ? `<div class="want-list">${wants.slice(0, 50).map(w => `<div class="want-row">
        <div><b>${esc(w.name)}</b><span class="cell-sub">${w.asks} ask${w.asks === 1 ? '' : 's'} · last ${fmtTime(w.last)}${Object.keys(w.areas || {}).length ? ' · ' + esc(Object.entries(w.areas).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a]) => a).join(', ')) : ''}</span>
          ${w.phones.length ? `<span class="cell-sub">${w.phones.map(p => `<a href="tel:+91${esc(p)}">${esc(p)}</a>`).join(' · ')}</span>` : ''}</div>
        <span class="want-side"><span class="${w.inStockNow ? 'pay-ok' : 'due-text'}">${w.inStockNow ? 'Back in stock: call them' : 'Still out'}</span>
          ${w.inStockNow ? `<button type="button" class="btn btn-sm btn-tint" data-wdone="${esc(w.key)}">Called them</button>` : ''}</span></div>`).join('')}</div>`
      : '<p class="muted small">No requests yet.</p>';
  } catch (e) {
    box.innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
  }
}

async function loadStock() {
  loadWants();
  try {
    outOfStock = (await api('/api/staff/stock')).out;
    renderStock();
    await loadCatalogue();
    renderStock();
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
  const wd = e.target.closest('[data-wdone]');
  if (wd) {
    wd.disabled = true;
    try { await api('/api/staff/wants/done', { method: 'POST', body: { key: wd.dataset.wdone } }); toast('Done. New requests for it start a fresh list.'); } catch (err) { toast(err.message); }
    return loadWants();
  }
  const rm = e.target.closest('[data-premove]');
  if (rm) return removeProduct(rm);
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
// A seller's photo is cleaned up here before upload: a plain background becomes white and the product is centred on a
// white square with the same margin as every other product, so the shop looks like one tidy catalogue.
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

// A product photo that does not load shows the plain placeholder instead of a broken picture.
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.closest('.stock-photo, .ph-tile, .mp-photo')) return;
  const box = img.parentElement;
  box.classList.add('none');
  img.replaceWith(document.createRange().createContextualFragment(icon('box')));
}, true);

// ---------- Sellers: sign-up (one-time registration fee) ----------
if ($('#signupView')) {
  const toSignup = () => { signupPushed = true; location.hash = 'signup'; $('#loginView').hidden = true; $('#signupView').hidden = false; $('#suShop').focus(); };
  const toLogin = () => { if (signupPushed) { signupPushed = false; history.back(); return; } history.replaceState(null, '', location.pathname); $('#signupView').hidden = true; $('#loginView').hidden = false; $('#loginUser').focus(); };
  $('#toSignup').addEventListener('click', toSignup);
  $('#toLogin').addEventListener('click', toLogin);
  $('#signupForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#suErr').textContent = '';
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const body = { shopName: val('suShop'), name: val('suName'), phone: val('suPhone'), email: val('suEmail'),
        username: val('suUser'), password: $('#suPass').value, agree: $('#suAgree').checked };
      const r = await api('/api/seller/signup', { method: 'POST', body });
      $('#suPass').value = '';
      history.replaceState(null, '', location.pathname);
      signedIn(r);
      if (r.fee && !feeOk(r.fee) && feeSet(r.fee)) payFee();
      else if (r.fee && !feeOk(r.fee)) toast(`Welcome, ${r.shopName}! Kripfresh will call you to confirm your store size and registration fee.`);
      else toast(`Welcome, ${r.shopName}! Add your first product.`);
    } catch (err) {
      $('#suErr').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------- Sellers: my products ----------
let myProducts = [];
let editing = null;   // product being edited, or {} for a new one
let newPhoto = null;  // { blob, type, notes } from cleanPhoto

function deptOptions(selected) {
  const c = window.KRIP_CATALOG;
  return c.groups.map(g => `<optgroup label="${esc(g.name)}">${c.departments.filter(d => d.group === g.id)
    .map(d => `<option value="${esc(d.id)}"${d.id === selected ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</optgroup>`).join('');
}
const deptName = id => window.KRIP_CATALOG?.departments.find(d => d.id === id)?.name || '';

// Sellers manage their own products; the admin manages every product in the shop.
const PRODUCTS_API = PORTAL === 'admin' ? '/api/staff/products' : '/api/seller/products';
const MP_PAGE = 60;
let mpShown = MP_PAGE;

async function loadMyPromos() {
  const box = $('#sPromoList');
  if (!box) return;
  try {
    const { promos } = await api('/api/seller/promos');
    const label = { pending: 'Waiting for the shop to approve', approved: 'Approved', rejected: 'Not approved', stopped: 'Stopped' };
    box.innerHTML = promos.length ? promos.slice(0, 20).map(x => `<div class="promo-row">
        <div><b>${x.pct}% off · ${esc(x.products)}</b>${x.title ? ` · ${esc(x.title)}` : ''}
          <span class="cell-sub">${x.from === x.to ? esc(x.from) : `${esc(x.from)} to ${esc(x.to)}`} · ${x.live ? '<b class="ok-text">● Running now</b>' : esc(label[x.status] || x.status)}${x.note ? ` · ${esc(x.note)}` : ''}</span></div>
        ${['pending', 'approved'].includes(x.status) ? `<button type="button" class="btn btn-sm btn-secondary" data-pstop="${esc(x.id)}">Stop</button>` : ''}</div>`).join('')
      : '<p class="muted small">Run a discount to sell more: choose the products, how much off and for which days. The shop approves it, then customers see the lower price.</p>';
  } catch { /* not for this account */ }
}
function newPromo() {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal promo-dlg';
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const week = new Date(Date.now() + 330 * 60000 + 6 * 864e5).toISOString().slice(0, 10);
  const list = myProducts.filter(p => p.review !== 'rejected');
  dlg.innerHTML = `
    <div class="modal-head"><h2>New discount</h2><button class="icon-btn" type="button" data-x aria-label="Close">${icon('x')}</button></div>
    <form class="modal-body form">
      <label class="field"><span class="field-label">How much off (%)</span><input name="pct" class="input" type="number" min="5" max="50" step="1" value="10" required /></label>
      <label class="field"><span class="field-label">Name (optional, e.g. Weekend fruit sale)</span><input name="title" class="input" maxlength="60" /></label>
      <div class="set-fields two"><label class="field"><span class="field-label">First day</span><input name="from" class="input" type="date" min="${today}" value="${today}" required /></label>
        <label class="field"><span class="field-label">Last day</span><input name="to" class="input" type="date" min="${today}" value="${week}" required /></label></div>
      <label class="fd-check"><input type="checkbox" name="all" checked /><span>All my products</span></label>
      <div class="promo-pick" hidden><input class="input" type="search" placeholder="Search your products" aria-label="Search your products" />
        <div class="promo-items">${list.map(p => `<label><input type="checkbox" value="${esc(p.id)}" /> ${esc(p.name)} <span class="muted small">${inr(p.price)}</span></label>`).join('')}</div></div>
      <p class="muted small">The discount comes off your price, so your earnings on these products are lower while it runs.</p>
      <button type="submit" class="btn btn-primary btn-block">Send to the shop for approval</button>
    </form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const f = dlg.querySelector('form');
  const pick = dlg.querySelector('.promo-pick');
  f.all.addEventListener('change', () => { pick.hidden = f.all.checked; });
  pick.querySelector('input[type=search]').addEventListener('input', e => {
    const q = e.target.value.toLowerCase();
    pick.querySelectorAll('.promo-items label').forEach(l => { l.hidden = q && !l.textContent.toLowerCase().includes(q); });
  });
  dlg.addEventListener('click', e => { if (e.target.closest('[data-x]')) dlg.close(); });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const ids = [...pick.querySelectorAll('.promo-items input:checked')].map(i => i.value);
    try {
      await api('/api/seller/promos', { method: 'POST', body: { pct: Number(f.pct.value), title: f.title.value, from: f.from.value, to: f.to.value, all: f.all.checked, ids } });
      dlg.close();
      toast('Sent. The shop will approve it soon.');
      loadMyPromos();
    } catch (err) { toast(err.message); }
  });
  dlg.showModal();
}
$('#sPromoNew')?.addEventListener('click', newPromo);
$('#sPromoList')?.addEventListener('click', async e => {
  const b = e.target.closest('[data-pstop]');
  if (!b || !confirm('Stop this discount? Prices go back to normal.')) return;
  try { await api(`/api/seller/promos/${encodeURIComponent(b.dataset.pstop)}/stop`, { method: 'POST' }); toast('Stopped'); } catch (err) { toast(err.message); }
  loadMyPromos();
});

async function loadMyProducts() {
  loadMyPromos();
  try {
    await loadCatalogue().catch(() => {}); // for the category names
    myProducts = (await api(PRODUCTS_API)).products;
    renderMyProducts();
  } catch (e) {
    toast(e.message);
  }
}

const stockText = p => (p.stock === null || p.stock === undefined ? ''
  : p.stock <= 0 ? '<span class="mp-left out">Out of stock</span>'
  : `<span class="mp-left${p.stock <= 5 ? ' low' : ''}">${p.stock}${p.kg ? ' kg' : ''} left</span>`);

function renderMyProducts() {
  const q = ($('#mpSearch')?.value || '').trim().toLowerCase();
  const list = q ? myProducts.filter(p => `${p.name} ${deptName(p.dept)} ${p.sellerName || ''}`.toLowerCase().includes(q)) : myProducts;
  $('#myCount').textContent = list.length;
  if ($('#mpNoPhoto')) $('#mpNoPhoto').hidden = !myProducts.length;
  if ($('#mpMore')) $('#mpMore').hidden = list.length <= mpShown;
  const admin = PORTAL === 'admin';
  const due = !admin && me?.fee && !feeOk(me.fee);
  $('#myProducts').innerHTML = (admin ? '' : statusBanner()) + (due ? feeBanner() : '') + (list.length ? list.slice(0, admin ? mpShown : list.length).map(p => `
    <article class="mp-card${p.inStock ? '' : ' is-out'}">
      <span class="mp-photo">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : icon('box')}</span>
      <div class="mp-info">
        <b>${esc(p.name)}</b>
        <span class="cell-sub">${esc([deptName(p.dept), p.size].filter(Boolean).join(' · '))}</span>
        <span class="mp-price">${inr(p.price)}${p.mrp > p.price ? ` <s>${inr(p.mrp)}</s>` : ''}${p.kg ? ' <small>/kg</small>' : ''} ${stockText(p)}</span>
        ${admin ? `<span class="cell-sub">${p.demo ? 'Demo product' : `Sold by ${esc(p.sellerName || p.seller)}`}</span>` : ''}
        ${p.master && !admin ? '<span class="tag">Shared listing</span>' : ''}
        ${p.review === 'pending' ? '<span class="tag warn">In review: not in the shop yet</span>'
          : p.review === 'rejected' ? `<span class="tag bad">Not approved${p.reviewNote ? `: ${esc(p.reviewNote)}` : ''}. Edit it to send it again.</span>` : ''}
      </div>
      <div class="mp-actions">
        <button type="button" class="btn btn-sm ${p.inStock ? 'btn-secondary' : 'btn-tint'}" data-mp="stock" ${p.stock !== null && p.stock !== undefined && p.stock <= 0 ? 'hidden' : ''} data-id="${esc(p.id)}">${p.inStock ? 'Mark out of stock' : 'Back in stock'}</button>
        ${p.feedId && !admin ? '<span class="cell-sub mp-feed">Updates from your billing system</span>' : `
        <button type="button" class="btn btn-sm btn-secondary" data-mp="edit" data-id="${esc(p.id)}">Edit</button>
        <button type="button" class="btn btn-sm btn-danger" data-mp="delete" data-id="${esc(p.id)}">Delete</button>`}
      </div>
    </article>`).join('') : q ? '<p class="empty-state">No products match your search.</p>' : `
    <div class="mp-empty">
      <span class="mp-empty-ic">${icon('box')}</span>
      <h2>Add your first product</h2>
      <p class="muted">Take a photo with your phone, set the price, and send it for a quick check by Kripfresh. ${commInfo && !commInfo.none ? `Kripfresh keeps ${esc(commInfo.rule)}.` : 'No commission on your sales.'}</p>
      <button type="button" class="btn btn-primary" data-mp="add">+ Add product</button>
    </div>`);
}

function productDialog() {
  let dlg = $('#productDlg');
  if (dlg) return dlg;
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="productDlg" class="modal photo-dlg" aria-labelledby="pdTitle">
      <div class="modal-head"><h2 id="pdTitle">Add product</h2>
        <button type="button" class="icon-btn" data-pd="close" aria-label="Close">${icon('x')}</button></div>
      <form class="modal-body pd-form" id="pdForm" novalidate>
        <div class="pd-photo-row">
          <label class="ph-tile ph-new pd-photo" id="pdPhoto" title="Take or choose a photo">
            <span class="ph-empty">${icon('plus')}<br>Add photo</span>
            <input type="file" id="pdFile" accept="image/*" hidden>
          </label>
          <div class="pd-photo-help">
            <b>Product photo</b>
            <p class="muted small">Tap the square to take or choose a photo. The background is cleaned to white automatically.</p>
            <details class="ph-tips"><summary>Tips for a good photo</summary>
              <ul><li>A full, sealed pack: not empty or opened.</li>
              <li>On a white sheet or a plain wall, nothing else around.</li>
              <li>Daylight, label facing the camera, phone held straight.</li>
              <li>Product fills most of the frame. No hands.</li></ul></details>
          </div>
        </div>
        <p class="ph-notes" id="pdNotes" hidden></p>
        <label class="field"><span class="field-label">Product name</span>
          <input id="pdName" class="input" maxlength="80" placeholder="e.g. Aashirvaad Atta 5 kg" /></label>
        <label class="field"><span class="field-label">Category</span>
          <select id="pdDept" class="input"></select></label>
        <div class="set-fields two">
          <label class="field"><span class="field-label">Selling price (₹)</span>
            <input id="pdPrice" class="input" type="number" inputmode="decimal" min="1" step="0.01" /></label>
          <label class="field"><span class="field-label">MRP (₹, optional)</span>
            <input id="pdMrp" class="input" type="number" inputmode="decimal" min="1" step="0.01" /></label>
        </div>
        <label class="check"><input type="checkbox" id="pdKg"> Sold loose by weight (price per kg)</label>
        <label class="field" id="pdSizeField"><span class="field-label">Pack size</span>
          <input id="pdSize" class="input" maxlength="30" placeholder="e.g. 500 g, 1 L, 6 pcs" /></label>
        <label class="field"><span class="field-label">Stock quantity (optional)</span>
          <input id="pdStock" class="input" type="number" inputmode="decimal" min="0" step="any" placeholder="Leave empty if you don't count stock" />
          <span class="muted small">Goes down with each order. At 0 the product shows as out of stock.</span></label>
        <details class="pd-more" id="pdMore">
          <summary>Product details for customers <span class="muted small">(optional, recommended)</span></summary>
          <p class="muted small">Shown on the product page in the shop. Copy them from the pack label.</p>
          <label class="field"><span class="field-label">Brand</span><input id="pdBrand" class="input" maxlength="60" placeholder="e.g. Aashirvaad" /></label>
          <label class="field"><span class="field-label">About this product</span>
            <textarea id="pdDesc" class="input" rows="3" maxlength="1500" placeholder="What it is, how to use it, what makes it good"></textarea></label>
          <label class="field"><span class="field-label">Key features (one per line, up to 8)</span>
            <textarea id="pdFeatures" class="input" rows="3" placeholder="100% whole wheat&#10;No added preservatives"></textarea></label>
          <div class="set-fields two">
            <label class="field"><span class="field-label">Shelf life</span><input id="pdShelf" class="input" maxlength="60" placeholder="e.g. 6 months" /></label>
            <label class="field"><span class="field-label">Country of origin</span><input id="pdOrigin" class="input" maxlength="60" placeholder="e.g. India" /></label>
          </div>
          <label class="field"><span class="field-label">Ingredients</span>
            <textarea id="pdIngr" class="input" rows="2" maxlength="1000"></textarea></label>
          <label class="field"><span class="field-label">Manufacturer name and address</span>
            <textarea id="pdMaker" class="input" rows="2" maxlength="300"></textarea></label>
        </details>
        <p class="field-err" id="pdErr" role="alert"></p>
        <div class="ph-actions">
          <button type="button" class="btn btn-secondary" data-pd="close">Cancel</button>
          <button type="submit" class="btn btn-primary" id="pdSave">Save product</button>
        </div>
      </form>
    </dialog>`);
  dlg = $('#productDlg');
  $('#pdKg').addEventListener('change', () => { $('#pdSizeField').hidden = $('#pdKg').checked; });
  $('#pdFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    photoTile('<span class="ph-empty">Cleaning up…</span>');
    try {
      newPhoto = await cleanPhoto(file);
      setPhotoTile(URL.createObjectURL(newPhoto.blob));
      $('#pdNotes').hidden = !newPhoto.notes.length;
      $('#pdNotes').textContent = newPhoto.notes.join(' ');
    } catch (err) {
      newPhoto = null;
      setPhotoTile(editing?.img || '');
      $('#pdNotes').hidden = false;
      $('#pdNotes').textContent = err.message;
    }
  });
  dlg.addEventListener('click', e => { if (e.target.closest('[data-pd="close"]')) dlg.close(); });
  $('#pdForm').addEventListener('submit', saveProduct);
  return dlg;
}

// The tile is the label of the file input: change what it shows but keep the input (and its listener).
function photoTile(html) {
  const input = $('#pdFile');
  $('#pdPhoto').innerHTML = html;
  $('#pdPhoto').appendChild(input);
}
const setPhotoTile = src => photoTile(src ? `<img src="${esc(src)}" alt="Product photo">` : `<span class="ph-empty">${icon('plus')}<br>Add photo</span>`);

// ---------- one list of products: a seller first looks for the product in Kripfresh's list ----------
function findDialog() {
  let dlg = $('#findDlg');
  if (dlg) return dlg;
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="findDlg" class="modal find-dlg" aria-labelledby="fdTitle">
      <div class="modal-head"><h2 id="fdTitle">Add a product</h2><button type="button" class="icon-btn" id="fdClose" aria-label="Close">${icon('x')}</button></div>
      <div class="modal-body">
        <p class="muted small" id="fdIntro">Type the product's name. If Kripfresh already lists it, tap <b>Sell this</b> and add your price: one listing, many stores.</p>
        <input id="fdQ" class="input" type="search" placeholder="e.g. apple, tomato, Aashirvaad atta" autocomplete="off" />
        <div id="fdList" class="fd-list" aria-live="polite"></div>
        <div id="fdSell" class="fd-sell" hidden>
          <div class="fd-pick" id="fdPick"></div>
          <div class="hf-grid">
            <label class="field"><span class="field-label">Your price (₹)</span><input id="fdPrice" class="input" type="number" min="1" step="0.01" inputmode="decimal" /></label>
            <label class="field"><span class="field-label">MRP (₹, optional)</span><input id="fdMrp" class="input" type="number" min="1" step="0.01" inputmode="decimal" /></label>
            <label class="field"><span class="field-label">Stock (empty = not counted)</span><input id="fdStock" class="input" type="number" min="0" step="0.25" inputmode="decimal" /></label>
          </div>
          <p class="field-err" id="fdErr" role="alert"></p>
          <div class="fd-actions"><button type="button" class="btn btn-secondary" id="fdBack">Back</button><button type="button" class="btn btn-primary" id="fdSave">Start selling</button></div>
        </div>
        <button type="button" class="btn btn-secondary fd-new" id="fdNew">Not in the list? Add a new product</button>
      </div>
    </dialog>`);
  dlg = $('#findDlg');
  let timer;
  let picked = null;
  $('#fdClose').addEventListener('click', () => dlg.close());
  const show = list => {
    const q = $('#fdQ').value.trim();
    $('#fdList').innerHTML = !q ? '' : list.length ? list.map(p => `
      <div class="fd-row">
        <span class="mp-photo">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : icon('box')}</span>
        <div><b>${esc(p.name)}</b><span class="cell-sub">${esc([p.deptName, p.kg ? 'per kg' : p.size].filter(Boolean).join(' · '))} · ${p.stores} ${p.stores === 1 ? 'store' : 'stores'}</span></div>
        ${p.mine ? '<span class="tag ok">You sell this</span>' : `<button type="button" class="btn btn-sm btn-primary" data-fd="${esc(p.key)}">Sell this</button>`}
      </div>`).join('') : `<p class="muted">Nothing called “${esc(q)}” yet. Add it as a new product below.</p>`;
    dlg._list = list;
  };
  $('#fdQ').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = $('#fdQ').value.trim();
      if (q.length < 2) return show([]);
      try { show((await api(`/api/seller/catalogue?q=${encodeURIComponent(q)}`)).products); } catch (e) { $('#fdList').innerHTML = `<p class="field-err">${esc(e.message)}</p>`; }
    }, 250);
  });
  $('#fdList').addEventListener('click', e => {
    const b = e.target.closest('[data-fd]');
    if (!b) return;
    picked = dlg._list.find(p => p.key === b.dataset.fd);
    $('#fdPick').innerHTML = `<b>${esc(picked.name)}</b><span class="cell-sub">${esc([picked.deptName, picked.kg ? 'price per kg' : picked.size].filter(Boolean).join(' · '))}</span>`;
    $('#fdPrice').value = ''; $('#fdMrp').value = ''; $('#fdStock').value = ''; $('#fdErr').textContent = '';
    $('#fdList').hidden = true; $('#fdQ').hidden = true; $('#fdNew').hidden = true; $('#fdIntro').hidden = true;
    $('#fdSell').hidden = false;
    $('#fdPrice').focus();
  });
  $('#fdBack').addEventListener('click', () => {
    $('#fdSell').hidden = true; $('#fdList').hidden = false; $('#fdQ').hidden = false; $('#fdNew').hidden = false; $('#fdIntro').hidden = false;
  });
  $('#fdSave').addEventListener('click', async () => {
    $('#fdErr').textContent = '';
    $('#fdSave').disabled = true;
    try {
      const price = Number($('#fdPrice').value);
      await api('/api/seller/products/map', { method: 'POST', body: { key: picked.key, price, mrp: $('#fdMrp').value ? Number($('#fdMrp').value) : price,
        stock: $('#fdStock').value === '' ? null : Number($('#fdStock').value) } });
      dlg.close();
      toast(`You now sell ${picked.name}. Customers near your shop see your price.`);
      await loadMyProducts();
    } catch (err) { $('#fdErr').textContent = err.message; }
    finally { $('#fdSave').disabled = false; }
  });
  $('#fdNew').addEventListener('click', () => { dlg.close(); openProduct(null, $('#fdQ').value.trim()); });
  return dlg;
}
function openFind(q = '') {
  const dlg = findDialog();
  $('#fdSell').hidden = true; $('#fdList').hidden = false; $('#fdQ').hidden = false; $('#fdNew').hidden = false; $('#fdIntro').hidden = false;
  $('#fdQ').value = q;
  $('#fdList').innerHTML = '';
  dlg.showModal();
  if (q) $('#fdQ').dispatchEvent(new Event('input'));
  $('#fdQ').focus();
}

function openProduct(p = null, name = '') {
  const dlg = productDialog();
  editing = p || {};
  newPhoto = null;
  $('#pdTitle').textContent = p ? 'Edit product' : 'Add product';
  $('#pdDept').innerHTML = `<option value="">Choose a category</option>${deptOptions(p?.dept)}`;
  $('#pdName').value = p?.name || name;
  $('#pdPrice').value = p?.price ?? '';
  $('#pdMrp').value = p && p.mrp > p.price ? p.mrp : '';
  $('#pdKg').checked = Boolean(p?.kg);
  $('#pdSize').value = p && !p.kg ? p.size || '' : '';
  $('#pdSizeField').hidden = Boolean(p?.kg);
  $('#pdStock').value = p?.stock ?? '';
  $('#pdBrand').value = p?.brand || '';
  $('#pdDesc').value = p?.description || '';
  $('#pdFeatures').value = (p?.features || []).join('\n');
  $('#pdShelf').value = p?.shelfLife || '';
  $('#pdOrigin').value = p?.origin || '';
  $('#pdIngr').value = p?.ingredients || '';
  $('#pdMaker').value = p?.manufacturer || '';
  $('#pdMore').open = Boolean(p?.brand || p?.description || p?.features?.length);
  $('#pdErr').textContent = '';
  $('#pdNotes').hidden = true;
  setPhotoTile(p?.img || '');
  dlg.showModal();
}

const blobBase64 = blob => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1]);
  r.onerror = rej;
  r.readAsDataURL(blob);
});

async function saveProduct(e) {
  e.preventDefault();
  $('#pdErr').textContent = '';
  if (!editing.id && !newPhoto) { $('#pdErr').textContent = 'Add a photo of the product'; return; }
  const body = {
    name: val('pdName'), dept: $('#pdDept').value, price: Number($('#pdPrice').value),
    mrp: $('#pdMrp').value ? Number($('#pdMrp').value) : '', kg: $('#pdKg').checked, size: val('pdSize'),
    stock: $('#pdStock').value === '' ? null : Number($('#pdStock').value),
    brand: val('pdBrand'), description: $('#pdDesc').value.trim(), features: $('#pdFeatures').value,
    shelfLife: val('pdShelf'), origin: val('pdOrigin'), ingredients: $('#pdIngr').value.trim(), manufacturer: $('#pdMaker').value.trim(),
  };
  if (body.mrp === '') body.mrp = body.price;
  $('#pdSave').disabled = true;
  try {
    if (newPhoto) Object.assign(body, { image: await blobBase64(newPhoto.blob), type: newPhoto.type });
    if (editing.id) await api(`${PRODUCTS_API}/${encodeURIComponent(editing.id)}`, { method: 'PUT', body });
    else await api(PRODUCTS_API, { method: 'POST', body });
    $('#productDlg').close();
    toast(me?.role === 'seller' ? (editing.id ? 'Saved. Changes to the name, photo or details are checked by Kripfresh before they show.' : 'Product added. It shows in the shop once Kripfresh approves it.')
      : editing.id ? 'Product updated' : 'Product added. It is in the shop now.');
    await loadMyProducts();
  } catch (err) {
    $('#pdErr').textContent = err.message;
    if (/already lists/.test(err.message) && PORTAL === 'vendor') { $('#productDlg').close(); openFind(body.name); toast(err.message); }
  } finally {
    $('#pdSave').disabled = false;
  }
}

/** A product the seller sells from Kripfresh's list: they change only their price and stock. */
async function editMapped(p) {
  const price = window.prompt(`Your price for ${p.name} (₹${p.kg ? ' per kg' : ''})`, String(p.price));
  if (price === null) return;
  const stock = window.prompt('Stock left (leave empty if you do not count it)', p.stock ?? '');
  if (stock === null) return;
  try {
    await api(`${PRODUCTS_API}/${encodeURIComponent(p.id)}`, { method: 'PUT', body: { price: Number(price), mrp: Math.max(Number(price), p.mrp || 0), stock: stock === '' ? null : Number(stock) } });
    toast('Price and stock saved');
    await loadMyProducts();
  } catch (err) { toast(err.message); }
}

// Loads a product photo the way the shop does. 'bad': missing, broken or too small (the shop hides these);
// 'slow': did not answer in time, so it is left alone rather than deleted by mistake.
function checkPhoto(src) {
  if (!src) return Promise.resolve('bad');
  return new Promise(resolve => {
    const img = new Image();
    const done = r => { clearTimeout(timer); img.onload = img.onerror = null; resolve(r); };
    const timer = setTimeout(() => done('slow'), 20000);
    img.referrerPolicy = 'no-referrer';
    img.onload = () => done(Math.max(img.naturalWidth, img.naturalHeight) < 150 ? 'bad' : 'ok');
    img.onerror = () => done('bad');
    img.src = src;
  });
}

async function removeNoPhoto(btn) {
  const label = btn.textContent;
  btn.disabled = true;
  try {
    await loadMyProducts();
    const list = [...myProducts];
    if (!list.length) return toast('There are no products to check');
    const bad = [];
    let slow = 0, checked = 0, next = 0;
    const worker = async () => {
      while (next < list.length) {
        const p = list[next++];
        const r = await checkPhoto(p.img);
        if (r === 'bad') bad.push(p); else if (r === 'slow') slow++;
        btn.textContent = `Checking photos ${++checked} of ${list.length}…`;
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const slowNote = slow ? `\n\n${slow} photo${slow === 1 ? '' : 's'} took too long to load and ${slow === 1 ? 'was' : 'were'} left alone. Try again later.` : '';
    if (!bad.length) return window.alert(`Every product's photo loads. Nothing to remove.${slowNote}`);
    const names = bad.slice(0, 12).map(p => `• ${p.name}`).join('\n') + (bad.length > 12 ? `\n…and ${bad.length - 12} more` : '');
    if (!window.confirm(`${bad.length} product${bad.length === 1 ? ' has' : 's have'} no photo that loads:\n\n${names}\n\nDelete ${bad.length === 1 ? 'it' : 'them'} from the shop? This cannot be undone.${slowNote}`)) return;
    btn.textContent = 'Deleting…';
    const { deleted } = await api(`${PRODUCTS_API}/delete`, { method: 'POST', body: { ids: bad.map(p => p.id) } });
    toast(`${deleted} product${deleted === 1 ? '' : 's'} deleted`);
    await loadMyProducts();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.textContent = label;
    btn.disabled = false;
  }
}

if ($('#productsView')) {
  $('#mpNoPhoto')?.addEventListener('click', e => removeNoPhoto(e.currentTarget));
  $('#mpCsvDown')?.addEventListener('click', () => { location.href = BASE + '/api/seller/products.csv'; });
  $('#mpCsvUp')?.addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = csvToRows(await file.text());
      if (!rows.length) throw new Error('No products found. Use the file from "Download price list" and keep its first line.');
      const r = await api('/api/seller/products/bulk', { method: 'POST', body: { rows } });
      toast(`${r.updated} updated · ${r.unchanged} unchanged${r.errors.length ? ` · ${r.errors.length} not updated (first: line ${r.errors[0].row}, ${r.errors[0].error})` : ''}`);
      loadMyProducts?.();
    } catch (err) {
      toast(err.message);
    }
  });
  $('#addProduct').addEventListener('click', () => (PORTAL === 'vendor' && me?.fee && !feeOk(me.fee) ? payFee() : openProduct()));
  $('#mpSearch')?.addEventListener('input', () => { mpShown = MP_PAGE; renderMyProducts(); });
  $('#mpMore')?.addEventListener('click', () => { mpShown += MP_PAGE; renderMyProducts(); });
  $('#productsView').addEventListener('click', async e => {
    const b = e.target.closest('[data-mp]');
    if (!b || b.disabled) return;
    const p = myProducts.find(x => x.id === b.dataset.id);
    if (b.dataset.mp === 'add') return PORTAL === 'vendor' && me?.fee && !feeOk(me.fee) ? payFee() : PORTAL === 'vendor' ? openFind() : openProduct();
    if (b.dataset.mp === 'edit' && p.master && PORTAL === 'vendor') return editMapped(p);
    if (b.dataset.mp === 'edit') return openProduct(p);
    if (b.dataset.mp === 'delete' && !window.confirm(`Delete "${p.name}" from the shop?`)) return;
    b.disabled = true;
    try {
      if (b.dataset.mp === 'delete') {
        await api(`${PRODUCTS_API}/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
        toast('Product deleted');
      } else {
        await api('/api/staff/stock', { method: 'PUT', body: { id: p.id, inStock: !p.inStock } });
        toast(p.inStock ? 'Marked out of stock' : 'Back in stock');
      }
      await loadMyProducts();
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  });
}

// Admin: set a store's size, which sets its registration fee.
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-size][data-user]');
  if (!b || b.getAttribute('aria-pressed') === 'true') return;
  const user = b.dataset.user;
  const label = b.textContent.trim();
  if (!window.confirm(`Set "${user}" as a ${label.split(' ')[0].toLowerCase()} store? Their registration fee becomes ${label.split(' ').slice(1).join(' ')}.`)) return;
  b.disabled = true;
  try {
    const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/size`, { method: 'POST', body: { size: b.dataset.size } });
    renderUsers(users);
    toast(`Store size saved: ${label}`);
  } catch (err) {
    toast(err.message);
    b.disabled = false;
  }
});

// ---------- Sellers: registration fee, home, earnings, account ----------
const feeOk = fee => ['paid', 'waived'].includes(fee?.status);
const feeSet = fee => Number.isFinite(fee?.amount);
const feeText = fee => (feeSet(fee) ? inr(fee.amount) : 'to be set');
const SIZE_NAMES = { small: 'Small', medium: 'Medium', large: 'Large' };
const sizeFeeList = fees => (fees ? Object.keys(SIZE_NAMES).map(k => `${SIZE_NAMES[k]} ${inr(fees[k])}`).join(' · ') : '');
/** Waiting for approval, or not approved: shown to the seller on Home and in My products. */
/** "Taking orders" switch: a paused store gets no new orders; customers are served by the next nearest store. */
function pauseCard(a) {
  if (!me || me.role !== 'seller' || me.status !== 'approved') return '';
  return a.paused
    ? `<div class="status-card wait pause-card"><div><h2>Orders are paused</h2>
        <p>Customers can't order from your shop now. Your products show from other nearby stores while you're paused.</p></div>
        <button type="button" class="btn btn-primary" data-spause="0">Start taking orders</button></div>`
    : !a.openNow && a.hours ? `<div class="pause-card on"><span class="dot-live off" aria-hidden="true"></span><span><b>Closed now</b><span class="muted small">Opens at ${esc(a.hours.open)}. Change your hours in Account.</span></span>
        <button type="button" class="btn btn-sm btn-secondary" data-goto="account">Opening hours</button></div>`
    : `<div class="pause-card on"><span class="dot-live" aria-hidden="true"></span><span><b>Taking orders</b><span class="muted small">${a.hours ? `Open ${esc(a.hours.open)} to ${esc(a.hours.close)}. ` : ''}Closing early or too busy? Pause new orders.</span></span>
        <button type="button" class="btn btn-sm btn-secondary" data-spause="1">Pause orders</button></div>`;
}

function statusBanner() {
  if (!me || me.role !== 'seller' || !me.status || me.status === 'approved') return '';
  if (me.status === 'pending') {
    return `<div class="status-card wait"><div><h2>Your account is being reviewed</h2>
      <p>Kripfresh checks every new seller. You can add products now: they appear in the shop once your account and each product are approved.</p></div></div>`;
  }
  return `<div class="status-card no"><div><h2>Your seller application was not approved</h2>
    <p>${me.statusNote ? `Reason: “${esc(me.statusNote)}”. ` : ''}Please contact Kripfresh if you have questions.</p></div></div>`;
}
function feeBanner() {
  if (!feeSet(me.fee)) {
    return `<div class="fee-card">
      <div><h2>Your registration fee will be set soon</h2>
        <p>Kripfresh checks your store and sets a one-time fee by store size: ${esc(sizeFeeList(me.fee?.sizeFees))}. You can pay here once it is set. No monthly charges, ${commShort()}.</p></div>
    </div>`;
  }
  return `<div class="fee-card">
      <div><h2>Complete your registration</h2>
        <p>Pay the one-time registration fee${me.fee.sizeLabel ? ` for a ${esc(me.fee.sizeLabel.toLowerCase())} store` : ''} of <b>${feeText(me.fee)}</b> to start listing products. No monthly charges, ${commShort()}.</p></div>
      <button type="button" class="btn btn-primary" data-pay-fee>Pay ${feeText(me.fee)} now</button>
    </div>`;
}
document.addEventListener('click', async e => {
  const pause = e.target.closest('[data-spause]');
  if (pause) {
    const paused = pause.dataset.spause === '1';
    if (paused && !window.confirm('Pause new orders? Customers will be served by other nearby stores until you start again.')) return;
    pause.disabled = true;
    try {
      await api('/api/seller/pause', { method: 'PUT', body: { paused } });
      toast(paused ? 'Orders paused' : 'Taking orders again');
      loadSellerHome();
    } catch (err) {
      toast(err.message);
      pause.disabled = false;
    }
  }
  if (e.target.closest('[data-pay-fee]')) payFee();
  const go = e.target.closest('[data-goto]');
  if (go && VIEWS.includes(go.dataset.goto)) show(go.dataset.goto);
});

// One load per file: a second caller waits for the same load instead of going on before the file has arrived.
const fileLoads = new Map();
function loadOnce(key, make) {
  if (!fileLoads.has(key)) fileLoads.set(key, make().catch(e => { fileLoads.delete(key); throw e; }));
  return fileLoads.get(key);
}
function loadScript(src) {
  return loadOnce(src, () => new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve(); // already in the page's own HTML
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('Could not open the payment page. Please check your connection.')); };
    document.head.appendChild(s);
  }));
}
async function razorpayFee(payment) {
  await loadScript('https://checkout.razorpay.com/v1/checkout.js');
  return new Promise((resolve, reject) => {
    const rzp = new window.Razorpay({
      key: payment.keyId, order_id: payment.orderId, amount: payment.amountPaise, currency: payment.currency || 'INR',
      name: 'Kripfresh', description: 'Seller registration fee (one-time)',
      prefill: { name: payment.name, contact: payment.phone, email: payment.email || undefined },
      theme: { color: '#11873c' }, handler: resolve,
      modal: { ondismiss: () => reject(new Error('dismissed')) },
    });
    rzp.on('payment.failed', r => reject(new Error(r.error?.description || 'Payment failed')));
    rzp.open();
  });
}
async function cashfreeFee(payment) { // the server then asks Cashfree whether the fee is paid
  await loadScript('https://sdk.cashfree.com/js/v3/cashfree.js');
  if (typeof window.Cashfree !== 'function') throw new Error('Could not open the payment page. Please try again.');
  const cashfree = window.Cashfree({ mode: payment.mode === 'production' ? 'production' : 'sandbox' });
  return (await cashfree.checkout({ paymentSessionId: payment.sessionId, redirectTarget: '_modal' })) || {};
}
function testFee(payment) { // development only: the server signs the payment the way Razorpay does
  return new Promise((resolve, reject) => {
    const dlg = $('#payDialog');
    let settled = false;
    $('#payAmount').textContent = inr(payment.amountPaise / 100);
    const finish = async ok => {
      if (settled) return;
      settled = true;
      if (dlg.open) dlg.close();
      if (!ok) return reject(new Error('dismissed'));
      try { resolve(await api('/api/mock/pay', { method: 'POST', body: { orderId: payment.orderId } })); } catch (err) { reject(err); }
    };
    $('#payConfirm').onclick = () => finish(true);
    $('#payCancel').onclick = () => finish(false);
    dlg.onclose = () => finish(false);
    dlg.showModal();
  });
}
/** Back from Cashfree's payment page (?fee=paid): check the fee with Cashfree. */
async function feeReturned() {
  history.replaceState(history.state, '', location.pathname + location.hash);
  try {
    const r = await api('/api/seller/fee/verify', { method: 'POST', body: { check: true } });
    me.fee = r.fee;
    toast(r.paid ? 'Payment received. Your seller account is active: add your first product!' : 'Payment not completed. You can pay any time from Home.');
    if (!$('#shomeView').hidden) loadSellerHome();
  } catch (err) { toast(err.message); }
}
let paying = false;
async function payFee() {
  if (paying) return;
  if (me?.fee && !feeSet(me.fee)) return toast('Kripfresh will set your registration fee after checking your store. You can pay once it is set.');
  paying = true;
  try {
    const { payment } = await api('/api/seller/fee/pay', { method: 'POST', body: {} });
    let fee;
    if (payment.provider === 'cashfree') {
      const out = await cashfreeFee(payment);
      const r = await api('/api/seller/fee/verify', { method: 'POST', body: { check: true } });
      if (!r.paid) throw new Error(out.error ? `Payment not completed${out.error.message ? `: ${out.error.message}` : ''}. You can pay any time from Home.` : 'dismissed');
      fee = r.fee;
    } else {
      const result = payment.provider === 'razorpay' ? await razorpayFee(payment) : await testFee(payment);
      ({ fee } = await api('/api/seller/fee/verify', { method: 'POST', body: result }));
    }
    me.fee = fee;
    toast('Payment received. Your seller account is active: add your first product!');
    show(VIEWS.includes('products') ? 'products' : VIEWS[0]);
  } catch (err) {
    toast(err.message === 'dismissed' ? 'Payment not completed. You can pay any time from Home.' : err.message);
    if (!$('#shomeView').hidden) loadSellerHome();
  } finally {
    paying = false;
  }
}

const stat = (label, value, sub = '', tone = '') => `<div class="sh-stat ${tone}"><span>${esc(label)}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
const STATUS_TONE = { delivered: 'ok', cancelled: 'bad' };
const orderLine = o => `<div class="sh-order"><div><b>${esc(o.id)}</b><span class="cell-sub">${fmtTime(o.createdAt)} · ${o.items.length} item${o.items.length === 1 ? '' : 's'}</span></div>
    <span class="so-status ${STATUS_TONE[o.status] || ''}">${esc(o.statusLabel)}</span><b>${inr(o.total)}</b></div>`;

/** Reads a CSV (with a header line: id, price, mrp, stock) into row objects. Handles quotes and commas in names. */
function csvToRows(text) {
  const lines = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\ufeff/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell); lines.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); lines.push(row); }
  const head = (lines.shift() || []).map(h => h.trim().toLowerCase());
  if (!head.includes('id')) return [];
  return lines.filter(l => l.some(c => c.trim())).map(l => Object.fromEntries(head.map((h, i) => [h, l[i] ?? ''])))
    .map(r => ({ id: r.id.trim(), price: r.price, mrp: r.mrp, stock: r.stock }));
}

/** Last 7 days as small bars, and the best sellers of the last 30 days. */
function insightsHtml(ins) {
  if (!ins) return '';
  const max = Math.max(1, ...ins.days.map(d => d.sales));
  const total = ins.days.reduce((s, d) => s + d.sales, 0);
  const day = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
  const n = ins.days.reduce((s, d) => s + d.orders, 0);
  return `<p class="muted small">Last 7 days: <b>${inr(total)}</b> from ${n} order${n === 1 ? '' : 's'}</p>
    <div class="ins-bars" role="img" aria-label="Sales on each of the last 7 days">${ins.days.map(d =>
      `<div class="ins-bar" title="${esc(day(d.day))}: ${inr(d.sales)} · ${d.orders} orders"><span style="height:${Math.round(d.sales / max * 100)}%"></span><small>${esc(day(d.day))}</small></div>`).join('')}</div>
    <h3 class="ins-h">Best sellers (30 days)</h3>
    ${ins.top.length ? `<ol class="ins-top">${ins.top.map(p => `<li><span>${esc(p.name)}</span><span class="muted small">${p.units} sold</span><b>${inr(p.sales)}</b></li>`).join('')}</ol>`
      : '<p class="muted small">Your best sellers show here once customers start buying.</p>'}`;
}

async function loadSellerHome() {
  try {
    const d = await api('/api/seller/dashboard');
    me.fee = d.fee;
    const s = d.stats;
    const first = (d.account.name || '').split(' ')[0];
    $('#shHello').textContent = `Hello${first ? ', ' + first : ''}`;
    $('#shFee').innerHTML = statusBanner() + pauseCard(d.account) + (feeOk(d.fee) ? '' : feeBanner()) + (d.onlinePayment ? '' : '<p class="muted small">Online payment is not switched on yet: pay at the shop and the admin will activate your account.</p>');
    $('#shStats').innerHTML = [
      stat('To prepare', s.toPrepare, 'orders waiting for you', s.toPrepare ? 'hot' : ''),
      stat('Orders today', s.ordersToday),
      stat('Sales this month', inr(s.salesMonth)),
      stat('Due to you', inr(d.money.balance), `${inr(d.money.pending)} on the way`),
      stat('Products live', s.live, `${s.products} listed`),
      stat('Out of stock', s.outOfStock, '', s.outOfStock ? 'warn' : ''),
    ].join('');
    const pay = d.account.payout;
    const steps = [
      [feeOk(d.fee), feeSet(d.fee) ? `Pay the registration fee (${feeText(d.fee)})` : 'Registration fee: Kripfresh sets it after checking your store', 'shome', true],
      [s.products > 0, 'Add your first product', 'products'],
      [Boolean(d.account.address && d.account.pin), 'Add your shop address', 'account'],
      [Boolean(pay.upi || (pay.account && pay.ifsc)), 'Add UPI or bank details for payouts', 'account'],
    ];
    $('#shCheck').innerHTML = steps.map(([done, text, view, fee]) => `<li class="${done ? 'done' : ''}">
        <span class="sh-tick">${done ? icon('check', 'ic-xs') : ''}</span><span>${esc(text)}</span>
        ${done ? '' : fee ? '<button type="button" class="link-btn" data-pay-fee>Pay now</button>' : `<button type="button" class="link-btn" data-goto="${view}">Do it</button>`}</li>`).join('');
    $('#shInsights').innerHTML = insightsHtml(d.insights);
    const y = d.yesterday;
    if (y && $('#shYesterday')) {
      $('#shYesterday').innerHTML = `<div class="kpis inline tight">${[['Orders', y.orders], ['Sales', inr(y.sales)], ['Cancelled', y.cancelled], ['Problems', y.problems], ['Low stock', y.lowStock], ['Out of stock', y.outOfStock]]
        .map(([k, v]) => `<div class="kpi"><small>${k}</small><b>${v}</b></div>`).join('')}</div>
        <p class="muted small">${d.quality?.score != null ? `Your quality score: <span class="q-score ${d.quality.score < 70 ? 'bad' : d.quality.score < 85 ? 'mid' : 'good'}">${d.quality.score}/100</span> (last 30 days). Fewer cancellations, missing items and complaints raise it; stores with a high score get more orders.`
          : 'Your quality score appears after 5 orders. Fewer cancellations, missing items and complaints raise it.'}</p>`;
    }
    const rv = d.reviews;
    if ($('#shReviews')) $('#shReviews').innerHTML = rv?.count
      ? `<p class="small"><b>★ ${rv.avg}</b> from ${rv.count} rating${rv.count === 1 ? '' : 's'} of orders with your products</p>${rv.list.slice(0, 8).map(x => `<div class="sh-order"><div><b>${'★'.repeat(x.stars)}${'☆'.repeat(5 - x.stars)}</b>${x.comment ? `<span class="cell-sub">“${esc(x.comment)}”</span>` : ''}</div>
        <span class="muted small">${esc(x.name || 'Customer')} · ${new Date(x.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></div>`).join('')}`
      : '<p class="muted small">When customers rate orders with your products, their stars and comments show here.</p>';
    $('#shWanted').innerHTML = d.wanted?.length ? d.wanted.map(w => `<div class="sh-order"><b>${esc(w.name)}</b>
        <span class="mp-left ${w.inStockNow ? '' : 'out'}">${w.asks} ask${w.asks === 1 ? '' : 's'}${w.inStockNow ? ' · back in stock' : ''}</span></div>`).join('')
      : '<p class="muted small">When customers ask for one of your out-of-stock products, it shows here. Restock it to win the order.</p>';
    $('#shRecent').innerHTML = d.recent.length ? d.recent.map(orderLine).join('') : '<p class="muted small">No orders yet. They show here as soon as a customer buys your products.</p>';
    $('#shLow').innerHTML = d.lowStock.length ? d.lowStock.map(p => `<div class="sh-order"><b>${esc(p.name)}</b>
        <span class="mp-left ${p.stock <= 0 ? 'out' : 'low'}">${p.stock <= 0 ? 'Out of stock' : `${p.stock}${p.kg ? ' kg' : ''} left`}</span></div>`).join('')
      : '<p class="muted small">Nothing running low. Set a stock quantity on a product to track it.</p>';
    if ($('#lowAt') && document.activeElement !== $('#lowAt')) $('#lowAt').value = d.lowAt ?? 5;
  } catch (err) {
    toast(err.message);
  }
}

$('#earnCsv')?.addEventListener('click', () => { location.href = BASE + '/api/seller/statement.csv'; });

async function loadEarnings() {
  try {
    const d = await api('/api/seller/earnings');
    const m = d.money;
    $('#earnStats').innerHTML = [
      stat('Earned', inr(m.earned), 'delivered orders'),
      stat('On the way', inr(m.pending), 'not delivered yet'),
      stat('Paid to you', inr(m.paidOut)),
      stat('Balance due', inr(m.balance), 'to be paid to you', m.balance > 0 ? 'hot' : ''),
    ].join('');
    const tag = { pending: 'Waiting for the shop', paid: 'Paid', rejected: 'Not paid', withdrawn: 'Cancelled' };
    $('#earnWithdraw').innerHTML = `<div class="wd-box"><span class="muted small">Ready to withdraw</span><b class="wd-amt">${inr(m.available)}</b>
        ${m.onHold ? `<span class="muted small">${inr(m.onHold)} more becomes ready 24 working hours after delivery</span>` : ''}
        ${m.requested ? `<span class="muted small">${inr(m.requested)} already requested</span>` : ''}</div>
      ${m.available >= 1 ? `<form id="wdForm" class="wd-form"><input class="input" id="wdAmt" inputmode="decimal" value="${m.available}" aria-label="Amount to withdraw">
        <button class="btn btn-primary btn-sm">Withdraw</button></form>` : ''}
      ${(d.requests || []).length ? `<div class="wd-list">${d.requests.slice(0, 6).map(q => `<div class="sh-order"><div><b>${inr(q.amount)}</b>
        <span class="cell-sub">${fmtTime(q.at)} · ${tag[q.status] || q.status}${q.ref ? ' · Ref ' + esc(q.ref) : ''}${q.note ? ' · ' + esc(q.note) : ''}</span></div>
        ${q.status === 'pending' ? `<button type="button" class="link-btn" data-wdcancel="${esc(q.id)}">Cancel</button>` : ''}</div>`).join('')}</div>` : ''}`;
    $('#wdForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/api/seller/payout-requests', { method: 'POST', body: { amount: $('#wdAmt').value } }); toast('Request sent. The shop pays it to your account and you\'ll see the reference here.'); loadEarnings(); }
      catch (err) { toast(err.message); }
    });
    $('#earnWithdraw').querySelectorAll('[data-wdcancel]').forEach(b => b.addEventListener('click', async () => {
      try { await api(`/api/seller/payout-requests/${encodeURIComponent(b.dataset.wdcancel)}`, { method: 'DELETE' }); loadEarnings(); } catch (err) { toast(err.message); }
    }));
    $('#earnPayouts').innerHTML = d.payouts.length ? d.payouts.map(p => `<div class="sh-order"><div><b>${inr(p.amount)}</b>
        <span class="cell-sub">${fmtTime(p.at)}${p.ref ? ' · Ref ' + esc(p.ref) : ''}</span></div></div>`).join('')
      : '<p class="muted small">No payouts yet. Your earnings for delivered orders are paid to the account below.</p>';
    const p = d.payout;
    $('#earnTo').innerHTML = p.upi || p.account ? `${p.upi ? `<p><b>UPI:</b> ${esc(p.upi)}</p>` : ''}${p.account ? `<p><b>Bank:</b> ${esc(p.bank)} · ••••${esc(p.account.slice(-4))} · ${esc(p.ifsc)}<br><span class="muted small">${esc(p.holder)}</span></p>` : ''}`
      : '<p class="muted small">Add your UPI ID or bank account so we can pay you.</p><button type="button" class="btn btn-sm btn-primary" data-goto="account">Add payout details</button>';
    $('#earnOrders').innerHTML = d.orders.length ? `<div class="earn-row earn-head"><span>Order</span><span>Date</span><span>Status</span><span>Your items</span></div>` +
      d.orders.map(o => `<div class="earn-row${o.status === 'cancelled' ? ' is-cancelled' : ''}"><b>${esc(o.id)}</b><span>${fmtTime(o.createdAt)}</span>
        <span class="so-status ${STATUS_TONE[o.status] || ''}">${esc(o.statusLabel)}</span><b>${inr(o.total)}</b></div>`).join('')
      : '<p class="empty-state">No sales yet.</p>';
  } catch (err) {
    toast(err.message);
  }
}

async function loadAccount() {
  try {
    const d = await api('/api/seller/dashboard');
    me.fee = d.fee;
    const a = d.account;
    const set = (id, v) => { $('#' + id).value = v || ''; };
    set('acShop', a.shopName); set('acName', a.name); set('acPhone', a.phone); set('acEmail', a.email); set('acAddress', a.address);
    set('acPin', a.pin); set('acGstin', a.gstin); set('acFssai', a.fssai);
    set('acLocation', a.geo ? `${a.geo.lat}, ${a.geo.lon}` : '');
    set('acOpen', a.hours?.open); set('acClose', a.hours?.close);
    set('acUpi', a.payout.upi); set('acHolder', a.payout.holder); set('acBank', a.payout.bank); set('acAccount', a.payout.account); set('acIfsc', a.payout.ifsc);
    const f = d.fee;
    $('#acFee').innerHTML = f.status === 'paid' ? `<p class="pay-ok">${icon('check', 'ic-xs')} Registration fee paid: <b>${inr(f.amount)}</b></p>
        <p class="muted small">${f.paidAt ? `Paid on ${fmtTime(f.paidAt)}` : ''}${f.paymentId && f.via !== 'admin' ? ` · Payment ID ${esc(f.paymentId)}` : ''}${f.via === 'admin' ? ' · Recorded by the shop' : ''}</p>
        <p class="muted small">Seller since ${fmtTime(a.createdAt)} · ${commShort()}</p>`
      : f.status === 'waived' ? `<p class="pay-ok">${icon('check', 'ic-xs')} Registration fee waived</p><p class="muted small">Seller since ${fmtTime(a.createdAt)}</p>`
      : !feeSet(f) ? `<p class="pay-bad">Registration fee not set yet</p><p class="muted small">Kripfresh checks your store and sets the fee by size: ${esc(sizeFeeList(f.sizeFees))}.</p>`
      : `<p class="pay-bad">Registration fee not paid yet: <b>${inr(f.amount)}</b>${f.sizeLabel ? ` (${esc(f.sizeLabel.toLowerCase())} store)` : ''}</p><button type="button" class="btn btn-primary" data-pay-fee>Pay ${inr(f.amount)} now</button>`;
  } catch (err) {
    toast(err.message);
  }
}

if ($('#accountView')) {
  const saveForm = (form, errId, body, done) => form.addEventListener('submit', async e => {
    e.preventDefault();
    $('#' + errId).textContent = '';
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const r = await api(body().url || '/api/seller/profile', { method: body().method || 'PUT', body: body().data });
      done(r);
    } catch (err) {
      $('#' + errId).textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
  $('#acLocBtn')?.addEventListener('click', () => {
    if (!navigator.geolocation) return toast('This phone cannot share its location. Paste the numbers from Google Maps instead.');
    $('#acLocBtn').disabled = true;
    navigator.geolocation.getCurrentPosition(pos => {
      $('#acLocation').value = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
      $('#acLocBtn').disabled = false;
      toast('Location filled in. Tap Save to keep it.');
    }, () => {
      $('#acLocBtn').disabled = false;
      toast('Could not get your location. Allow location for this site, or paste the numbers from Google Maps.');
    }, { enableHighAccuracy: true, timeout: 15000 });
  });
  saveForm($('#acctShop'), 'acShopErr', () => ({ data: { shopName: val('acShop'), name: val('acName'), phone: val('acPhone'), email: val('acEmail'),
    address: val('acAddress'), pin: val('acPin'), gstin: val('acGstin'), fssai: val('acFssai'), location: val('acLocation'),
    hours: val('acOpen') || val('acClose') ? { open: val('acOpen'), close: val('acClose') } : null } }), r => {
    me.shopName = r.account.shopName;
    $('#staffUser').textContent = me.shopName;
    toast('Shop details saved');
  });
  saveForm($('#acctPayout'), 'acPayErr', () => ({ data: { payout: { upi: val('acUpi'), holder: val('acHolder'), bank: val('acBank'),
    account: val('acAccount'), ifsc: val('acIfsc') } } }), () => toast('Payout details saved'));
  saveForm($('#acctPass'), 'acPassErr', () => ({ url: '/api/seller/password', method: 'POST', data: { current: $('#acCur').value, password: $('#acNew').value } }), () => {
    $('#acCur').value = '';
    $('#acNew').value = '';
    toast('Password changed');
  });
}

// Fee and commission shown on the sign-in and registration panels and in the portal (the admin can change them).
if ($('#signupView')) {
  fetch('/api/seller/info').then(r => (r.ok ? r.json() : null)).then(info => {
    if (!info?.fees) return;
    const vals = Object.values(info.fees);
    $$('[data-fee]').forEach(el => { el.textContent = `${inr(Math.min(...vals))} to ${inr(Math.max(...vals))}`; });
    $$('[data-fee-list]').forEach(el => { el.textContent = sizeFeeList(info.fees); });
    applyCommission(info.commission);
  }).catch(() => {});
}

// ---------- new-order alert (seller portal): sound, phone notification and vibration ----------
// Checks every 20 seconds while the portal is open (or installed on the home screen). Browsers only play sound
// after a tap, so the seller taps "Turn on order alerts" once.
let alertTimer = null;
let alertKnown = null;
let audioCtx = null;
/** One loud "trrring-trrring", like a phone ringing: two bright tones, warbling, through a compressor for volume. */
function ring() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime + 0.02;
    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 6; comp.ratio.value = 8;
    const out = audioCtx.createGain();
    out.gain.value = 2.2; // loud, the compressor keeps it from clipping
    comp.connect(out).connect(audioCtx.destination);
    for (const start of [0, 0.55]) { // two rings, then the pause comes from the loop
      const env = audioCtx.createGain();
      env.gain.setValueAtTime(0, t0 + start);
      for (let k = 0; k < 14; k += 1) { // the bell's warble: on/off 32 times a second
        const at = t0 + start + k / 32;
        env.gain.setValueAtTime(k % 2 ? 0.15 : 1, at);
      }
      env.gain.setValueAtTime(0, t0 + start + 14 / 32);
      env.connect(comp);
      for (const [f, type] of [[880, 'square'], [1320, 'square'], [1760, 'triangle']]) {
        const o = audioCtx.createOscillator();
        o.type = type; o.frequency.value = f;
        o.connect(env);
        o.start(t0 + start); o.stop(t0 + start + 0.46);
      }
    }
    return true;
  } catch { return false; }
}

// Keeps ringing, every 3 seconds, while an order is waiting to be accepted (like an incoming call), for up to
// 5 minutes, until the store accepts it or taps Silence.
let ringLoop = null;
let ringStarted = 0;
const silenced = new Set();
function waitingOrders(orders) {
  return orders.filter(o => o.status === 'placed' && !o.accepted && !o.payment?.unpaid && !silenced.has(o.id));
}
function updateRinging(orders) {
  const waiting = waitingOrders(orders);
  if (!waiting.length || !alertsOn()) return stopRinging();
  showRingBar(waiting);
  if (ringLoop) return;
  ringStarted = Date.now();
  const tick = () => {
    if (Date.now() - ringStarted > 5 * 60000) return stopRinging();
    ring();
    try { navigator.vibrate?.([700, 250, 700]); } catch { /* no vibration */ }
  };
  tick();
  ringLoop = setInterval(tick, 3000);
}
function stopRinging() {
  clearInterval(ringLoop);
  ringLoop = null;
  $('#ringBar')?.remove();
}
function showRingBar(waiting) {
  let bar = $('#ringBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'ringBar';
    bar.className = 'ring-bar';
    bar.setAttribute('role', 'alert');
    document.body.append(bar);
    bar.addEventListener('click', e => {
      if (e.target.closest('[data-ring="open"]')) { show('sorders'); return; }
      if (e.target.closest('[data-ring="silence"]')) { for (const o of waitingOrders(sellerOrders || [])) silenced.add(o.id); for (const id of (bar.dataset.ids || '').split(',')) silenced.add(id); stopRinging(); }
    });
  }
  bar.dataset.ids = waiting.map(o => o.id).join(',');
  bar.innerHTML = `<span class="ring-bell" aria-hidden="true">🔔</span><span class="ring-text"><b>${waiting.length === 1 ? 'New order waiting' : `${waiting.length} new orders waiting`}</b><br>${waiting.length === 1 ? esc(waiting[0].id) + ': accept it to stop the ringing' : 'Accept them to stop the ringing'}</span>
    <button type="button" class="btn btn-primary btn-sm" data-ring="open">Open</button><button type="button" class="btn btn-secondary btn-sm" data-ring="silence">Silence</button>`;
}
function alertsOn() { return Boolean(audioCtx) || (typeof Notification !== 'undefined' && Notification.permission === 'granted'); }
function paintAlertBtn() {
  const b = $('#alertBtn');
  if (!b) return;
  b.hidden = !me || me.role !== 'seller';
  b.textContent = alertsOn() ? 'Order alerts on' : 'Turn on order alerts';
  b.classList.toggle('btn-tint', alertsOn());
}
$('#alertBtn')?.addEventListener('click', async () => {
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); await audioCtx.resume(); } catch { /* no sound */ }
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
  ring();
  paintAlertBtn();
  const pushed = await pushSignup();
  toast(pushed ? 'Order alerts are on. New orders now ring on this phone even when the portal is closed.'
    : 'Order alerts are on. Keep this page open (or add it to your home screen) to hear new orders.');
});

/** Signs this phone up for new-order notifications that come even when the portal is closed (web push). */
function keyBytes(b64u) {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
async function pushSignup() {
  if (!me || me.role !== 'seller' || !('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  try {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 5000))]);
    if (!reg) return false;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const { key } = await api('/api/seller/push');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    }
    await api('/api/seller/push', { method: 'POST', body: { subscription: sub.toJSON() } });
    return true;
  } catch { return false; }
}
navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'krip-refresh') checkNewOrders(); });
async function checkNewOrders() {
  if (!me || me.role !== 'seller') return;
  try {
    const { orders } = await api('/api/seller/orders');
    const open = orders.filter(o => ['placed', 'packed'].includes(o.status));
    const ids = new Set(open.map(o => o.id));
    if (alertKnown) {
      const fresh = open.filter(o => !alertKnown.has(o.id));
      if (fresh.length) {
        if (!waitingOrders(fresh).length) ring(); // waiting orders ring in the loop below
        const text = fresh.length === 1 ? `New order ${fresh[0].id}: ${fresh[0].items.length} item${fresh[0].items.length === 1 ? '' : 's'}` : `${fresh.length} new orders`;
        toast(text);
        document.title = `🔔 ${text} · Kripfresh`;
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try { new Notification('Kripfresh: new order', { body: text, tag: 'krip-order', renotify: true }); } catch { /* some phones need the service worker */ }
          navigator.serviceWorker?.ready.then(r => r.showNotification('Kripfresh: new order', { body: text, tag: 'krip-order', renotify: true })).catch(() => {});
        }
        if (currentView === 'sorders') { sellerOrders = orders; renderSellerOrders(); }
      }
    }
    alertKnown = ids;
    updateRinging(orders);
  } catch { /* try again next time */ }
}
$('#lowAtForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const r = await api('/api/seller/stock-alerts', { method: 'PUT', body: { lowAt: $('#lowAt').value.trim() === '' ? null : Number($('#lowAt').value) } });
    toast(`You'll be told when a product has ${r.lowAt} or fewer left`);
    stockKnown = null; checkStock();
    loadSellerHome();
  } catch (err) { toast(err.message); }
});
// Stock alerts: tell the store (sound, pop-up, phone notification) the moment a product runs low or sells out.
let stockKnown = null;
async function checkStock() {
  if (!me || me.role !== 'seller') return;
  try {
    const r = await api('/api/seller/stock-alerts');
    const now = new Map([...r.out.map(p => [`o:${p.id}`, `${p.name} is out of stock`]), ...r.low.map(p => [`l:${p.id}`, `${p.name}: only ${p.stock}${p.kg ? ' kg' : ''} left`])]);
    const tag = $('#stockTag');
    if (tag) { tag.hidden = !(r.out.length + r.low.length); tag.textContent = `${r.out.length + r.low.length} stock alert${r.out.length + r.low.length === 1 ? '' : 's'}`; }
    if (stockKnown) {
      const fresh = [...now].filter(([k]) => !stockKnown.has(k)).map(([, v]) => v);
      if (fresh.length) {
        ring();
        const text = fresh.length === 1 ? fresh[0] : `${fresh.length} products are running low or out of stock`;
        toast(text);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          navigator.serviceWorker?.ready.then(w => w.showNotification('Kripfresh: stock alert', { body: text, tag: 'krip-stock' }))
            .catch(() => { try { new Notification('Kripfresh: stock alert', { body: text, tag: 'krip-stock' }); } catch { /* not supported */ } });
        }
      }
    }
    stockKnown = new Set(now.keys());
  } catch { /* try again next time */ }
}
let stockAlertTimer = null;
function startOrderAlerts() {
  clearInterval(stockAlertTimer);
  stockKnown = null;
  checkStock();
  stockAlertTimer = setInterval(checkStock, 60000);
  clearInterval(alertTimer);
  alertKnown = null;
  paintAlertBtn();
  pushSignup(); // already allowed on this phone: keep the sign-up fresh
  checkNewOrders();
  alertTimer = setInterval(checkNewOrders, 20000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { document.title = 'Seller portal · Kripfresh'; checkNewOrders(); } });

// ---------- Sellers: orders with my products ----------
let sellerOrders = [];
async function loadSellerOrders() {
  clearTimeout(refreshTimer);
  try {
    sellerOrders = (await api('/api/seller/orders')).orders;
    renderSellerOrders();
  } catch (e) {
    if (me) $('#sellerOrders').innerHTML = `<p class="empty-state">${esc(e.message)}</p>`;
  }
  if (me && !$('#sordersView').hidden) refreshTimer = setTimeout(loadSellerOrders, 20000);
}

// ---------- Seller: the store's own riders ----------
async function loadSellerRiders() {
  if ($('#riderLink')) $('#riderLink').textContent = `${location.origin}/rider/`;
  try { renderSellerRiders((await api('/api/seller/riders')).riders); } catch (e) { $('#sridersList').innerHTML = `<p class="empty-state">${esc(e.message)}</p>`; }
}
function renderSellerRiders(list) {
  $('#sridersList').innerHTML = list.length ? `<div class="sr-list">${list.map(r => `
    <div class="sr-row ${r.active ? '' : 'off'}">
      <span class="sr-who"><b>${esc(r.name)}</b><span class="muted small">${esc(r.user)} · <a href="tel:+91${esc(r.phone)}">${esc(r.phone)}</a></span></span>
      <span class="sr-state">${!r.active ? '<span class="pill">Switched off</span>' : r.onRoad.length ? `<span class="pill pill-go">On a delivery: ${esc(r.onRoad.join(', '))}</span>` : r.onDuty ? '<span class="pill pill-ok">On duty</span>' : '<span class="pill">Off duty</span>'}
        <span class="muted small">${r.today} delivered today</span></span>
      <span class="sr-acts">
        <button type="button" class="btn btn-sm btn-secondary" data-sract="pass" data-user="${esc(r.user)}">New password</button>
        <button type="button" class="btn btn-sm btn-secondary" data-sract="${r.active ? 'off' : 'on'}" data-user="${esc(r.user)}">${r.active ? 'Switch off' : 'Switch on'}</button>
        <button type="button" class="btn btn-sm btn-secondary" data-sract="del" data-user="${esc(r.user)}">Remove</button>
      </span>
    </div>`).join('')}</div>` : '<p class="empty-state">No riders yet. Add the people who deliver for your store below.</p>';
}
if ($('#sridersView')) {
  $('#sriderForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    $('#sriderErr').textContent = '';
    btn.disabled = true;
    try {
      const r = await api('/api/seller/riders', { method: 'POST', body: { name: f.name.value.trim(), phone: f.phone.value.trim(), username: f.username.value.trim(), password: f.password.value } });
      renderSellerRiders(r.riders);
      toast(`Added ${f.name.value.trim()}. Send them the rider link with their username and password.`);
      f.reset();
    } catch (err) { $('#sriderErr').textContent = err.message; }
    btn.disabled = false;
  });
  $('#sridersList').addEventListener('click', async e => {
    const b = e.target.closest('[data-sract]');
    if (!b) return;
    const user = b.dataset.user;
    const act = b.dataset.sract;
    try {
      let r;
      if (act === 'del') {
        if (!confirm(`Remove ${user}? They can no longer sign in to the rider app.`)) return;
        r = await api(`/api/seller/riders/${encodeURIComponent(user)}`, { method: 'DELETE' });
      } else if (act === 'pass') {
        const pass = prompt(`New password for ${user} (8 or more characters):`);
        if (!pass) return;
        r = await api(`/api/seller/riders/${encodeURIComponent(user)}`, { method: 'PUT', body: { password: pass } });
        toast('Password changed. They are signed out and must sign in again.');
      } else {
        r = await api(`/api/seller/riders/${encodeURIComponent(user)}`, { method: 'PUT', body: { active: act === 'on' } });
      }
      renderSellerRiders(r.riders);
    } catch (err) { toast(err.message); }
  });
}

// How a delivery goes out: shared by the seller portal and the shop's order screens.
const VIA_OPTIONS = [['rapido', 'Rapido'], ['porter', 'Porter'], ['own', 'Own delivery person'], ['uber', 'Uber'], ['other', 'Other']];
const handoffEditing = new Map(); // order id -> form values while a delivery person is being added or changed

function handoffForm(o, h, scope) {
  const v = handoffEditing.get(o.id) || { via: h?.via || 'rapido', name: h?.name || '', phone: h?.phone || '', link: h?.link || '' };
  const id = esc(o.id);
  return `<div class="handoff-form" data-hform="${id}" data-scope="${scope}">
      <div class="via-row" role="radiogroup" aria-label="How is it going">${VIA_OPTIONS.map(([k, l]) => `
        <label class="via-chip"><input type="radio" name="via-${id}" value="${k}" data-hf="via" ${v.via === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <div class="hf-grid">
        <label class="field"><span class="field-label">Delivery person's name <span class="muted">(optional)</span></span>
          <input class="input" data-hf="name" maxlength="60" value="${esc(v.name)}" autocomplete="off" placeholder="e.g. Suresh"></label>
        <label class="field"><span class="field-label">Their mobile number${scope === 'staff' ? ' <span class="muted">(optional)</span>' : ''}</span>
          <input class="input" data-hf="phone" inputmode="tel" maxlength="14" value="${esc(v.phone)}" autocomplete="off" placeholder="10-digit number"></label>
        <label class="field span-2"><span class="field-label">Live tracking link <span class="muted">(optional, but customers love it)</span></span>
          <input class="input" data-hf="link" inputmode="url" maxlength="500" value="${esc(v.link)}" autocomplete="off" placeholder="Paste the link from Rapido: Share trip / Track order"></label>
      </div>
      <p class="muted small">In Rapido, open the booking and tap <b>Share</b> (or <b>Share trip details</b>), then copy the link and paste it here. The customer can call this number and open the link to watch the delivery move on the map.</p>
      <p class="field-err" role="alert"></p>
      <div class="actions-row">
        ${h || scope === 'staff' ? `<button type="button" class="btn btn-sm btn-secondary" data-hcancel="${id}" ${scope === 'staff' ? `data-act="hcancel" data-id="${id}"` : ''}>Cancel</button>` : ''}
        <button type="button" class="btn btn-sm btn-primary" data-hsave="${id}" ${scope === 'staff' ? `data-act="hsave" data-id="${id}"` : ''}>${['placed', 'packed'].includes(o.status) ? 'Send out with this person' : 'Save changes'}</button>
      </div>
    </div>`;
}

function handoffSummary(h, editAttr) {
  return `<div class="handoff-line">
      ${icon('scooter', 'ic-sm')}<span><b>${esc(h.viaLabel || 'Delivery')}</b>${h.name ? ` · ${esc(h.name)}` : ''}${h.phone ? ` · <a href="tel:+91${esc(h.phone)}">${esc(h.phone)}</a>` : ''}
      ${h.link ? `<a class="hl-track" href="${esc(h.link)}" target="_blank" rel="noopener">Live tracking</a>` : '<span class="muted small">No tracking link</span>'}</span>
      ${editAttr ? `<button type="button" class="btn btn-sm btn-secondary" ${editAttr}>Change</button>` : ''}
    </div>`;
}

// The order's steps, as the store sees them.
function sellerSteps(o) {
  const done = s => o.timeline?.some(t => t.status === s);
  const steps = [['Accepted', o.accepted || ['packed', 'rider_assigned', 'picked_up', 'delivered'].some(done)], ['Packed', o.ready || done('packed')],
    ['Rider assigned', o.delivery || done('rider_assigned') || done('picked_up')], ['Picked up', done('picked_up') || o.status === 'delivered'], ['Delivered', o.status === 'delivered']];
  if (o.status === 'cancelled') return '';
  return `<ol class="so-steps">${steps.map(([l, ok]) => `<li class="${ok ? 'ok' : ''}">${l}</li>`).join('')}</ol>`;
}

// How this order goes out: the store's own rider, or another delivery partner.
function deliveryChoice(o) {
  return `<div class="dmode"><p class="muted small">How will this order go?</p>
    <div class="dmode-row">
      <button type="button" class="dmode-btn" data-smode="own" data-id="${esc(o.id)}" ${o.soleSeller ? '' : 'disabled'}>${icon('scooter')}<b>Our own rider</b><span>One of your riders gets it in the rider app</span></button>
      <button type="button" class="dmode-btn" data-smode="partner" data-id="${esc(o.id)}">${icon('store')}<b>Other delivery partner</b><span>Rapido, Porter, Uber…: add who is coming</span></button>
    </div>${o.soleSeller ? '' : '<p class="muted small">Your own rider is only for orders that have just your items.</p>'}</div>`;
}
function ownRiderBox(o) {
  const d = o.delivery;
  if (!d) {
    return `<p class="dm-wait">${icon('clock', 'ic-sm')}<span>Waiting for one of your riders to take it. They see it in the Kripfresh rider app.</span></p>
      <button type="button" class="link-btn" data-smode="partner" data-id="${esc(o.id)}">Use another delivery partner instead</button>`;
  }
  const where = o.live ? ` · <a href="https://www.google.com/maps?q=${o.live.lat},${o.live.lon}" target="_blank" rel="noopener">Where is the rider now</a>` : '';
  return `<div class="handoff-line">${icon('scooter', 'ic-sm')}<span><b>Your rider</b> · ${esc(d.name || '')}${d.phone ? ` · <a href="tel:+91${esc(d.phone)}">${esc(d.phone)}</a>` : ''}</span></div>
    <p class="muted small">${o.status === 'rider_assigned' ? 'On the way to your store to collect the order.' : o.status === 'delivered' ? 'Delivered.' : 'Picked up: on the way to the customer.'}${where}</p>`;
}
function partnerBox(o) {
  const d = o.delivery;
  return `${handoffSummary(d, `data-hedit="${esc(o.id)}"`)}
    ${d.pickedAt ? `<p class="pay-ok">${icon('check', 'ic-xs')} Picked up · ${fmtTime(d.pickedAt)}</p>`
      : `<button type="button" class="btn btn-sm btn-primary" data-spicked="${esc(o.id)}">The delivery partner picked it up</button>`}`;
}

function renderSellerOrders() {
  $('#sellerOrders').innerHTML = sellerOrders.length ? sellerOrders.map(o => {
    const open = ['placed', 'packed'].includes(o.status);
    const live = open || ['rider_assigned', 'picked_up', 'issue'].includes(o.status);
    const a = o.address;
    const mapUrl = a && (a.exact ? `https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lon}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${a.line}, ${a.area}, Chennai ${a.pin}`)}`);
    let delivery = '';
    if (live && o.customer) {
      const editing = handoffEditing.has(o.id);
      const body = o.payment.unpaid ? '<p class="muted small">Waiting for the customer\'s online payment before it can go out.</p>'
        : o.shopDelivery && !o.delivery && !editing ? `<p class="muted small">The shop is delivering this order (${esc(o.shopDelivery.viaLabel)}${o.shopDelivery.name ? ` · ${esc(o.shopDelivery.name)}` : ''}).</p>`
          : o.mode === 'own' ? ownRiderBox(o)
            : o.mode === 'partner' ? (o.delivery && !editing ? partnerBox(o) : `${handoffForm(o, o.delivery, 'seller')}${o.delivery || !o.soleSeller ? '' : `<button type="button" class="link-btn" data-smode="own" data-id="${esc(o.id)}">Use our own rider instead</button>`}`)
              : open ? deliveryChoice(o) : '';
      delivery = `<div class="so-deliver">
        <div class="so-cust">
          <div><span class="muted small">Deliver to</span><b>${esc(o.customer.name)}</b><span>${esc(a.line)}, ${esc(a.area)} ${esc(a.pin)}</span>
            ${o.prefs?.dropOff ? `<span class="muted small">Drop-off: ${esc(o.prefs.dropOff)}</span>` : ''}${o.prefs?.riderNote ? `<span class="muted small">Note: “${esc(o.prefs.riderNote)}”</span>` : ''}
            ${o.prefs?.ifMissing ? `<span class="so-missing">If an item is not available: <b>${esc(o.prefs.ifMissing)}</b></span>` : ''}</div>
          <div class="link-row"><a href="tel:+91${esc(o.customer.phone)}">${icon('phone', 'ic-sm')}Call ${esc(o.customer.phone)}</a>
            <a href="${esc(mapUrl)}" target="_blank" rel="noopener">${icon('pin', 'ic-sm')}Open map</a></div>
          ${o.toCollect ? `<p class="so-cash">Cash on delivery: the customer pays <b>${inr(o.toCollect)}</b>${o.soleSeller ? '' : ' for the whole order'}</p>` : ''}
        </div>
        <h4>Delivery</h4>
        ${o.soleSeller || o.delivery ? body : `<p class="muted small">This order also has items from other stores. Send your part with a delivery partner, or mark it ready and Kripfresh delivers.</p>${o.shopDelivery ? '' : body}`}
      </div>`;
    }
    const out = ['picked_up', 'issue'].includes(o.status);
    const waiting = o.status === 'placed' && !o.accepted && !o.payment.unpaid;
    const accept = waiting ? `<div class="so-accept">
        <span><b>New order: accept it</b>${o.acceptBy ? `<span class="muted small" data-countdown="${esc(o.acceptBy)}"></span>` : ''}</span>
        <button type="button" class="btn btn-primary" data-saccept="${esc(o.id)}">Accept</button>
        <button type="button" class="btn btn-secondary" data-sdecline="${esc(o.id)}">Can't take it</button></div>` : '';
    return `
    <article class="so-card ${waiting ? 'so-new' : ''}">
      <header><b>${esc(o.id)}</b><span class="muted small">${fmtTime(o.createdAt)} · ${esc(o.area)}</span>
        <span class="so-status">${esc(o.statusLabel)}</span></header>
      ${sellerSteps(o)}
      ${o.slot ? `<p class="so-slot">${icon('clock', 'ic-sm')}Deliver ${esc(o.slot.label)}</p>` : ''}
      ${o.problem ? `<p class="so-problem">${icon('info', 'ic-sm')}<span><b>Customer reported: ${esc(o.problem.label)}</b> · ${esc(o.problem.items.join(', '))}${o.problem.note ? ` · “${esc(o.problem.note)}”` : ''}${o.problem.status === 'resolved' ? ` · sorted: ${esc(o.problem.resolution)}` : ''}</span></p>` : ''}
      ${accept}
      <ul>${o.items.map(i => `<li><span>${esc(i.name)} × ${esc(i.qtyText)}</span><span>${inr(i.total)}</span></li>`).join('')}</ul>
      ${delivery}
      <footer><span>Your items: <b>${inr(o.total)}</b></span>
        <button type="button" class="btn btn-sm btn-secondary" data-spack="${esc(o.id)}">Packing list</button>
        ${out && o.soleSeller && o.delivery ? `<button type="button" class="btn btn-sm btn-primary" data-sdelivered="${esc(o.id)}">Mark delivered</button>`
          : o.ready ? `<span class="pay-ok">${icon('check', 'ic-xs')} Ready · ${fmtTime(o.ready)}</span>`
            : open ? `<button type="button" class="btn btn-sm btn-secondary" data-ready="${esc(o.id)}">Mark my items ready</button>` : ''}</footer>
    </article>`;
  }).join('') : '<p class="empty-state">No orders yet. When a customer buys your products, they appear here.</p>';
}

// "Accept within 4:32": counts down on new orders; at zero the order moves to another store at the next check.
setInterval(() => {
  for (const el of document.querySelectorAll('[data-countdown]')) {
    const left = Math.round((Date.parse(el.dataset.countdown) - Date.now()) / 1000);
    el.textContent = left > 0 ? `Accept within ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}, or it goes to another store` : 'Time is up: it is moving to another store';
  }
}, 1000);

/** Reads the delivery-person form for one order. */
function readHandoff(id) {
  const f = document.querySelector(`[data-hform="${CSS.escape(id)}"]`);
  if (!f) return null;
  return { via: f.querySelector('[data-hf=via]:checked')?.value || 'other', name: f.querySelector('[data-hf=name]').value.trim(),
    phone: f.querySelector('[data-hf=phone]').value.trim(), link: f.querySelector('[data-hf=link]').value.trim() };
}
// Keep what was typed across the automatic refresh.
document.addEventListener('input', e => {
  const f = e.target.closest?.('[data-hform]');
  if (f) handoffEditing.set(f.dataset.hform, { ...handoffEditing.get(f.dataset.hform), ...readHandoff(f.dataset.hform) });
});
document.addEventListener('change', e => {
  const f = e.target.closest?.('[data-hform]');
  if (f) handoffEditing.set(f.dataset.hform, { ...handoffEditing.get(f.dataset.hform), ...readHandoff(f.dataset.hform) });
});

if ($('#sordersView')) {
  $('#sordersView').addEventListener('click', async e => {
    const mode = e.target.closest('[data-smode]');
    if (mode) {
      mode.disabled = true;
      try {
        await api(`/api/seller/orders/${encodeURIComponent(mode.dataset.id)}/mode`, { method: 'POST', body: { mode: mode.dataset.smode } });
        handoffEditing.delete(mode.dataset.id);
        toast(mode.dataset.smode === 'own' ? 'Sent to your riders. The first one to take it collects it from you.' : 'Book the partner (Rapido, Porter…), then add who is coming.');
      } catch (err) { toast(err.message); }
      return loadSellerOrders();
    }
    const picked = e.target.closest('[data-spicked]');
    if (picked) {
      picked.disabled = true;
      try { await api(`/api/seller/orders/${encodeURIComponent(picked.dataset.spicked)}/picked-up`, { method: 'POST', body: {} }); toast('Picked up: the customer sees it is on the way'); } catch (err) { toast(err.message); }
      return loadSellerOrders();
    }
    const edit = e.target.closest('[data-hedit]');
    if (edit) { const o = sellerOrders.find(x => x.id === edit.dataset.hedit); handoffEditing.set(o.id, { ...o.delivery }); return renderSellerOrders(); }
    const cancel = e.target.closest('[data-hcancel]');
    if (cancel) { handoffEditing.delete(cancel.dataset.hcancel); return renderSellerOrders(); }
    const save = e.target.closest('[data-hsave]');
    if (save) {
      const id = save.dataset.hsave;
      const v = readHandoff(id);
      save.disabled = true;
      try {
        await api(`/api/seller/orders/${encodeURIComponent(id)}/delivery`, { method: 'PUT', body: v });
        handoffEditing.delete(id);
        toast('Delivery partner assigned. The customer can call them and track the delivery.');
        await loadSellerOrders();
      } catch (err) {
        const box = document.querySelector(`[data-hform="${CSS.escape(id)}"] .field-err`);
        if (box) box.textContent = err.message; else toast(err.message);
        save.disabled = false;
      }
      return;
    }
    const done = e.target.closest('[data-sdelivered]');
    if (done) {
      if (!confirm(`Mark ${done.dataset.sdelivered} as delivered?`)) return;
      done.disabled = true;
      try { await api(`/api/seller/orders/${encodeURIComponent(done.dataset.sdelivered)}/delivered`, { method: 'POST', body: {} }); toast('Marked delivered'); } catch (err) { toast(err.message); }
      return loadSellerOrders();
    }
    const pk = e.target.closest('[data-spack]');
    if (pk) { const o = sellerOrders.find(x => x.id === pk.dataset.spack); if (o) printPacking(o, o.items, me.shopName || me.user); return; }
    const acc = e.target.closest('[data-saccept]');
    if (acc) {
      acc.disabled = true;
      try { await api(`/api/seller/orders/${encodeURIComponent(acc.dataset.saccept)}/accept`, { method: 'POST', body: {} }); toast('Order accepted. Start packing.'); } catch (err) { toast(err.message); }
      checkNewOrders(); // stops the ringing once nothing is waiting
      return loadSellerOrders();
    }
    const dec = e.target.closest('[data-sdecline]');
    if (dec) {
      if (!confirm(`Can't take ${dec.dataset.sdecline}? Your items go to the next nearest store that has them.`)) return;
      dec.disabled = true;
      try {
        const r = await api(`/api/seller/orders/${encodeURIComponent(dec.dataset.sdecline)}/decline`, { method: 'POST', body: {} });
        toast(r.left ? `${r.moved} item${r.moved === 1 ? '' : 's'} moved. No other store has the rest: the shop will call you.` : 'The order went to another store');
      } catch (err) { toast(err.message); }
      return loadSellerOrders();
    }
    const b = e.target.closest('[data-ready]');
    if (!b || b.disabled) return;
    b.disabled = true;
    try {
      await api(`/api/seller/orders/${encodeURIComponent(b.dataset.ready)}/ready`, { method: 'POST', body: {} });
      toast('Marked ready. The shop will pick it up.');
      await loadSellerOrders();
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  });
}

// ---------- Admin: remove a seller's product ----------
async function removeProduct(b) {
  const p = catalogue?.find(x => x.id === b.dataset.premove);
  if (!p || !window.confirm(`Remove "${p.name}" (${p.seller || 'seller'}) from the shop?`)) return;
  b.disabled = true;
  try {
    await api(`/api/staff/products/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
    catalogue = catalogue.filter(x => x.id !== p.id);
    toast('Product removed from the shop');
    renderStock();
  } catch (err) {
    toast(err.message);
    b.disabled = false;
  }
}

// ---------- Admin portal only ----------
const val = id => $('#' + id).value.trim();

/** A store's last 30 days in one line. */
function perfText(p) {
  if (!p || !p.orders) return '<span class="muted">No orders in the last 30 days.</span>';
  const parts = [`Last 30 days: <b>${p.orders}</b> order${p.orders === 1 ? '' : 's'}`, `${p.delivered} delivered`,
    `<span class="${p.cancelRate >= 10 ? 'due-text' : ''}">${p.cancelled} cancelled (${p.cancelRate}%)</span>`];
  if (p.short) parts.push(`${p.short} with items missing`);
  if (p.readyMins !== null) parts.push(`ready in about ${p.readyMins} min`);
  parts.push(p.rating ? `rated <b>${p.rating}</b> ★ (${p.ratings})` : 'no ratings yet');
  if (p.problems) parts.push(`<span class="due-text">${p.problems} problem${p.problems === 1 ? '' : 's'} reported</span>`);
  if (p.score !== null && p.score !== undefined) parts.unshift(`<span class="q-score ${p.score < 70 ? 'bad' : p.score < 85 ? 'mid' : 'good'}">Quality ${p.score}/100</span>`);
  return parts.join(' · ');
}

/** Areas where customers asked for Kripfresh but no store delivers yet: where to find the next supermarket. */
async function loadDemand() {
  const box = $('#demandList');
  if (!box) return;
  try {
    const { areas } = await api('/api/staff/demand');
    box.innerHTML = areas.length ? `<table class="tbl demand-tbl"><thead><tr><th>Area</th><th>Asked</th><th>Stores now</th><th>Phone numbers left</th></tr></thead><tbody>
      ${areas.slice(0, 30).map(a => `<tr><td>${esc(a.area)}<span class="cell-sub">last ${fmtTime(a.last)}</span></td><td><b>${a.asks}</b></td>
        <td>${a.stores ? `<span class="tag ok">${a.stores}</span>` : '<span class="tag warn">None</span>'}</td>
        <td class="small">${a.phones.length ? a.phones.map(ph => `<a href="tel:+91${esc(ph)}">${esc(ph)}</a>`).join(', ') : '–'}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted small">No requests yet. When a customer in an area without a store taps "Tell me when you deliver here", the area shows here.</p>';
  } catch (e) {
    box.innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
  }
}

/** Stores map (Leaflet + OpenStreetMap): each store with its delivery circle, and the areas asking for Kripfresh. */
let storesMap = null;
async function loadStoresMap() {
  const el = $('#storesMap');
  if (!el) return;
  try {
    const d = await api('/api/staff/stores-map');
    await loadCss('assets/leaflet/leaflet.css');
    await loadScript('assets/leaflet/leaflet.js');
    const L = window.L;
    if (storesMap) { storesMap.remove(); storesMap = null; }
    storesMap = L.map(el, { scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(storesMap);
    const bounds = [];
    const r = d.radiusKm * 1000 / d.roadFactor; // the radius is road distance; the circle is drawn straight-line
    const tone = s => (s.paused ? '#d97706' : s.openNow === false ? '#6b7280' : '#0c8a43');
    for (const s of d.stores.filter(x => x.geo)) {
      const ll = [s.geo.lat, s.geo.lon];
      bounds.push(ll);
      L.circle(ll, { radius: r, color: tone(s), weight: 1, fillOpacity: 0.08 }).addTo(storesMap);
      L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: tone(s), fillOpacity: 1 }).addTo(storesMap)
        .bindPopup(`<b>${esc(s.name)}</b><br>${s.products} products${s.paused ? '<br>Paused' : s.openNow === false ? '<br>Closed now' : ''}${s.hours ? `<br>Open ${esc(s.hours.open)}–${esc(s.hours.close)}` : ''}`);
    }
    if (d.shop) {
      const ll = [d.shop.lat, d.shop.lon];
      bounds.push(ll);
      L.circleMarker(ll, { radius: 8, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1 }).addTo(storesMap).bindPopup(`<b>${esc(d.shop.name)}</b> (your shop)<br>${d.shop.products} products`);
    }
    for (const a of d.demand) {
      bounds.push([a.lat, a.lon]);
      L.circleMarker([a.lat, a.lon], { radius: Math.min(14, 4 + a.asks), color: '#dc2626', weight: 1, fillColor: '#dc2626', fillOpacity: 0.35 })
        .addTo(storesMap).bindPopup(`<b>${esc(a.area)}</b><br>${a.asks} asked for Kripfresh`);
    }
    if (bounds.length) storesMap.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 }); else storesMap.setView([13.0418, 80.2341], 11);
    const noLoc = d.stores.filter(x => !x.geo).map(x => x.name);
    const onMap = d.stores.filter(x => x.geo).length;
    $('#storesMapNote').textContent = `${onMap} store${onMap === 1 ? '' : 's'} on the map · ${d.radiusKm} km delivery radius`
      + (noLoc.length ? ` · No location yet (delivers everywhere): ${noLoc.join(', ')}` : '');
  } catch (e) {
    $('#storesMapNote').textContent = `The map could not load: ${e.message}`;
  }
}
function loadCss(href) {
  return loadOnce(href, () => new Promise((ok, fail) => {
    if (document.querySelector(`link[href="${href}"]`)) return ok();
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href; l.onload = ok; l.onerror = () => { l.remove(); fail(new Error('map style blocked')); };
    document.head.append(l);
  }));
}

async function loadVendors() {
  loadDemand();
  loadStoresMap();
  try {
    const [{ users, commission, review, mps }, links] = await Promise.all([api('/api/staff/users'), api('/api/staff/links')]);
    mpsOn = Boolean(mps);
    const missing = name => `Not set yet: add ${name} in your hosting settings`;
    $('#vendorLink').textContent = links.vendor || (links.shop ? `${links.shop}/seller/portal/` : missing('VENDOR_HOST'));
    $('#shopLink').textContent = links.shop || missing('SHOP_HOST');
    if ($('#riderLink')) $('#riderLink').textContent = links.rider || (links.shop ? `${links.shop}/rider/` : missing('RIDER_HOST'));
    $('#adminLink').textContent = links.admin || missing('ADMIN_HOST');
    renderUsers(users, { commission, review });
    VIEW_HOOKS._badges?.({ review, sellers: users.filter(u => u.seller && u.status === 'pending').length });
  } catch (e) {
    toast(e.message);
  }
}

let sellersAll = [];
let sellerFilter = 'all';
const openSellers = new Set();
const SELLER_STATUS = { pending: ['Needs review', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'], suspended: ['Suspended', 'bad'] };
const sellerMatches = (u, f) => f === 'all' || (f === 'feedue' ? u.fee.status === 'due' : u.status === f);

let mpsOn = false;
function renderSellers() {
  const counts = {};
  for (const b of $$('#sellerFilter [data-sf]')) {
    counts[b.dataset.sf] = sellersAll.filter(u => sellerMatches(u, b.dataset.sf)).length;
    b.querySelector('b').textContent = counts[b.dataset.sf];
    b.classList.toggle('on', b.dataset.sf === sellerFilter);
    b.setAttribute('aria-selected', String(b.dataset.sf === sellerFilter));
  }
  const list = sellersAll.filter(u => sellerMatches(u, sellerFilter));
  const plan = f => `${f.sizeLabel ? esc(f.sizeLabel) + ' · ' : ''}${f.status === 'paid' ? `${inr(f.amount)} paid${f.test ? ' (test)' : ''}` : f.status === 'waived' ? 'Fee waived' : Number.isFinite(f.amount) ? `<span class="due-text">${inr(f.amount)} due</span>` : '<span class="due-text">Set store size</span>'}`;
  const row = u => {
    const [label, tone] = SELLER_STATUS[u.status] || SELLER_STATUS.approved;
    const p = u.payout || {};
    const payTo = [p.upi && `UPI ${esc(p.upi)}`, p.account && `${esc(p.bank)} ••••${esc(p.account.slice(-4))} · ${esc(p.ifsc)} · ${esc(p.holder)}`].filter(Boolean).join('<br>');
    const act = (a, text, cls = 'btn-secondary') => `<button type="button" class="btn btn-sm ${cls}" data-user="${esc(u.user)}" data-uact="${a}">${text}</button>`;
    const open = openSellers.has(u.user);
    return `
      <div class="sl-row ${open ? 'open' : ''}">
        <div class="sl-cell sl-seller"><button type="button" class="sl-name" data-sopen="${esc(u.user)}" aria-expanded="${open}">${esc(u.shopName)}</button>
          <span class="cell-sub">@${esc(u.user)}${u.address || u.pin ? ' · ' + esc([u.address, u.pin].filter(Boolean).join(', ')) : ''}</span></div>
        <div class="sl-cell" data-label="Plan">Registration<span class="cell-sub">${plan(u.fee)}</span></div>
        <div class="sl-cell" data-label="Status"><span class="tag ${tone}">${label}</span>${u.paused ? '<span class="tag warn">Paused</span>' : u.status === 'approved' && !u.openNow ? '<span class="tag">Closed now</span>' : ''}${u.fee.status === 'due' ? '<span class="tag warn">Fee due</span>' : ''}</div>
        <div class="sl-cell" data-label="Products">${u.listings.live} live${u.listings.review ? `<span class="cell-sub">${u.listings.review} in review</span>` : ''}${u.listings.rejected ? `<span class="cell-sub">${u.listings.rejected} rejected</span>` : ''}</div>
        <div class="sl-cell" data-label="Sales">${inr(u.money.sales)}<span class="cell-sub">${u.money.units} units · ${inr(u.money.commission)} commission</span></div>
        <div class="sl-cell" data-label="Wallet"><b class="${u.money.balance > 0 ? 'due-amt' : ''}">${inr(u.money.balance)}</b></div>
        <div class="sl-cell" data-label="Joined">${u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-IN') : '–'}</div>
      </div>
      ${open ? `
      <div class="sl-detail">
        <div class="sl-detail-grid">
          <p><b>${esc(u.name)}</b> · <a href="tel:${esc(u.phone)}">${esc(u.phone)}</a>${u.email ? ' · ' + esc(u.email) : ''}<br>
            ${u.gstin ? 'GSTIN ' + esc(u.gstin) + ' · ' : ''}${u.fssai ? 'FSSAI ' + esc(u.fssai) : 'No FSSAI number yet'}</p>
          <p>Orders ${u.money.orders} · Earned ${inr(u.money.earned)} · On the way ${inr(u.money.pending)} · Paid out ${inr(u.money.paidOut)}<br>
            ${payTo ? `Pay to: ${payTo}` : 'No payout details yet'}</p>
          <p>${u.geo ? `Shop location: <a href="https://www.google.com/maps?q=${u.geo.lat},${u.geo.lon}" target="_blank" rel="noopener">${u.geo.lat}, ${u.geo.lon}</a>`
            : '<span class="due-text">No shop location yet: delivers to every area until it is set.</span>'}</p>
          <p>${u.hours ? `Open ${esc(u.hours.open)} to ${esc(u.hours.close)}${u.openNow ? '' : ' · <b>closed now</b>'}` : 'No opening hours set (open all day)'}</p>
          <p>${perfText(u.perf)}</p>
          <p>Commission: ${u.commission ? `<b>${esc(u.commission.rule)}</b> (this store only)` : 'the shared rate'}</p>
          <p class="sl-size">Store size and fee:
            ${Object.keys(SIZE_NAMES).map(k => `<button type="button" class="btn btn-sm ${u.fee.size === k ? 'btn-primary' : 'btn-secondary'}" data-size="${k}" data-user="${esc(u.user)}"${u.fee.size === k ? ' aria-pressed="true"' : ''}>${SIZE_NAMES[k]} ${inr(u.fee.sizeFees[k])}</button>`).join(' ')}
            ${u.fee.status === 'paid' ? '<span class="muted small">Fee already paid; changing the size does not charge again.</span>' : ''}</p>
          ${u.feed ? '<p class="sl-reason">Madhuram Pazhamudhir Solai products update on this account from their billing system.</p>' : ''}
          ${u.statusNote ? `<p class="sl-reason">Reason given: “${esc(u.statusNote)}”</p>` : ''}
        </div>
        <div class="user-actions">
          ${u.status !== 'approved' ? act('approve', u.status === 'suspended' ? 'Reactivate' : 'Approve', 'btn-primary') : ''}
          ${u.status === 'pending' ? act('reject', 'Reject') : ''}
          ${u.status === 'approved' ? act('suspend', 'Suspend') : ''}
          ${u.status === 'approved' ? act('pause', u.paused ? 'Start orders' : 'Pause orders', u.paused ? 'btn-tint' : 'btn-secondary') : ''}
          ${act('location', u.geo ? 'Change location' : 'Set location')}
          ${act('commission', 'Commission')}
          <a class="btn btn-sm btn-secondary" href="${BASE}/api/staff/sellers/${encodeURIComponent(u.user)}/statement.csv">Statement</a>
          ${act('reset', u.autoMade ? 'Set password' : 'Reset password')}
          ${mpsOn && !u.feed && u.status === 'approved' ? act('mpslink', 'Give it the Madhuram Pazhamudhir Solai products') : ''}
          ${act('payout', 'Record payout', u.status === 'approved' ? 'btn-tint' : 'btn-secondary').replace('data-uact', `data-balance="${u.money.balance}" data-uact`)}
          ${u.fee.status === 'due' ? (Number.isFinite(u.fee.amount) ? act('feepaid', 'Mark fee paid', 'btn-tint') : '') + act('waive', 'Waive fee') : ''}
          <a class="btn btn-sm btn-secondary" href="tel:${esc(u.phone)}">Call</a>
          ${act('remove', 'Remove', 'btn-danger')}
        </div>
      </div>` : ''}`;
  };
  $('#sellerList').innerHTML = list.length ? `
    <div class="sl-row sl-headrow" aria-hidden="true"><span>Seller</span><span>Plan</span><span>Status</span><span>Products</span><span>Sales</span><span>Wallet</span><span>Joined</span></div>
    ${list.map(row).join('')}`
    : `<p class="empty-state">${sellersAll.length ? 'No sellers here.' : 'No sellers yet. Sellers register from the "Sell on Kripfresh" link in the shop footer.'}</p>`;
  const real = sellersAll.filter(u => u.fee.status === 'paid' && !u.fee.test);
  $('#feesTotal').textContent = inr(real.reduce((s, u) => s + (u.fee.amount || 0), 0));
  $('#feesBreak').textContent = `${real.length} paid · ${sellersAll.filter(u => u.fee.status === 'waived').length} waived · ${sellersAll.filter(u => u.fee.status === 'due').length} due`;
}

function renderCommission(c) {
  if (!c) return;
  $('#cmLow').value = c.lowPct;
  $('#cmLimit').value = c.limit;
  $('#cmHigh').value = c.highPct;
  $('#commSummary').textContent = c.none ? 'No commission: sellers get 100% of each sale' : `You keep ${c.rule}`;
  $('#commShort').textContent = c.none ? 'no commission' : `${c.range} commission`;
}

function renderUsers(users, extra = {}) {
  sellersAll = users.filter(u => u.seller);
  if (extra.review !== undefined) $('#reviewCount').textContent = extra.review;
  renderCommission(extra.commission);
  renderSellers();
  users = users.filter(u => !u.seller);
  $('#userList').innerHTML = `
    <div class="user-row user-head" aria-hidden="true"><span>Username</span><span>Portal</span><span>Added</span><span></span></div>
    ${users.map(u => `
      <div class="user-row">
        <b>${esc(u.user)}</b>
        <span class="portal-tag ${u.portal}">${u.portal === 'admin' ? 'Admin' : 'Shop staff'}</span>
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

  const onUserAction = async e => {
    const b = e.target.closest('[data-uact]');
    if (!b) return;
    const user = b.dataset.user;
    try {
      if (b.dataset.uact === 'payout') {
        const bal = Number(b.dataset.balance) || 0;
        const amount = window.prompt(`Amount paid to "${user}" (₹)${bal > 0 ? `. Balance due: ₹${bal}` : ''}`, bal > 0 ? String(bal) : '');
        if (!amount) return;
        const ref = window.prompt('Payment reference (UPI or bank transaction ID), optional') || '';
        const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/payouts`, { method: 'POST', body: { amount: Number(amount), ref } });
        renderUsers(users);
        return toast('Payout recorded. The seller sees it in Earnings.');
      }
      if (['approve', 'reject', 'suspend'].includes(b.dataset.uact)) {
        const status = { approve: 'approved', reject: 'rejected', suspend: 'suspended' }[b.dataset.uact];
        let note = '';
        if (status !== 'approved') {
          note = window.prompt(status === 'rejected' ? `Reject "${user}"? Give a reason (the seller sees it):` : `Suspend "${user}"? Their products leave the shop and they cannot sign in. Reason (the seller sees it):`, '');
          if (note === null) return;
        }
        const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/status`, { method: 'POST', body: { status, note } });
        renderUsers(users);
        return toast({ approved: `"${user}" approved. Their approved products are now in the shop.`, rejected: `"${user}" rejected`, suspended: `"${user}" suspended` }[status]);
      }
      if (b.dataset.uact === 'pause') {
        const s = sellersAll.find(x => x.user === user);
        const paused = !s?.paused;
        if (paused && !window.confirm(`Pause new orders for "${user}"? Customers are served by the next nearest store until it starts again.`)) return;
        const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/pause`, { method: 'PUT', body: { paused } });
        renderUsers(users);
        return toast(paused ? `"${user}" paused` : `"${user}" is taking orders again`);
      }
      if (b.dataset.uact === 'commission') {
        const s = sellersAll.find(x => x.user === user);
        const cur = s?.commission;
        const v = window.prompt(`Commission for "${user}" on new orders. Type one % (like 8), or three numbers "low %, price limit ₹, high %" (like 10, 500, 6). Type "shared" to use the shared rate.`,
          cur ? (cur.lowPct === cur.highPct ? String(cur.lowPct) : `${cur.lowPct}, ${cur.limit}, ${cur.highPct}`) : '');
        if (v === null || !v.trim()) return;
        let body;
        if (/^shared$/i.test(v.trim())) body = { shared: true };
        else {
          const n = v.split(/[,\s]+/).filter(Boolean).map(Number);
          if (n.some(x => !Number.isFinite(x)) || ![1, 3].includes(n.length)) return toast('Type one number, or three numbers separated by commas');
          body = n.length === 1 ? { lowPct: n[0], limit: 1000, highPct: n[0] } : { lowPct: n[0], limit: n[1], highPct: n[2] };
        }
        const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/commission`, { method: 'PUT', body });
        renderUsers(users);
        return toast(body.shared ? `"${user}" is on the shared commission` : `Commission for "${user}" saved. It applies to new orders.`);
      }
      if (b.dataset.uact === 'location') {
        const location = window.prompt(`Shop location of "${user}": open the shop in Google Maps, press and hold on it, and paste the numbers shown (like 13.0123, 80.1765). Leave empty to remove.`, '');
        if (location === null) return;
        const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/location`, { method: 'PUT', body: { location } });
        renderUsers(users);
        return toast(location.trim() ? 'Shop location saved' : 'Shop location removed');
      }
      if (b.dataset.uact === 'mpslink') {
        if (!window.confirm(`Move all Madhuram Pazhamudhir Solai products to "${user}"? From now on they update on this account, and its owner manages them in the seller portal.`)) return;
        const { users, moved } = await api('/api/staff/mps/seller', { method: 'POST', body: { user } });
        renderUsers(users);
        return toast(`${moved} products moved to "${user}"`);
      }
      if (b.dataset.uact === 'feepaid' || b.dataset.uact === 'waive') {
        const paid = b.dataset.uact === 'feepaid';
        if (!window.confirm(paid ? `Record that "${user}" paid the registration fee (cash or UPI to the shop)?` : `Waive the registration fee for "${user}"?`)) return;
        const { users } = await api(`/api/staff/sellers/${encodeURIComponent(user)}/fee`, { method: 'POST', body: { status: paid ? 'paid' : 'waived' } });
        renderUsers(users);
        return toast(paid ? 'Fee marked as paid. The seller can list products now.' : 'Fee waived');
      }
      if (b.dataset.uact === 'reset') {
        const password = window.prompt(`New password for "${user}" (8 or more characters). They will be signed out.`);
        if (!password) return;
        await api('/api/staff/password', { method: 'POST', body: { user, password } });
        toast(`Password for "${user}" changed`);
      } else {
        const seller = Boolean(b.closest('#sellerList'));
        if (!window.confirm(seller ? `Remove the seller "${user}"? Their products leave the shop and they are signed out.`
          : `Remove the account "${user}"? They are signed out straight away.`)) return;
        const { users } = await api(`/api/staff/users/${encodeURIComponent(user)}`, { method: 'DELETE' });
        renderUsers(users);
        toast(`"${user}" removed`);
      }
    } catch (err) {
      toast(err.message);
    }
  };
  $('#userList').addEventListener('click', onUserAction);
  $('#sellerList').addEventListener('click', e => {
    const o = e.target.closest('[data-sopen]');
    if (o) {
      const u = o.dataset.sopen;
      if (openSellers.has(u)) openSellers.delete(u); else openSellers.add(u);
      return renderSellers();
    }
    onUserAction(e);
  });
  $('#sellerFilter').addEventListener('click', e => {
    const b = e.target.closest('[data-sf]');
    if (!b) return;
    sellerFilter = b.dataset.sf;
    renderSellers();
  });
  $('#commissionForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#cmErr').textContent = '';
    try {
      const { commission } = await api('/api/staff/commission', { method: 'PUT', body: { lowPct: val('cmLow'), limit: val('cmLimit'), highPct: val('cmHigh') } });
      renderCommission(commission);
      toast('Commission saved. New orders use it.');
    } catch (err) {
      $('#cmErr').textContent = err.message;
    }
  });

  // ---------- listing review ----------
  const detailLine = (k, v) => (v ? `<p><b>${k}:</b> ${esc(v)}</p>` : '');
  const promoWhen = x => `${x.from === x.to ? x.from : `${x.from} to ${x.to}`}`;
  async function loadPromosAdmin() {
    const box = $('#promoAdmin');
    if (!box) return;
    try {
      const { promos } = await api('/api/staff/promos');
      const open = promos.filter(x => x.status === 'pending' || (x.status === 'approved' && x.to >= new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)));
      box.innerHTML = open.length ? open.map(x => `<div class="promo-row">
          <div><b>${esc(x.shopName)}: ${x.pct}% off</b>${x.title ? ` · ${esc(x.title)}` : ''}
            <span class="cell-sub">${esc(x.products)}${x.names?.length ? `: ${x.names.map(esc).join(', ')}${x.ids.length > x.names.length ? '…' : ''}` : ''} · ${esc(promoWhen(x))} · ${x.status === 'pending' ? '<span class="due-text">waiting for you</span>' : x.live ? '● running now' : 'approved, starts later'}</span></div>
          <div class="rv-actions">${x.status === 'pending'
            ? `<button type="button" class="btn btn-sm btn-primary" data-promo="${esc(x.id)}" data-pd="approved">Approve</button><button type="button" class="btn btn-sm btn-secondary" data-promo="${esc(x.id)}" data-pd="rejected">Reject</button>`
            : `<button type="button" class="btn btn-sm btn-secondary" data-promo="${esc(x.id)}" data-pd="stopped">Stop</button>`}</div></div>`).join('')
        : '<p class="muted small">No store discounts waiting or running.</p>';
    } catch { box.closest('.panel').hidden = true; }
  }
  $('#promoAdmin')?.addEventListener('click', async e => {
    const b = e.target.closest('[data-promo]');
    if (!b) return;
    const status = b.dataset.pd;
    const note = status === 'rejected' ? window.prompt('Why? The store sees this (optional)', '') : '';
    if (note === null) return;
    if (status === 'stopped' && !confirm('Stop this discount now? Prices go back to normal.')) return;
    try { await api(`/api/staff/promos/${encodeURIComponent(b.dataset.promo)}/decide`, { method: 'POST', body: { status, note } }); toast(status === 'approved' ? 'Approved. The lower price shows in the shop.' : status === 'stopped' ? 'Stopped' : 'Rejected'); } catch (err) { toast(err.message); }
    loadPromosAdmin();
  });
  async function loadReview() {
    loadPromosAdmin();
    $('#rvBody').innerHTML = '<p class="muted">Loading…</p>';
    try {
      const { products } = await api('/api/staff/listings/review');
      $('#reviewCount').textContent = products.length;
      VIEW_HOOKS._badges?.({ review: products.length });
      $('#rvBody').innerHTML = products.length ? products.map(p => `
        <article class="rv-item">
          <img src="${esc(p.img)}" alt="" width="96" height="96" loading="lazy" />
          <div class="rv-info">
            <b>${esc(p.name)}</b>
            <span class="cell-sub">${esc(p.shopName)}${p.sellerStatus !== 'approved' ? ` · seller ${esc((SELLER_STATUS[p.sellerStatus] || [p.sellerStatus])[0].toLowerCase())}` : ''} · ${esc(p.deptName)}${p.size ? ' · ' + esc(p.size) : ''}</span>
            <span>${inr(p.price)}${p.mrp > p.price ? ` <s class="muted">${inr(p.mrp)}</s>` : ''}${p.stock !== null && p.stock !== undefined ? ` · ${esc(String(p.stock))} in stock` : ''}</span>
            <details class="rv-more"><summary>Details</summary>
              ${detailLine('Brand', p.brand)}${detailLine('Description', p.description)}${(p.features || []).length ? `<p><b>Key features:</b> ${p.features.map(esc).join(' · ')}</p>` : ''}
              ${detailLine('Shelf life', p.shelfLife)}${detailLine('Origin', p.origin)}${detailLine('Manufacturer', p.manufacturer)}${detailLine('Ingredients', p.ingredients)}
            </details>
          </div>
          <div class="rv-actions">
            <button type="button" class="btn btn-sm btn-primary" data-rvid="${esc(p.id)}" data-rvd="approved">Approve</button>
            <button type="button" class="btn btn-sm btn-secondary" data-rvid="${esc(p.id)}" data-rvd="rejected">Reject</button>
          </div>
        </article>`).join('') : '<p class="empty-state">Nothing to review. New seller products and changed listings appear here.</p>';
    } catch (err) {
      $('#rvBody').innerHTML = `<p class="empty-state">${esc(err.message)}</p>`;
    }
  }
  VIEW_HOOKS.review = loadReview;
  $('#rvBody').addEventListener('click', async e => {
    const b = e.target.closest('[data-rvid]');
    if (!b) return;
    let note = '';
    if (b.dataset.rvd === 'rejected') {
      note = window.prompt('Why is this listing rejected? (the seller sees it, e.g. "Photo is blurry")', '');
      if (note === null) return;
    }
    b.closest('.rv-item').querySelectorAll('button').forEach(x => { x.disabled = true; });
    try {
      await api(`/api/staff/products/${encodeURIComponent(b.dataset.rvid)}/review`, { method: 'POST', body: { decision: b.dataset.rvd, note } });
      toast(b.dataset.rvd === 'approved' ? 'Approved' : 'Rejected. The seller sees why.');
      await loadReview();
    } catch (err) {
      toast(err.message);
    }
  });
  $('#staffView').addEventListener('click', async e => {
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
          pricing: { model: 'slab', freeDeliveryThreshold: val('setFree'), storeFee: val('setStoreFee'), ratePerKm: val('setRate'), courierMinimum: val('setMin'),
            baseFare: val('setBase'), longRatePerKm: val('setRateLong'), partnerFee: val('setPartnerFee'), nightPct: val('setNight'), peakPct: val('setPeak'),
            rainPct: val('setRainPct'), raining: $('#setRain').checked, freeKg: val('setFreeKg'), perExtraKg: val('setPerKg') },
          sellerFees: { small: val('setFeeSmall'), medium: val('setFeeMedium'), large: val('setFeeLarge') },
          radiusKm: val('setRadius'),
          acceptMins: val('setAccept'), slots: $('#setSlots').checked, minOrder: val('setMinOrder'),
          eta: { base: val('setEtaBase') || 18, perKm: val('setEtaKm') === '' ? 3 : val('setEtaKm') },
          refunds: { hours: Number($('#setRefundHours').value || 48), to: $('#setRefundTo').value },
          referral: { friend: val('setRefFriend') || 0, referrer: val('setRefReferrer') || 0 },
          riderPay: { base: val('setRiderBase') || 0, perKm: val('setRiderKm') || 0 },
          cod: $('#setCod').checked,
          pickup: {
            name: val('pkName'), phone: val('pkPhone'), address: val('pkAddress'), pin: val('pkPin'), email: val('pkEmail'),
            lat: val('pkLat'), lon: val('pkLon'),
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
    const { settings: s, payments } = await api('/api/staff/settings');
    $('#setFree').value = s.pricing.freeDeliveryThreshold ?? '';
    $('#setStoreFee').value = s.pricing.storeFee ?? '';
    $('#setRate').value = s.pricing.ratePerKm ?? '';
    $('#setMin').value = s.pricing.courierMinimum ?? '';
    for (const [id, k] of [['setBase', 'baseFare'], ['setRateLong', 'longRatePerKm'], ['setPartnerFee', 'partnerFee'], ['setNight', 'nightPct'],
      ['setPeak', 'peakPct'], ['setRainPct', 'rainPct'], ['setFreeKg', 'freeKg'], ['setPerKg', 'perExtraKg']]) $('#' + id).value = s.pricing[k] ?? '';
    $('#setRain').checked = !!s.pricing.raining;
    const fees = { small: 1000, medium: 2500, large: 5000, ...(s.sellerFees || {}) };
    $('#setFeeSmall').value = fees.small; $('#setFeeMedium').value = fees.medium; $('#setFeeLarge').value = fees.large;
    $('#setRadius').value = s.radiusKm || 3;
    $('#setAccept').value = Number.isInteger(s.acceptMins) ? s.acceptMins : 5;
    $('#setSlots').checked = Boolean(s.slots);
    $('#setMinOrder').value = s.minOrder || 0;
    $('#setEtaBase').value = s.eta?.base ?? 18;
    $('#setEtaKm').value = s.eta?.perKm ?? 3;
    $('#setRefundHours').value = s.refunds?.hours || 48;
    $('#setRefundTo').value = s.refunds?.to === 'wallet' ? 'wallet' : 'original';
    $('#setRefFriend').value = s.referral?.friend ?? 0;
    $('#setRefReferrer').value = s.referral?.referrer ?? 0;
    $('#setRiderBase').value = s.riderPay?.base ?? 0;
    $('#setRiderKm').value = s.riderPay?.perKm ?? 0;
    const online = Boolean(payments) && payments !== 'none';
    $('#setCod').checked = !online || s.cod !== false;
    $('#setCod').disabled = !online;
    $('#setCodNote').textContent = online ? 'Customers can pay the rider by cash or UPI. Turn it off to take online payments only.'
      : 'Always on until online payment is set up: it is the only way to pay.';
    $('#pkName').value = s.pickup.name || '';
    $('#pkPhone').value = s.pickup.phone || '';
    $('#pkAddress').value = s.pickup.address || '';
    $('#pkPin').value = s.pickup.pin || '';
    $('#pkEmail').value = s.pickup.email || '';
    $('#pkLat').value = s.pickup.lat ?? '';
    $('#pkLon').value = s.pickup.lon ?? '';
    $('#providerInfo').textContent = `Delivery: your own riders. Online payments: ${
      { cashfree: 'Cashfree (live)', 'cashfree-test': 'Cashfree test mode (no real money)', razorpay: 'Razorpay (live)', mock: 'test gateway', none: 'off (cash on delivery only)' }[payments] || payments}.`;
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
      stat('Delivery costs', inr(r.deliveryCosts), 'From your per-km delivery cost setting'),
      stat('Delivery margin', inr(r.deliveryContribution), 'Delivery charges minus delivery costs'),
      stat('Cash still to collect', inr(r.cashToCollect)),
    ].join('');
  } catch (e) {
    toast(e.message);
  }
}

// ---------- Start ----------
// ---------- Back button ----------
const openDialogs = () => $$('dialog[open]');
// A dialog opening adds a step; closing it (Cancel, ×, saved) removes the step again.
new MutationObserver(() => {
  const open = openDialogs().length;
  while (overlayDepth < open) { overlayDepth++; history.pushState({ ...history.state, overlay: overlayDepth }, ''); }
  if (open < overlayDepth) { const k = overlayDepth - open; overlayDepth = open; skipPops++; history.go(-k); }
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });

addEventListener('popstate', e => {
  if (skipPops) { skipPops--; return; }
  const want = e.state?.overlay || 0;
  const open = openDialogs();
  for (let i = open.length - 1; i >= want; i--) open[i].close();
  overlayDepth = Math.min(want, openDialogs().length);
  if (!me) { showLogin(); return; } // sign in ⇄ registration (showLogin shows registration for #signup)
  const hash = location.hash.slice(1);
  const view = VIEWS.includes(hash) ? hash : VIEWS[0];
  if (view !== currentView) show(view, 'none');
});

api('/api/staff/session').then(s => (s.signedIn ? signedIn(s) : showLogin())).catch(() => showLogin());

// Installable as an app (Chrome/Edge menu → Install app; iPhone: Share → Add to Home Screen).
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));

// The seller portal shows the commission the admin set.
if (PORTAL === 'vendor') {
  fetch('api/seller/info').then(r => (r.ok ? r.json() : null)).then(info => { if (info) applyCommission(info.commission); }).catch(() => {});
}
