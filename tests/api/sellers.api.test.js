// Sellers: registration with a one-time fee, their own products (with a photo), stock, earnings and payouts,
// and only their part of each order.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { startServer, orderBody, PICKLE, SEED } = require('./helpers');

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 7)]).toString('base64');
const signup = over => ({ shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '98765 43210', username: 'ravi', password: 'ravi-pass-1', agree: true, ...over });
/** Pays the seller registration fee through the test gateway, the way the seller portal does. */
async function payFee(s, as = 'ravi') {
  await s.login('owner');
  assert.equal((await s.post(`/api/staff/sellers/${as}/size`, { size: 'large' }, { as: 'owner' })).status, 200, 'the owner sets the store size first');
  const { payment } = (await s.post('/api/seller/fee/pay', {}, { as })).data;
  const signed = (await s.post('/api/mock/pay', { orderId: payment.orderId }, { site: 'vendor' })).data;
  const r = await s.post('/api/seller/fee/verify', signed, { as });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.fee;
}
/** A seller who registered and paid. */
async function register(s, over = {}, as = over.username || 'ravi') {
  const r = await s.call('POST', '/api/seller/signup', signup(over), { as });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await payFee(s, as);
}
/** The admin approves every waiting seller and listing (new sellers and their products wait for review). */
async function approveAll(s) {
  await s.login('owner');
  for (const u of (await s.get('/api/staff/users', { as: 'owner' })).data.users) {
    if (u.seller && u.status === 'pending') await s.post(`/api/staff/sellers/${u.user}/status`, { status: 'approved' }, { as: 'owner' });
  }
  for (const p of (await s.get('/api/staff/listings/review', { as: 'owner' })).data.products) {
    await s.post(`/api/staff/products/${p.id}/review`, { decision: 'approved' }, { as: 'owner' });
  }
}
const oil = over => ({ name: 'Groundnut Oil 1L', dept: 'staples', price: 180, mrp: 200, size: '1 L', image: WEBP, type: 'image/webp', ...over });
const shopCatalog = async s => {
  const sandbox = { window: {} };
  vm.runInNewContext((await s.get('/data/products.js')).text, sandbox);
  return JSON.parse(JSON.stringify(sandbox.window.KRIP_CATALOG.products));
};

