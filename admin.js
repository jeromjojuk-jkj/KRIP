// Admin portal: the sidebar, and the pages added to it (dashboard, CSV import, seller payouts, customers, coupons,
// festival offers, offer tiles, store & footer, staff & roles, audit log, system health, roadmap).
// Loaded after portal.js and uses its helpers ($, $$, api, toast, inr, esc, icon, show, VIEW_HOOKS).
(() => {
  const mem = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const date = iso => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  const dayText = d => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');
  const num = n => Number(n || 0).toLocaleString('en-IN');
  const kpi = (label, value, note = '', tone = '') => `<div class="kpi ${tone}"><small>${label}</small><b>${value}</b>${note ? `<span>${note}</span>` : ''}</div>`;
  const empty = text => `<tr><td class="empty-cell" colspan="20">${text}</td></tr>`;

  // ---------- sidebar ----------
  const side = $('#staffNav');
  const groupsOpen = mem.get('krip.navGroups', {});
  $$('.nav-group').forEach(g => {
    const closed = groupsOpen[g.dataset.group] === false;
    g.classList.toggle('closed', closed);
    g.querySelector('.nav-group-head').setAttribute('aria-expanded', String(!closed));
  });
  side.addEventListener('click', e => {
    const h = e.target.closest('.nav-group-head');
    if (!h) return;
    const g = h.closest('.nav-group');
    const closed = g.classList.toggle('closed');
    h.setAttribute('aria-expanded', String(!closed));
    groupsOpen[g.dataset.group] = !closed;
    mem.set('krip.navGroups', groupsOpen);
  });
  const setMini = on => {
    document.body.classList.toggle('side-mini', on);
    $('#sideCollapse').setAttribute('aria-label', on ? 'Expand the menu' : 'Collapse the menu');
    $('#sideCollapse .nav-label').textContent = on ? 'Expand' : 'Collapse';
  };
  setMini(mem.get('krip.sideMini', false));
  $('#sideCollapse').addEventListener('click', () => { const on = !document.body.classList.contains('side-mini'); setMini(on); mem.set('krip.sideMini', on); });
  // Phones: the sidebar slides in over the page.
  const drawer = open => {
    document.body.classList.toggle('side-open', open);
    $('#sideScrim').hidden = !open;
    $('#sideToggle').setAttribute('aria-expanded', String(open));
  };
  $('#sideToggle').addEventListener('click', () => drawer(!document.body.classList.contains('side-open')));
  $('#sideScrim').addEventListener('click', () => drawer(false));
  addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('side-open')) drawer(false); });
  document.addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    if (go) show(go.dataset.go);
  });

  VIEW_HOOKS._any = view => {
    const tab = $(`#staffNav [data-view="${view}"]`);
    const group = tab?.closest('.nav-group');
    if (group?.classList.contains('closed')) group.querySelector('.nav-group-head').click(); // keep the open page visible
    $('#pageGroup').textContent = group ? group.querySelector('.nav-group-head span').textContent : '';
    $('#pageName').textContent = tab ? tab.querySelector('.nav-label').textContent : '';
    document.title = `${tab ? tab.querySelector('.nav-label').textContent + ' · ' : ''}Admin portal · Kripfresh`;
    drawer(false);
    $('.adm-content').scrollTop = 0;
  };
  const badge = (id, n) => { const el = $('#' + id); if (!el) return; el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n || ''); };
  VIEW_HOOKS._badges = b => {
    if (b.review !== undefined) badge('navReview', b.review);
    if (b.sellers !== undefined) badge('navSellers', b.sellers);
    if (b.orders !== undefined) badge('navOrders', b.orders);
  };

  // A small form in a dialog: fields [{ id, label, type, value, options, hint, span, attrs }] → onSave(values).
  function formDialog({ title, fields, save = 'Save', onSave, danger }) {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal adm-dlg';
    const input = f => {
      const v = f.value ?? '';
      if (f.type === 'select') return `<select id="fd_${f.id}" class="input">${f.options.map(([k, t]) => `<option value="${esc(k)}" ${String(k) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
      if (f.type === 'textarea') return `<textarea id="fd_${f.id}" class="input" rows="3" ${f.attrs || ''}>${esc(v)}</textarea>`;
      if (f.type === 'check') return `<input id="fd_${f.id}" type="checkbox" ${v ? 'checked' : ''} />`;
      return `<input id="fd_${f.id}" class="input" type="${f.type || 'text'}" value="${esc(v)}" ${f.attrs || ''} />`;
    };
    dlg.innerHTML = `
      <div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-fd="close" aria-label="Close">${icon('x')}</button></div>
      <form class="modal-body fd-form" novalidate>
        <div class="fd-grid">${fields.map(f => (f.type === 'check'
          ? `<label class="fd-check ${f.span ? 'span-2' : ''}">${input(f)}<span>${esc(f.label)}${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</span></label>`
          : `<label class="field ${f.span ? 'span-2' : ''}"><span class="field-label">${esc(f.label)}</span>${input(f)}${f.hint ? `<span class="hint-text">${esc(f.hint)}</span>` : ''}</label>`)).join('')}</div>
        <p class="field-err" role="alert"></p>
        <div class="fd-foot">${danger ? `<button type="button" class="btn btn-danger" data-fd="danger">${esc(danger.label)}</button>` : ''}
          <span></span><button type="button" class="btn btn-secondary" data-fd="close">Cancel</button><button type="submit" class="btn btn-primary">${esc(save)}</button></div>
      </form>`;
    document.body.append(dlg);
    const close = () => dlg.close();
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', async e => {
      if (e.target.closest('[data-fd="close"]')) return close();
      if (e.target.closest('[data-fd="danger"]') && window.confirm(danger.confirm)) { await danger.run(); close(); }
    });
    dlg.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const values = Object.fromEntries(fields.map(f => {
        const el = dlg.querySelector('#fd_' + f.id);
        return [f.id, f.type === 'check' ? el.checked : el.value.trim()];
      }));
      const btn = dlg.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        await onSave(values);
        close();
      } catch (err) {
        dlg.querySelector('.field-err').textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });
    dlg.showModal();
    dlg.querySelector('input:not([type=checkbox]), select, textarea')?.focus();
  }

  // ---------- dashboard: a period (7, 30 or 90 days) compared with the one before ----------
  let dashDays = mem.get('krip.dashDays', 30);
  const pctChip = (c, invert = false) => (c === null || c === undefined ? '<span class="muted">No earlier data to compare</span>'
    : `<span class="chg ${c === 0 ? '' : (invert ? c < 0 : c > 0) ? 'up' : 'down'}">${c > 0 ? '▲' : c < 0 ? '▼' : '•'} ${Math.abs(c)}%</span> <span class="muted">vs previous ${dashDays} days</span>`);
  const barList = (rows, money = true) => (rows.length ? rows.map(([label, v]) => {
    const max = Math.max(...rows.map(r => r[1])) || 1;
    return `<div class="bl-row"><span class="bl-label">${esc(label)}</span><span class="bl-val">${money ? inr(v) : num(v)}</span>
      <span class="bl-bar"><i style="width:${Math.max(2, Math.round(v / max * 100))}%"></i></span></div>`;
  }).join('') : '<p class="empty-state small">No sales in this period.</p>');
  const STATUS_LABEL = { awaiting_payment: 'Waiting for payment', placed: 'To pack', packed: 'Packed', picked_up: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled' };
  // Daily report (yesterday by default)
  const istDay = (ms = Date.now()) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
  async function loadDaily() {
    const box = $('#repBody');
    if (!box) return;
    const day = $('#repDay').value || istDay(Date.now() - 864e5);
    $('#repDay').value = day;
    $('#repDay').max = istDay();
    $('#repCsv').href = `/api/staff/reports/daily.csv?day=${day}`;
    try {
      const { report: r } = await api(`/api/staff/reports/daily?day=${day}`);
      box.innerHTML = `<div class="kpis inline tight">${kpi('Orders', num(r.orders), r.cancelled ? `${r.cancelled} cancelled` : '')}${kpi('Item sales', inr(r.sales))}${kpi('Average order', inr(r.avgOrder))}${kpi('New customers', num(r.newCustomers))}</div>
        <p class="muted small">${r.delivered} delivered · ${r.online} paid online · ${r.cod} cash · delivery charges ${inr(r.delivery)} · discounts ${inr(r.discounts)}${r.wallet ? ` · wallet ${inr(r.wallet)}` : ''}${r.problems ? ` · <span class="due-text">${r.problems} problem${r.problems === 1 ? '' : 's'} reported</span>` : ''}</p>
        ${r.stores.length ? `<div class="rep-cols"><div><h3>By store</h3><ul class="plain-list">${r.stores.map(s => `<li><b>${esc(s.name)}</b> · ${s.orders} order${s.orders === 1 ? '' : 's'} · ${inr(s.sales)}</li>`).join('')}</ul></div>
          <div><h3>Top products</h3><ol class="plain-list">${r.top.slice(0, 5).map(t => `<li>${esc(t.name)} · ${num(t.qty)} · ${inr(t.sales)}</li>`).join('')}</ol></div>
          ${r.riders.length ? `<div><h3>Deliveries</h3><ul class="plain-list">${r.riders.map(x => `<li>${esc(x.name)} · ${x.delivered}</li>`).join('')}</ul></div>` : ''}</div>`
          : '<p class="muted small">No orders on this day.</p>'}`;
    } catch (e) { box.closest('.panel').hidden = true; }
  }
  $('#repDay')?.addEventListener('change', loadDaily);
  async function loadMonthly() {
    const box = $('#monBody');
    if (!box) return;
    const month = $('#monMonth').value || istDay().slice(0, 7);
    $('#monMonth').value = month;
    $('#monMonth').max = istDay().slice(0, 7);
    $('#monCsv').href = `/api/staff/reports/monthly.csv?month=${month}`;
    try {
      const { accounts: a } = await api(`/api/staff/reports/monthly?month=${month}`);
      const row = (l, v, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${l}</td><td class="num">${v}</td></tr>`;
      box.innerHTML = `<div class="kpis inline tight">${kpi('Orders', num(a.orders), a.cancelled ? `${a.cancelled} cancelled` : '')}${kpi('Item sales', inr(a.itemSales))}${kpi('Kripfresh earned', inr(a.kripfresh))}${kpi('Owed to stores', inr(Math.max(0, a.storesEarned - a.storePayouts)))}</div>
        <div class="rep-cols"><div><h3>Money in</h3><table class="mon-table"><tbody>
          ${row('Paid online', inr(a.collectedOnline))}${row('Cash on delivery', inr(a.collectedCash))}${row('Wallet credit used', inr(a.walletUsed))}${row('Delivery charges', inr(a.delivery))}${a.tips ? row('Tips', inr(a.tips)) : ''}${row('Discounts given', (a.discounts ? '−' : '') + inr(a.discounts))}${row('Refunds', `${inr(a.refunds.amount)}${a.refunds.wallet ? ` (+${inr(a.refunds.wallet)} wallet)` : ''}`)}
        </tbody></table></div>
        <div><h3>Kripfresh's share</h3><table class="mon-table"><tbody>
          ${row('Commission from stores', inr(a.commission))}${row('Delivery charges', inr(a.delivery))}${row('Discounts', (a.discounts ? '−' : '') + inr(a.discounts))}${row('Rider pay', (a.riderPay ? '−' : '') + inr(a.riderPay))}${row('Earned', inr(a.kripfresh), 'tot')}${row('Plus own shop sales', inr(a.ownSales))}
        </tbody></table></div>
        <div><h3>Stores and riders</h3><table class="mon-table"><tbody>
          ${row('Store sales', inr(a.storeSales))}${row('Stores earned', inr(a.storesEarned))}${row('Paid to stores', inr(a.storePayouts))}${row('Rider pay earned', inr(a.riderPay))}${row('Paid to riders', inr(a.riderPayouts))}
        </tbody></table></div></div>
        ${a.stores.length ? `<h3>By store</h3><table class="mon-table"><thead><tr><th>Store</th><th class="num">Sales</th><th class="num">Commission</th></tr></thead><tbody>${a.stores.map(s => `<tr><td>${esc(s.name)}</td><td class="num">${inr(s.sales)}</td><td class="num">${inr(s.commission)}</td></tr>`).join('')}</tbody></table>` : ''}`;
    } catch (e) { box.closest('.panel').hidden = true; }
  }
  $('#monMonth')?.addEventListener('change', loadMonthly);
  $('#monPrint')?.addEventListener('click', () => {
    const w = window.open('', '_blank');
    if (!w) return toast('Allow pop-ups to print');
    w.document.write(`<!doctype html><title>Kripfresh accounts ${esc($('#monMonth').value)}</title><style>body{font:14px system-ui,sans-serif;padding:24px}.kpis{display:flex;gap:16px;flex-wrap:wrap}.kpi{border:1px solid #ddd;border-radius:8px;padding:8px 12px}.kpi small{display:block;color:#666}h3{margin:16px 0 4px}table{border-collapse:collapse}td,th{padding:3px 10px;border-bottom:1px solid #eee;text-align:left}.num{text-align:right}.tot td{font-weight:700}</style><h1>Kripfresh monthly accounts · ${esc($('#monMonth').value)}</h1>${$('#monBody').innerHTML}`);
    w.document.close(); w.focus(); w.print();
  });
  $('#repPrint')?.addEventListener('click', () => {
    const w = window.open('', '_blank');
    if (!w) return toast('Allow pop-ups to print');
    w.document.write(`<!doctype html><title>Kripfresh report ${esc($('#repDay').value)}</title><style>body{font:14px system-ui,sans-serif;padding:24px}.kpis{display:flex;gap:16px;flex-wrap:wrap}.kpi{border:1px solid #ddd;border-radius:8px;padding:8px 12px}.kpi small{display:block;color:#666}h3{margin:16px 0 4px}</style><h1>Kripfresh daily report · ${esc($('#repDay').value)}</h1>${$('#repBody').innerHTML}`);
    w.document.close(); w.focus(); w.print();
  });
  async function loadDashboard() {
    loadReport();
    loadDaily();
    loadMonthly();
    $$('#dashDays button').forEach(b => b.classList.toggle('on', Number(b.dataset.days) === dashDays));
    try {
      const d = await api(`/api/staff/insights?days=${dashDays}`);
      const att = Object.fromEntries(d.attention.map(a => [a.key, a.n]));
      VIEW_HOOKS._badges({ orders: (att.toPack || 0) + (att.toSend || 0), review: att.review, sellers: att.sellers });
      const h = new Date(Date.now() + 5.5 * 3600e3).getUTCHours();
      $('#dashHello').textContent = `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}`;
      $('#dashSub').textContent = `The last ${dashDays} days, compared with the ${dashDays} days before. Cancelled orders and unpaid online orders are left out.`;
      const k = d.cur;
      $('#dashKpis').innerHTML = [
        kpi('Net sales', inr(k.netSales), pctChip(d.change.netSales)),
        kpi('Orders', num(k.orders), pctChip(d.change.orders)),
        kpi('Average order', inr(k.aov), pctChip(d.change.aov)),
        kpi('Customers', num(k.customers), pctChip(d.change.customers)),
      ].join('');
      $('#dashStats').innerHTML = [['Item sales', inr(k.grossSales)], ['Discounts', inr(k.discounts)], ['Delivery charges', inr(k.deliveryCharges)],
        ['Total collected', inr(k.totalRevenue)], ['Refunds', inr(k.refunds)], ['New customers', num(k.newCustomers)],
        ['Returning customers', num(k.returningCustomers)], ['Cancelled', num(k.cancelled)]]
        .map(([l, v]) => `<div class="mstat"><small>${l}</small><b>${v}</b></div>`).join('');
      const max = Math.max(1, ...d.series.map(x => x.sales));
      const every = d.series.length > 31 ? 14 : d.series.length > 7 ? 5 : 1;
      $('#dashWeek').textContent = `${inr(k.grossSales)} · ${num(k.orders)} orders`;
      $('#dashChart').style.gridTemplateColumns = `repeat(${d.series.length}, 1fr)`;
      $('#dashChart').classList.toggle('dense', d.series.length > 7);
      $('#dashChart').innerHTML = d.series.map((x, i) => `
        <div class="chart-bar" title="${dayText(x.day)}: ${inr(x.sales)}, ${x.orders} orders">
          <span class="bar-val">${x.sales && d.series.length <= 7 ? inr(Math.round(x.sales)) : ''}</span>
          <span class="bar-fill" style="height:${Math.max(2, Math.round(x.sales / max * 100))}%"></span>
          <span class="bar-day">${(d.series.length - 1 - i) % every === 0 ? (d.series.length <= 7 ? new Date(x.day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' }) : dayText(x.day)) : ''}</span>
        </div>`).join('');
      $('#dashTodo').innerHTML = d.attention.map(a => `<button type="button" class="todo" data-go="${a.go}"><b class="${a.n ? a.tone || 'warn' : ''}">${num(a.n)}</b><span>${esc(a.label)}</span>${icon('chevron-right', 'ic-sm')}</button>`).join('')
        || '<p class="empty-state small">Nothing for you here.</p>';
      $('#dashCat').innerHTML = barList(d.byCategory);
      $('#dashPay').innerHTML = barList(d.byPayment);
      $('#dashArea').innerHTML = barList(d.byArea);
      $('#dashStatus').innerHTML = barList(d.byStatus.map(([s, n]) => [STATUS_LABEL[s] || s, n]), false);
      $('#dashOrders').innerHTML = d.recentOrders.length ? `<div class="table-wrap"><table class="dtable">
        <thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Status</th><th>Placed</th></tr></thead>
        <tbody>${d.recentOrders.map(o => `<tr class="click-row" data-order="${esc(o.id)}"><td><b>${esc(o.id)}</b></td><td>${esc(o.customer)}</td><td>${inr(o.total)}</td>
          <td><span class="tag st-${esc(o.status)}">${esc(o.statusLabel || o.status)}</span></td><td class="muted">${fmtTime(o.createdAt)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="empty-state">No orders yet. Place one from the shop to see it here.</p>';
      $('#dashTop').innerHTML = d.topProducts.length ? d.topProducts.map((p, i) => `<li><span class="top-n">${i + 1}</span><span class="top-name">${esc(p.name)}</span>
        <span class="top-val"><b>${num(p.units)}</b> sold · ${inr(p.sales)}</span></li>`).join('') : '<p class="empty-state small">No sales in this period.</p>';
    } catch (e) {
      toast(e.message);
    }
  }
  VIEW_HOOKS.dashboard = loadDashboard;
  $('#dashDays').addEventListener('click', e => {
    const b = e.target.closest('[data-days]');
    if (!b) return;
    dashDays = Number(b.dataset.days);
    mem.set('krip.dashDays', dashDays);
    loadDashboard();
  });
  /** Opens one order on the Orders page (finds it by number). */
  async function openOrder(id) {
    show('orders');
    filter = 'all'; // any order, finished or not
    $$('#orderFilter button').forEach(x => x.classList.toggle('on', false));
    $('#orderSearch').value = id;
    search = id.toLowerCase();
    expanded.add(id);
    await loadOrders();
  }
  document.addEventListener('click', e => {
    const r = e.target.closest('[data-order]');
    if (r && !e.target.closest('a')) openOrder(r.dataset.order);
  });

  // ---------- header: search everything, and the notifications bell ----------
  const pop = (el, open) => { el.hidden = !open; };
  let searchTimer = 0;
  let searchSeq = 0;
  async function runSearch() {
    const q = $('#admSearch').value.trim();
    const box = $('#admSearchPop');
    if (q.length < 2) { pop(box, false); return; }
    const seq = ++searchSeq;
    try {
      const r = await api(`/api/staff/search?q=${encodeURIComponent(q)}`);
      if (seq !== searchSeq) return;
      const group = (title, list, f) => (list.length ? `<div class="sp-group"><h4>${title}</h4>${list.map(f).join('')}</div>` : '');
      const html = group('Orders', r.orders, o => `<button type="button" class="sp-item" data-sp="order" data-v="${esc(o.id)}"><b>${esc(o.id)}</b><span>${esc(o.customer)} · ${inr(o.total)} · ${esc(o.status)}</span></button>`)
        + group('Customers', r.customers, c => `<button type="button" class="sp-item" data-sp="customer" data-v="${esc(c.phone)}"><b>${esc(c.name)}</b><span>${esc(c.phone)}${c.area ? ` · ${esc(c.area)}` : ''}</span></button>`)
        + group('Products', r.products, p => `<button type="button" class="sp-item" data-sp="product" data-v="${esc(p.name)}"><b>${esc(p.name)}</b><span>${inr(p.price)}${p.stock !== null ? ` · ${num(p.stock)} in stock` : ''}${p.seller ? ` · ${esc(p.seller)}` : ''}</span></button>`)
        + group('Sellers', r.sellers, s => `<button type="button" class="sp-item" data-sp="seller" data-v="${esc(s.user)}"><b>${esc(s.shopName)}</b><span>${esc(s.user)} · ${esc(s.status)}</span></button>`);
      box.innerHTML = html || `<p class="sp-empty">Nothing found for “${esc(q)}”.</p>`;
      pop(box, true);
    } catch (e) { toast(e.message); }
  }
  $('#admSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 220); });
  $('#admSearch').addEventListener('focus', () => { if ($('#admSearch').value.trim().length >= 2) runSearch(); });
  $('#admSearch').addEventListener('keydown', e => { if (e.key === 'Escape') { pop($('#admSearchPop'), false); e.target.blur(); } });
  $('#admSearchPop').addEventListener('click', e => {
    const b = e.target.closest('[data-sp]');
    if (!b) return;
    pop($('#admSearchPop'), false);
    $('#admSearch').value = '';
    const v = b.dataset.v;
    if (b.dataset.sp === 'order') openOrder(v);
    else if (b.dataset.sp === 'customer') openCustomer(v);
    else if (b.dataset.sp === 'product') {
      const go = VIEWS.includes('products') ? 'products' : 'stock';
      show(go);
      const box = $(go === 'products' ? '#mpSearch' : '#stockSearch');
      if (box) { box.value = v; box.dispatchEvent(new Event('input', { bubbles: true })); }
    } else if (b.dataset.sp === 'seller') show('vendors');
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.adm-search')) pop($('#admSearchPop'), false);
    if (!e.target.closest('.adm-bell-wrap')) { pop($('#bellPop'), false); $('#bellBtn').setAttribute('aria-expanded', 'false'); }
  });

  let bell = { items: [], unread: 0 };
  async function loadBell() {
    if ($('#admTools').hidden) return;
    try {
      bell = await api('/api/staff/notifications');
      const dot = $('#bellCount');
      dot.hidden = !bell.unread;
      dot.textContent = bell.unread > 9 ? '9+' : String(bell.unread);
      $('#bellBtn').setAttribute('aria-label', bell.unread ? `Notifications, ${bell.unread} new` : 'Notifications');
    } catch { /* signed out */ }
  }
  function renderBell() {
    $('#bellPop').innerHTML = `<div class="bell-head"><b>Notifications</b></div>${bell.items.length ? bell.items.map(n => `
      <button type="button" class="bell-item ${n.unread ? 'unread' : ''} tone-${esc(n.tone)}" data-bgo="${esc(n.go)}" data-bq="${esc(n.q || '')}">
        <span class="bell-tone"></span><span class="bell-t"><b>${esc(n.title)}</b><small>${esc(n.detail || '')}</small><small class="muted">${n.at ? fmtTime(n.at) : ''}</small></span></button>`).join('')
      : '<p class="sp-empty">You are all caught up.</p>'}`;
  }
  $('#bellBtn').addEventListener('click', async () => {
    const open = $('#bellPop').hidden;
    pop($('#bellPop'), open);
    $('#bellBtn').setAttribute('aria-expanded', String(open));
    if (!open) return;
    renderBell();
    if (bell.unread) {
      await api('/api/staff/notifications/seen', { method: 'POST', body: {} }).catch(() => {});
      bell.items.forEach(n => { if (!n.sticky) n.unread = false; });
      bell.unread = bell.items.filter(n => n.unread).length;
      $('#bellCount').hidden = !bell.unread;
      $('#bellCount').textContent = String(bell.unread);
    }
  });
  $('#bellPop').addEventListener('click', e => {
    const b = e.target.closest('[data-bgo]');
    if (!b) return;
    pop($('#bellPop'), false);
    if (b.dataset.bq) openOrder(b.dataset.bq);
    else if (VIEWS.includes(b.dataset.bgo)) show(b.dataset.bgo);
  });
  // Show the tools once signed in, and check for news every minute.
  new MutationObserver(() => {
    const on = !$('#staffNav').hidden;
    if ($('#admTools').hidden === on) { $('#admTools').hidden = !on; if (on) loadBell(); }
  }).observe($('#staffNav'), { attributes: true, attributeFilter: ['hidden'] });
  setInterval(() => { if (!document.hidden) loadBell(); }, 60e3);

  // ---------- CSV import ----------
  const CSV_COLS = ['name', 'category', 'price', 'mrp', 'size', 'stock', 'image', 'brand', 'description', 'kg'];
  /** Reads CSV text (quoted fields, commas and new lines inside quotes) into rows of strings. */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(x => x.trim()));
  }
  const csvCell = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  let csvRows = [];
  $('#csvTemplate').addEventListener('click', () => download('kripfresh-products.csv', [CSV_COLS.join(','),
    'Idli Rice 1kg,staples,62,70,1 kg,40,https://example.com/idli-rice.jpg,Kripfresh,Soft idlis every time,',
    'Tomato,veg,30,30,per kg,,https://example.com/tomato.jpg,,Fresh from Koyambedu,yes'].join('\n')));
  $('#csvFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseCsv(await file.text());
    if (rows.length < 2) return toast('That file has no product rows');
    const head = rows[0].map(h => h.trim().toLowerCase().replace(/^﻿/, ''));
    if (!head.includes('name')) return toast('The first row must have the column names (name, category, price…)');
    csvRows = rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
    const cols = CSV_COLS.filter(c => head.includes(c));
    $('#csvCount').textContent = csvRows.length;
    $('#csvPreview').innerHTML = `<thead><tr><th>Row</th>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${csvRows.slice(0, 100).map((r, i) => `<tr><td class="muted">${i + 2}</td>${cols.map(c => `<td>${esc(c === 'image' && r[c] ? '✓ link' : r[c].slice(0, 60))}</td>`).join('')}</tr>`).join('')}
      ${csvRows.length > 100 ? `<tr><td class="muted" colspan="20">…and ${csvRows.length - 100} more rows</td></tr>` : ''}</tbody>`;
    $('#csvPreviewWrap').hidden = false;
    $('#csvResult').hidden = true;
  });
  $('#csvImport').addEventListener('click', async e => {
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = 'Importing…';
    try {
      const r = await api('/api/staff/products/import', { method: 'POST', body: { rows: csvRows } });
      $('#csvResult').innerHTML = `<div class="panel-head"><h2>Import finished</h2></div>
        <div class="kpis inline">${kpi('Added', num(r.added), '', 'ok')}${kpi('Updated', num(r.updated))}${kpi('Rows with problems', num(r.errors.length), '', r.errors.length ? 'bad' : '')}</div>
        ${r.noPhoto ? `<p class="muted">${num(r.noPhoto)} products have no photo yet, so they are not in the shop. Add an image link or upload a photo on the Products page.</p>` : ''}
        ${r.errors.length ? `<div class="table-wrap"><table class="dtable"><thead><tr><th>Row</th><th>Product</th><th>Problem</th></tr></thead>
          <tbody>${r.errors.map(x => `<tr><td>${x.row}</td><td>${esc(x.name)}</td><td class="bad-text">${esc(x.error)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
      $('#csvResult').hidden = false;
      $('#csvPreviewWrap').hidden = true;
      toast(`${r.added} added, ${r.updated} updated`);
    } catch (err) {
      toast(err.message);
    } finally {
      b.disabled = false;
      b.textContent = 'Import products';
    }
  });

  // ---------- seller payouts ----------
  let payUsers = [];
  async function loadPayWeek() {
    try {
      const d = await api('/api/staff/payouts/due');
      const when = d.round ? `Last round done ${fmtTime(d.round)}.` : 'No payout round marked done yet.';
      $('#payRoundNote').textContent = d.stores.length
        ? `${when} ${d.reminder ? 'This week\'s round is still to do: pay each store below, record it, then press "Done for this week".' : 'This week\'s round is done.'}`
        : `${when} No store has a balance due.`;
      $('#payRound').hidden = !d.stores.length || !d.reminder;
      $('#payWeek').innerHTML = d.stores.length ? `<div class="want-list">${d.stores.map(s => `<div class="want-row"><div><b>${esc(s.shopName)}</b>
          <span class="cell-sub">@${esc(s.user)} · <a href="tel:${esc(s.phone)}">${esc(s.phone)}</a></span></div>
          <span class="want-side"><b class="due-amt">${inr(s.balance)}</b><button type="button" class="btn btn-sm btn-primary" data-pay="${esc(s.user)}">Record payout</button></span></div>`).join('')}</div>
          <p class="small"><b>Total due: ${inr(d.total)}</b></p>` : '';
    } catch (e) {
      toast(e.message);
    }
  }
  $('#payRound')?.addEventListener('click', async () => {
    try { await api('/api/staff/payouts/round', { method: 'POST', body: {} }); toast('This week\'s payouts marked done'); loadPayWeek(); } catch (e) { toast(e.message); }
  });

  let payReqs = [];
  async function loadPayReqs() {
    try {
      payReqs = (await api('/api/staff/payout-requests')).requests;
      const to = p => [p.upi && `UPI ${esc(p.upi)}`, p.account && `${esc(p.bank || 'Bank')} ${esc(p.account)} · ${esc(p.ifsc)} · ${esc(p.holder)}`].filter(Boolean).join('<br>') || '<span class="muted">No payout details</span>';
      const tag = { pending: '<span class="pill">Waiting</span>', paid: '<span class="pill pill-ok">Paid</span>', rejected: '<span class="pill">Not paid</span>', withdrawn: '<span class="pill">Cancelled by store</span>' };
      $('#payReqs').innerHTML = payReqs.length ? `<div class="want-list">${payReqs.map(q => `<div class="want-row"><div><b>${esc(q.shopName)}</b> ${tag[q.status] || ''}
          <span class="cell-sub">Asked ${fmtTime(q.at)} · <a href="tel:${esc(q.phone)}">${esc(q.phone)}</a>${q.ref ? ` · Ref ${esc(q.ref)}` : ''}${q.note ? ` · ${esc(q.note)}` : ''}</span>
          <span class="cell-sub small">${to(q.payout)}</span></div>
          <span class="want-side"><b class="${q.status === 'pending' ? 'due-amt' : ''}">${inr(q.amount)}</b>${q.status === 'pending' ? `
            <button type="button" class="btn btn-sm btn-primary" data-preq="paid" data-u="${esc(q.user)}" data-id="${esc(q.id)}">Mark paid</button>
            <button type="button" class="btn btn-sm btn-secondary" data-preq="reject" data-u="${esc(q.user)}" data-id="${esc(q.id)}">Can't pay</button>` : ''}</span></div>`).join('')}</div>`
        : '<p class="muted small">No requests yet.</p>';
    } catch (e) { toast(e.message); }
  }

  async function loadPayouts() {
    loadPayWeek();
    loadPayReqs();
    try {
      const { users } = await api('/api/staff/users');
      payUsers = users.filter(u => u.seller);
      const sum = f => payUsers.reduce((s, u) => s + f(u), 0);
      $('#payKpis').innerHTML = [
        kpi('Balance due to sellers', inr(sum(u => Math.max(0, u.money.balance))), `${payUsers.filter(u => u.money.balance > 0).length} sellers to pay`, sum(u => u.money.balance) > 0 ? 'warn' : ''),
        kpi('Paid out so far', inr(sum(u => u.money.paidOut))),
        kpi('Earned by sellers', inr(sum(u => u.money.earned)), 'Delivered sales, after commission'),
        kpi('Commission kept', inr(sum(u => u.money.commission))),
      ].join('');
      const payTo = p => [p?.upi && `UPI ${esc(p.upi)}`, p?.account && `${esc(p.bank || 'Bank')} ••••${esc(p.account.slice(-4))} · ${esc(p.ifsc || '')}`].filter(Boolean).join('<br>') || '<span class="muted">Not given yet</span>';
      const list = [...payUsers].sort((a, b) => b.money.balance - a.money.balance);
      $('#payTable').innerHTML = `<thead><tr><th>Seller</th><th>Earned</th><th>Paid out</th><th>Balance</th><th>On the way</th><th>Pay to</th><th></th></tr></thead>
        <tbody>${list.length ? list.map(u => `<tr><td><b>${esc(u.shopName)}</b><span class="cell-sub">@${esc(u.user)} · <a href="tel:${esc(u.phone)}">${esc(u.phone)}</a></span></td>
          <td>${inr(u.money.earned)}</td><td>${inr(u.money.paidOut)}</td><td><b class="${u.money.balance > 0 ? 'due-amt' : ''}">${inr(u.money.balance)}</b></td>
          <td class="muted">${inr(u.money.pending)}</td><td class="small">${payTo(u.payout)}</td>
          <td><button type="button" class="btn btn-sm ${u.money.balance > 0 ? 'btn-primary' : 'btn-secondary'}" data-pay="${esc(u.user)}">Record payout</button></td></tr>`).join('')
          : empty('No sellers yet.')}</tbody>`;
      const history = payUsers.flatMap(u => (u.payouts || []).map(p => ({ ...p, shopName: u.shopName }))).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
      $('#payHistory').innerHTML = `<thead><tr><th>Date</th><th>Seller</th><th>Amount</th><th>Reference</th><th>By</th></tr></thead>
        <tbody>${history.length ? history.map(p => `<tr><td>${fmtTime(p.at)}</td><td>${esc(p.shopName)}</td><td><b>${inr(p.amount)}</b></td><td>${esc(p.ref || '–')}</td><td class="muted">${esc(p.by || '')}</td></tr>`).join('')
          : empty('No payouts recorded yet.')}</tbody>`;
    } catch (e) {
      toast(e.message);
    }
  }
  VIEW_HOOKS.payouts = loadPayouts;
  $('#payoutsView').addEventListener('click', e => {
    const rq = e.target.closest('[data-preq]');
    if (rq) {
      const q = payReqs.find(x => x.id === rq.dataset.id && x.user === rq.dataset.u);
      if (!q) return;
      const paid = rq.dataset.preq === 'paid';
      formDialog({
        title: paid ? `Paid ${inr(q.amount)} to ${q.shopName}?` : `Can't pay ${q.shopName}`, save: paid ? 'Mark paid' : 'Send',
        fields: paid ? [{ id: 'ref', label: 'UPI or bank reference', hint: 'The store sees it in Earnings.' }] : [{ id: 'note', label: 'Why', hint: 'For example: bank details are wrong. The store sees this.' }],
        onSave: async v => {
          await api(`/api/staff/payout-requests/${encodeURIComponent(q.user)}/${encodeURIComponent(q.id)}`, { method: 'POST', body: { action: rq.dataset.preq, ...v } });
          toast(paid ? 'Marked paid' : 'The store will see your note');
          loadPayouts();
        },
      });
      return;
    }
    const b = e.target.closest('[data-pay]');
    if (!b) return;
    const u = payUsers.find(x => x.user === b.dataset.pay);
    if (!u) return;
    formDialog({
      title: `Payout to ${u.shopName}`, save: 'Record payout',
      fields: [
        { id: 'amount', label: 'Amount paid (₹)', value: u.money.balance > 0 ? u.money.balance : '', attrs: 'inputmode="decimal"', hint: `Balance due: ${inr(u.money.balance)}` },
        { id: 'ref', label: 'Reference (UPI or bank transaction ID)', hint: 'Optional. The seller sees it in Earnings.' },
      ],
      onSave: async v => {
        await api(`/api/staff/sellers/${encodeURIComponent(u.user)}/payouts`, { method: 'POST', body: { amount: Number(v.amount), ref: v.ref } });
        toast('Payout recorded. The seller sees it in Earnings.');
        loadPayouts();
      },
    });
  });

  // ---------- customers ----------
  let customers = [];
  async function loadCustomers() {
    try {
      const r = await api('/api/staff/customers');
      customers = r.customers;
      const spent = customers.reduce((s, c) => s + c.spent, 0);
      $('#custKpis').innerHTML = [
        kpi('Customers', num(r.total)), kpi('Ordered more than once', num(r.repeat), r.total ? `${Math.round(r.repeat / r.total * 100)}% come back` : ''),
        kpi('Total spent', inr(spent)), kpi('Average per customer', inr(r.total ? Math.round(spent / r.total) : 0)),
      ].join('');
      renderCustomers();
    } catch (e) {
      toast(e.message);
    }
  }
  function renderCustomers() {
    const q = norm($('#custSearch').value);
    const list = customers.filter(c => !q || norm(`${c.name} ${c.phone} ${c.area} ${c.email}`).includes(q));
    $('#custTable').innerHTML = `<thead><tr><th>Customer</th><th>Phone</th><th>Area</th><th>Orders</th><th>Spent</th><th>First order</th><th>Last order</th></tr></thead>
      <tbody>${list.length ? list.slice(0, 500).map(c => `<tr class="click-row" data-cust="${esc(c.phone)}"><td><b>${esc(c.name)}</b>${c.email ? `<span class="cell-sub">${esc(c.email)}</span>` : ''}</td>
        <td><a href="tel:+91${esc(c.phone)}">${esc(c.phone)}</a></td><td>${esc(c.area)}</td>
        <td>${c.orders}${c.cancelled ? `<span class="cell-sub">${c.cancelled} cancelled</span>` : ''}</td><td>${inr(c.spent)}</td>
        <td class="muted">${date(c.firstOrder)}</td><td>${date(c.lastOrder)}<span class="cell-sub">${esc(c.lastOrderId)}</span></td></tr>`).join('')
        : empty(customers.length ? 'No customer matches.' : 'No customers yet. They appear here after their first order.')}</tbody>`;
  }
  async function loadProblems() {
    try {
      const { problems } = await api('/api/staff/problems');
      $('#probCount').textContent = problems.filter(p => p.status === 'open').length;
      $('#probList').innerHTML = problems.length ? problems.map(p => `<div class="want-row prob-row"><div>
          <b>${esc(p.id)} · ${esc(p.label)}</b><span class="cell-sub">${esc(p.customer)} · <a href="tel:+91${esc(p.phone)}">${esc(p.phone)}</a> · ${esc(p.area)} · ${fmtTime(p.at)}</span>
          ${p.itemNames.length ? `<span class="cell-sub">${esc(p.itemNames.join(', '))}${p.stores.length ? ` (from ${esc(p.stores.join(', '))})` : ''}</span>` : ''}
          ${p.note ? `<span class="cell-sub">“${esc(p.note)}”</span>` : ''}${p.resolution ? `<span class="cell-sub">Sorted: ${esc(p.resolution)}</span>` : ''}</div>
          <span class="want-side"><span class="${p.status === 'open' ? 'due-text' : 'pay-ok'}">${p.status === 'open' ? 'Open' : 'Sorted'}</span>
          <button type="button" class="btn btn-sm btn-secondary" data-goorder="${esc(p.id)}">Open order</button></span></div>`).join('')
        : '<p class="muted small">No problems reported.</p>';
    } catch (e) {
      $('#probList').innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
    }
  }
  $('#probList').addEventListener('click', e => {
    const b = e.target.closest('[data-goorder]');
    if (b) openOrder(b.dataset.goorder);
  });
  VIEW_HOOKS.customers = () => { loadCustomers(); loadProblems(); };
  $('#custTable').addEventListener('click', e => {
    const r = e.target.closest('[data-cust]');
    if (r && !e.target.closest('a')) openCustomer(r.dataset.cust);
  });

  /** A customer's page in a dialog: totals, addresses, their orders and private notes. */
  const walletLog = log => (log && log.length ? log.slice(0, 8).map(e => `<li><b class="${e.amount < 0 ? 'due-text' : ''}">${e.amount > 0 ? '+' : '−'}${inr(Math.abs(e.amount))}</b> ${esc(e.why || '')}${e.order ? ` · ${esc(e.order)}` : ''} <small class="muted">${fmtTime(e.at)}</small></li>`).join('') : '<li class="muted small">No wallet activity yet.</li>');
  async function openCustomer(phone) {
    let d;
    try { d = await api(`/api/staff/customers/${encodeURIComponent(phone)}`); } catch (e) { toast(e.message); return; }
    const dlg = document.createElement('dialog');
    dlg.className = 'modal adm-dlg cust-dlg';
    const c = d.customer;
    const notesHtml = notes => (notes.length ? notes.map(n => `<li><p>${esc(n.text)}</p><small class="muted">${esc(n.by)} · ${fmtTime(n.at)}</small>
      <button type="button" class="icon-btn" data-note-del="${esc(n.at)}" aria-label="Delete this note">${icon('x', 'ic-sm')}</button></li>`).join('') : '<li class="muted small">No notes yet.</li>');
    dlg.innerHTML = `
      <div class="modal-head"><h2>${esc(c.name)}</h2><button class="icon-btn" type="button" data-x aria-label="Close">${icon('x')}</button></div>
      <div class="modal-body">
        <p class="muted"><a href="tel:+91${esc(c.phone)}">${esc(c.phone)}</a>${c.email ? ` · ${esc(c.email)}` : ''} · customer since ${date(c.firstOrder)}</p>
        <div class="kpis inline tight">${kpi('Orders', num(c.orders), c.cancelled ? `${c.cancelled} cancelled` : '')}${kpi('Spent', inr(c.spent))}${kpi('Average order', inr(c.avgOrder))}${kpi('Last order', date(c.lastOrder))}</div>
        <h3>Addresses</h3><ul class="plain-list">${c.addresses.map(a => `<li>${esc(a)}</li>`).join('')}</ul>
        <h3>Orders</h3>
        <div class="table-wrap"><table class="dtable"><thead><tr><th>Order</th><th>Date</th><th>Items</th><th>Total</th><th>Payment</th><th>Status</th></tr></thead>
          <tbody>${d.orders.map(o => `<tr class="click-row" data-order="${esc(o.id)}"><td><b>${esc(o.id)}</b></td><td class="muted">${fmtTime(o.createdAt)}</td><td>${o.items}</td><td>${inr(o.total)}</td><td>${esc(o.payment)}</td><td>${esc(o.status)}</td></tr>`).join('')}</tbody></table></div>
        <h3>Kripfresh wallet <small class="muted">balance <b class="wallet-bal">${inr(d.wallet?.balance || 0)}</b></small></h3>
        <form class="wallet-box"><input class="input" type="number" step="1" min="-10000" max="10000" placeholder="₹ e.g. 50" aria-label="Amount" required />
          <input class="input why" maxlength="120" placeholder="Why, e.g. sorry for the late delivery" aria-label="Reason" required />
          <button type="submit" class="btn btn-sm btn-primary">Add credit</button></form>
        <p class="muted small">Use a minus amount, like -50, to take credit back. Customers spend it at checkout.</p>
        <ul class="wallet-log">${walletLog(d.wallet?.log)}</ul>
        <h3>Private notes <small class="muted">only the admin team sees these</small></h3>
        <ul class="note-list">${notesHtml(d.notes)}</ul>
        <form class="note-form"><textarea class="input" rows="2" maxlength="500" placeholder="e.g. Prefers delivery after 6 pm" aria-label="New note"></textarea>
          <button type="submit" class="btn btn-sm btn-primary">Add note</button></form>
      </div>`;
    document.body.appendChild(dlg);
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.addEventListener('close', () => dlg.remove());
    const saveNotes = async body => {
      try {
        const r = await api(`/api/staff/customers/${encodeURIComponent(c.phone)}/notes`, { method: 'POST', body });
        dlg.querySelector('.note-list').innerHTML = notesHtml(r.notes);
        return true;
      } catch (err) { toast(err.message); return false; }
    };
    dlg.addEventListener('click', async e => {
      if (e.target.closest('[data-x]')) return close();
      const del = e.target.closest('[data-note-del]');
      if (del && confirm('Delete this note?')) await saveNotes({ remove: del.dataset.noteDel });
      if (e.target.closest('[data-order]')) close();
    });
    dlg.querySelector('.wallet-box').addEventListener('submit', async e => {
      e.preventDefault();
      const [amt, why] = e.target.querySelectorAll('input');
      try {
        const r = await api(`/api/staff/customers/${encodeURIComponent(c.phone)}/wallet`, { method: 'POST', body: { amount: Number(amt.value), why: why.value } });
        dlg.querySelector(".wallet-bal").textContent = inr(r.wallet.balance);
        dlg.querySelector(".wallet-log").innerHTML = walletLog(r.wallet.log);
        amt.value = ''; why.value = '';
        toast('Wallet updated');
      } catch (err) { toast(err.message); }
    });
    dlg.querySelector('.note-form').addEventListener('submit', async e => {
      e.preventDefault();
      const box = e.target.querySelector('textarea');
      if (await saveNotes({ text: box.value })) box.value = '';
    });
    dlg.showModal();
  }
  $('#custSearch').addEventListener('input', renderCustomers);
  $('#custExport').addEventListener('click', () => download('kripfresh-customers.csv', [
    ['name', 'phone', 'email', 'area', 'orders', 'spent', 'first_order', 'last_order'].join(','),
    ...customers.map(c => [c.name, c.phone, c.email, c.area, c.orders, c.spent, c.firstOrder.slice(0, 10), c.lastOrder.slice(0, 10)].map(csvCell).join(',')),
  ].join('\n')));

  // ---------- marketing: coupons, festival offers, offer tiles, store & footer, roadmap ----------
  let mk = null;
  async function loadMarketing() {
    mk = await api('/api/staff/marketing');
    return mk;
  }
  async function saveList(key, list, done) {
    mk = await api(`/api/staff/${key}`, { method: 'PUT', body: { [key]: list } });
    toast(done);
  }
  const strip = ({ uses, ...x }) => x; // eslint-disable-line no-unused-vars
  const dates = x => (x.startsOn || x.endsOn ? `${x.startsOn ? dayText(x.startsOn) : 'Now'} → ${x.endsOn ? dayText(x.endsOn) : 'no end'}` : 'Always');
  const runState = (x, today) => (!x.active ? ['Paused', 'muted'] : x.endsOn && today > x.endsOn ? ['Ended', 'bad']
    : x.startsOn && today < x.startsOn ? ['Scheduled', 'warn'] : ['Live', 'ok']);

  // coupons
  async function loadCoupons() {
    try { await loadMarketing(); renderCoupons(); } catch (e) { toast(e.message); }
  }
  function renderCoupons() {
    const off = c => (c.type === 'flat' ? `${inr(c.value)} off` : `${c.value}% off${c.maxDiscount ? ` (up to ${inr(c.maxDiscount)})` : ''}`);
    $('#cpTable').innerHTML = `<thead><tr><th>Code</th><th>Discount</th><th>Minimum order</th><th>Used</th><th>Dates</th><th>Status</th><th></th></tr></thead>
      <tbody>${mk.coupons.length ? mk.coupons.map(c => {
        const [st, tone] = runState(c, mk.today);
        return `<tr><td><code class="code">${esc(c.code)}</code>${c.description ? `<span class="cell-sub">${esc(c.description)}</span>` : ''}</td>
          <td>${off(c)}</td><td>${c.minOrder ? inr(c.minOrder) : '–'}</td>
          <td><button type="button" class="link-btn" data-cpuse="${esc(c.code)}">${num(c.uses)}${c.usageLimit ? ` / ${num(c.usageLimit)}` : ''}</button>${c.oncePerCustomer ? '<span class="cell-sub">Once per customer</span>' : ''}</td>
          <td class="small">${dates(c)}</td><td><span class="tag ${tone}">${st}</span></td>
          <td class="row-actions"><button type="button" class="btn btn-sm btn-secondary" data-cp="${esc(c.id)}">Edit</button></td></tr>`;
      }).join('') : empty('No coupons yet. Create one, e.g. WELCOME50 for ₹50 off a first order.')}</tbody>`;
  }
  function couponForm(c = {}) {
    formDialog({
      title: c.id ? `Edit ${c.code}` : 'New coupon',
      fields: [
        { id: 'code', label: 'Code', value: c.code, attrs: 'maxlength="20" style="text-transform:uppercase" autocapitalize="characters"', hint: 'Letters and numbers, e.g. DIWALI10' },
        { id: 'type', label: 'Type', type: 'select', value: c.type || 'percent', options: [['percent', '% off'], ['flat', '₹ off']] },
        { id: 'value', label: 'Discount (% or ₹)', value: c.value, attrs: 'inputmode="decimal"' },
        { id: 'maxDiscount', label: 'Most it takes off (₹, for % coupons)', value: c.maxDiscount, attrs: 'inputmode="decimal"', hint: 'Optional' },
        { id: 'minOrder', label: 'Minimum order (₹)', value: c.minOrder || '', attrs: 'inputmode="decimal"', hint: 'Optional' },
        { id: 'usageLimit', label: 'Total uses allowed', value: c.usageLimit, attrs: 'inputmode="numeric"', hint: 'Optional. Blank = no limit' },
        { id: 'startsOn', label: 'Starts on', type: 'date', value: c.startsOn },
        { id: 'endsOn', label: 'Ends on', type: 'date', value: c.endsOn },
        { id: 'description', label: 'Note for you', value: c.description, span: true, hint: 'Optional, e.g. "Instagram followers"' },
        { id: 'oncePerCustomer', label: 'Once per customer (by phone number)', type: 'check', value: c.oncePerCustomer },
        { id: 'active', label: 'Active', type: 'check', value: c.active !== false },
      ],
      danger: c.id && { label: 'Delete', confirm: `Delete the coupon ${c.code}?`, run: () => saveList('coupons', mk.coupons.filter(x => x.id !== c.id).map(strip), 'Coupon deleted').then(renderCoupons) },
      onSave: async v => {
        const next = { ...strip(c), ...v };
        const list = c.id ? mk.coupons.map(x => (x.id === c.id ? next : strip(x))) : [...mk.coupons.map(strip), next];
        await saveList('coupons', list, c.id ? 'Coupon saved' : `Coupon ${v.code.toUpperCase()} created`);
        renderCoupons();
      },
    });
  }
  VIEW_HOOKS.coupons = loadCoupons;
  $('#cpAdd').addEventListener('click', () => couponForm());
  $('#cpTable').addEventListener('click', e => {
    const u = e.target.closest('[data-cpuse]');
    if (u) return couponUse(u.dataset.cpuse);
    const b = e.target.closest('[data-cp]');
    if (b) couponForm(mk.coupons.find(c => c.id === b.dataset.cp));
  });
  async function couponUse(code) {
    let r;
    try { r = await api(`/api/staff/coupons/${encodeURIComponent(code)}/orders`); } catch (e) { toast(e.message); return; }
    const dlg = document.createElement('dialog');
    dlg.className = 'modal adm-dlg';
    dlg.innerHTML = `<div class="modal-head"><h2>${esc(code)}: who used it</h2><button class="icon-btn" type="button" data-x aria-label="Close">${icon('x')}</button></div>
      <div class="modal-body">
        <div class="kpis inline tight">${kpi('Orders', num(r.uses))}${kpi('Discount given', inr(r.discount))}${kpi('Item sales', inr(r.sales))}</div>
        ${r.orders.length ? `<div class="table-wrap"><table class="dtable"><thead><tr><th>Order</th><th>Customer</th><th>Discount</th><th>Total</th><th>Status</th></tr></thead>
          <tbody>${r.orders.map(o => `<tr class="click-row" data-order="${esc(o.id)}"><td><b>${esc(o.id)}</b><span class="cell-sub">${fmtTime(o.createdAt)}</span></td><td>${esc(o.customer)}<span class="cell-sub">${esc(o.phone)}</span></td>
            <td>${inr(o.discount)}</td><td>${inr(o.total)}</td><td>${esc(o.status)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty-state">Nobody has used this code yet.</p>'}
      </div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', e => { if (e.target.closest('[data-x]') || e.target.closest('[data-order]')) dlg.close(); });
    dlg.showModal();
  }

  // festival offers
  async function loadFestivals() {
    try {
      await loadMarketing();
      if (shopLink === null) shopLink = await api('/api/staff/links').then(l => l.shop || '', () => '');
      renderSeasons();
      renderFestivals();
    } catch (e) { toast(e.message); }
  }

  // festival look: the shop's decorations, by date
  let shopLink = null;
  const dmy = d => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  function renderSeasons() {
    const cal = mk.seasons;
    const cfg = mk.seasonSettings;
    const byName = cal.festivals.slice().sort((a, b) => a.name.localeCompare(b.name));
    $('#seasonMode').innerHTML = [['auto', 'Automatic: each festival at its time'], ['off', 'Off: no festival look'],
      ...byName.map(f => [f.id, `Always: ${f.name}`])]
      .map(([v, l]) => `<option value="${esc(v)}" ${cfg.mode === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const cur = cal.current;
    $('#seasonNow').innerHTML = cfg.mode === 'off' ? 'Off: the shop shows its usual look all year.'
      : cur ? `Showing now: <b>${esc(cur.title)}</b>${cfg.mode === 'auto' ? `, till ${esc(dmy(cur.end))}` : ' (you chose to always show it)'}`
        : 'No festival right now: the shop shows its usual look.';
    const dateCell = f => {
      if (f.fixed) return esc(dmy(f.day));
      const key = `${f.id}:${f.year}`;
      return `<input type="date" class="input input-sm" data-sdate="${esc(key)}" value="${esc(f.day || '')}" min="${f.year}-01-01" max="${f.year}-12-31"
          aria-label="${esc(`${f.name} ${f.year}`)}">
        ${f.changed ? `<button type="button" class="link-btn small" data-sreset="${esc(key)}">Use the listed date${f.listed ? ` (${esc(dmy(f.listed))})` : ''}</button>` : ''}
        ${f.day ? '' : `<span class="small muted">Not listed for ${f.year} yet: pick the date</span>`}`;
    };
    $('#seasonTable').innerHTML = `<thead><tr><th>Festival</th><th>Main day</th><th>Decorated</th><th>Show</th><th></th></tr></thead>
      <tbody>${cal.festivals.map(f => `
        <tr class="${f.on ? '' : 'is-off'}">
          <td class="st-name"><b>${esc(f.name)}</b>${f.now && cfg.mode === 'auto' && f.on ? ' <span class="tag ok">Showing now</span>' : ''}</td>
          <td class="st-day" data-label="Main day"><div class="season-day">${dateCell(f)}</div></td>
          <td class="st-span small" data-label="Decorated">${f.start ? `${esc(dmy(f.start))} to ${esc(dmy(f.end))}` : ''}</td>
          <td class="st-show" data-label="Show"><input type="checkbox" data-son="${esc(f.id)}" ${f.on ? 'checked' : ''} aria-label="${esc(`Decorate the shop for ${f.name}`)}"></td>
          <td class="st-preview">${shopLink ? `<a class="btn btn-sm btn-secondary" href="${esc(shopLink)}/?festival=${esc(f.id)}" target="_blank" rel="noopener">Preview</a>` : ''}</td>
        </tr>`).join('')}</tbody>`;
  }
  async function saveSeasons(change, done) {
    const cfg = mk.seasonSettings;
    try { await saveList('seasons', { mode: cfg.mode, off: [...cfg.off], dates: { ...cfg.dates }, ...change }, done); } catch (e) { toast(e.message); }
    renderSeasons();
  }
  $('#seasonMode').addEventListener('change', e => saveSeasons({ mode: e.target.value }, 'Festival look saved'));
  $('#seasonTable').addEventListener('change', e => {
    const cfg = mk.seasonSettings;
    const on = e.target.closest('[data-son]');
    const day = e.target.closest('[data-sdate]');
    if (on) {
      const off = on.checked ? cfg.off.filter(id => id !== on.dataset.son) : [...cfg.off, on.dataset.son];
      saveSeasons({ off }, on.checked ? 'The shop will decorate for it' : 'No decorations for this festival');
    } else if (day && day.value) {
      saveSeasons({ dates: { ...cfg.dates, [day.dataset.sdate]: day.value } }, 'Festival date saved');
    }
  });
  $('#seasonTable').addEventListener('click', e => {
    const b = e.target.closest('[data-sreset]');
    if (!b) return;
    const dates = { ...mk.seasonSettings.dates };
    delete dates[b.dataset.sreset];
    saveSeasons({ dates }, 'Back to the listed date');
  });
  function renderFestivals() {
    $('#fsList').innerHTML = mk.festivals.length ? mk.festivals.map(f => {
      const [st, tone] = runState(f, mk.today);
      return `<article class="fs-card" style="--fc:${esc(f.color)}">
        <div class="fs-top"><span class="fs-pct">${f.pct}%<small>OFF</small></span><span class="tag ${tone}">${f.id === mk.activeFestival ? 'Live in the shop' : st}</span></div>
        <h3>${esc(f.name)}</h3><p>${esc(f.banner || `${f.pct}% off every order`)}</p>
        <p class="muted small">${dates(f)}${f.minOrder ? ` · orders over ${inr(f.minOrder)}` : ''}${f.maxDiscount ? ` · up to ${inr(f.maxDiscount)}` : ''}</p>
        <button type="button" class="btn btn-sm btn-secondary" data-fs="${esc(f.id)}">Edit</button>
      </article>`;
    }).join('') : '<div class="panel empty-state">No festival offers yet. Plan one for the next festival: it starts and ends by itself.</div>';
  }
  function festivalForm(f = {}) {
    formDialog({
      title: f.id ? `Edit ${f.name}` : 'New festival offer',
      fields: [
        { id: 'name', label: 'Name', value: f.name, attrs: 'maxlength="60"', hint: 'e.g. Diwali Dhamaka', span: true },
        { id: 'pct', label: '% off every order', value: f.pct, attrs: 'inputmode="decimal"' },
        { id: 'maxDiscount', label: 'Most it takes off (₹)', value: f.maxDiscount, attrs: 'inputmode="decimal"', hint: 'Optional' },
        { id: 'minOrder', label: 'Minimum order (₹)', value: f.minOrder || '', attrs: 'inputmode="decimal"', hint: 'Optional' },
        { id: 'color', label: 'Banner colour', type: 'color', value: f.color || '#e8590c' },
        { id: 'startsOn', label: 'Starts on', type: 'date', value: f.startsOn },
        { id: 'endsOn', label: 'Ends on', type: 'date', value: f.endsOn },
        { id: 'banner', label: 'Banner text', value: f.banner, span: true, attrs: 'maxlength="140"', hint: 'Shown at the top of the shop, e.g. "Diwali Dhamaka: 10% off every order till Sunday"' },
        { id: 'active', label: 'Active', type: 'check', value: f.active !== false },
      ],
      danger: f.id && { label: 'Delete', confirm: `Delete ${f.name}?`, run: () => saveList('festivals', mk.festivals.filter(x => x.id !== f.id), 'Festival offer deleted').then(renderFestivals) },
      onSave: async v => {
        const next = { ...f, ...v };
        await saveList('festivals', f.id ? mk.festivals.map(x => (x.id === f.id ? next : x)) : [...mk.festivals, next], 'Festival offer saved');
        renderFestivals();
      },
    });
  }
  VIEW_HOOKS.festivals = loadFestivals;
  $('#fsAdd').addEventListener('click', () => festivalForm());
  $('#fsList').addEventListener('click', e => { const b = e.target.closest('[data-fs]'); if (b) festivalForm(mk.festivals.find(f => f.id === b.dataset.fs)); });

  // offer tiles
  async function loadTiles() {
    try { await loadMarketing(); renderTiles(); } catch (e) { toast(e.message); }
  }
  const tabName = t => (t === 'offers' ? 'All offers' : t.startsWith('offers:') ? `Offers on ${mk.departments.find(d => d.id === t.slice(7))?.name || ''}`
    : mk.departments.find(d => d.id === t)?.name || t);
  function renderTiles() {
    $('#tlList').innerHTML = mk.tiles.length ? mk.tiles.map((t, i) => `
      <article class="tile-item ${t.active ? '' : 'off'}">
        <div class="tile-demo" style="--c1:${esc(t.c1)};--c2:${esc(t.c2)}">${t.badge ? `<span class="tile-badge">${esc(t.badge)}</span>` : ''}<b>${esc(t.title)}</b><span>${esc(t.sub)}</span></div>
        <div class="tile-meta"><span class="small">Opens: ${esc(tabName(t.tab))}${t.active ? '' : ' · hidden'}</span>
          <span class="row-actions">
            <button type="button" class="icon-btn" data-tmove="${i}" data-dir="-1" aria-label="Move left" ${i ? '' : 'disabled'}>${icon('chevron-left', 'ic-sm')}</button>
            <button type="button" class="icon-btn" data-tmove="${i}" data-dir="1" aria-label="Move right" ${i < mk.tiles.length - 1 ? '' : 'disabled'}>${icon('chevron-right', 'ic-sm')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-tl="${esc(t.id)}">Edit</button></span></div>
      </article>`).join('') : '<div class="panel empty-state">No offer tiles yet. Add one to point customers at a category or your offers.</div>';
  }
  function tileForm(t = {}) {
    const opts = [['offers', 'All offers'], ...mk.departments.map(d => [d.id, d.name]), ...mk.departments.map(d => [`offers:${d.id}`, `Offers on ${d.name}`])];
    formDialog({
      title: t.id ? 'Edit tile' : 'New offer tile',
      fields: [
        { id: 'title', label: 'Title', value: t.title, attrs: 'maxlength="40"', hint: 'e.g. Fresh veggies' },
        { id: 'sub', label: 'Line under it', value: t.sub, attrs: 'maxlength="60"', hint: 'e.g. Up to 20% off' },
        { id: 'badge', label: 'Badge', value: t.badge, attrs: 'maxlength="14"', hint: 'Optional, e.g. NEW' },
        { id: 'tab', label: 'Opens', type: 'select', value: t.tab || 'offers', options: opts },
        { id: 'c1', label: 'Colour 1', type: 'color', value: t.c1 || '#0c831f' },
        { id: 'c2', label: 'Colour 2', type: 'color', value: t.c2 || '#14a83b' },
        { id: 'active', label: 'Show in the shop', type: 'check', value: t.active !== false },
      ],
      danger: t.id && { label: 'Delete', confirm: 'Delete this tile?', run: () => saveList('tiles', mk.tiles.filter(x => x.id !== t.id), 'Tile deleted').then(renderTiles) },
      onSave: async v => {
        const next = { ...t, ...v };
        await saveList('tiles', t.id ? mk.tiles.map(x => (x.id === t.id ? next : x)) : [...mk.tiles, next], 'Tile saved');
        renderTiles();
      },
    });
  }
  VIEW_HOOKS.tiles = loadTiles;
  $('#tlAdd').addEventListener('click', () => tileForm());
  $('#tlList').addEventListener('click', async e => {
    const m = e.target.closest('[data-tmove]');
    if (m) {
      const i = Number(m.dataset.tmove);
      const j = i + Number(m.dataset.dir);
      const list = [...mk.tiles];
      [list[i], list[j]] = [list[j], list[i]];
      try { await saveList('tiles', list, 'Order saved'); renderTiles(); } catch (err) { toast(err.message); }
      return;
    }
    const b = e.target.closest('[data-tl]');
    if (b) tileForm(mk.tiles.find(t => t.id === b.dataset.tl));
  });

  // store & footer
  const SF = ['announcement', 'tagline', 'about', 'phone', 'whatsapp', 'email', 'hours', 'address', 'instagram', 'facebook', 'youtube'];
  const sfId = k => '#sf' + k[0].toUpperCase() + k.slice(1);
  VIEW_HOOKS.storefront = async () => {
    try {
      await loadMarketing();
      SF.forEach(k => { $(sfId(k)).value = mk.storefront[k] || ''; });
    } catch (e) { toast(e.message); }
  };
  $('#sfForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#sfErr').textContent = '';
    try {
      await saveList('storefront', Object.fromEntries(SF.map(k => [k, $(sfId(k)).value.trim()])), 'Saved. The shop shows it now.');
    } catch (err) {
      $('#sfErr').textContent = err.message;
    }
  });

  // shop text: banner, search chip, bottom bar, home sections, help page, FAQ, policies
  const CT = {
    banner: { show: 'ctBannerShow', kicker: 'ctBannerKicker', headline: 'ctBannerHeadline', sub: 'ctBannerSub', cta: 'ctBannerCta' },
    chip: { show: 'ctChipShow', label: 'ctChipLabel' },
    nav: { home: 'ctNavHome', cats: 'ctNavCats', fresh: 'ctNavFresh', offers: 'ctNavOffers', help: 'ctNavHelp' },
    sections: { posters: 'ctSecPosters', deals: 'ctSecDeals', explore: 'ctSecExplore', offers: 'ctSecOffers', steal: 'ctSecSteal', theme: 'ctSecTheme', categories: 'ctSecCategories', shelves: 'ctSecShelves' },
    help: { title: 'ctHelpTitle', sub: 'ctHelpSub', showCall: 'ctHelpCall', showWhatsapp: 'ctHelpWhatsapp', showAsk: 'ctHelpAsk', askTitle: 'ctAskTitle', askSub: 'ctAskSub', askHint: 'ctAskHint',
      showSuggest: 'ctHelpSuggest', suggestTitle: 'ctSuggestTitle', suggestSub: 'ctSuggestSub', suggestHint: 'ctSuggestHint' },
  };
  // the two lists: [key in the box, label of the first box, of the second, max lengths]
  const QA = { ctFaqs: ['q', 'a', 'Question', 'Answer', 120, 800, 'question'], ctPolicies: ['title', 'text', 'Title', 'Text', 60, 1500, 'policy'] };
  function qaRows(box, items) {
    const [a, b, la, lb, ma, mb, what] = QA[box];
    $('#' + box).innerHTML = items.length ? items.map((x, i) => `<div class="qa-item" data-i="${i}">
        <input class="input" data-k="${a}" maxlength="${ma}" aria-label="${la} ${i + 1}" placeholder="${la}" value="${esc(x[a] || '')}" />
        <textarea class="input" data-k="${b}" rows="3" maxlength="${mb}" aria-label="${lb} ${i + 1}" placeholder="${lb}">${esc(x[b] || '')}</textarea>
        <span class="qa-tools">
          <button type="button" class="icon-btn" data-qa="up" aria-label="Move up" ${i ? '' : 'disabled'}>${icon('chevron-down', 'ic-sm flip')}</button>
          <button type="button" class="icon-btn" data-qa="down" aria-label="Move down" ${i < items.length - 1 ? '' : 'disabled'}>${icon('chevron-down', 'ic-sm')}</button>
          <button type="button" class="icon-btn" data-qa="del" aria-label="Delete this ${what}">${icon('x', 'ic-sm')}</button>
        </span></div>`).join('') : `<p class="muted qa-empty">No ${what === 'policy' ? 'policies' : 'questions'}. The shop leaves this part out.</p>`;
  }
  const qaRead = box => $$(`#${box} .qa-item`).map(row => Object.fromEntries($$('[data-k]', row).map(el => [el.dataset.k, el.value.trim()])));
  function fillContent(c) {
    for (const [group, ids] of Object.entries(CT)) {
      for (const [k, idv] of Object.entries(ids)) {
        const el = $('#' + idv);
        if (el.type === 'checkbox') el.checked = c[group][k] !== false; else el.value = c[group][k] || '';
      }
    }
    qaRows('ctFaqs', c.help.faqs);
    qaRows('ctPolicies', c.policies);
  }
  function readContent() {
    const out = {};
    for (const [group, ids] of Object.entries(CT)) {
      out[group] = Object.fromEntries(Object.entries(ids).map(([k, idv]) => { const el = $('#' + idv); return [k, el.type === 'checkbox' ? el.checked : el.value.trim()]; }));
    }
    out.help.faqs = qaRead('ctFaqs');
    out.policies = qaRead('ctPolicies');
    return out;
  }
  VIEW_HOOKS.content = async () => {
    try { await loadMarketing(); fillContent(mk.content); $('#ctErr').textContent = ''; } catch (e) { toast(e.message); }
  };
  for (const box of Object.keys(QA)) {
    $('#' + box).addEventListener('click', e => {
      const b = e.target.closest('[data-qa]');
      if (!b) return;
      const items = qaRead(box);
      const i = Number(b.closest('.qa-item').dataset.i);
      if (b.dataset.qa === 'del') items.splice(i, 1);
      else { const j = i + (b.dataset.qa === 'up' ? -1 : 1); [items[i], items[j]] = [items[j], items[i]]; }
      qaRows(box, items);
    });
  }
  const addQa = box => {
    qaRows(box, [...qaRead(box), {}]);
    $(`#${box} .qa-item:last-child input`).focus();
  };
  $('#ctFaqAdd').addEventListener('click', () => addQa('ctFaqs'));
  $('#ctPolicyAdd').addEventListener('click', () => addQa('ctPolicies'));
  $('#ctForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#ctErr').textContent = '';
    try {
      await saveList('content', readContent(), 'Saved. The shop shows it now.');
      fillContent(mk.content);
    } catch (err) {
      $('#ctErr').textContent = err.message;
    }
  });
  $('#ctReset').addEventListener('click', async () => {
    if (!confirm('Put back the shop’s original text? Your changes on this page are lost.')) return;
    try { await saveList('content', {}, 'Back to the original text'); fillContent(mk.content); } catch (err) { toast(err.message); }
  });

  // roadmap
  const COLS = [['planned', 'Planned'], ['doing', 'In progress'], ['done', 'Done']];
  async function loadRoadmap() {
    try { await loadMarketing(); renderRoadmap(); } catch (e) { toast(e.message); }
  }
  function renderRoadmap() {
    $('#rmBoard').innerHTML = COLS.map(([k, name], ci) => {
      const items = mk.roadmap.filter(r => r.status === k);
      return `<div class="board-col"><h2>${name} <span class="count-pill">${items.length}</span></h2>
        ${items.map(r => `<article class="board-card">
          <b>${esc(r.title)}</b>${r.note ? `<p>${esc(r.note)}</p>` : ''}${r.due ? `<span class="cell-sub">Due ${dayText(r.due)}</span>` : ''}
          <div class="row-actions">
            ${ci ? `<button type="button" class="icon-btn" data-rmove="${esc(r.id)}" data-to="${COLS[ci - 1][0]}" aria-label="Move to ${COLS[ci - 1][1]}">${icon('chevron-left', 'ic-sm')}</button>` : ''}
            <button type="button" class="btn btn-sm btn-secondary" data-rm="${esc(r.id)}">Edit</button>
            ${ci < 2 ? `<button type="button" class="icon-btn" data-rmove="${esc(r.id)}" data-to="${COLS[ci + 1][0]}" aria-label="Move to ${COLS[ci + 1][1]}">${icon('chevron-right', 'ic-sm')}</button>` : ''}
          </div></article>`).join('') || '<p class="muted small">Nothing here.</p>'}</div>`;
    }).join('');
  }
  function roadmapForm(r = {}) {
    formDialog({
      title: r.id ? 'Edit item' : 'New roadmap item',
      fields: [
        { id: 'title', label: 'Title', value: r.title, span: true, attrs: 'maxlength="100"', hint: 'e.g. WhatsApp order updates' },
        { id: 'status', label: 'Status', type: 'select', value: r.status || 'planned', options: COLS },
        { id: 'due', label: 'Target date', type: 'date', value: r.due },
        { id: 'note', label: 'Notes', type: 'textarea', value: r.note, span: true, attrs: 'maxlength="300"' },
      ],
      danger: r.id && { label: 'Delete', confirm: 'Delete this item?', run: () => saveList('roadmap', mk.roadmap.filter(x => x.id !== r.id), 'Deleted').then(renderRoadmap) },
      onSave: async v => {
        const next = { ...r, ...v };
        await saveList('roadmap', r.id ? mk.roadmap.map(x => (x.id === r.id ? next : x)) : [...mk.roadmap, next], 'Saved');
        renderRoadmap();
      },
    });
  }
  VIEW_HOOKS.roadmap = loadRoadmap;
  $('#rmAdd').addEventListener('click', () => roadmapForm());
  $('#rmBoard').addEventListener('click', async e => {
    const m = e.target.closest('[data-rmove]');
    if (m) {
      try {
        await saveList('roadmap', mk.roadmap.map(r => (r.id === m.dataset.rmove ? { ...r, status: m.dataset.to } : r)), 'Moved');
        renderRoadmap();
      } catch (err) { toast(err.message); }
      return;
    }
    const b = e.target.closest('[data-rm]');
    if (b) roadmapForm(mk.roadmap.find(r => r.id === b.dataset.rm));
  });

  // ---------- inventory: stock levels, adjustments and the ledger ----------
  let levels = { lowStock: 5, products: [] };
  let ledgerId = '';
  const qty = (n, kg) => (n === null || n === undefined ? '–' : kg ? `${num(n)} kg` : num(n));
  async function loadLevels() {
    try {
      levels = await api('/api/staff/stock/levels');
      $('#lowStock').value = levels.lowStock;
      $('#levelTable').innerHTML = `<thead><tr><th>Product</th><th>In stock</th><th></th></tr></thead><tbody>${levels.products.length
        ? levels.products.map(p => `<tr><td><b>${esc(p.name)}</b>${p.seller ? `<span class="cell-sub">${esc(p.seller)}</span>` : ''}</td>
          <td><span class="tag ${p.stock <= 0 ? 'bad' : p.low ? 'warn' : 'ok'}">${qty(p.stock, p.kg)}</span></td>
          <td class="row-actions"><button type="button" class="btn btn-sm btn-secondary" data-ledger="${esc(p.id)}">History</button>
          <button type="button" class="btn btn-sm btn-primary" data-adjust="${esc(p.id)}">Adjust</button></td></tr>`).join('')
        : empty('No product tracks a quantity yet. Enter “Stock” on a product to track it.')}</tbody>`;
      await loadLedger();
    } catch (e) { toast(e.message); }
  }
  async function loadLedger() {
    const { entries } = await api(`/api/staff/stock/ledger${ledgerId ? `?id=${encodeURIComponent(ledgerId)}` : ''}`);
    $('#ledgerFor').innerHTML = ledgerId ? `${esc(entries[0]?.name || '')} · <button type="button" class="link-btn" data-ledger="">Show all products</button>` : 'All products, newest first';
    $('#ledgerTable').innerHTML = `<thead><tr><th>When</th><th>Product</th><th>Change</th><th>Stock after</th><th>Why</th><th>By</th></tr></thead><tbody>${entries.length
      ? entries.slice(0, 200).map(e => `<tr><td class="nowrap">${fmtTime(e.at)}</td><td>${esc(e.name)}</td>
        <td class="${e.change > 0 ? 'ok-text' : e.change < 0 ? 'bad-text' : ''}">${e.change === null ? 'set' : `${e.change > 0 ? '+' : ''}${num(e.change)}`}</td><td>${qty(e.after)}</td>
        <td>${esc(e.reason)}${e.order ? ` <button type="button" class="link-btn" data-order="${esc(e.order)}">${esc(e.order)}</button>` : ''}</td><td class="muted">${esc(e.by || 'Shop')}</td></tr>`).join('')
      : empty('No stock changes yet.')}</tbody>`;
  }
  $('#stockView').addEventListener('click', async e => {
    const l = e.target.closest('[data-ledger]');
    if (l) { ledgerId = l.dataset.ledger; try { await loadLedger(); $('#ledgerTable').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (err) { toast(err.message); } return; }
    const a = e.target.closest('[data-adjust]');
    if (!a) return;
    const p = levels.products.find(x => x.id === a.dataset.adjust);
    formDialog({
      title: `Adjust stock: ${p.name}`,
      save: 'Save',
      fields: [
        { id: 'mode', label: 'Change', type: 'select', value: 'add', options: [['add', 'Add to stock'], ['remove', 'Take away'], ['set', 'Set the exact count']] },
        { id: 'n', label: `How many${p.kg ? ' (kg)' : ''}`, attrs: 'inputmode="decimal"', hint: `Now ${qty(p.stock, p.kg)}` },
        { id: 'reason', label: 'Why', type: 'select', value: 'Received from supplier', options: ['Received from supplier', 'Counted (stock check)', 'Damaged or expired', 'Returned by a customer', 'Other'].map(r => [r, r]) },
        { id: 'note', label: 'Note', attrs: 'maxlength="120"', hint: 'Optional, e.g. the supplier or bill number' },
      ],
      onSave: async v => {
        const n = Number(v.n);
        if (!(n >= 0) || v.n === '') throw new Error('Enter a number');
        const body = v.mode === 'set' ? { set: n } : { change: v.mode === 'remove' ? -n : n };
        await api('/api/staff/stock/adjust', { method: 'POST', body: { id: p.id, reason: v.reason, note: v.note, ...body } });
        toast('Stock updated');
        await loadLevels();
      },
    });
  });
  $('#lowForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/staff/stock/threshold', { method: 'PUT', body: { lowStock: Number($('#lowStock').value) } }); toast('Saved'); loadLevels(); } catch (err) { toast(err.message); }
  });
  VIEW_HOOKS.stock = loadLevels;

  // ---------- staff & roles: the admin team ----------
  let teamData = null;
  const PRESETS = [
    ['Manager (everything)', ['dashboard', 'orders', 'products', 'inventory', 'sellers', 'customers', 'marketing', 'storefront', 'finance']],
    ['Order desk', ['dashboard', 'orders', 'customers']],
    ['Catalogue', ['products', 'inventory']],
    ['Marketing', ['dashboard', 'marketing', 'storefront', 'customers']],
  ];
  async function loadTeam() {
    if (me?.role !== 'owner') { $('#teamPanel').hidden = true; return; }
    try {
      teamData = await api('/api/staff/team');
      $('#teamTable').innerHTML = `<thead><tr><th>Person</th><th>Can open</th><th>Two-step</th><th>Last sign-in</th><th></th></tr></thead><tbody>${teamData.members.map(m => `
        <tr><td><b>${esc(m.name || m.user)}</b><span class="cell-sub">${esc(m.user)}${m.owner ? ' · Owner' : ''}</span></td>
        <td class="small">${m.owner ? 'Everything' : m.perms.map(a => esc(teamData.areas[a])).join(', ')}</td>
        <td><span class="tag ${m.mfa ? 'ok' : 'warn'}">${m.mfa ? 'On' : 'Off'}</span></td>
        <td class="muted">${m.lastLoginAt ? fmtTime(m.lastLoginAt) : 'Never'}</td>
        <td class="row-actions">${m.owner ? '' : `<button type="button" class="btn btn-sm btn-secondary" data-member="${esc(m.user)}">Edit</button>`}</td></tr>`).join('')}</tbody>`;
    } catch (e) { toast(e.message); }
  }
  function memberDialog(m) {
    const areas = teamData.areas;
    const dlg = document.createElement('dialog');
    dlg.className = 'modal adm-dlg';
    dlg.innerHTML = `<form method="dialog" class="modal-body form team-form" novalidate>
      <div class="modal-head"><h2>${m ? `Edit ${esc(m.name || m.user)}` : 'Add a team member'}</h2><button class="icon-btn" type="button" data-x aria-label="Close">${icon('x')}</button></div>
      <div class="fd-grid">
        ${m ? '' : `<label class="field"><span class="field-label">Username</span><input class="input" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="e.g. priya" /></label>`}
        <label class="field"><span class="field-label">Name</span><input class="input" name="name" maxlength="60" value="${esc(m?.name || '')}" /></label>
        <label class="field"><span class="field-label">${m ? 'New password (leave blank to keep)' : 'Password (8 or more characters)'}</span><input class="input" name="password" type="password" autocomplete="new-password" /></label>
      </div>
      <h3>Can open</h3>
      <div class="preset-row">${PRESETS.map(([label], i) => `<button type="button" class="chip" data-preset="${i}">${esc(label)}</button>`).join('')}</div>
      <div class="area-grid">${Object.entries(areas).map(([k, label]) => `<label class="fd-check"><input type="checkbox" name="perm" value="${k}" ${m?.perms.includes(k) ? 'checked' : ''} /><span>${esc(label)}</span></label>`).join('')}</div>
      <p class="muted small">Only you (the owner) see Staff &amp; roles, the audit log, system health, backups and the roadmap.</p>
      ${m?.mfa ? '<label class="fd-check"><input type="checkbox" name="resetMfa" /><span>Turn off their two-step sign-in (if they lost their phone)</span></label>' : ''}
      <p class="field-err" role="alert"></p>
      <div class="modal-foot">${m ? '<button type="button" class="btn btn-danger" data-remove>Remove</button>' : ''}<span class="spacer"></span>
        <button type="submit" class="btn btn-primary">${m ? 'Save' : 'Add'}</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const f = dlg.querySelector('form');
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', async e => {
      if (e.target.closest('[data-x]')) return dlg.close();
      const p = e.target.closest('[data-preset]');
      if (p) { const on = PRESETS[p.dataset.preset][1]; f.querySelectorAll('[name=perm]').forEach(c => { c.checked = on.includes(c.value); }); }
      if (e.target.closest('[data-remove]') && confirm(`Remove ${m.user}? They can no longer sign in.`)) {
        try { teamData = await api(`/api/staff/team/${encodeURIComponent(m.user)}`, { method: 'DELETE' }); dlg.close(); toast('Removed'); loadTeam(); } catch (err) { toast(err.message); }
      }
    });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const v = Object.fromEntries(['username', 'name', 'password'].map(k => [k, f.elements[k]?.value.trim() || '']));
      const perms = [...f.querySelectorAll('[name=perm]:checked')].map(c => c.value);
      try {
        if (m) await api(`/api/staff/team/${encodeURIComponent(m.user)}`, { method: 'PUT', body: { name: v.name, perms, password: v.password || undefined, resetMfa: f.elements.resetMfa?.checked || undefined } });
        else await api('/api/staff/team', { method: 'POST', body: { ...v, perms } });
        dlg.close();
        toast(m ? 'Saved' : `${v.username} can sign in now`);
        loadTeam();
      } catch (err) { f.querySelector('.field-err').textContent = err.message; }
    });
    dlg.showModal();
  }
  $('#teamAdd').addEventListener('click', () => memberDialog(null));
  $('#teamTable').addEventListener('click', e => { const b = e.target.closest('[data-member]'); if (b) memberDialog(teamData.members.find(m => m.user === b.dataset.member)); });

  // ---------- staff & roles: delivery riders ----------
  let riders = [];
  let lbDays = 7;
  async function loadLeaderboard() {
    const box = $('#lbBody');
    if (!box) return;
    $$('#lbDays button').forEach(b => b.classList.toggle('on', Number(b.dataset.days) === lbDays));
    try {
      const { riders: rows } = await api(`/api/staff/riders/leaderboard?days=${lbDays}`);
      box.innerHTML = rows.length ? `<ol class="lb-list">${rows.map((x, i) => `<li><span class="lb-rank">${i + 1}</span><b>${esc(x.name)}</b>
        <span class="muted small">${x.deliveries} deliver${x.deliveries === 1 ? 'y' : 'ies'}${x.avgMins != null ? ` · ${x.avgMins} min on average` : ''}${x.rating ? ` · ★ ${x.rating} (${x.ratings})` : ''}${x.km ? ` · ${x.km} km` : ''}${x.problems ? ` · <span class="due-text">${x.problems} problem${x.problems === 1 ? '' : 's'}</span>` : ''}</span></li>`).join('')}</ol>
        <p class="muted small">Average time is from taking the order to marking it delivered.</p>`
        : '<p class="muted small">No deliveries by riders in this period.</p>';
    } catch { box.innerHTML = ''; }
  }
  $('#lbDays')?.addEventListener('click', e => { const b = e.target.closest('[data-days]'); if (b) { lbDays = Number(b.dataset.days); loadLeaderboard(); } });
  async function loadRiders() {
    loadLeaderboard();
    if (me?.role !== 'owner') { $('#riderPanel').hidden = true; return; }
    try {
      ({ riders } = await api('/api/staff/riders'));
      const STATUS = { pending: ['Waiting for you', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'] };
      const vehicleOf = r => [r.vehicle, r.vehicleNo].filter(Boolean).join(' · ');
      $('#riderTable').innerHTML = riders.length ? `<thead><tr><th>Rider</th><th>Phone</th><th>Vehicle and area</th><th>Status</th><th>Deliveries</th><th></th></tr></thead><tbody>${riders.map(r => `
        <tr><td><b>${esc(r.name)}</b>${r.rating ? ` <span class="rider-rate">★ ${r.rating} (${r.ratings})</span>` : ''}<span class="cell-sub">${esc(r.user)}${r.team ? ` · ${esc(r.team.name)}'s rider` : ''}${r.self ? ` · registered ${fmtTime(r.createdAt)}` : ''}</span></td>
        <td><a href="tel:+91${esc(r.phone)}">${esc(r.phone)}</a></td>
        <td class="small">${esc(vehicleOf(r)) || '<span class="muted">Not given</span>'}${r.area ? `<span class="cell-sub">${esc(r.area)}</span>` : ''}</td>
        <td><span class="tag ${STATUS[r.status][1]}">${STATUS[r.status][0]}</span>${r.active ? '' : ' <span class="tag warn">Switched off</span>'}</td>
        <td class="small">${r.today.delivered} today${r.today.cash ? ` · ${inr(r.today.cash)} cash` : ''}${r.today.earned ? ` · earned ${inr(r.today.earned)}` : ''}${r.onRoad.length ? `<span class="cell-sub">On the road: ${r.onRoad.map(esc).join(', ')}</span>` : ''}${r.status === 'approved' && r.active ? `<span class="cell-sub">${r.onDuty ? '● On duty' : 'Off duty'}</span>` : ''}${r.cashDue?.orders ? `<span class="cell-sub due-text">Cash to hand in: ${inr(r.cashDue.amount)} (${r.cashDue.orders} order${r.cashDue.orders === 1 ? '' : 's'})</span>` : ''}${r.cashLog?.[0] ? `<span class="cell-sub">Last handed in ${inr(r.cashLog[0].amount)} · ${fmtTime(r.cashLog[0].at)}${r.cashLog[0].short ? ` · ₹${r.cashLog[0].short} short` : ''}</span>` : ''}${r.pay && (r.pay.earned || r.pay.paid) ? `<span class="cell-sub">Pay: earned ${inr(r.pay.earned)} · paid ${inr(r.pay.paid)}${r.pay.balance > 0 ? ` · <span class="due-text">due ${inr(r.pay.balance)}</span>` : ''}</span>` : ''}</td>
        <td class="row-actions">${r.status === 'pending' ? `<button type="button" class="btn btn-sm btn-primary" data-approve="${esc(r.user)}">Approve</button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" data-rider="${esc(r.user)}">${r.status === 'pending' ? 'Check' : 'Edit'}</button>
          ${r.status === 'pending' ? '' : `<a class="btn btn-sm btn-secondary" href="/api/staff/riders/${encodeURIComponent(r.user)}/pay.csv">Pay CSV</a>`}
          ${r.pay?.balance > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-riderpay="${esc(r.user)}">Record pay</button>` : ''}
          ${r.cashDue?.orders ? `<button type="button" class="btn btn-sm btn-primary" data-cash="${esc(r.user)}">Cash received</button>` : ''}</td></tr>`).join('')}</tbody>`
        : '<tbody><tr><td class="muted">No riders yet. Riders register themselves at the rider link below, or you can add one here.</td></tr></tbody>';
    } catch (e) { toast(e.message); }
  }
  function riderDialog(r) {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal adm-dlg';
    dlg.innerHTML = `<form method="dialog" class="modal-body form" novalidate>
      <div class="modal-head"><h2>${r ? `Edit ${esc(r.name)}` : 'Add a rider'}</h2><button class="icon-btn" type="button" data-x aria-label="Close">${icon('x')}</button></div>
      <div class="fd-grid">
        <label class="field"><span class="field-label">Name (customers see this)</span><input class="input" name="name" maxlength="60" value="${esc(r?.name || '')}" /></label>
        <label class="field"><span class="field-label">Mobile number (customers can call it)</span><input class="input" name="phone" inputmode="tel" maxlength="14" value="${esc(r?.phone || '')}" /></label>
        ${r ? '' : '<label class="field"><span class="field-label">Username</span><input class="input" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="e.g. kumar" /></label>'}
        <label class="field"><span class="field-label">${r ? 'New password (leave blank to keep)' : 'Password (8 or more characters)'}</span><input class="input" name="password" type="password" autocomplete="new-password" /></label>
      </div>
      ${r && (r.vehicle || r.area || r.upi) ? `<dl class="rider-facts">
        <div><dt>Vehicle</dt><dd>${esc(r.vehicle || '—')}</dd></div><div><dt>Vehicle number</dt><dd>${esc(r.vehicleNo || '—')}</dd></div>
        <div><dt>Driving licence</dt><dd>${esc(r.licence || '—')}</dd></div><div><dt>Area</dt><dd>${esc(r.area || '—')}</dd></div>
        <div><dt>UPI ID</dt><dd>${esc(r.upi || '—')}</dd></div><div><dt>Registered</dt><dd>${r.createdAt ? fmtTime(r.createdAt) : '—'}</dd></div></dl>
        <p class="muted small">Before approving, call them and check the original licence, vehicle RC and an ID proof.</p>` : ''}
      ${r ? `<label class="field"><span class="field-label">Status</span><select class="input" name="status">
          ${[['pending', 'Waiting for approval'], ['approved', 'Approved: can take orders'], ['rejected', 'Rejected']].map(([k, l]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">Note to the rider (shown if rejected)</span><input class="input" name="statusNote" maxlength="200" value="${esc(r.statusNote || '')}" /></label>
        <label class="fd-check"><input type="checkbox" name="active" ${r.active ? 'checked' : ''} /><span>Can sign in (untick when they stop working with you)</span></label>` : ''}
      <p class="field-err" role="alert"></p>
      <div class="modal-foot">${r ? '<button type="button" class="btn btn-danger" data-remove>Remove</button>' : ''}<span class="spacer"></span>
        <button type="submit" class="btn btn-primary">${r ? 'Save' : 'Add rider'}</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const f = dlg.querySelector('form');
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', async e => {
      if (e.target.closest('[data-x]')) return dlg.close();
      if (e.target.closest('[data-remove]') && confirm(`Remove ${r.name}? They can no longer sign in. Their past deliveries stay on the orders.`)) {
        try { await api(`/api/staff/riders/${encodeURIComponent(r.user)}`, { method: 'DELETE' }); dlg.close(); toast('Removed'); loadRiders(); } catch (err) { toast(err.message); }
      }
    });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const v = Object.fromEntries(['username', 'name', 'phone', 'password'].map(k => [k, f.elements[k]?.value.trim() || '']));
      try {
        if (r) await api(`/api/staff/riders/${encodeURIComponent(r.user)}`, { method: 'PUT', body: { name: v.name, phone: v.phone, password: v.password || undefined, active: f.elements.active.checked,
          status: f.elements.status.value, statusNote: f.elements.statusNote.value } });
        else await api('/api/staff/riders', { method: 'POST', body: v });
        dlg.close();
        toast(r ? 'Saved' : `${v.name} can sign in at the rider link now`);
        loadRiders();
      } catch (err) { f.querySelector('.field-err').textContent = err.message; }
    });
    dlg.showModal();
  }
  $('#riderAdd').addEventListener('click', () => riderDialog(null));
  $('#riderTable').addEventListener('click', async e => {
    const pb = e.target.closest('[data-riderpay]');
    if (pb) {
      const r = riders.find(x => x.user === pb.dataset.riderpay);
      return formDialog({
        title: `Pay ${r.name || r.user}`, save: 'Record pay',
        fields: [
          { id: 'amount', label: 'Amount paid (₹)', value: r.pay.balance, attrs: 'inputmode="decimal"', hint: `Due: ${inr(r.pay.balance)} (earned ${inr(r.pay.earned)}, paid ${inr(r.pay.paid)})` },
          { id: 'ref', label: 'UPI or bank reference', hint: 'Optional' },
        ],
        onSave: async v => {
          await api(`/api/staff/riders/${encodeURIComponent(r.user)}/payouts`, { method: 'POST', body: { amount: v.amount, ref: v.ref } });
          toast('Pay recorded');
          loadRiders();
        },
      });
    }
    const cb = e.target.closest('[data-cash]');
    if (cb) {
      const r = riders.find(x => x.user === cb.dataset.cash);
      return formDialog({
        title: `Cash from ${r.name || r.user}`, save: 'Cash received',
        fields: [
          { id: 'amount', label: 'Amount handed in (₹)', value: r.cashDue.amount, attrs: 'inputmode="decimal"', hint: `Due: ${inr(r.cashDue.amount)} from ${r.cashDue.orders} cash-on-delivery order${r.cashDue.orders === 1 ? '' : 's'}` },
          { id: 'note', label: 'If it is less, why?', hint: 'Needed only when the amount is short' },
        ],
        onSave: async v => {
          await api(`/api/staff/riders/${encodeURIComponent(r.user)}/cash-received`, { method: 'POST', body: { amount: v.amount, note: v.note } });
          toast('Cash recorded');
          loadRiders();
        },
      });
    }
    const ok = e.target.closest('[data-approve]');
    if (ok) {
      const r = riders.find(x => x.user === ok.dataset.approve);
      if (!confirm(`Approve ${r.name}? They can take orders straight away. Check their licence and vehicle papers first.`)) return;
      try { await api(`/api/staff/riders/${encodeURIComponent(r.user)}`, { method: 'PUT', body: { status: 'approved' } }); toast(`${r.name} is approved`); loadRiders(); } catch (err) { toast(err.message); }
      return;
    }
    const b = e.target.closest('[data-rider]');
    if (b) riderDialog(riders.find(r => r.user === b.dataset.rider));
  });
  VIEW_HOOKS.staff = () => { loadVendors(); loadTeam(); loadRiders(); };

  // ---------- security: two-step sign-in, my password, sign-in history ----------
  const OUTCOME = { success: ['Signed in', 'ok'], wrong_password: ['Wrong password', 'bad'], unknown_user: ['Unknown username', 'bad'], wrong_code: ['Wrong code', 'bad'] };
  const device = ua => (/iPhone|iPad/.test(ua) ? 'iPhone / iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Other')
    + (/Edg\//.test(ua) ? ' · Edge' : /Chrome\//.test(ua) ? ' · Chrome' : /Firefox\//.test(ua) ? ' · Firefox' : /Safari\//.test(ua) ? ' · Safari' : '');
  async function loadSecurity() {
    try {
      const s = await api('/api/staff/security');
      renderMfa(s.mfa);
      $('#loginsNote').textContent = me?.role === 'owner' ? 'Every admin and vendor portal sign-in, newest first' : 'Your sign-ins, newest first';
      $('#loginTable').innerHTML = `<thead><tr><th>When</th><th>Account</th><th>Result</th><th>Portal</th><th>Device</th><th>IP address</th></tr></thead><tbody>${s.logins.length
        ? s.logins.map(l => `<tr><td class="nowrap">${fmtTime(l.at)}</td><td><b>${esc(l.user)}</b></td><td><span class="tag ${(OUTCOME[l.outcome] || ['', 'warn'])[1]}">${esc((OUTCOME[l.outcome] || [l.outcome])[0])}</span></td>
          <td class="muted">${l.site === 'admin' ? 'Admin' : 'Vendor'}</td><td class="small">${esc(device(l.ua || ''))}</td><td class="muted small">${esc(l.ip || '')}</td></tr>`).join('')
        : empty('No sign-ins recorded yet.')}</tbody>`;
    } catch (e) { toast(e.message); }
  }
  function renderMfa(on, setup) {
    $('#mfaPanel').innerHTML = on ? `<h2>Two-step sign-in <span class="tag ok">On</span></h2>
        <p class="muted">Signing in needs your password and the 6-digit code from your authenticator app.</p>
        <form class="form" id="mfaOff" novalidate><label class="field"><span class="field-label">Your password, to turn it off</span><input class="input" type="password" name="password" autocomplete="current-password" /></label>
        <p class="field-err" role="alert"></p><button type="submit" class="btn btn-danger">Turn off</button></form>`
      : setup ? `<h2>Set up two-step sign-in</h2>
        <ol class="steps"><li>Install an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or similar).</li>
          <li>In the app, add an account with a setup key, and type this key:<code class="setup-key">${esc(setup.secret)}</code>
            <span class="muted small">Account name: Kripfresh Admin. Type: time based. On a phone with the app, you can also <a href="${esc(setup.url)}">open it in the app</a>.</span></li>
          <li>Type the 6-digit code the app shows:</li></ol>
        <form class="form" id="mfaConfirm" novalidate><input class="input otp-input" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="6-digit code" />
        <p class="field-err" role="alert"></p><button type="submit" class="btn btn-primary">Turn on</button></form>`
      : `<h2>Two-step sign-in <span class="tag warn">Off</span></h2>
        <p class="muted">Ask for a code from your phone as well as your password, so nobody can sign in with your password alone.</p>
        <button type="button" class="btn btn-primary" id="mfaStart">Set up</button>`;
  }
  $('#mfaPanel').addEventListener('click', async e => {
    if (!e.target.closest('#mfaStart')) return;
    try { renderMfa(false, await api('/api/staff/security/mfa/start', { method: 'POST', body: {} })); $('#mfaPanel [name=code]').focus(); } catch (err) { toast(err.message); }
  });
  $('#mfaPanel').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try {
      if (f.id === 'mfaConfirm') { await api('/api/staff/security/mfa/confirm', { method: 'POST', body: { code: f.elements.code.value } }); toast('Two-step sign-in is on'); }
      else { await api('/api/staff/security/mfa/off', { method: 'POST', body: { password: f.elements.password.value } }); toast('Two-step sign-in is off'); }
      loadSecurity();
      loadBell();
    } catch (err) { f.querySelector('.field-err').textContent = err.message; }
  });
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#pwErr').textContent = '';
    try {
      await api('/api/staff/security/password', { method: 'POST', body: { current: $('#pwCurrent').value, next: $('#pwNext').value } });
      $('#pwCurrent').value = '';
      $('#pwNext').value = '';
      toast('Password changed');
    } catch (err) { $('#pwErr').textContent = err.message; }
  });
  VIEW_HOOKS.security = loadSecurity;

  // ---------- audit log ----------
  let auditRows = [];
  async function loadAudit() {
    try {
      auditRows = (await api('/api/staff/audit?limit=1000')).entries;
      renderAudit();
    } catch (e) { toast(e.message); }
  }
  const ROLE_NAMES = { owner: 'Admin', manager: 'Admin team', shopkeeper: 'Shop staff', shop: 'Shop staff', seller: 'Seller' };
  function renderAudit() {
    const q = norm($('#auSearch').value);
    const list = auditRows.filter(a => !q || norm(`${a.user} ${a.what} ${ROLE_NAMES[a.role] || ''}`).includes(q));
    $('#auTable').innerHTML = `<thead><tr><th>When</th><th>Who</th><th>What</th><th>Where</th></tr></thead>
      <tbody>${list.length ? list.slice(0, 500).map(a => `<tr><td class="nowrap">${fmtTime(a.at)}</td>
        <td><b>${esc(a.user)}</b><span class="cell-sub">${ROLE_NAMES[a.role] || esc(a.role)}</span></td><td>${esc(a.what)}</td>
        <td class="muted">${a.site === 'admin' ? 'Admin portal' : 'Vendor portal'}</td></tr>`).join('') : empty(auditRows.length ? 'Nothing matches.' : 'No changes recorded yet.')}</tbody>`;
  }
  VIEW_HOOKS.audit = loadAudit;
  $('#auSearch').addEventListener('input', renderAudit);
  $('#auRefresh').addEventListener('click', loadAudit);

  // ---------- system health ----------
  const uptime = s => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);
  async function loadHealth() {
    $('#hlChecks').innerHTML = '<p class="muted">Checking…</p>';
    try {
      const h = await api('/api/staff/health');
      const words = { ok: ['All systems working', 'Everything the shop needs is running.'], warn: ['Working, with notes', 'The shop is running. Some things below could be better.'],
        down: ['Something is not working', 'Check the items marked in red.'] }[h.status];
      $('#hlBanner').className = `health-banner ${h.status}`;
      $('#hlBanner').innerHTML = `${icon(h.status === 'ok' ? 'check' : 'alert')}<div><b>${words[0]}</b><span>${words[1]}</span></div>`;
      $('#hlChecks').innerHTML = h.checks.map(c => `<div class="check-row">
        <span class="dot ${c.ok && !c.warn ? 'ok' : c.ok || c.warn ? 'warn' : 'bad'}"></span><b>${esc(c.name)}</b><span class="muted">${esc(c.note)}</span></div>`).join('');
      const r = h.runtime;
      $('#hlKpis').innerHTML = [
        kpi('Hosting', esc(r.hosting), [r.region, r.version && `version ${r.version}`].filter(Boolean).map(esc).join(' · ')),
        kpi('Running for', uptime(r.uptimeSec), `Node ${esc(r.node)} · ${r.memoryMb} MB`),
        kpi('Products', num(h.counts.products), `${num(h.counts.live)} in the shop`),
        kpi('Accounts', num(h.counts.sellers + h.counts.staff + 1), `${h.counts.sellers} sellers · ${h.counts.staff} shop staff`),
      ].join('');
    } catch (e) {
      $('#hlBanner').className = 'health-banner down';
      $('#hlBanner').innerHTML = `${icon('alert')}<div><b>Could not check</b><span>${esc(e.message)}</span></div>`;
      $('#hlChecks').innerHTML = '';
    }
  }
  const when = iso => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  function mpsWords(s) {
    const c = s.counts;
    const parts = [s.error ? `Last sync failed: ${s.error}.` : s.okAt ? `Last synced ${when(s.okAt)}.` : 'Not synced yet.'];
    if (c) parts.push(`${num(c.listed)} products listed.`, c.duplicates ? `${num(c.duplicates)} matched to products Kripfresh already lists.` : '',
      c.noPhoto ? `${num(c.noPhoto)} in stock have no photo yet, so they are not shown.` : '');
    return parts.filter(Boolean).join(' ');
  }
  async function loadMps() {
    try {
      const s = await api('/api/staff/mps');
      $('#mpsPanel').hidden = !s.on;
      if (s.on) $('#mpsNote').textContent = mpsWords(s);
    } catch { $('#mpsPanel').hidden = true; }
  }
  $('#mpsSync').addEventListener('click', async () => {
    const b = $('#mpsSync');
    b.disabled = true; b.textContent = 'Syncing…';
    try {
      const s = await api('/api/staff/mps/sync', { method: 'POST', body: {} });
      $('#mpsNote').textContent = mpsWords(s);
      toast(s.error ? 'The sync did not finish' : 'Products synced');
      loadHealth();
    } catch (e) { toast(e.message); }
    finally { b.disabled = false; b.textContent = 'Sync now'; }
  });
  VIEW_HOOKS.health = () => { loadHealth(); loadMps(); };
  $('#hlRefresh').addEventListener('click', loadHealth);
})();
