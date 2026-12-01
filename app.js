// KRIP — quick commerce demo. Pure client-side; cart persists in localStorage.

const CATEGORIES = [
  { id: 'all', name: 'All', emoji: '🛒' },
  { id: 'fruits', name: 'Fruits & Veggies', emoji: '🥦' },
  { id: 'dairy', name: 'Dairy, Bread & Eggs', emoji: '🥛' },
  { id: 'snacks', name: 'Snacks & Munchies', emoji: '🍿' },
  { id: 'drinks', name: 'Cold Drinks & Juices', emoji: '🥤' },
  { id: 'staples', name: 'Atta, Rice & Dal', emoji: '🌾' },
  { id: 'instant', name: 'Instant Food', emoji: '🍜' },
  { id: 'sweets', name: 'Sweet Cravings', emoji: '🍫' },
  { id: 'care', name: 'Personal Care', emoji: '🧴' },
  { id: 'home', name: 'Cleaning Essentials', emoji: '🧽' },
];

// [id, name, unit, price, mrp, category, emoji]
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
].map(([id, name, unit, price, mrp, cat, emoji]) => ({ id, name, unit, price, mrp, cat, emoji }));

const byId = Object.fromEntries(PRODUCTS.map(p => [p.id, p]));
const FREE_DELIVERY_AT = 199;
const DELIVERY_FEE = 25;
const HANDLING_FEE = 4;

// ---------- State ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let cart = store.get('krip.cart', {});           // { productId: qty }
let address = store.get('krip.addr', '');
let activeCat = 'all';
let query = '';
let sortBy = 'rel';
let tip = 0;

const $ = s => document.querySelector(s);
const inr = n => '₹' + n.toLocaleString('en-IN');

// ---------- Rendering ----------
function renderCats() {
  $('#cats').innerHTML = CATEGORIES.map(c => `
    <button class="cat ${c.id === activeCat ? 'active' : ''}" data-cat="${c.id}" type="button">
      <span class="emoji">${c.emoji}</span><span class="name">${c.name}</span>
    </button>`).join('');
}

function control(p) {
  const q = cart[p.id] || 0;
  return q
    ? `<div class="stepper"><button data-dec="${p.id}" aria-label="Remove one">−</button><span>${q}</span><button data-inc="${p.id}" aria-label="Add one">+</button></div>`
    : `<button class="add" data-inc="${p.id}">ADD</button>`;
}

function renderGrid() {
  const q = query.trim().toLowerCase();
  let list = PRODUCTS.filter(p =>
    (activeCat === 'all' || p.cat === activeCat) &&
    (!q || p.name.toLowerCase().includes(q) || p.cat.includes(q)));
  if (sortBy === 'low') list = [...list].sort((a, b) => a.price - b.price);
  if (sortBy === 'high') list = [...list].sort((a, b) => b.price - a.price);
  if (sortBy === 'off') list = [...list].sort((a, b) => (1 - b.price / b.mrp) - (1 - a.price / a.mrp));

  const cat = CATEGORIES.find(c => c.id === activeCat);
  $('#shopTitle').textContent = q ? `Results for “${query.trim()}”` : (activeCat === 'all' ? 'All products' : cat.name);
  $('#empty').hidden = list.length > 0;
  $('#grid').innerHTML = list.map(p => {
    const off = Math.round((1 - p.price / p.mrp) * 100);
    return `
      <article class="card">
        ${off > 0 ? `<span class="badge">${off}% OFF</span>` : ''}
        <div class="thumb">${p.emoji}</div>
        <span class="timer">⏱ ${8 + (p.id % 5)} MINS</span>
        <h4>${p.name}</h4>
        <div class="unit">${p.unit}</div>
        <div class="card-foot">
          <div class="price"><b>${inr(p.price)}</b>${p.mrp > p.price ? `<s>${inr(p.mrp)}</s>` : ''}</div>
          <div data-ctl="${p.id}">${control(p)}</div>
        </div>
      </article>`;
  }).join('');
}