test('a seller registers, the owner sets the store size, the seller pays that fee, lists a product with a photo and it appears in the shop', async t => {
  const s = await startServer();
  t.after(() => s.close());

  const bad = async (over, status, msg) => {
    const r = await s.call('POST', '/api/seller/signup', signup(over), { as: 'nobody' });
    assert.equal(r.status, status, JSON.stringify(over));
    assert.match(r.data.error, msg);
  };
  await bad({ shopName: 'x' }, 400, /shop name/);
  await bad({ phone: '12345' }, 400, /mobile/);
  await bad({ password: 'short' }, 400, /8 characters/);
  await bad({ agree: false }, 400, /terms/);
  await bad({ email: 'not-an-email' }, 400, /email/);
  await bad({ username: 'shop' }, 409, /taken/);
  assert.equal((await s.call('POST', '/api/seller/signup', signup(), { site: 'shop' })).status, 404, 'sign-up is on the seller portal');

  const r = await s.call('POST', '/api/seller/signup', signup(), { as: 'ravi' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.shopName, 'Ravi Stores');
  assert.deepEqual(r.data.fee, { status: 'due', amount: null, size: null, sizeLabel: null, sizeFees: { small: 1000, medium: 2500, large: 5000 } }, 'the fee waits for the store size');
  const me = (await s.get('/api/staff/me', { as: 'ravi' })).data;
  assert.equal(me.role, 'seller', 'signed in straight away');
  assert.equal(me.fee.status, 'due');
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, { site: 'admin' })).status, 401);

  // Nothing can be listed until the fee is paid.
  const early = await s.post('/api/seller/products', oil(), { as: 'ravi' });
  assert.equal(early.status, 402);
  assert.match(early.data.error, /sets your registration fee after checking your store/);
  assert.equal((await s.post('/api/seller/fee/pay', {}, { as: 'ravi' })).status, 409, 'nothing to pay before the size is set');
  // The owner checks the store and sets its size, which sets the fee.
  await s.login('owner');
  assert.equal((await s.post('/api/staff/sellers/ravi/size', { size: 'huge' }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/sellers/ravi/size', { size: 'medium' }, { as: 'ravi' })).status, 404, 'only the owner, from the admin portal');
  const sized = await s.post('/api/staff/sellers/ravi/size', { size: 'medium' }, { as: 'owner' });
  assert.equal(sized.status, 200);
  assert.deepEqual([sized.data.users.find(u => u.user === 'ravi').fee.amount, sized.data.users.find(u => u.user === 'ravi').fee.sizeLabel], [2500, 'Medium']);
  assert.match((await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.error, /₹2,500 registration fee/);
  const { payment } = (await s.post('/api/seller/fee/pay', {}, { as: 'ravi' })).data;
  assert.equal(payment.amountPaise, 250000);
  const forged = await s.post('/api/seller/fee/verify', { razorpay_order_id: payment.orderId, razorpay_payment_id: 'pay_x', razorpay_signature: 'bad' }, { as: 'ravi' });
  assert.equal(forged.status, 400, 'a made-up payment is refused');
  const signed = (await s.post('/api/mock/pay', { orderId: payment.orderId }, { site: 'vendor' })).data;
  const paid = await s.post('/api/seller/fee/verify', signed, { as: 'ravi' });
  assert.equal(paid.status, 200);
  assert.deepEqual([paid.data.fee.status, paid.data.fee.amount, paid.data.fee.via], ['paid', 2500, 'checkout']);
  assert.equal((await s.post('/api/seller/fee/pay', {}, { as: 'ravi' })).status, 409, 'not twice');

  // A photo is required.
  const noPhoto = await s.post('/api/seller/products', oil({ image: undefined }), { as: 'ravi' });
  assert.equal(noPhoto.status, 400);
  assert.match(noPhoto.data.error, /photo/);
  assert.equal((await s.post('/api/seller/products', oil({ mrp: 100 }), { as: 'ravi' })).status, 400, 'MRP below price');
  assert.equal((await s.post('/api/seller/products', oil({ dept: 'nope' }), { as: 'ravi' })).status, 400);

  const made = await s.post('/api/seller/products', oil(), { as: 'ravi' });
  await approveAll(s);
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const id = made.data.product.id;
  const listed = (await shopCatalog(s)).find(p => p[0] === id);
  assert.deepEqual(listed.slice(1, 6), ['Groundnut Oil 1L', listed[2], 180, 200, '1 L']);
  assert.match(listed[6], new RegExp(`^api/photos/${id}\\?v=[0-9a-f]{8}$`));
  assert.equal(listed[8], '', 'customers are not told who sells it');
  assert.equal((await s.call('GET', '/' + listed[6])).status, 200, 'the photo is served');

  // Edit, stock, then delete.
  const edited = await s.put(`/api/seller/products/${id}`, { price: 170 }, { as: 'ravi' });
  assert.equal(edited.data.product.price, 170);
  assert.equal(edited.data.product.photo, made.data.product.photo, 'photo kept when not sent');
  assert.equal((await s.put('/api/staff/stock', { id, inStock: false }, { as: 'ravi' })).status, 200);
  assert.deepEqual((await s.get('/api/stock')).data.outOfStock, [id]);
  assert.equal((await s.put('/api/staff/stock', { id: PICKLE.id, inStock: false }, { as: 'ravi' })).status, 404, "not another seller's product");
  assert.equal((await s.del(`/api/seller/products/${PICKLE.id}`, { as: 'ravi' })).status, 404);
  assert.equal((await s.del(`/api/seller/products/${id}`, { as: 'ravi' })).status, 200);
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false);
});

test('a seller sees only their own lines of an order, and the customer only while it is open; the shop sees who sold what', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const { id } = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product;
  await approveAll(s);
  const order = await s.post('/api/orders', orderBody({ items: [{ id, qty: 1 }, { id: PICKLE.id, qty: 2 }] }));
  assert.equal(order.status, 201, JSON.stringify(order.data));

  for (const path of ['/api/staff/orders', `/api/staff/orders/${order.data.order.id}`, '/api/staff/users', '/api/staff/products']) {
    const r = await s.get(path, { as: 'ravi' });
    assert.ok([403, 404].includes(r.status), `${path} → ${r.status}`);
  }
  const mine = (await s.get('/api/seller/orders', { as: 'ravi' })).data.orders;
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].items.map(i => i.name), ['Groundnut Oil 1L']);
  assert.equal(mine[0].total, 180);
  // where to send it (sellers may send their own delivery), while the order is open
  assert.equal(mine[0].customer.phone, '9876543210');
  assert.match(mine[0].address.line, /Cross Street/);
  assert.equal(mine[0].soleSeller, false, 'the order has the shop\'s items too');
  const dash = (await s.get('/api/seller/dashboard', { as: 'ravi' })).data;
  assert.equal(JSON.stringify(dash).includes('Cross Street'), false, 'not on the dashboard');

  const ready = await s.post(`/api/seller/orders/${order.data.order.id}/ready`, {}, { as: 'ravi' });
  assert.equal(ready.status, 200);
  assert.ok(ready.data.order.ready);

  await s.login('owner');
  const staffView = (await s.get(`/api/staff/orders/${order.data.order.id}`, { as: 'owner' })).data.order;
  assert.deepEqual(staffView.items.map(i => [i.sellerName, i.ready]), [['Ravi Stores', true], ['Asha Stores', false]]);

  // The admin sees every seller, and removing one takes their products off the shop.
  const users = (await s.get('/api/staff/users', { as: 'owner' })).data.users;
  const ravi = users.find(u => u.user === 'ravi');
  assert.deepEqual([ravi.seller, ravi.shopName, ravi.name, ravi.phone, ravi.products, ravi.fee.status, ravi.money.pending, ravi.money.earned],
    [true, 'Ravi Stores', 'Ravi Kumar', '9876543210', 1, 'paid', 180, 0]);
  assert.equal(JSON.stringify(ravi).includes('hash'), false, 'no password data');
  assert.equal((await s.del('/api/staff/users/ravi', { as: 'owner' })).status, 200);
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false);
  assert.equal((await s.get('/api/seller/orders', { as: 'ravi' })).status, 401, 'signed out');
});

