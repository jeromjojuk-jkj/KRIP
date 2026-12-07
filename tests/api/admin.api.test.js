// Admin tools: coupons and festival offers at checkout, offer tiles and store details in the shop, customers,
// CSV product import, the audit log, the dashboard, system health and the roadmap.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, MUGALIVAKKAM, PICKLE } = require('./helpers');
const { todayIST } = require('../../server/offers');

let s;
test.before(async () => { s = await startServer(); await s.login('owner'); });
test.after(() => s.close());

const day = n => todayIST(Date.now() + n * 864e5);

test('only the admin can change marketing settings', async () => {
  assert.equal((await s.put('/api/staff/coupons', { coupons: [] }, { site: 'admin' })).status, 401);
  await s.login('shop');
  assert.equal((await s.put('/api/staff/coupons', { coupons: [] }, { as: 'shop', site: 'vendor' })).status, 404);
  const bad = await s.put('/api/staff/coupons', { coupons: [{ code: 'x', value: 10 }] }, { as: 'owner' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /3 to 20/);
});

test('a coupon code takes money off; minimum order, usage limit and once per customer are enforced', async () => {
  const r = await s.put('/api/staff/coupons', { coupons: [
    { code: 'save10', type: 'percent', value: 10, maxDiscount: 5, minOrder: 50, oncePerCustomer: true },
    { code: 'FLAT20', type: 'flat', value: 20, usageLimit: 1 },
    { code: 'OLD', type: 'flat', value: 5, endsOn: day(-1) },
  ] }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.coupons[0].code, 'SAVE10');

  // Quote: ₹68 of pickle powder; 10% would be ₹6.80, capped at ₹5.
  const q = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 2 }], coupon: 'save10' });
  assert.equal(q.data.discount.coupon.amount, 5);
  assert.equal(q.data.discount.total, 5);
  const small = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 1 }], coupon: 'SAVE10' });
  assert.match(small.data.couponError, /₹50 or more/);
  const old = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 2 }], coupon: 'OLD' });
  assert.match(old.data.couponError, /expired/);
  const none = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 2 }], coupon: 'NOPE' });
  assert.match(none.data.couponError, /not a valid coupon/);

  // Order: 68 − 5 + 30.90 delivery.
  const o = await s.post('/api/orders', orderBody({ coupon: 'SAVE10', expectedTotal: 93.9 }));
  assert.equal(o.status, 201, JSON.stringify(o.data));
  assert.equal(o.data.order.total, 93.9);
  assert.deepEqual(o.data.order.discount, { total: 5, festival: null, coupon: { code: 'SAVE10', amount: 5 } });
  const again = await s.post('/api/orders', orderBody({ coupon: 'SAVE10' }));
  assert.equal(again.status, 400);
  assert.match(again.data.error, /already used/);

  assert.equal((await s.post('/api/orders', orderBody({ coupon: 'FLAT20', customer: { phone: '9000000001', name: 'Ravi' } }))).status, 201);
  const used = await s.post('/api/orders', orderBody({ coupon: 'FLAT20', customer: { phone: '9000000002', name: 'Mala' } }));
  assert.match(used.data.error, /fully used/);
  const m = (await s.get('/api/staff/marketing', { as: 'owner' })).data;
  assert.deepEqual(m.coupons.map(c => [c.code, c.uses]), [['SAVE10', 1], ['FLAT20', 1], ['OLD', 0]]);
  // Codes stay private: the shop only learns that coupons exist.
  const cfg = await s.get('/api/config');
  assert.equal(cfg.data.coupons, true);
  assert.doesNotMatch(cfg.text, /SAVE10/);
});

