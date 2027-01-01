// Admin tools like Kripkart's: the dashboard for a period, notifications, search, order export and refunds, a
// customer's page with notes, coupon usage, the stock ledger, two-step sign-in, sign-in history, the admin team
// with chosen areas, and the backup.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');
const I = require('../../server/insights');

let s;
const A = { site: 'admin' };
test.before(async () => {
  s = await startServer();
  await s.login('owner');
  // two orders from one customer, one from another
  for (const [phone, name, qty] of [['9876543210', 'Asha Kumar', 2], ['9876543210', 'Asha Kumar', 1], ['9123456780', 'Ravi Shankar', 3]]) {
    const r = await s.post('/api/orders', orderBody({ customer: { phone, name }, items: [{ id: PICKLE.id, qty }] }));
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
});
test.after(() => s.close());

test('dashboard: figures for 7/30/90 days, compared with the period before, with breakdowns', async () => {
  const r = await s.get('/api/staff/insights?days=7', { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.days, 7);
  assert.equal(r.data.cur.orders, 3);
  assert.equal(r.data.cur.customers, 2);
  assert.equal(r.data.cur.newCustomers, 2);
  assert.equal(r.data.cur.grossSales, 34 * 6);
  assert.equal(r.data.prev.orders, 0);
  assert.equal(r.data.change.orders, null); // nothing to compare with
  assert.equal(r.data.series.length, 7);
  assert.equal(r.data.topProducts[0].id, PICKLE.id);
  assert.equal(r.data.topProducts[0].units, 6);
  assert.deepEqual(r.data.byPayment, [['Cash on delivery', r.data.cur.totalRevenue]]);
  assert.ok(r.data.byCategory.length >= 1);
  assert.equal(r.data.attention.find(a => a.key === 'toPack').n, 3);
  assert.equal((await s.get('/api/staff/insights?days=90', { as: 'owner' })).data.days, 90);
});

test('notifications: new orders, and two-step sign-in until it is on; reading them clears the count', async () => {
  const r = await s.get('/api/staff/notifications', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.ok(r.data.items.some(n => /^New order /.test(n.title)));
  assert.ok(r.data.items.some(n => n.id === 'mfa'));
  await s.post('/api/staff/notifications/seen', {}, { as: 'owner' });
  const after = await s.get('/api/staff/notifications', { as: 'owner' });
  assert.equal(after.data.unread, 1); // only the two-step reminder stays
});

test('search finds orders, customers, products and sellers', async () => {
  const r = await s.get('/api/staff/search?q=asha', { as: 'owner' });
  assert.equal(r.data.orders.length, 2);
  assert.equal(r.data.customers[0].phone, '9876543210');
  assert.equal(r.data.sellers[0].user, 'asha-stores');
  assert.equal((await s.get('/api/staff/search?q=pickle', { as: 'owner' })).data.products[0].id, PICKLE.id);
  assert.equal((await s.get('/api/staff/search?q=a', { as: 'owner' })).data.orders.length, 0);
});

test('orders download as a spreadsheet (CSV), safe from formulas', async () => {
  const r = await s.get('/api/staff/orders/export?days=30', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.headers.get('content-disposition'), /kripfresh-orders-.*\.csv/);
  const lines = r.text.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^order,date,status,customer,phone/);
  assert.match(lines[1], /Ravi Shankar/);
  assert.equal(I.csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
});

test('a refund owed on a cancelled online order is marked paid', async () => {
  const placed = await s.post('/api/orders', orderBody({ payment: 'online' }));
  const id = placed.data.order.id;
  const paid = (await s.post('/api/mock/pay', { orderId: placed.data.payment.orderId })).data;
  assert.equal((await s.post(`/api/orders/${id}/pay/verify`, { token: placed.data.token, ...paid })).status, 200);
  assert.equal((await s.post(`/api/staff/orders/${id}/refunded`, {}, { as: 'owner' })).status, 409);
  const c = await s.post(`/api/staff/orders/${id}/cancel`, { reason: 'Customer asked' }, { as: 'owner' });
  assert.equal(c.data.order.payment.status, 'refund_due');
  const ins = await s.get('/api/staff/insights?days=7', { as: 'owner' });
  assert.equal(ins.data.attention.find(a => a.key === 'refunds').n, 1);
  const r = await s.post(`/api/staff/orders/${id}/refunded`, { ref: 'UPI 123' }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.payment.status, 'refunded');
  assert.equal(r.data.order.payment.refundRef, 'UPI 123');
});

test("a customer's page: orders, totals and private notes", async () => {
  const r = await s.get('/api/staff/customers/9876543210', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.name, 'Asha Kumar');
  assert.ok(r.data.customer.orders >= 2);
  assert.equal(r.data.customer.addresses.length, 1);
  assert.equal((await s.get('/api/staff/customers/9000000000', { as: 'owner' })).status, 404);
  assert.equal((await s.post('/api/staff/customers/9876543210/notes', { text: ' ' }, { as: 'owner' })).status, 400);
  const n = await s.post('/api/staff/customers/9876543210/notes', { text: 'Prefers delivery after 6 pm' }, { as: 'owner' });
  assert.equal(n.data.notes[0].text, 'Prefers delivery after 6 pm');
  assert.equal((await s.get('/api/staff/customers/9876543210', { as: 'owner' })).data.notes.length, 1);
  const gone = await s.post('/api/staff/customers/9876543210/notes', { remove: n.data.notes[0].at }, { as: 'owner' });
  assert.deepEqual(gone.data.notes, []);
});

test('coupon usage: the orders that used a code', async () => {
  await s.put('/api/staff/coupons', { coupons: [{ code: 'TRY5', type: 'flat', value: 5 }] }, { as: 'owner' });
  const o = await s.post('/api/orders', orderBody({ coupon: 'TRY5', customer: { phone: '9988776655', name: 'Meena' } }));
  assert.equal(o.status, 201, JSON.stringify(o.data));
  const r = await s.get('/api/staff/coupons/try5/orders', { as: 'owner' });
  assert.equal(r.data.uses, 1);
  assert.equal(r.data.discount, 5);
  assert.equal(r.data.orders[0].customer, 'Meena');
});

test('stock: adjust with a reason; sales and cancellations are in the ledger; low-stock level', async () => {
  assert.equal((await s.post('/api/staff/stock/adjust', { id: '52', set: -1 }, { as: 'owner' })).status, 400);
  const a = await s.post('/api/staff/stock/adjust', { id: '52', set: 10, reason: 'Received from supplier', note: 'Koyambedu' }, { as: 'owner' });
  assert.equal(a.data.stock, 10);
  const sold = await s.post('/api/orders', orderBody({ items: [{ id: '52', qty: 3 }] }));
  await s.post(`/api/staff/orders/${sold.data.order.id}/cancel`, {}, { as: 'owner' });
  await s.post('/api/staff/stock/adjust', { id: '52', change: -2, reason: 'Damaged or expired' }, { as: 'owner' });
  const l = await s.get('/api/staff/stock/ledger?id=52', { as: 'owner' });
  assert.deepEqual(l.data.entries.map(e => [e.reason, e.before, e.after]), [
    ['Damaged or expired', 10, 8], ['Order cancelled', 7, 10], ['Sold', 10, 7], ['Received from supplier: Koyambedu', null, 10]]);
  assert.equal(l.data.entries[2].order, sold.data.order.id);
  assert.equal((await s.put('/api/staff/stock/threshold', { lowStock: 9 }, { as: 'owner' })).data.lowStock, 9);
  const lv = await s.get('/api/staff/stock/levels', { as: 'owner' });
  assert.deepEqual(lv.data.products.map(p => [p.id, p.stock, p.low]), [['52', 8, true]]);
});

test('two-step sign-in: set up with an authenticator code, then needed at sign-in; history records each try', async () => {
  const start = await s.post('/api/staff/security/mfa/start', {}, { as: 'owner' });
  assert.match(start.data.url, /^otpauth:\/\/totp\/.*secret=[A-Z2-7]+/);
  const secret = start.data.secret.replace(/ /g, '');
  assert.equal((await s.post('/api/staff/security/mfa/confirm', { code: '000000' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/security/mfa/confirm', { code: I.totp(secret) }, { as: 'owner' })).data.mfa, true);

  const first = await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1' }, A);
  assert.deepEqual(first.data, { needCode: true });
  assert.equal(first.headers.get('set-cookie'), null);
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1', code: '123456' }, A)).status, 401);
  const ok = await s.call('POST', '/api/staff/login', { username: 'owner', password: 'owner-pass-1', code: I.totp(secret) }, { as: 'owner' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.mfa, true);

  const sec = await s.get('/api/staff/security', { as: 'owner' });
  assert.equal(sec.data.mfa, true);
  assert.deepEqual(sec.data.logins.slice(0, 2).map(e => e.outcome), ['success', 'wrong_code']);
  assert.equal((await s.post('/api/staff/security/mfa/off', { password: 'nope' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/security/mfa/off', { password: 'owner-pass-1' }, { as: 'owner' })).data.mfa, false);
});

test('admin team: a member opens only the areas the owner ticked; the team and backup stay owner-only', async () => {
  assert.equal((await s.post('/api/staff/team', { username: 'mona', password: 'mona-pass-1', perms: [] }, { as: 'owner' })).status, 400);
  const t = await s.post('/api/staff/team', { username: 'mona', name: 'Mona', password: 'mona-pass-1', perms: ['orders', 'customers', 'bogus'] }, { as: 'owner' });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  assert.deepEqual(t.data.members.find(m => m.user === 'mona').perms, ['orders', 'customers']);
  const users = await s.get('/api/staff/users', { as: 'owner' });
  assert.ok(!users.data.users.some(u => u.user === 'mona'), 'team members are not listed with sellers and shop staff');

  const M = { as: 'mona', site: 'admin' };
  const login = await s.call('POST', '/api/staff/login', { username: 'mona', password: 'mona-pass-1' }, M);
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.deepEqual(login.data.perms, ['orders', 'customers']);
  assert.equal((await s.get('/api/staff/customers', M)).status, 200);
  assert.equal((await s.get('/api/staff/orders?view=all', M)).status, 200);
  assert.equal((await s.get('/api/staff/products', M)).status, 403);
  assert.equal((await s.get('/api/staff/insights', M)).status, 403);
  assert.equal((await s.get('/api/staff/audit', M)).status, 403);
  assert.equal((await s.get('/api/staff/team', M)).status, 403);
  assert.equal((await s.get('/api/staff/backup', M)).status, 403);
  assert.equal((await s.put('/api/staff/settings', {}, M)).status, 403);
  const found = await s.get('/api/staff/search?q=pickle', M);
  assert.deepEqual(found.data.products, [], 'search shows only what the member may open');
  assert.equal((await s.get('/api/staff/notifications', M)).status, 200);
  // a member cannot sign in to the vendor portal
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'mona', password: 'mona-pass-1' }, { site: 'vendor' })).status, 401);

  // the owner widens Mona's areas; it applies at once
  await s.put('/api/staff/team/mona', { perms: ['orders', 'customers', 'products'] }, { as: 'owner' });
  assert.equal((await s.get('/api/staff/products', M)).status, 200);
  await s.del('/api/staff/team/mona', { as: 'owner' });
  assert.equal((await s.get('/api/staff/customers', M)).status, 401);
});

test('backup: everything as one file, without passwords or two-step secrets', async () => {
  const r = await s.get('/api/staff/backup', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /kripfresh-backup-/);
  assert.ok(r.data.orders.length >= 5 && r.data.products.length >= 10);
  assert.ok(r.data.accounts.owner);
  assert.doesNotMatch(r.text, /"(hash|salt|mfaPending)"/);
});

test('while cash on delivery is paused, the shop takes online payment only, whatever the switch says', async () => {
  process.env.KRIP_COD_PAUSED = '1';
  const p = await startServer();
  try {
    assert.equal((await p.get('/api/config')).data.payments.cod, false);
    const cod = await p.post('/api/orders', orderBody({ payment: 'cod' }));
    assert.equal(cod.status, 400);
    assert.match(cod.data.error, /Cash on delivery is not available/);
  } finally {
    process.env.KRIP_COD_PAUSED = '0';
    await p.close();
  }
});

test('cash on delivery can be turned off: the shop offers online payment only', async () => {
  assert.equal((await s.get('/api/config')).data.payments.cod, true);
  const off = await s.put('/api/staff/settings', { cod: false }, { as: 'owner' });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  assert.equal(off.data.settings.cod, false);
  assert.equal((await s.get('/api/config')).data.payments.cod, false);
  const cod = await s.post('/api/orders', orderBody({ payment: 'cod' }));
  assert.equal(cod.status, 400);
  assert.match(cod.data.error, /Cash on delivery is not available/);
  assert.equal((await s.post('/api/orders', orderBody({ payment: 'online' }))).status, 201);
  // saving other settings keeps it off; turning it back on works
  assert.equal((await s.put('/api/staff/settings', { sellerFees: { small: 1000 } }, { as: 'owner' })).data.settings.cod, false);
  assert.equal((await s.put('/api/staff/settings', { cod: true }, { as: 'owner' })).data.settings.cod, true);
  assert.equal((await s.post('/api/orders', orderBody({ payment: 'cod' }))).status, 201);
});