test('stock quantity: orders take it off, cancelling puts it back, and nobody can buy more than is left', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const { id } = (await s.post('/api/seller/products', oil({ stock: 3 }), { as: 'ravi' })).data.product;
  await approveAll(s);
  assert.equal((await shopCatalog(s)).find(p => p[0] === id)[9], 3, 'the shop knows how many are left');

  const tooMany = await s.post('/api/orders', orderBody({ items: [{ id, qty: 4 }] }));
  assert.equal(tooMany.status, 409);
  assert.match(tooMany.data.error, /only 3 of Groundnut Oil 1L left/);
  const order = await s.post('/api/orders', orderBody({ items: [{ id, qty: 3 }] }));
  assert.equal(order.status, 201, JSON.stringify(order.data));
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].stock, 0);
  assert.ok((await s.get('/api/stock')).data.outOfStock.includes(id), 'sold out');

  const cancel = await s.post(`/api/orders/${order.data.order.id}/cancel`, { token: order.data.token });
  assert.equal(cancel.status, 200);
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].stock, 3, 'back in stock');
  assert.equal((await s.put(`/api/seller/products/${id}`, { stock: '' }, { as: 'ravi' })).data.product.stock, null, 'empty = not counted');
  assert.equal((await s.put(`/api/seller/products/${id}`, { stock: -1 }, { as: 'ravi' })).status, 400);
});

test("the admin adds shop products and can change any seller's price, size and stock", async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const { id } = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product;
  await approveAll(s);
  await s.login('owner');
  const r = await s.put(`/api/staff/products/${id}`, { price: 175, mrp: 199, size: '1 litre', stock: 12 }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.product.price, r.data.product.mrp, r.data.product.size, r.data.product.stock, r.data.product.seller], [175, 199, '1 litre', 12, 'ravi']);
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].price, 175, 'the seller sees the change');

  const own = await s.post('/api/staff/products', oil({ name: 'Kripfresh Ghee 500ml', dept: 'dairy', price: 320, mrp: 350 }), { as: 'owner' });
  assert.equal(own.status, 201, JSON.stringify(own.data));
  assert.equal(own.data.product.sellerName, 'Kripfresh');
  assert.equal((await s.put(`/api/staff/products/${id}`, { price: 1 }, { as: 'ravi' })).status, 404, 'admin route is not on the seller portal');
  assert.equal((await s.put(`/api/seller/products/${own.data.product.id}`, { price: 1 }, { as: 'ravi' })).status, 404, "a seller can't change others' products");
  assert.equal((await s.get('/api/staff/products', { as: 'owner' })).data.products.length, SEED.length + 2, 'seeded + 2 new');
});