function totals() {
  const items = Object.entries(cart).map(([id, qty]) => ({ p: byId[id], qty })).filter(x => x.p);
  const count = items.reduce((s, x) => s + x.qty, 0);
  const subtotal = items.reduce((s, x) => s + x.p.price * x.qty, 0);
  const mrp = items.reduce((s, x) => s + x.p.mrp * x.qty, 0);
  const delivery = subtotal >= FREE_DELIVERY_AT || !count ? 0 : DELIVERY_FEE;
  const handling = count ? HANDLING_FEE : 0;
  return { items, count, subtotal, mrp, delivery, handling, total: subtotal + delivery + handling + (count ? tip : 0) };
}

function renderCartSummary() {
  const t = totals();
  $('#cartLabel').innerHTML = t.count ? `${t.count} item${t.count > 1 ? 's' : ''}<br>${inr(t.subtotal)}` : 'My Cart';
  $('#cartBar').hidden = !t.count;
  $('#cartBarInfo').textContent = `${t.count} item${t.count > 1 ? 's' : ''} · ${inr(t.total)}`;
}

function renderDrawer() {
  const t = totals();
  const body = $('#drawerBody');
  const footer = document.querySelector('.checkout');
  if (footer) footer.remove();

  if (!t.count) {
    body.innerHTML = `<div class="empty-cart box"><div>🛍️</div><h3>Your cart is empty</h3>
      <p style="color:var(--muted)">Add items to get them delivered in minutes.</p>
      <button class="btn-primary" id="browse" type="button">Browse products</button></div>`;
    return;
  }

  const saved = t.mrp - t.subtotal;
  const need = FREE_DELIVERY_AT - t.subtotal;
  body.innerHTML = `
    <div class="box eta-box"><span class="clock">⏱️</span>
      <div><b>Delivery in ${$('#eta').textContent} minutes</b><small>Shipment of ${t.count} item${t.count > 1 ? 's' : ''}</small></div></div>
    <div class="box">
      ${t.items.map(({ p, qty }) => `
        <div class="line">
          <div class="mini">${p.emoji}</div>
          <div class="info"><p>${p.name}</p><small>${p.unit}</small></div>
          <div data-ctl="${p.id}">${control(p)}</div>
          <div class="lp">${inr(p.price * qty)}${p.mrp > p.price ? `<br><s style="color:var(--muted);font-weight:400;font-size:12px">${inr(p.mrp * qty)}</s>` : ''}</div>
        </div>`).join('')}
    </div>
    <div class="box bill">
      <h4>Bill details</h4>
      <div class="bill-row"><span>Items total</span><span>${saved ? `<s style="color:var(--muted)">${inr(t.mrp)}</s> ` : ''}${inr(t.subtotal)}</span></div>
      <div class="bill-row"><span>Delivery charge</span><span>${t.delivery ? inr(t.delivery) : `<span class="free">FREE</span>`}</span></div>
      <div class="bill-row"><span>Handling charge</span><span>${inr(t.handling)}</span></div>
      ${tip ? `<div class="bill-row"><span>Delivery partner tip</span><span>${inr(tip)}</span></div>` : ''}
      <div class="bill-row total"><span>Grand total</span><span>${inr(t.total)}</span></div>
      ${need > 0 ? `<div class="hint">Add items worth ${inr(need)} more for FREE delivery</div>` : ''}
      ${saved ? `<div class="hint" style="color:var(--brand);background:#eaf7ed">🎉 You're saving ${inr(saved)} on this order</div>` : ''}
    </div>
    <div class="box">
      <b>Tip your delivery partner</b>
      <div class="tips">${[0, 10, 20, 30, 50].map(v => `<button class="tip ${tip === v ? 'on' : ''}" data-tip="${v}" type="button">${v ? '₹' + v : 'No tip'}</button>`).join('')}</div>
    </div>
    <div class="box"><b>Delivering to</b><br><small style="color:var(--muted)">${address || 'No address set — '}<a href="#" id="changeAddr">${address ? 'Change' : 'Add address'}</a></small></div>`;

  const btn = document.createElement('button');
  btn.className = 'checkout';
  btn.type = 'button';
  btn.id = 'placeOrder';
  btn.innerHTML = `<span>${inr(t.total)}<small>TOTAL</small></span><span>Place order →</span>`;
  $('#drawer').appendChild(btn);
}

function refreshControls() {
  document.querySelectorAll('[data-ctl]').forEach(el => { el.innerHTML = control(byId[el.dataset.ctl]); });
}

function renderAll() {
  renderCartSummary();
  refreshControls();
  if ($('#drawer').classList.contains('open')) renderDrawer();
}

// ---------- Cart actions ----------
function change(id, delta) {
  const q = (cart[id] || 0) + delta;
  if (q <= 0) delete cart[id];
  else if (q > 10) return toast('Max 10 per item');
  else cart[id] = q;
  if (delta > 0 && q === 1) toast(`${byId[id].name} added`);
  store.set('krip.cart', cart);
  renderAll();
}

function openDrawer() {
  renderDrawer();
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#overlay').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#overlay').hidden = true;
  document.body.style.overflow = '';
}

function placeOrder() {
  if (!address) { askAddress(); return toast('Please add a delivery address'); }
  const t = totals();
  const orderId = 'KR' + Date.now().toString().slice(-7);
  cart = {}; tip = 0; store.set('krip.cart', cart);
  renderCartSummary(); refreshControls();
  document.querySelector('.checkout')?.remove();

  const steps = ['Order confirmed', 'Packing your items', 'Rider picked up order', 'Arriving at your door', 'Delivered 🎉'];
  $('#drawerBody').innerHTML = `
    <div class="box track">
      <div class="big">🛵</div>
      <h3 style="margin:6px 0">Order #${orderId}</h3>
      <small style="color:var(--muted)">${t.count} items · ${inr(t.total)} · Cash on delivery</small>
      <div class="progress"><i id="prog"></i></div>
      <ul class="steps" id="steps">${steps.map(s => `<li><span class="dot">✓</span>${s}</li>`).join('')}</ul>
    </div>
    <button class="btn-ghost" id="browse" type="button">Continue shopping</button>`;

  let i = 0;
  const tick = () => {
    const lis = document.querySelectorAll('#steps li');
    if (!lis.length) return;
    lis.forEach((li, k) => { li.className = k < i ? 'done' : k === i ? 'now' : ''; });
    const prog = $('#prog'); if (prog) prog.style.width = (i / (steps.length - 1)) * 100 + '%';
    if (i === steps.length - 1) { lis[i].className = 'done'; return; }
    i++; setTimeout(tick, 1800);
  };
  tick();
}

// ---------- Location ----------
function renderAddress() {
  $('#address').textContent = address ? address + ' ▾' : 'Set your location ▾';
  $('#eta').textContent = address ? 8 + (address.length % 6) : 9;
}
function askAddress() {
  const d = $('#locDialog');
  $('#addrInput').value = address;
  d.showModal();
}
$('#locDialog').addEventListener('close', () => {
  if ($('#locDialog').returnValue === 'ok') {
    address = $('#addrInput').value.trim();
    store.set('krip.addr', address);
    renderAddress();
    toast('Address saved');
    if ($('#drawer').classList.contains('open')) renderDrawer();
  }
});

// ---------- Toast ----------
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
}

// ---------- Events ----------
document.addEventListener('click', e => {
  const t = e.target.closest('button, a');
  if (!t) return;
  if (t.dataset.inc) change(+t.dataset.inc, 1);
  else if (t.dataset.dec) change(+t.dataset.dec, -1);
  else if (t.dataset.cat) {
    activeCat = t.dataset.cat; renderCats(); renderGrid();
    $('#shop').scrollIntoView({ behavior: 'smooth' });
  }
  else if (t.dataset.tip !== undefined) { tip = +t.dataset.tip; renderDrawer(); renderCartSummary(); }
  else if (t.id === 'cartBtn' || t.id === 'cartBar') openDrawer();
  else if (t.id === 'closeDrawer' || t.id === 'browse') closeDrawer();
  else if (t.id === 'placeOrder') placeOrder();
  else if (t.id === 'locationBtn') askAddress();
  else if (t.id === 'changeAddr') { e.preventDefault(); askAddress(); }
});
$('#overlay').addEventListener('click', closeDrawer);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
$('#search').addEventListener('input', e => { query = e.target.value; renderGrid(); });
$('#sort').addEventListener('change', e => { sortBy = e.target.value; renderGrid(); });

// ---------- Init ----------
renderCats();
renderGrid();
renderAddress();
renderCartSummary();
