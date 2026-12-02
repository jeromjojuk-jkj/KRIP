// KRIP staff dashboard: orders for the shopkeeper (pack, dispatch with Shiprocket Quick, track, cash),
// plus settings and the delivery report for the owner.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => {
  const v = Number(n || 0);
  return (v < 0 ? '−' : '') + '₹' + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
};
const fmtTime = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const PAY = {
  cod_due: ['Cash on delivery', 'pay-due'], cod_collected: ['Cash collected', 'pay-ok'], paid: ['Paid online', 'pay-ok'],
  pending: ['Not paid yet', 'pay-bad'], refund_due: ['Refund due', 'pay-bad'],
};

let me = null;
let filter = 'active';
let search = '';
let orders = [];
const expanded = new Set(); // order ids with details open
const quotes = {};          // order id → rider quotes
const busy = new Set();
let refreshTimer;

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
  ['ordersView', 'settingsView', 'reportView'].forEach(id => { $('#' + id).hidden = true; });
  $('#staffNav').hidden = true;
  $('#signOut').hidden = true;
  $('#staffUser').textContent = '';
  $('#loginView').hidden = false;
  $('#loginPass').focus();
}

function signedIn(user) {
  me = user;
  $('#loginView').hidden = true;
  $('#staffNav').hidden = false;
  $('#signOut').hidden = false;
  $('#staffUser').textContent = me.role === 'owner' ? 'Owner' : 'Shopkeeper';
  $$('.owner-only').forEach(b => { b.hidden = me.role !== 'owner'; });
  show('orders');
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    signedIn(await api('/api/staff/login', { method: 'POST', body: { username: $('#loginUser').value, password: $('#loginPass').value } }));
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
  $('#ordersView').hidden = view !== 'orders';
  $('#settingsView').hidden = view !== 'settings';
  $('#reportView').hidden = view !== 'report';
  clearTimeout(refreshTimer);
  if (view === 'orders') loadOrders();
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
  const e = o.economics;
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
        <div class="link-row">
          <a href="tel:+91${esc(o.customer.phone)}">${icon('phone', 'ic-sm')}Call ${esc(o.customer.phone)}</a>
          <a href="https://www.google.com/maps?q=${a.lat},${a.lon}" target="_blank" rel="noopener">${icon('pin', 'ic-sm')}Open map</a>
        </div>
      </div>
      <div>
        <h3>Items</h3>
        <table class="items-table">
          ${o.items.map(i => `<tr><td>${esc(i.name)} × ${esc(i.qtyText)}</td><td>${inr(i.total)}</td></tr>`).join('')}
          <tr><td>Delivery charge${o.deliveryFree ? ' (free)' : ''}</td><td>${inr(o.deliveryCharge)}</td></tr>
          ${o.tip ? `<tr><td>Rider tip</td><td>${inr(o.tip)}</td></tr>` : ''}
          <tr class="tot"><td>Total</td><td>${inr(o.total)}</td></tr>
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
        <div class="c-cust"><span class="cell-strong">${esc(o.customer.name)}</span><span class="cell-sub">${esc(o.address.areaName)} · ${esc(o.customer.phone)}</span></div>
        <div class="c-items cell-num">${o.items.length} item${o.items.length === 1 ? '' : 's'}<span class="cell-sub">${o.weightKg} kg</span></div>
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

async function orderAction(act, id) {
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
    if (!b.disabled) orderAction(b.dataset.act, b.dataset.id);
    return;
  }
  if (e.target.closest('a, input, label')) return;
  const t = e.target.closest('[data-toggle]');
  if (!t) return;
  const id = t.dataset.toggle;
  if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
  renderOrders();
});

// ---------- Settings (owner) ----------
const val = id => $('#' + id).value.trim();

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
    await api('/api/staff/password', { method: 'POST', body: { user: $('#pwUser').value, password: $('#pwNew').value } });
    $('#pwNew').value = '';
    toast('Password changed');
    if ($('#pwUser').value === 'owner') showLogin();
  } catch (err) {
    $('#pwErr').textContent = err.message;
  }
});

// ---------- Report (owner) ----------
let reportDays = 7;
$('#reportDays').addEventListener('click', e => {
  const b = e.target.closest('[data-days]');
  if (!b) return;
  reportDays = Number(b.dataset.days);
  $$('#reportDays button').forEach(x => x.classList.toggle('on', x === b));
  loadReport();
});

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
