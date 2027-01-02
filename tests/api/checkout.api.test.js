// Checkout tests: quotes, server-side pricing, the owner's free-delivery setting, validation, order access.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, MUGALIVAKKAM, PICKLE, PRIVATE_KEYS } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); });
test.after(() => s.close());

test('quote gives one delivery charge — never the store fee or delivery cost', async () => {
  const r = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 2 }] });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data).sort(),
    ['amountToFreeDelivery', 'deliveryCharge', 'discount', 'etaMinutes', 'free', 'merchandise', 'paidDelivery']);
  assert.equal(r.data.merchandise, 68);
  assert.equal(r.data.deliveryCharge, 30.9); // ₹10.90 delivery cost + ₹20 store fee, as one charge
  assert.equal(r.data.etaMinutes, 35); // 18 min to pack + 3 min per km × 1.09 km = 25, but never under 35 (the booked bike's pickup)
  assert.doesNotMatch(r.text, PRIVATE_KEYS);
});

test('COD order is priced on the server; prices sent by the browser are ignored', async () => {
  const r = await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 2, price: 1, total: 2 }] }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const o = r.data.order;
  assert.equal(o.merchandise, 68);
  assert.equal(o.deliveryCharge, 30.9);
  assert.equal(o.total, 98.9);
  assert.equal(o.status, 'placed');
  assert.deepEqual(o.payment, { method: 'cod', status: 'cod_due' });
  assert.ok(r.data.token.length >= 30);
  assert.equal(r.data.payment, null);
  assert.doesNotMatch(r.text, PRIVATE_KEYS);

  const saved = await s.app.store.getOrder(o.id); // the shop's record keeps the breakdown
  assert.deepEqual([saved.delivery.courierCost, saved.delivery.storeFee], [10.9, 20]);
});

test('if the total changed since the customer looked, the order is refused with the new total', async () => {
  const r = await s.post('/api/orders', orderBody({ expectedTotal: 90 }));
  assert.equal(r.status, 409);
  assert.equal(r.data.total, 98.9);
  const ok = await s.post('/api/orders', orderBody({ expectedTotal: 98.9 }));
  assert.equal(ok.status, 201);
});