test('a new shop starts with the demo products, once', async t => {
  const s = await startServer({ KRIP_DEMO_PRODUCTS: '1' });
  t.after(() => s.close());
  const list = await shopCatalog(s);
  const demo = require('../../data/demo-products.json').products;
  assert.equal(list.length, demo.length + SEED.length); // + the test seller's products
  const first = list.find(p => p[0] === demo[0].id);
  assert.deepEqual([first[1], first[6], first[8]], [demo[0].name, demo[0].img, '']);
  await s.login('owner');
  assert.equal((await s.del(`/api/staff/products/${demo[0].id}`, { as: 'owner' })).status, 200);
  assert.equal((await shopCatalog(s)).some(p => p[0] === demo[0].id), false, 'the admin can remove a demo product');
});

test('the shop carries the seller page and the seller portal, so the footer links work without a separate address', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const page = await s.call('GET', '/seller', undefined, { site: 'shop' });
  assert.equal(page.status, 200);
  assert.match(page.text, /Sell your products on Kripfresh/);
  assert.match(page.text, /href="\/seller\/portal\/#signup"/);
  assert.deepEqual((await s.call('GET', '/api/seller/info', undefined, { site: 'shop' })).data, { fees: { small: 1000, medium: 2500, large: 5000 }, commission: { lowPct: 0, limit: 100, highPct: 0, none: true, range: '0%', rule: 'no commission' }, onlinePayment: true });

  const redirect = await fetch(s.base + '/seller/portal', { redirect: 'manual' });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), '/seller/portal/');
  const portal = await fetch(s.base + '/seller/portal/');
  assert.match(await portal.text(), /Seller portal/);
  assert.equal(portal.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal((await fetch(s.base + '/seller/portal/portal.js')).status, 200);
  assert.equal((await fetch(s.base + '/seller/portal/admin.html')).status, 404, 'only the seller portal is carried');
  assert.equal((await fetch(s.base + '/seller/portal/api/staff/settings')).status, 404, 'no admin routes');

  // Register, pay and sign in through the shop's address.
  const post = async (path, body, cookie) => {
    const res = await fetch(s.base + '/seller/portal' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie };
  };
  const made = await post('/api/seller/signup', signup());
  assert.equal(made.status, 201, JSON.stringify(made.data));
  await s.login('owner');
  await s.post('/api/staff/sellers/ravi/size', { size: 'small' }, { as: 'owner' });
  const pay = await post('/api/seller/fee/pay', {}, made.cookie);
  const signed = await post('/api/mock/pay', { orderId: pay.data.payment.orderId });
  assert.equal((await post('/api/seller/fee/verify', signed.data, made.cookie)).data.fee.status, 'paid');
  const login = await post('/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' });
  assert.equal(login.status, 200);
  const me = await (await fetch(s.base + '/seller/portal/api/staff/me', { headers: { cookie: login.cookie } })).json();
  assert.equal(me.fee.status, 'paid');
  const foreign = await fetch(s.base + '/seller/portal/api/seller/products', { method: 'POST', headers: { 'content-type': 'application/json', cookie: login.cookie, origin: 'https://evil.example' }, body: '{}' });
  assert.equal(foreign.status, 403, 'changes only from the portal itself');
});

