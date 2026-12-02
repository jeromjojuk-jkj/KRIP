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

const PAY_LABEL = {
  cod_due: 'Cash on delivery · to collect', cod_collected: 'Cash collected', paid: 'Paid online',
  pending: 'Online · not paid yet', refund_due: 'Refund due',
};

let me = null;
let filter = 'active';
let orders = [];
const quotes = {};   // order id → rider quotes shown under the order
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
  $('#staffUser').textContent = me.role === 'owner' ? 'Signed in as Owner' : 'Signed in as Shopkeeper';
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

async function loadOrders() {
  clearTimeout(refreshTimer);
  try {
    orders = (await api(`/api/staff/orders?view=${filter}`)).orders;
    renderOrders();
    $('#refreshedAt').textContent = `Updated ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
  } catch (e) {
    if (me) $('#orderList').innerHTML = `<p class="empty-state">${esc(e.message)}</p>`;
  }
  if (me && !$('#ordersView').hidden) refreshTimer = setTimeout(loadOrders, 15000);
}

function economics(o) {
  const e = o.economics;
  if (!e) return '';
  const cost = e.courierActual ?? e.courierEstimate;
  return `<div class="econ">Delivery charge paid by customer <b>${inr(e.deliveryCharge)}</b> (store fee ${inr(e.storeFee)} included)
    · courier ${e.courierActual != null ? '' : 'estimate '}<b>${inr(cost)}</b>
    · delivery margin <b class="${e.contribution < 0 ? 'neg' : 'pos'}">${inr(e.contribution)}</b></div>`;
}

function actions(o) {
  const b = (act, label, cls = 'btn-ghost') => `<button type="button" class="${cls}" data-act="${act}" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>${label}</button>`;
  const unpaid = o.payment.method === 'online' && o.payment.status !== 'paid';
  const out = [];
  if (o.status === 'placed') out.push(b('pack', 'Mark packed'));
  if (['placed', 'packed'].includes(o.status) && !unpaid) out.push(b('quote', 'Dispatch with Shiprocket Quick', 'btn-pink'));
  if (['dispatched', 'rider_assigned', 'picked_up', 'issue'].includes(o.status)) {
    out.push(b('track', 'Refresh tracking'), b('delivered', 'Mark delivered'));
  }
  if (o.payment.status === 'cod_due' && ['delivered', 'picked_up'].includes(o.status)) out.push(b('cash', `Cash collected (${inr(o.total)})`, 'btn-pink'));
  if (!['delivered', 'cancelled'].includes(o.status)) out.push(b('cancel', 'Cancel order', 'btn-outline-pink'));
  return out.join('');
}

function riderPicker(o) {
  const q = quotes[o.id];
  if (!q) return '';
  return `
    <div class="riders">
      <h4>Choose a Shiprocket Quick rider</h4>
      ${q.couriers.map((c, i) => `
        <label class="rider-opt"><input type="radio" name="rider-${esc(o.id)}" value="${esc(c.id)}" ${i === 0 ? 'checked' : ''}>
          <span><b>${esc(c.name)}</b>${c.etd ? ` · ${esc(c.etd)}` : ''}</span><b>${inr(c.rate)}</b></label>`).join('')}
      <div class="actions">
        <button type="button" class="btn-pink" data-act="book" data-id="${esc(o.id)}" ${busy.has(o.id) ? 'disabled' : ''}>Book rider</button>
        <button type="button" class="btn-ghost" data-act="unquote" data-id="${esc(o.id)}">Not now</button>
      </div>
    </div>`;
}

function card(o) {
  const a = o.address;
  const c = o.courier;
  return `
    <article class="ocard st-${esc(o.status)}">
      <div class="ocard-top">
        <div><h3>#${esc(o.id)}</h3><small>${fmtTime(o.createdAt)}</small></div>
        <div class="badges">
          <span class="badge st-${esc(o.status)}">${esc(o.statusLabel)}</span>
          <span class="badge pay-${esc(o.payment.status)}">${esc(PAY_LABEL[o.payment.status] || o.payment.status)}</span>
        </div>
      </div>
      <div class="ocard-cols">
        <div>
          <h4>Customer</h4>
          <p><b>${esc(o.customer.name)}</b> · <a href="tel:+91${esc(o.customer.phone)}">${esc(o.customer.phone)}</a></p>
          <p>${esc(a.line)}, ${esc(a.areaName)}, Chennai ${esc(a.pin)}</p>
          <p><a href="https://www.google.com/maps?q=${a.lat},${a.lon}" target="_blank" rel="noopener">Open in maps</a>${a.exact ? ' · exact location' : ' · area centre'}</p>
        </div>
        <div>
          <h4>Items (${o.items.length}) · ${o.weightKg} kg</h4>
          <table class="items-table">
            ${o.items.map(i => `<tr><td>${esc(i.name)} × ${esc(i.qtyText)}</td><td>${inr(i.total)}</td></tr>`).join('')}
            <tr><td>Delivery charge${o.deliveryFree ? ' (free)' : ''}</td><td>${inr(o.deliveryCharge)}</td></tr>
            ${o.tip ? `<tr><td>Rider tip</td><td>${inr(o.tip)}</td></tr>` : ''}
            <tr class="tot"><td>Total</td><td>${inr(o.total)}</td></tr>
          </table>
        </div>
      </div>
      ${c ? `
        <div class="courier-line">
          <span><b>${esc(c.courierName)}</b> · AWB ${esc(c.awb)} · ${esc(c.rawStatus || '')}</span>
          ${c.rider?.name ? `<span>Rider ${esc(c.rider.name)}${c.rider.phone ? ` · <a href="tel:${esc(c.rider.phone)}">${esc(c.rider.phone)}</a>` : ''}</span>` : ''}
          ${c.trackUrl ? `<a href="${esc(c.trackUrl)}" target="_blank" rel="noopener">Shiprocket tracking page</a>` : ''}
          ${c.cancelledAt ? '<span>Rider booking cancelled</span>' : ''}
        </div>` : ''}
      ${economics(o)}
      ${riderPicker(o)}
      <div class="actions">${actions(o)}</div>
    </article>`;
}

function renderOrders() {
  $('#orderList').innerHTML = orders.length ? orders.map(card).join('')
    : `<p class="empty-state">${{ active: 'No orders to handle right now.', unpaid: 'No orders waiting for payment.', done: 'Nothing here yet.' }[filter]}</p>`;
}

async function orderAction(act, id) {
  const run = async (path, body = {}) => api(`/api/staff/orders/${encodeURIComponent(id)}/${path}`, { method: 'POST', body });
  busy.add(id);
  renderOrders();
  try {
    if (act === 'pack') { await run('pack'); toast(`#${id} packed`); }
    if (act === 'quote') {
      quotes[id] = await run('courier-quote');
    }
    if (act === 'unquote') delete quotes[id];
    if (act === 'book') {
      const picked = $(`input[name="rider-${CSS.escape(id)}"]:checked`);
      const { order } = await run('dispatch', { courierId: picked ? picked.value : undefined });
      delete quotes[id];
      toast(`#${id} booked with ${order.courier.courierName} · AWB ${order.courier.awb}`);
    }
    if (act === 'track') { const { order } = await run('track'); toast(`#${id}: ${order.statusLabel}`); }
    if (act === 'delivered' && window.confirm(`Mark #${id} as delivered?`)) await run('delivered');
    if (act === 'cash') { await run('cash-collected'); toast(`Cash for #${id} recorded`); }
    if (act === 'cancel') {
      const reason = window.prompt(`Cancel order #${id}? Reason (the rider booking is cancelled too):`, 'Out of stock');
      if (reason !== null) { await run('cancel', { reason }); toast(`#${id} cancelled`); }
    }
  } catch (e) {
    toast(e.message);
  }
  busy.delete(id);
  await loadOrders();
}

$('#orderList').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b && !b.disabled) orderAction(b.dataset.act, b.dataset.id);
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
    $('#providerInfo').textContent = `Courier: ${courier === 'shiprocket' ? 'Shiprocket Quick (live)' : 'test courier'} · Online payments: ${
      { razorpay: 'Razorpay (live)', mock: 'test gateway', none: 'off (cash on delivery only)' }[payments]}`;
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
      stat('Courier costs', inr(r.courierCosts), 'Actual Shiprocket fares, or estimates before dispatch'),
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