test('loose vegetables are priced per 250 g', async () => {
  const veg = [...s.app.catalog.products.values()].find(p => p.kg);
  const r = await s.post('/api/orders', orderBody({ items: [{ id: veg.id, qty: 3 }] }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const line = r.data.order.items[0];
  assert.equal(line.qtyText, '750 g');
  assert.equal(line.total, Math.round(veg.price * 0.75 * 100) / 100);
});

test("owner's free-delivery setting: off by default, then free (store fee included) at the threshold", async () => {
  assert.equal((await s.get('/api/config')).data.freeDeliveryThreshold, null);
  const quote = merch => s.post('/api/quote', { areaId: MUGALIVAKKAM, merchandise: merch });

  // Only the owner can change it.
  assert.equal((await s.put('/api/staff/settings', { pricing: { freeDeliveryThreshold: 60 } }, { site: 'admin' })).status, 401);
  await s.login('shop');
  assert.equal((await s.put('/api/staff/settings', { pricing: { freeDeliveryThreshold: 60 } }, { as: 'shop' })).status, 404, 'the vendor portal has no settings');
  await s.login('owner');
  const set = await s.put('/api/staff/settings', { pricing: { freeDeliveryThreshold: 60 } }, { as: 'owner' });
  assert.equal(set.status, 200);
  assert.equal((await s.get('/api/config')).data.freeDeliveryThreshold, 60);

  const free = (await quote(68)).data;
  assert.equal(free.free, true);
  assert.equal(free.deliveryCharge, 0);
  const below = (await quote(50)).data;
  assert.equal(below.deliveryCharge, 30.9);
  assert.equal(below.amountToFreeDelivery, 10);
  const order = await s.post('/api/orders', orderBody());
  assert.equal(order.data.order.deliveryCharge, 0);
  assert.equal(order.data.order.total, 68);

  // A blank threshold switches the offer off again.
  await s.put('/api/staff/settings', { pricing: { freeDeliveryThreshold: '' } }, { as: 'owner' });
  assert.equal((await quote(68)).data.deliveryCharge, 30.9);
});

test('checkout validation', async () => {
  const bad = async (over, message) => {
    const r = await s.post('/api/orders', orderBody(over));
    assert.equal(r.status >= 400 && r.status < 500, true, `${message}: got ${r.status}`);
    assert.match(r.data.error, message);
  };
  await bad({ customer: { phone: '12345', name: 'A K' } }, /mobile number/);
  await bad({ address: { areaId: 'nowhere', line: '12, Street', pin: '600125' } }, /delivery area/);
  await bad({ address: { areaId: MUGALIVAKKAM, line: '12, Street', pin: '12' } }, /PIN code/);
  await bad({ address: { areaId: MUGALIVAKKAM, line: '1', pin: '600125' } }, /house/);
  await bad({ items: [] }, /cart is empty/);
  await bad({ items: [{ id: 'no-such-product', qty: 1 }] }, /no longer available/);
  await bad({ items: [{ id: PICKLE.id, qty: 11 }] }, /valid quantity/);
  await bad({ payment: 'cheque' }, /how you want to pay/);
});

test('customers can see an order only with its secret token', async () => {
  const { data } = await s.post('/api/orders', orderBody());
  const id = data.order.id;
  assert.equal((await s.get(`/api/orders/${id}?token=wrong`)).status, 404);
  assert.equal((await s.get(`/api/orders/${id}`)).status, 404);
  const ok = await s.get(`/api/orders/${id}?token=${data.token}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.order.id, id);
  const list = await s.post('/api/orders/lookup', { orders: [{ id, token: data.token }, { id, token: 'nope' }] });
  assert.equal(list.data.orders.length, 1);
});

test('customers can cancel before packing, not after', async () => {
  const a = (await s.post('/api/orders', orderBody())).data;
  const cancelled = await s.post(`/api/orders/${a.order.id}/cancel`, { token: a.token });
  assert.equal(cancelled.data.order.status, 'cancelled');

  const b = (await s.post('/api/orders', orderBody())).data;
  await s.login('shop');
  assert.equal((await s.post(`/api/staff/orders/${b.order.id}/pack`, {}, { as: 'shop' })).status, 200);
  const late = await s.post(`/api/orders/${b.order.id}/cancel`, { token: b.token });
  assert.equal(late.status, 409);
});

test('the vendor marks an item out of stock: the shop is told, and orders with it are refused until it is back', async () => {
  await s.login('shop');
  assert.equal((await s.put('/api/staff/stock', { id: 'no-such-item', inStock: false }, { as: 'shop' })).status, 404);
  assert.equal((await s.put('/api/staff/stock', { id: PICKLE.id, inStock: false }, { as: 'shop' })).status, 200);
  assert.deepEqual((await s.get('/api/stock')).data.outOfStock, [PICKLE.id]);
  assert.deepEqual((await s.get('/api/config')).data.outOfStock, [PICKLE.id]);
  const listed = (await s.get('/api/staff/stock', { as: 'shop' })).data.out;
  assert.equal(listed[0].id, PICKLE.id);
  assert.equal(listed[0].by, 'shop');

  const refused = await s.post('/api/orders', orderBody());
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /out of stock/);
  assert.deepEqual(refused.data.outOfStock, [PICKLE.id]);

  assert.equal((await s.put('/api/staff/stock', { id: PICKLE.id, inStock: true }, { as: 'shop' })).status, 200);
  assert.deepEqual((await s.get('/api/stock')).data.outOfStock, []);
  assert.equal((await s.post('/api/orders', orderBody())).status, 201);
});

test('delivery instructions and change for a cash note reach the shop', async t => {
  const s = await startServer(); // its own server: the order rate limit counts per connection
  t.after(() => s.close());
  // ₹98.90 total: a ₹100 note needs ₹1.10 change.
  const r = await s.post('/api/orders', orderBody({ dropOff: 'security', riderNote: '  Blue gate,\n2nd floor  ', cashFor: 100 }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual(r.data.order.prefs, { dropOff: 'Leave with security', riderNote: 'Blue gate, 2nd floor', cashFor: 100, change: 1.1 });
  await s.login('shop');
  const list = (await s.get('/api/staff/orders', { as: 'shop' })).data.orders;
  assert.deepEqual(list.find(o => o.id === r.data.order.id).prefs.cashFor, 100);

  const bad = async (over, msg) => {
    const x = await s.post('/api/orders', orderBody(over));
    assert.equal(x.status, 400, JSON.stringify(over));
    assert.match(x.data.error, msg);
  };
  await bad({ cashFor: 50 }, /valid note/);
  await bad({ cashFor: 100, items: [{ id: PICKLE.id, qty: 4 }] }, /does not cover/);
  await bad({ dropOff: 'roof' }, /delivery option/);
  await bad({ riderNote: 'x'.repeat(141) }, /under 140/);
  await bad({ riderNote: 5 }, /must be text/);
  assert.deepEqual((await s.post('/api/orders', orderBody())).data.order.prefs, {}, 'all optional');
});

test('the shop can change item quantities on a new order with − / +', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('shop');
  const FLOWER = '52'; // Banana Flower ₹35
  const r = await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 2 }, { id: FLOWER, qty: 1 }], cashFor: 500 }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const { id } = r.data.order;
  const first = r.data.order.total;
  const edit = (item, qty) => s.post(`/api/staff/orders/${id}/items`, { id: item, qty }, { as: 'shop' });

  let x = await edit(PICKLE.id, 3);
  assert.equal(x.status, 200, JSON.stringify(x.data));
  let o = x.data.order;
  assert.equal(o.total, first + PICKLE.price);
  assert.equal(o.items.find(i => i.id === PICKLE.id).ordered, 2);
  assert.equal(o.prefs.change, 500 - o.total, 'change for the cash note is recomputed');

  x = await edit(FLOWER, 0);
  o = x.data.order;
  assert.equal(o.total, first + PICKLE.price - 35);
  assert.deepEqual(o.edits.map(e => [e.id, e.from, e.to]), [[PICKLE.id, 2, 3], [FLOWER, 1, 0]]);

  // The customer sees the new bill without the removed line, and the old total.
  const c = (await s.get(`/api/orders/${id}?token=${r.data.token}`)).data.order;
  assert.deepEqual(c.items.map(i => i.id), [PICKLE.id]);
  assert.equal(c.total, o.total);
  assert.equal(c.originalTotal, first);

  assert.equal((await edit(PICKLE.id, 0)).status, 409, 'cannot remove the last item');
  assert.equal((await edit(PICKLE.id, 99)).status, 400);
  assert.equal((await edit('999999', 1)).status, 404);
  assert.equal((await s.post(`/api/staff/orders/${id}/pack`, {}, { as: 'shop' })).status, 200);
  assert.equal((await edit(PICKLE.id, 1)).status, 409, 'locked once packed');
});

test('the owner can switch on the rate card: one "delivery & platform fee", heavy carts cost more', async () => {
  const card = { model: 'slab', baseFare: 25, ratePerKm: 11, longRatePerKm: 9, partnerFee: 1, storeFee: 25, nightPct: 0, peakPct: 0, rainPct: 0, freeKg: 5, perExtraKg: 5 };
  const put = await s.put('/api/staff/settings', { pricing: card }, { as: 'owner' });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  try {
    const got = await s.get('/api/staff/settings', { as: 'owner' });
    assert.equal(got.data.settings.pricing.model, 'slab');
    const q = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 2 }] });
    assert.equal(q.data.deliveryCharge, 63); // ₹25 + 1.09 km × ₹11 + ₹1, then ₹25 platform fee: ₹62.99 → ₹63
    assert.doesNotMatch(q.text, PRIVATE_KEYS);
    assert.doesNotMatch(q.text, /weightCharge|timeBand|baseFare|partnerFee/);
    const r = await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 2 }] }));
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.order.total, 68 + 63);
  } finally {
    await s.put('/api/staff/settings', { pricing: { model: null, ratePerKm: 10, storeFee: 20 } }, { as: 'owner' });
  }
});