test('seller account: dashboard, profile and payout details, earnings with no commission, payouts, password', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const { id } = (await s.post('/api/seller/products', oil({ stock: 4 }), { as: 'ravi' })).data.product;
  await approveAll(s);
  const o1 = (await s.post('/api/orders', orderBody({ items: [{ id, qty: 2 }, { id: PICKLE.id, qty: 1 }] }))).data.order;
  await s.post('/api/orders', orderBody({ items: [{ id, qty: 1 }] }));

  let d = (await s.get('/api/seller/dashboard', { as: 'ravi' })).data;
  assert.deepEqual(d.stats, { products: 1, live: 1, outOfStock: 0, ordersToday: 2, toPrepare: 2, salesMonth: 540 });
  assert.deepEqual(d.lowStock, [{ id, name: 'Groundnut Oil 1L', stock: 1, kg: false }]);
  assert.equal(d.recent.length, 2);
  assert.deepEqual([d.money.earned, d.money.pending, d.money.commission], [0, 540, 0]);

  // Profile and payout details, checked.
  const bad = async (body, msg) => {
    const r = await s.put('/api/seller/profile', body, { as: 'ravi' });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.data.error, msg);
  };
  await bad({ pin: '12' }, /PIN/);
  await bad({ gstin: 'ABC' }, /GSTIN/);
  await bad({ payout: { ifsc: 'XYZ' } }, /IFSC/);
  await bad({ payout: { upi: 'nope' } }, /UPI/);
  const saved = await s.put('/api/seller/profile', { shopName: 'Ravi Fresh Stores', address: '4, Bazaar Road, Manapakkam', pin: '600125',
    gstin: '33abcde1234f1z5', payout: { upi: 'ravi@okaxis', holder: 'Ravi Kumar', bank: 'SBI', account: '1234 5678 9012', ifsc: 'sbin0001234' } }, { as: 'ravi' });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.account.gstin, '33ABCDE1234F1Z5');
  assert.deepEqual(saved.data.account.payout, { upi: 'ravi@okaxis', holder: 'Ravi Kumar', bank: 'SBI', account: '123456789012', ifsc: 'SBIN0001234' });
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products.find(p => p.id === id).sellerName, 'Ravi Fresh Stores', 'the new shop name is saved on the products');

  // Delivered: the full item price is earned (no commission). The admin records a payout.
  await s.login('owner');
  const delivered = await s.app.store.getOrder(o1.id); // (dispatch and tracking are covered in dispatch-tracking tests)
  delivered.status = 'delivered';
  await s.app.store.putOrder(delivered);
  let e = (await s.get('/api/seller/earnings', { as: 'ravi' })).data;
  assert.deepEqual(e.money, { earned: 360, pending: 180, orders: 2, paidOut: 0, balance: 360, sales: 360, commission: 0, units: 2, requested: 0, available: 0, onHold: 360 });
  assert.equal((await s.post('/api/staff/sellers/ravi/payouts', { amount: 0 }, { as: 'owner' })).status, 400);
  assert.equal((await s.post('/api/staff/sellers/ravi/payouts', { amount: 300, ref: 'UPI 4411' }, { as: 'owner' })).status, 200);
  assert.equal((await s.post('/api/staff/sellers/ravi/payouts', { amount: 300 }, { as: 'ravi' })).status, 404, 'admin only');
  e = (await s.get('/api/seller/earnings', { as: 'ravi' })).data;
  assert.deepEqual([e.money.paidOut, e.money.balance, e.payouts[0].amount, e.payouts[0].ref], [300, 60, 300, 'UPI 4411']);
  assert.equal(e.orders.length, 2);
  assert.equal(JSON.stringify(e).includes('9876543210'), false, 'no customer phone');

  // Password change needs the current password.
  assert.equal((await s.post('/api/seller/password', { current: 'wrong', password: 'new-pass-123' }, { as: 'ravi' })).status, 400);
  assert.equal((await s.post('/api/seller/password', { current: 'ravi-pass-1', password: 'new-pass-123' }, { as: 'ravi' })).status, 200);
  assert.equal((await s.call('POST', '/api/staff/login', { username: 'ravi', password: 'new-pass-123' }, { as: 'ravi2' })).status, 200);
});

