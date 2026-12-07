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

  // ---------- dashboard ----------
  const STATUS_NAMES = { placed: 'To pack', packed: 'Packed', picked_up: 'On the way', awaiting_payment: 'Awaiting payment' };
  async function loadDashboard() {
    loadReport();
    try {
      const d = await api('/api/staff/dashboard');
      VIEW_HOOKS._badges({ orders: d.open.total, review: d.review, sellers: d.sellers.pending });
      $('#dashKpis').innerHTML = [
        kpi('Orders today', num(d.today.orders), `${inr(d.today.sales)} in sales`),
        kpi('Open orders', num(d.open.total), Object.entries(d.open.byStatus).filter(([k]) => k !== 'awaiting_payment')
          .map(([k, n]) => `${n} ${(STATUS_NAMES[k] || k).toLowerCase()}`).join(' · ') || 'Nothing waiting', d.open.total ? 'warn' : ''),
        kpi('Sales, 7 days', inr(d.week.sales), `${num(d.week.orders)} orders · avg ${inr(d.week.avgOrder)}`),
        kpi('Cash to collect', inr(d.cashToCollect), 'Cash on delivery, not collected yet'),
      ].join('');
      const max = Math.max(1, ...d.days.map(x => x.sales));
      $('#dashWeek').textContent = `${inr(d.week.sales)} · ${num(d.week.orders)} orders`;
      $('#dashChart').innerHTML = d.days.map(x => `
        <div class="chart-bar" title="${dayText(x.day)}: ${inr(x.sales)}, ${x.orders} orders">
          <span class="bar-val">${x.sales ? inr(Math.round(x.sales)) : ''}</span>
          <span class="bar-fill" style="height:${Math.max(2, Math.round(x.sales / max * 100))}%"></span>
          <span class="bar-day">${new Date(x.day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })}</span>
        </div>`).join('');
      const todo = [
        [d.open.byStatus.placed, 'orders to pack', 'orders'],
        [d.sellers.pending, 'sellers waiting for approval', 'vendors'],
        [d.review, 'listings to review', 'review'],
        [d.outOfStock, 'products out of stock', 'stock'],
        [d.lowStock, 'products with 5 or fewer left', 'products'],
      ].filter(([n]) => n);
      $('#dashTodo').innerHTML = (d.festival ? `<div class="todo festive">${icon('bolt')}<span><strong>${esc(d.festival)}</strong> is live in the shop</span><button type="button" class="btn btn-sm btn-secondary" data-go="festivals">View</button></div>` : '')
        + (todo.length ? todo.map(([n, text, go]) => `<button type="button" class="todo" data-go="${go}"><b>${num(n)}</b><span>${text}</span>${icon('chevron-right', 'ic-sm')}</button>`).join('')
          : '<p class="empty-state small">All caught up.</p>');
      $('#dashOrders').innerHTML = d.recentOrders.length ? `<div class="table-wrap"><table class="dtable">
        <thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th>Placed</th></tr></thead>
        <tbody>${d.recentOrders.map(o => `<tr><td><b>${esc(o.id)}</b></td><td>${esc(o.customer)}</td><td>${o.items}</td><td>${inr(o.total)}</td>
          <td><span class="tag st-${esc(o.status)}">${esc(o.statusLabel || o.status)}</span></td><td class="muted">${fmtTime(o.createdAt)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="empty-state">No orders yet.</p>';
    } catch (e) {
      toast(e.message);
    }
  }
  VIEW_HOOKS.dashboard = loadDashboard;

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
  async function loadPayouts() {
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
  $('#payTable').addEventListener('click', e => {
    const b = e.target.closest('[data-pay]');
    if (!b) return;
    const u = payUsers.find(x => x.user === b.dataset.pay);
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
      <tbody>${list.length ? list.slice(0, 500).map(c => `<tr><td><b>${esc(c.name)}</b>${c.email ? `<span class="cell-sub">${esc(c.email)}</span>` : ''}</td>
        <td><a href="tel:+91${esc(c.phone)}">${esc(c.phone)}</a></td><td>${esc(c.area)}</td>
        <td>${c.orders}${c.cancelled ? `<span class="cell-sub">${c.cancelled} cancelled</span>` : ''}</td><td>${inr(c.spent)}</td>
        <td class="muted">${date(c.firstOrder)}</td><td>${date(c.lastOrder)}<span class="cell-sub">${esc(c.lastOrderId)}</span></td></tr>`).join('')
        : empty(customers.length ? 'No customer matches.' : 'No customers yet. They appear here after their first order.')}</tbody>`;
  }
  VIEW_HOOKS.customers = loadCustomers;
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
          <td>${num(c.uses)}${c.usageLimit ? ` / ${num(c.usageLimit)}` : ''}${c.oncePerCustomer ? '<span class="cell-sub">Once per customer</span>' : ''}</td>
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
  $('#cpTable').addEventListener('click', e => { const b = e.target.closest('[data-cp]'); if (b) couponForm(mk.coupons.find(c => c.id === b.dataset.cp)); });

  // festival offers
  async function loadFestivals() {
    try { await loadMarketing(); renderFestivals(); } catch (e) { toast(e.message); }
  }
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
    sections: { deals: 'ctSecDeals', explore: 'ctSecExplore', offers: 'ctSecOffers', steal: 'ctSecSteal', theme: 'ctSecTheme', categories: 'ctSecCategories', shelves: 'ctSecShelves' },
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

  // ---------- staff & roles ----------
  VIEW_HOOKS.staff = loadVendors;

  // ---------- audit log ----------
  let auditRows = [];
  async function loadAudit() {
    try {
      auditRows = (await api('/api/staff/audit?limit=1000')).entries;
      renderAudit();
    } catch (e) { toast(e.message); }
  }
  const ROLE_NAMES = { owner: 'Admin', shop: 'Shop staff', seller: 'Seller' };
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
  VIEW_HOOKS.health = loadHealth;
  $('#hlRefresh').addEventListener('click', loadHealth);
})();
