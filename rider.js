'use strict';
// Kripfresh rider portal: sign in, see the orders ready to go out, take one, call or navigate to the customer,
// and mark it delivered (with the cash collected for cash-on-delivery orders). Refreshes itself every 30 s.
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => { const v = Number(n || 0); return '₹' + v.toLocaleString('en-IN', Number.isInteger(v) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  const time = iso => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');

  let tab = 'ready';
  let data = { ready: [], mine: [], done: [], cash: 0 };
  let timer = null;

  async function api(method, path, body) {
    const res = await fetch('api/' + path, {
      method, credentials: 'same-origin',
      headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const out = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== 'staff/login') { showSignin(); throw new Error('Please sign in again'); }
    if (!res.ok) throw new Error(out.error || 'Something went wrong. Please try again.');
    return out;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // ---------- sign in ----------
  function showSignin() {
    clearInterval(timer);
    $('#signin').hidden = false;
    $('#waiting').hidden = true;
    $('#work').hidden = true;
    $('#tabs').hidden = true;
    $('#me').hidden = true;
  }
  // Registered but not approved yet (or not approved): a status screen instead of the orders.
  function showWaiting(me) {
    clearInterval(timer);
    $('#signin').hidden = true;
    $('#work').hidden = true;
    $('#tabs').hidden = true;
    $('#waiting').hidden = false;
    $('#me').hidden = false;
    $('#meName').textContent = me.team ? `${me.name || me.user} · ${me.team}` : me.name || me.user;
    const bad = me.status === 'rejected';
    $('#waiting').classList.toggle('bad', bad);
    $('#waitTitle').textContent = bad ? 'Your registration was not approved' : `Thanks, ${me.name || me.user}! We're checking your details`;
    $('#waitText').textContent = bad
      ? (me.statusNote ? `${me.statusNote} ` : '') + 'Please contact the shop if you think this is a mistake.'
      : `The shop will call you on ${me.phone} to check your licence and vehicle papers. Once you are approved, orders to deliver show here.`;
    $('#waitCheck').hidden = bad;
  }
  const enter = me => (me.status && me.status !== 'approved' ? showWaiting(me) : showWork(me));
  $('#waitCheck').addEventListener('click', async () => {
    const s = await api('GET', 'staff/session').catch(() => null);
    if (!s?.signedIn) return showSignin();
    if (s.status === 'approved') toast('You are approved. Welcome!');
    else toast('Not approved yet. Please check again later.');
    enter(s);
  });

  // Sign in / Join switch, and the vehicle fields only for motor vehicles.
  function mode(m) {
    document.querySelectorAll('.rd-switch button').forEach(b => { b.classList.toggle('on', b.dataset.mode === m); b.setAttribute('aria-selected', b.dataset.mode === m); });
    $('#signinForm').hidden = m !== 'login';
    $('#joinForm').hidden = m !== 'join';
  }
  $('#signin').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) mode(b.dataset.mode); });
  $('#vehicles').addEventListener('change', () => { $('#motorFields').hidden = $('#joinForm').vehicle.value === 'cycle'; });
  $('#joinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const err = $('#joinError');
    err.hidden = true;
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    const v = k => f.elements[k].value.trim();
    try {
      const me = await api('POST', 'rider/signup', { name: v('name'), phone: v('phone'), area: v('area'), vehicle: f.vehicle.value,
        vehicleNo: v('vehicleNo'), licence: v('licence'), upi: v('upi'), username: v('username'), password: f.password.value, agree: f.agree.checked });
      f.reset();
      $('#motorFields').hidden = false;
      enter(me);
      scrollTo({ top: 0 });
    } catch (x) {
      err.textContent = x.message;
      err.hidden = false;
    } finally { btn.disabled = false; }
  });

  function showWork(me) {
    $('#waiting').hidden = true;
    $('#signin').hidden = true;
    $('#work').hidden = false;
    $('#tabs').hidden = false;
    $('#me').hidden = false;
    $('#meName').textContent = me.team ? `${me.name || me.user} · ${me.team}` : me.name || me.user;
    load();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden && !$('#sheet').open) load(); }, 30000);
  }
  $('#signinForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const err = $('#signinError');
    err.hidden = true;
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      const me = await api('POST', 'staff/login', { username: f.username.value, password: f.password.value });
      f.password.value = '';
      enter(me);
    } catch (x) {
      err.textContent = x.message;
      err.hidden = false;
    } finally { btn.disabled = false; }
  });
  $('#signOut').addEventListener('click', async () => {
    await api('POST', 'staff/logout').catch(() => {});
    showSignin();
  });

  // ---------- lists ----------
  // Where the rider is (asked once; reused for a minute), so the nearest stores' orders come first.
  let lastPos = null;
  function whereAmI() {
    if (lastPos && Date.now() - lastPos.at < 60000) return Promise.resolve(lastPos);
    if (!navigator.geolocation) return Promise.resolve(null);
    return new Promise(done => {
      navigator.geolocation.getCurrentPosition(p => {
        lastPos = { lat: p.coords.latitude.toFixed(5), lon: p.coords.longitude.toFixed(5), at: Date.now() };
        done(lastPos);
      }, () => done(lastPos), { maximumAge: 60000, timeout: 5000 });
    });
  }

  async function load() {
    try {
      const here = await whereAmI();
      data = await api('GET', `rider/jobs${here ? `?lat=${here.lat}&lon=${here.lon}` : ''}`);
      render();
    } catch (x) {
      if (/being checked|not approved/.test(x.message)) return api('GET', 'staff/session').then(s => (s.signedIn ? enter(s) : showSignin())).catch(() => {});
      if ($('#signin').hidden) toast(x.message);
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#work').hidden) load(); });

  $('#duty').addEventListener('click', async () => {
    const on = data.onDuty === false;
    if (!on && data.mine.length && !confirm('You still have orders to deliver. Go off duty anyway? You keep those orders.')) return;
    try {
      await api('PUT', 'rider/duty', { on });
      toast(on ? 'You are on duty. New orders show in To pick up.' : 'You are off duty. You won\'t see new orders.');
      load();
    } catch (x) { toast(x.message); }
  });

  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    render();
    scrollTo({ top: 0 });
  });

  const mapUrl = a => (a.exact && a.lat != null
    ? `https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lon}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([a.line, a.area, 'Chennai', a.pin].filter(Boolean).join(', '))}`);

  function card(j) {
    const a = j.address;
    const pay = j.toCollect ? `<span class="rd-tag cash">Collect ${money(j.toCollect)}</span>`
      : j.status === 'issue' ? '<span class="rd-tag issue">Problem</span>'
        : `<span class="rd-tag">${j.payment.method === 'cod' ? 'Cash collected' : 'Paid online'}</span>`;
    const notes = [
      j.prefs?.dropOff ? `Drop-off: ${esc(j.prefs.dropOff)}` : '',
      j.prefs?.riderNote ? `Note: ${esc(j.prefs.riderNote)}` : '',
      j.prefs?.cashFor ? `Customer pays with ${money(j.prefs.cashFor)}, so carry ${money(j.prefs.change)} change` : '',
    ].filter(Boolean);
    if (j.slot) notes.unshift(`Deliver ${esc(j.slot.label)}`);
    if (tab === 'done' && j.pay) notes.push(`You earned ${money(j.pay)}`);
    const atStore = tab === 'ready' || (tab === 'mine' && j.status === 'rider_assigned');
    const pick = atStore && j.pickups?.length ? `<p class="rd-pick">Pick up from ${j.pickups.map(p => `<b>${esc(p.name)}</b>${p.km !== null ? ` · ${p.km} km` : ''}${
      p.lat !== null ? ` <a href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}" target="_blank" rel="noopener">Map</a>` : ''}`).join(', ')}</p>` : '';
    const items = pick + `<details class="rd-items"><summary>${j.count} item${j.count === 1 ? '' : 's'} · ${money(j.total)}</summary><ul>${
      j.items.map(i => `<li>${esc(i.name)} × ${i.qty}${i.qtyText ? ` <span>(${esc(i.qtyText)})</span>` : ''}</li>`).join('')}</ul></details>`;
    let actions = '';
    if (tab === 'ready') {
      actions = `<div class="rd-actions"><button type="button" class="rd-btn rd-primary rd-big" data-act="take" data-id="${esc(j.id)}">Take this order</button></div>`;
    } else if (tab === 'mine' && j.status === 'rider_assigned') {
      actions = `<div class="rd-actions">
        <a class="rd-btn" href="tel:+91${esc(j.customer.phone)}">Call</a>
        <button type="button" class="rd-btn rd-primary rd-big" data-act="picked" data-id="${esc(j.id)}">I have picked up the order</button>
      </div>
      <div class="rd-more"><button type="button" data-act="return" data-id="${esc(j.id)}">Give back</button></div>`;
    } else if (tab === 'mine') {
      actions = `<div class="rd-actions">
        <a class="rd-btn" href="tel:+91${esc(j.customer.phone)}">Call</a>
        <a class="rd-btn" href="${esc(mapUrl(a))}" target="_blank" rel="noopener">Map</a>
        <button type="button" class="rd-btn rd-primary rd-big" data-act="deliver" data-id="${esc(j.id)}">Delivered</button>
      </div>
      <div class="rd-more"><button type="button" data-act="problem" data-id="${esc(j.id)}">Can't deliver</button>
        <button type="button" data-act="return" data-id="${esc(j.id)}">Give back to shop</button></div>`;
    }
    const when = tab === 'done' ? `Delivered ${time(j.deliveredAt)}` : tab === 'mine' ? (j.status === 'rider_assigned' ? `Go to the store · taken ${time(j.assignedAt)}` : `Picked up ${time(j.takenAt)}`)
      : `${j.status === 'packed' ? 'Packed' : 'Being packed'} · ordered ${time(j.createdAt)}`;
    return `<article class="rd-card">
      <div class="rd-card-head"><div><div class="rd-id">${esc(j.id)}</div><div class="rd-when">${when}</div></div>${pay}</div>
      <div><div class="rd-who">${esc(j.customer.name)}${tab === 'ready' ? '' : ` · ${esc(j.customer.phone)}`}</div>
        <div class="rd-addr">${tab === 'ready' ? '' : `${esc(a.line)}, `}${esc(a.area)}${a.pin ? ` ${esc(a.pin)}` : ''}</div></div>
      ${j.problem ? `<div class="rd-note issue">${esc(j.problem)}</div>` : ''}
      ${notes.length && tab !== 'done' ? `<div class="rd-note">${notes.join('<br>')}</div>` : ''}
      ${tab === 'mine' && j.toCollect ? `<div class="rd-collect">Collect ${money(j.toCollect)} cash</div>` : ''}
      ${items}${actions}
    </article>`;
  }

  const EMPTY = {
    ready: ['No orders to pick up', 'New orders show here when they are ready. This page refreshes by itself.'],
    mine: ['Nothing on the road', 'Take an order from "To pick up" and it shows here.'],
    done: ['No deliveries yet today', 'Orders you deliver today are listed here.'],
  };
  function render() {
    const on = data.onDuty !== false;
    $('#duty').textContent = on ? 'On duty' : 'Off duty';
    $('#duty').setAttribute('aria-pressed', String(on));
    $('#duty').classList.toggle('on', on);
    $('#nReady').textContent = data.ready.length;
    $('#nMine').textContent = data.mine.length;
    $('#nDone').textContent = data.done.length;
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const toCollect = data.mine.reduce((s, j) => s + j.toCollect, 0);
    $('#summary').innerHTML = tab === 'ready' ? '' : `
      <div class="rd-stat"><b>${data.done.length}</b><span>Delivered today</span></div>
      <div class="rd-stat"><b>${money(data.cash)}</b><span>Cash collected today${toCollect ? ` · ${money(toCollect)} still to collect` : ''}</span></div>
      ${data.cashDue?.orders ? `<div class="rd-stat rd-hand"><b>${money(data.cashDue.amount)}</b><span>Cash to hand in to the shop (${data.cashDue.orders} order${data.cashDue.orders === 1 ? '' : 's'})</span></div>` : ''}
      ${data.rating ? `<div class="rd-stat"><b>★ ${data.rating.avg}</b><span>Customers' rating of your deliveries (${data.rating.count})</span></div>` : ''}
      ${data.earned || data.week?.earned ? `<div class="rd-stat"><b>${money(data.earned || 0)}</b><span>Your pay today · ${money(data.week?.earned || 0)} in 7 days (${data.week?.delivered || 0} deliveries)</span></div>` : ''}
      ${data.pay && (data.pay.earned || data.pay.paid) ? `<div class="rd-stat${data.pay.balance > 0 ? ' rd-hand' : ''}"><b>${money(Math.max(0, data.pay.balance))}</b><span>Pay due to you · ${money(data.pay.paid)} paid so far${data.pay.payouts?.[0] ? ` · last ${money(data.pay.payouts[0].amount)} on ${new Date(data.pay.payouts[0].at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}</span></div>` : ''}
      ${tab === 'done' ? '<a class="rd-csv" href="api/rider/pay.csv">Download my deliveries (30 days)</a>' : ''}`;
    syncLocation();
    renderGeo();
    const list = data[tab];
    $('#list').innerHTML = list.length ? list.map(card).join('')
      : tab === 'ready' && data.onDuty === false ? '<div class="rd-empty"><b>You are off duty</b>Tap “Off duty” at the top to go on duty and see orders to pick up.</div>'
        : `<div class="rd-empty"><b>${EMPTY[tab][0]}</b>${EMPTY[tab][1]}</div>`;
  }

  // ---------- live location: shared while the rider has orders on the way, so customers see them on a map ----------
  let watch = null;
  let lastSent = 0;
  let geoState = 'off'; // off | asking | on | denied | none
  function syncLocation() {
    const need = data.mine.length > 0;
    if (!need && watch !== null) { navigator.geolocation.clearWatch(watch); watch = null; geoState = 'off'; }
    if (!need || watch !== null) return;
    if (!('geolocation' in navigator)) { geoState = 'none'; return; }
    geoState = 'asking';
    watch = navigator.geolocation.watchPosition(pos => {
      geoState = 'on';
      if (Date.now() - lastSent < 15000) return;
      lastSent = Date.now();
      api('POST', 'rider/location', { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy }).catch(() => {});
      renderGeo();
    }, err => { geoState = err.code === 1 ? 'denied' : 'asking'; renderGeo(); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
  }
  function renderGeo() {
    const el = $('#geo');
    if (!el) return;
    const msg = {
      on: ['ok', 'Sharing your live location with your customers'],
      asking: ['', 'Finding your location… allow location access so customers can see you coming'],
      denied: ['bad', 'Location is blocked. Allow location for this site in your browser settings so customers can track you'],
      none: ['bad', 'This phone cannot share its location'],
    }[geoState];
    el.hidden = !msg || tab !== 'mine';
    if (msg) { el.className = `rd-geo ${msg[0]}`; el.textContent = msg[1]; }
  }

  // ---------- actions ----------
  const find = id => [...data.ready, ...data.mine].find(j => j.id === id);
  function sheet(title, html, okText, onOk) {
    const d = $('#sheet');
    $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = html;
    $('#sheetOk').textContent = okText;
    $('#sheetError').hidden = true;
    sheet.onOk = onOk;
    d.showModal();
  }
  $('#sheetCancel').addEventListener('click', () => $('#sheet').close());
  $('#sheetForm').addEventListener('submit', async e => {
    e.preventDefault();
    const ok = $('#sheetOk');
    ok.disabled = true;
    try {
      await sheet.onOk(e.target);
      $('#sheet').close();
    } catch (x) {
      $('#sheetError').textContent = x.message;
      $('#sheetError').hidden = false;
    } finally { ok.disabled = false; }
  });

  $('#list').addEventListener('click', async e => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const j = find(b.dataset.id);
    if (!j) return;
    const act = b.dataset.act;
    if (act === 'take') {
      b.disabled = true;
      try {
        await api('POST', `rider/jobs/${encodeURIComponent(j.id)}/take`);
        toast(`${j.id} is yours. Go to the store and pick it up.`);
        tab = 'mine';
      } catch (x) { toast(x.message); }
      await load();
    } else if (act === 'picked') {
      b.disabled = true;
      try {
        await api('POST', `rider/jobs/${encodeURIComponent(j.id)}/picked-up`);
        toast('Picked up. The customer sees you are on the way.');
      } catch (x) { toast(x.message); }
      await load();
    } else if (act === 'deliver') {
      sheet(`Deliver ${j.id}`, j.toCollect
        ? `<p>Collect <b>${money(j.toCollect)}</b> in cash from ${esc(j.customer.name)}.</p>
           <label class="rd-check"><input type="checkbox" name="cash" required /> I collected ${money(j.toCollect)} cash</label>`
        : `<p>Hand the order to ${esc(j.customer.name)}. It is already paid online.</p>`,
      'Mark delivered', async f => {
        if (j.toCollect && !f.cash.checked) throw new Error('Tick the box once you have the cash');
        await api('POST', `rider/jobs/${encodeURIComponent(j.id)}/delivered`, { cash: Boolean(j.toCollect && f.cash.checked) });
        toast(`${j.id} delivered`);
        await load();
      });
    } else if (act === 'problem') {
      const reasons = ['Customer not answering', 'Wrong address', 'Customer not at home', 'Customer refused the order'];
      sheet(`Problem with ${j.id}`, `<div class="rd-reasons">${reasons.map(r => `<button type="button" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <label>What happened?<textarea name="note" maxlength="200" required></textarea></label>
        <p class="rd-muted">The shop sees this and calls the customer. Keep the order with you until they tell you what to do.</p>`,
      'Tell the shop', async f => {
        await api('POST', `rider/jobs/${encodeURIComponent(j.id)}/problem`, { note: f.note.value });
        toast('The shop has been told');
        await load();
      });
      $('#sheetBody').querySelectorAll('[data-reason]').forEach(r => r.addEventListener('click', () => {
        $('#sheetForm').note.value = r.dataset.reason;
      }));
    } else if (act === 'return') {
      sheet(`Give ${j.id} back?`, '<p>The order goes back to "To pick up" so another rider can take it. Return the bag to the shop.</p>',
        'Give back', async () => {
          await api('POST', `rider/jobs/${encodeURIComponent(j.id)}/return`);
          toast(`${j.id} is back with the shop`);
          await load();
        });
    }
  });

  // ---------- start ----------
  api('GET', 'staff/session').then(s => (s.signedIn ? enter(s) : showSignin())).catch(showSignin);
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
})();