test('registration fee: set by store size; the admin can mark it paid or waive it, the webhook confirms it, and the admin sets the amounts', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('owner');
  for (const u of ['meena', 'kumar', 'devi']) {
    assert.equal((await s.call('POST', '/api/seller/signup', signup({ username: u }), { as: u })).status, 201);
  }
  // Paid at the shop, recorded by the admin, once the size (and so the amount) is known.
  assert.match((await s.post('/api/staff/sellers/meena/fee', { status: 'paid' }, { as: 'owner' })).data.error, /store size first/);
  await s.post('/api/staff/sellers/meena/size', { size: 'small' }, { as: 'owner' });
  const r1 = await s.post('/api/staff/sellers/meena/fee', { status: 'paid', note: 'Cash' }, { as: 'owner' });
  assert.equal(r1.status, 200);
  assert.deepEqual([r1.data.users.find(u => u.user === 'meena').fee.via, r1.data.users.find(u => u.user === 'meena').fee.amount], ['admin', 1000]);
  // A paid fee stays as it is when the size changes later.
  const resized = await s.post('/api/staff/sellers/meena/size', { size: 'large' }, { as: 'owner' });
  assert.deepEqual([resized.data.users.find(u => u.user === 'meena').fee.status, resized.data.users.find(u => u.user === 'meena').fee.amount], ['paid', 1000]);
  assert.equal((await s.post('/api/seller/products', oil(), { as: 'meena' })).status, 201);
  // Waived.
  await s.post('/api/staff/sellers/kumar/fee', { status: 'waived' }, { as: 'owner' });
  assert.equal((await s.post('/api/seller/products', oil(), { as: 'kumar' })).status, 201);
  assert.equal((await s.post('/api/staff/sellers/kumar/fee', { status: 'free' }, { as: 'owner' })).status, 400);
  // Paid online, confirmed by Razorpay's webhook only (the seller closed the page).
  await s.post('/api/staff/sellers/devi/size', { size: 'large' }, { as: 'owner' });
  const { payment } = (await s.post('/api/seller/fee/pay', {}, { as: 'devi' })).data;
  assert.equal(payment.amountPaise, 500000);
  const hook = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_hook1', order_id: payment.orderId } } } });
  const sig = s.app.payments.sign(hook);
  const res = await s.call('POST', '/api/webhooks/razorpay', hook, { site: 'shop', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig } });
  assert.deepEqual(res.data, { ok: true, matched: true, seller: 'devi' });
  assert.equal((await s.get('/api/staff/me', { as: 'devi' })).data.fee.status, 'paid');

  // A payment started before the size changed does not count once it has changed.
  assert.equal((await s.call('POST', '/api/seller/signup', signup({ username: 'selvi' }), { as: 'selvi' })).status, 201);
  await s.post('/api/staff/sellers/selvi/size', { size: 'small' }, { as: 'owner' });
  const old = (await s.post('/api/seller/fee/pay', {}, { as: 'selvi' })).data.payment;
  await s.post('/api/staff/sellers/selvi/size', { size: 'large' }, { as: 'owner' });
  const oldHook = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_old', order_id: old.orderId } } } });
  await s.call('POST', '/api/webhooks/razorpay', oldHook, { site: 'shop', headers: { 'content-type': 'application/json', 'x-razorpay-signature': s.app.payments.sign(oldHook) } });
  assert.deepEqual([(await s.get('/api/staff/me', { as: 'selvi' })).data.fee.status, (await s.get('/api/staff/me', { as: 'selvi' })).data.fee.amount], ['due', 5000]);

  // The admin changes the fees; 0 makes a size free.
  assert.equal((await s.put('/api/staff/settings', { sellerFees: { small: -5 } }, { as: 'owner' })).status, 400);
  const saved = await s.put('/api/staff/settings', { sellerFees: { small: 0, medium: 3000 } }, { as: 'owner' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.settings.sellerFees, { small: 0, medium: 3000, large: 5000 });
  assert.deepEqual((await s.call('GET', '/api/seller/info', undefined, { site: 'shop' })).data.fees, { small: 0, medium: 3000, large: 5000 });
  const free = await s.call('POST', '/api/seller/signup', signup({ username: 'anbu' }), { as: 'anbu' });
  assert.equal(free.data.fee.status, 'due');
  const anbu = (await s.post('/api/staff/sellers/anbu/size', { size: 'small' }, { as: 'owner' })).data.users.find(u => u.user === 'anbu');
  assert.equal(anbu.fee.status, 'waived', 'a free size needs no payment');
  assert.equal((await s.post('/api/seller/products', oil(), { as: 'anbu' })).status, 201);
});

test('product page: every detail the seller gives and stock left, but not who sells it', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  await s.put('/api/seller/profile', { fssai: '12345678901234', pin: '600125' }, { as: 'ravi' });
  assert.equal((await s.post('/api/seller/products', oil({ description: 'x'.repeat(1501) }), { as: 'ravi' })).status, 400);
  assert.equal((await s.post('/api/seller/products', oil({ features: Array(9).fill('Pure') }), { as: 'ravi' })).status, 400);
  const made = await s.post('/api/seller/products', oil({
    stock: 7, brand: 'Gold Winner', description: 'Cold-pressed groundnut oil.\nFor everyday cooking.',
    features: '• Cold pressed\n\n- No added colour\n', shelfLife: '9 months', origin: 'India',
    manufacturer: 'Ravi Oil Mills, Chennai 600125', ingredients: 'Groundnut oil',
  }), { as: 'ravi' });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const { id } = made.data.product;
  assert.equal((await s.get(`/api/products/${id}`)).status, 404, 'not shown before the admin approves it');
  await approveAll(s);

  const r = await s.get(`/api/products/${id}`);
  assert.equal(r.status, 200);
  const p = r.data.product;
  assert.deepEqual([p.name, p.price, p.mrp, p.size, p.stock, p.inStock, p.brand, p.shelfLife, p.origin, p.ingredients],
    ['Groundnut Oil 1L', 180, 200, '1 L', 7, true, 'Gold Winner', '9 months', 'India', 'Groundnut oil']);
  assert.deepEqual(p.features, ['Cold pressed', 'No added colour']);
  assert.equal(p.description, 'Cold-pressed groundnut oil.\nFor everyday cooking.');
  assert.equal(r.data.seller, undefined, 'the product page does not name the seller');
  assert.equal(/phone|password|hash|payout|upi|account/i.test(JSON.stringify(r.data)), false, 'nothing private about the seller');

  // Editing keeps the details unless they are changed; the shop's own products name the shop.
  const edited = await s.put(`/api/seller/products/${id}`, { price: 175 }, { as: 'ravi' });
  assert.equal(edited.data.product.brand, 'Gold Winner');
  assert.equal((await s.get(`/api/products/${PICKLE.id}`)).data.product.brand, '');
  assert.equal((await s.get('/api/products/nope')).status, 404);
});