test('a festival offer runs between its dates and adds up with a coupon; item changes recompute it', async () => {
  await s.put('/api/staff/coupons', { coupons: [{ code: 'EXTRA', type: 'flat', value: 3 }] }, { as: 'owner' });
  const r = await s.put('/api/staff/festivals', { festivals: [
    { name: 'Diwali Dhamaka', pct: 10, startsOn: day(-1), endsOn: day(2), banner: '10% off everything' },
    { name: 'Pongal', pct: 50, startsOn: day(30), endsOn: day(33) },
  ] }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const cfg = (await s.get('/api/config')).data;
  assert.equal(cfg.festival.name, 'Diwali Dhamaka');

  const o = await s.post('/api/orders', orderBody({ coupon: 'EXTRA', customer: { phone: '9000000003', name: 'Kala' }, items: [{ id: PICKLE.id, qty: 4 }] }));
  assert.equal(o.status, 201, JSON.stringify(o.data));
  // 136 − 13.60 festival − 3 coupon + 30.90
  assert.equal(o.data.order.discount.total, 16.6);
  assert.equal(o.data.order.total, 150.3);

  await s.login('shop');
  const e = await s.post(`/api/staff/orders/${o.data.order.id}/items`, { id: PICKLE.id, qty: 2 }, { as: 'shop' });
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal(e.data.order.discount.total, 9.8); // 6.80 + 3
  assert.equal(e.data.order.total, 89.1);

  const rep = (await s.get('/api/staff/report?days=1', { as: 'owner' })).data;
  assert.ok(rep.discounts >= 9.8);
  await s.put('/api/staff/festivals', { festivals: [] }, { as: 'owner' });
  assert.equal((await s.get('/api/config')).data.festival, null);
});

test('offer tiles and store details show in the shop', async () => {
  const bad = await s.put('/api/staff/tiles', { tiles: [{ title: 'Fresh', tab: 'nowhere' }] }, { as: 'owner' });
  assert.equal(bad.status, 400);
  const ok = await s.put('/api/staff/tiles', { tiles: [{ title: 'Fresh veggies', sub: 'Up to 20% off', tab: 'veg', badge: 'NEW' },
    { title: 'Hidden', tab: 'offers', active: false }] }, { as: 'owner' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const st = await s.put('/api/staff/storefront', { storefront: { phone: '98765 43210', email: 'hi@example.com', instagram: 'http://x' } }, { as: 'owner' });
  assert.equal(st.status, 400);
  await s.put('/api/staff/storefront', { storefront: { phone: '98765 43210', announcement: 'Open on Sunday', hours: '7 am to 10 pm' } }, { as: 'owner' });
  const cfg = (await s.get('/api/config')).data;
  assert.deepEqual(cfg.tiles.map(t => t.title), ['Fresh veggies']);
  assert.equal(cfg.storefront.announcement, 'Open on Sunday');
});

test('the shop text (banner, bottom bar, help page, FAQ, policies) is edited in the admin and sent to the shop', async () => {
  const def = (await s.get('/api/config')).data.content;
  assert.equal(def.help.title, 'How can we help you?');
  assert.ok(def.help.faqs.length >= 5 && def.policies.length >= 5);
  assert.equal((await s.put('/api/staff/content', { content: { nav: { help: '' } } }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/content', { content: { help: { faqs: [{ q: 'Only a question' }] } } }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/content', { content: {} }, { as: 'shop', site: 'vendor' })).status, 404);
  const ok = await s.put('/api/staff/content', { content: {
    banner: { headline: 'Diwali\nspecials', cta: 'Shop now' }, nav: { offers: 'Offers' }, sections: { steal: false },
    help: { title: 'Need a hand?', showSuggest: false, faqs: [{ q: 'Do you deliver on Sunday?', a: 'Yes, 7 am to 10 pm.' }] },
    policies: [{ title: 'Returns', text: 'Tell us within a day.' }],
  } }, { as: 'owner' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.content.help.title, 'Need a hand?');
  const c = (await s.get('/api/config')).data.content;
  assert.equal(c.banner.headline, 'Diwali\nspecials');
  assert.equal(c.nav.offers, 'Offers');
  assert.equal(c.nav.home, 'Home');
  assert.equal(c.sections.steal, false);
  assert.equal(c.help.showSuggest, false);
  assert.deepEqual(c.help.faqs, [{ q: 'Do you deliver on Sunday?', a: 'Yes, 7 am to 10 pm.' }]);
  assert.deepEqual(c.policies.map(p => p.title), ['Returns']);
  const log = (await s.get('/api/staff/audit', { as: 'owner' })).data;
  assert.ok(JSON.stringify(log).includes('Changed the shop text'));
  // back to the original words
  await s.put('/api/staff/content', { content: {} }, { as: 'owner' });
  assert.equal((await s.get('/api/config')).data.content.help.title, 'How can we help you?');
});

test('customers are listed from their orders', async () => {
  const r = await s.get('/api/staff/customers', { as: 'owner' });
  assert.equal(r.status, 200);
  const asha = r.data.customers.find(c => c.phone === '9876543210');
  assert.ok(asha && asha.orders >= 1 && asha.spent > 0);
  assert.ok(r.data.total >= 3);
});

test('CSV import adds new shop products and updates existing ones; bad rows are reported', async () => {
  const r = await s.post('/api/staff/products/import', { rows: [
    { name: 'Idli Rice 1kg', category: 'staples', price: '62', mrp: '70', size: '1 kg', stock: '40', image: 'https://example.com/idli.jpg' },
    { name: 'Plain Curd 500g', category: 'Dairy, Bread & Eggs', price: '35', size: '500 g' },
    { name: 'Broken', category: 'nowhere', price: '10' },
    { name: 'No price', category: 'staples' },
  ] }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 2);
  assert.equal(r.data.noPhoto, 1);
  assert.deepEqual(r.data.errors.map(e => e.row), [4, 5]);
  const again = await s.post('/api/staff/products/import', { rows: [{ name: 'idli rice 1kg', price: '58', stock: '' }] }, { as: 'owner' });
  assert.equal(again.data.updated, 1);
  const p = (await s.app.store.listProducts()).find(x => x.name === 'Idli Rice 1kg');
  assert.equal(p.price, 58);
  assert.equal(p.stock, null);
  assert.ok([...s.app.catalog.products.values()].some(x => x.name === 'Idli Rice 1kg'), 'in the shop');
});

test('the audit log records who changed what', async () => {
  const r = await s.get('/api/staff/audit', { as: 'owner' });
  assert.equal(r.status, 200);
  const what = r.data.entries.map(e => e.what);
  assert.ok(what.includes('Changed coupons'));
  assert.ok(what.includes('Imported products from a CSV file'));
  assert.ok(what.includes('Signed in'));
  assert.ok(what.some(w => /^Changed items in order /.test(w)));
  assert.ok(r.data.entries.every(e => e.user && e.at));
});

test('dashboard, system health and roadmap', async () => {
  const d = (await s.get('/api/staff/dashboard', { as: 'owner' })).data;
  assert.ok(d.today.orders >= 1);
  assert.equal(d.days.length, 7);
  assert.ok(d.recentOrders.length >= 1);
  const h = await s.get('/api/staff/health', { as: 'owner' });
  assert.equal(h.status, 200);
  assert.equal(h.data.checks[0].name, 'Database');
  assert.equal(h.data.checks[0].ok, true);
  const rm = await s.put('/api/staff/roadmap', { roadmap: [{ title: 'WhatsApp order updates', status: 'doing' }, { title: 'x' }] }, { as: 'owner' });
  assert.equal(rm.status, 400);
  const ok = await s.put('/api/staff/roadmap', { roadmap: [{ title: 'WhatsApp order updates', status: 'doing' }] }, { as: 'owner' });
  assert.equal(ok.data.roadmap[0].status, 'doing');
});