test('the portals ask whether someone is signed in without an error status', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const out = await s.call('GET', '/api/staff/session', undefined, { site: 'admin' });
  assert.deepEqual([out.status, out.data], [200, { signedIn: false }]);
  await s.login('owner');
  const r = await s.get('/api/staff/session', { as: 'owner' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.signedIn, r.data.user, r.data.role], [true, 'owner', 'owner']);
  assert.equal((await s.call('GET', '/api/staff/session', undefined, { site: 'shop' })).status, 404, 'not on the shop');
});

test('deleting several products at once: sellers only their own, the admin any', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const a = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product.id;
  const b = (await s.post('/api/seller/products', oil({ name: 'Sesame Oil 1L' }), { as: 'ravi' })).data.product.id;
  await s.login('owner');
  const own = (await s.post('/api/staff/products', oil({ name: 'Kripfresh Ghee 500ml', dept: 'dairy' }), { as: 'owner' })).data.product.id;

  assert.equal((await s.post('/api/seller/products/delete', { ids: [] }, { as: 'ravi' })).status, 400);
  const r = await s.post('/api/seller/products/delete', { ids: [a, own, 'nope'] }, { as: 'ravi' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { deleted: 1, ids: [a] }, "the admin's product is not the seller's to delete");
  assert.deepEqual((await s.get('/api/seller/products', { as: 'ravi' })).data.products.map(p => p.id), [b]);

  const r2 = await s.post('/api/staff/products/delete', { ids: [b, own, SEED[0].id] }, { as: 'owner' });
  assert.equal(r2.data.deleted, 3);
  assert.equal((await s.get('/api/staff/products', { as: 'owner' })).data.products.length, SEED.length - 1);
  assert.equal((await shopCatalog(s)).some(p => [b, own, SEED[0].id].includes(String(p[0]))), false, 'gone from the shop');
  assert.equal((await s.post('/api/staff/products/delete', { ids: [a] }, { as: 'ravi' })).status, 404, 'admin route is not on the seller portal');
});


test('new sellers wait for approval; the admin approves, rejects or suspends them', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const me = (await s.get('/api/staff/me', { as: 'ravi' })).data;
  assert.equal(me.status, 'pending');
  const { id } = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product;
  await s.login('owner');
  const review = (await s.get('/api/staff/listings/review', { as: 'owner' })).data.products;
  assert.deepEqual(review.map(p => [p.id, p.shopName, p.sellerStatus]), [[id, 'Ravi Stores', 'pending']]);
  // Approving the listing is not enough while the seller is still waiting.
  await s.post(`/api/staff/products/${id}/review`, { decision: 'approved' }, { as: 'owner' });
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false, 'seller not approved yet');
  const users = (await s.post('/api/staff/sellers/ravi/status', { status: 'approved' }, { as: 'owner' })).data.users;
  assert.equal(users.find(u => u.user === 'ravi').status, 'approved');
  assert.deepEqual(users.find(u => u.user === 'ravi').listings, { live: 1, review: 0, rejected: 0 });
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), true, 'listed once both are approved');

  // Suspended: off the shop, signed out, cannot sign in.
  await s.post('/api/staff/sellers/ravi/status', { status: 'suspended', note: 'Late orders' }, { as: 'owner' });
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false);
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).status, 401, 'signed out');
  const login = await s.post('/api/staff/login', { username: 'ravi', password: 'ravi-pass-1' }, { site: 'vendor' });
  assert.equal(login.status, 403);
  assert.match(login.data.error, /suspended/);

  // Rejected: can sign in to read why, but cannot list.
  await s.post('/api/staff/sellers/ravi/status', { status: 'rejected', note: 'No FSSAI licence' }, { as: 'owner' });
  await s.login('ravi', 'ravi-pass-1');
  const rej = (await s.get('/api/staff/me', { as: 'ravi' })).data;
  assert.deepEqual([rej.status, rej.statusNote], ['rejected', 'No FSSAI licence']);
  assert.equal((await s.post('/api/seller/products', oil({ name: 'Sesame Oil' }), { as: 'ravi' })).status, 403);
  assert.equal((await s.post('/api/staff/sellers/ravi/status', { status: 'nope' }, { as: 'owner' })).status, 400);
});

test('listing review: new products and content edits wait; price changes do not; a rejection says why', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const { id } = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product;
  await approveAll(s);
  assert.equal((await shopCatalog(s)).find(p => p[0] === id)[3], 180);
  await s.put(`/api/seller/products/${id}`, { price: 170 }, { as: 'ravi' });
  assert.equal((await shopCatalog(s)).find(p => p[0] === id)[3], 170, 'a price change goes live straight away');
  await s.put(`/api/seller/products/${id}`, { name: 'Best Groundnut Oil 1L' }, { as: 'ravi' });
  assert.equal((await shopCatalog(s)).some(p => p[0] === id), false, 'a new name waits for review');
  assert.equal((await s.get('/api/seller/products', { as: 'ravi' })).data.products[0].review, 'pending');
  const r = await s.post(`/api/staff/products/${id}/review`, { decision: 'rejected', note: 'Blurry photo' }, { as: 'owner' });
  assert.equal(r.data.review, 'rejected');
  const mine = (await s.get('/api/seller/products', { as: 'ravi' })).data.products[0];
  assert.deepEqual([mine.review, mine.reviewNote], ['rejected', 'Blurry photo']);
  assert.equal((await s.get('/api/staff/listings/review', { as: 'owner' })).data.products.length, 0);
  // The admin's own products never wait.
  const own = await s.post('/api/staff/products', oil({ name: 'Shop Rice 1kg' }), { as: 'owner' });
  assert.equal((await shopCatalog(s)).some(p => p[0] === own.data.product.id), true);
  assert.equal((await s.post(`/api/staff/products/${own.data.product.id}/review`, { decision: 'rejected' }, { as: 'owner' })).status, 404);
});

test('commission: one % up to a price limit, another above it; orders keep the rate they were placed with', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await register(s);
  const cheap = (await s.post('/api/seller/products', oil({ name: 'Salt 1kg', price: 30, mrp: 30 }), { as: 'ravi' })).data.product.id;
  const dear = (await s.post('/api/seller/products', oil(), { as: 'ravi' })).data.product.id; // ₹180
  await approveAll(s);
  const bad = await s.put('/api/staff/commission', { lowPct: 60, limit: 100, highPct: 5 }, { as: 'owner' });
  assert.equal(bad.status, 400);
  const set = await s.put('/api/staff/commission', { lowPct: 5, limit: 100, highPct: 10 }, { as: 'owner' });
  assert.equal(set.status, 200);
  assert.equal(set.data.commission.rule, '5% of the selling price on products up to ₹100, 10% above ₹100');
  assert.equal((await s.call('GET', '/api/seller/info', undefined, { site: 'shop' })).data.commission.range, '5%–10%');

  const placed = await s.post('/api/orders', orderBody({ items: [{ id: cheap, qty: 2 }, { id: dear, qty: 1 }, { id: PICKLE.id, qty: 1 }] }));
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  // A later change does not touch orders already placed.
  await s.put('/api/staff/commission', { lowPct: 0, limit: 100, highPct: 0 }, { as: 'owner' });
  const oid = placed.data.order.id;
  await s.login('shop');
  await s.post(`/api/staff/orders/${oid}/out-for-delivery`, {}, { as: 'shop' });
  await s.post(`/api/staff/orders/${oid}/delivered`, {}, { as: 'shop' });
  // 2 × ₹30 at 5% = ₹3, ₹180 at 10% = ₹18: ₹21 commission on ₹240 of sales.
  const ravi = (await s.get('/api/staff/users', { as: 'owner' })).data.users.find(u => u.user === 'ravi');
  assert.deepEqual([ravi.money.sales, ravi.money.commission, ravi.money.earned, ravi.money.units, ravi.money.balance], [240, 21, 219, 3, 219]);
  const order = (await s.get('/api/seller/orders', { as: 'ravi' })).data.orders[0];
  assert.deepEqual([order.total, order.commission], [240, 21]);
});
