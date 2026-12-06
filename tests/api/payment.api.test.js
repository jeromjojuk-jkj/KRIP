// Payment tests: online payment (Razorpay rules, simulated gateway), webhooks, cash on delivery.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); });
test.after(() => s.close());

async function onlineOrder(over = {}) {
  const r = await s.post('/api/orders', orderBody({ payment: 'online', ...over }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}

test('online order waits for payment; a valid Razorpay signature confirms it', async () => {
  const { order, token, payment } = await onlineOrder();
  assert.equal(order.status, 'awaiting_payment');
  assert.equal(payment.provider, 'mock');
  assert.equal(payment.amountPaise, Math.round(order.total * 100));
  assert.match(payment.orderId, /^order_/);

  const paid = (await s.post('/api/mock/pay', { orderId: payment.orderId })).data; // what the payment page returns
  const r = await s.post(`/api/orders/${order.id}/pay/verify`, { token, ...paid });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'placed');
  assert.deepEqual(r.data.order.payment, { method: 'online', status: 'paid' });
  assert.deepEqual(r.data.order.timeline.map(t => t.status), ['awaiting_payment', 'placed']);

  // Verifying again is harmless.
  assert.equal((await s.post(`/api/orders/${order.id}/pay/verify`, { token, ...paid })).status, 200);
});

test('forged or mismatched payment signatures are rejected', async () => {
  const { order, token, payment } = await onlineOrder();
  const paid = (await s.post('/api/mock/pay', { orderId: payment.orderId })).data;
  const forged = await s.post(`/api/orders/${order.id}/pay/verify`, { token, ...paid, razorpay_signature: 'f'.repeat(64) });
  assert.equal(forged.status, 400);
  const other = await onlineOrder();
  const wrongOrder = await s.post(`/api/orders/${other.order.id}/pay/verify`, { token: other.token, ...paid });
  assert.equal(wrongOrder.status, 400, "another order's payment cannot pay this one");
  const still = await s.get(`/api/orders/${order.id}?token=${token}`);
  assert.equal(still.data.order.status, 'awaiting_payment');
});

test('Razorpay webhook marks the order paid; a bad signature is rejected', async () => {
  const { order, token, payment } = await onlineOrder();
  const event = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_hook_1', order_id: payment.orderId, amount: payment.amountPaise } } },
  });
  const headers = { 'x-razorpay-signature': 'bad' };
  assert.equal((await s.call('POST', '/api/webhooks/razorpay', event, { headers })).status, 401);
  const good = await s.call('POST', '/api/webhooks/razorpay', event, { headers: { 'x-razorpay-signature': s.app.payments.sign(event) } });
  assert.equal(good.status, 200);
  assert.equal(good.data.matched, true);
  const r = await s.get(`/api/orders/${order.id}?token=${token}`);
  assert.equal(r.data.order.status, 'placed');
  assert.equal(r.data.order.payment.status, 'paid');
});

test('a customer can retry payment, which starts a fresh payment', async () => {
  const { order, token, payment } = await onlineOrder();
  const retry = await s.post(`/api/orders/${order.id}/pay`, { token });
  assert.equal(retry.status, 200);
  assert.notEqual(retry.data.payment.orderId, payment.orderId);
  const paid = (await s.post('/api/mock/pay', { orderId: retry.data.payment.orderId })).data;
  assert.equal((await s.post(`/api/orders/${order.id}/pay/verify`, { token, ...paid })).data.order.payment.status, 'paid');
});

test('shopkeeper cannot send out an online order until it is paid', async () => {
  const { order } = await onlineOrder();
  await s.login('shop');
  const r = await s.post(`/api/staff/orders/${order.id}/out-for-delivery`, {}, { as: 'shop' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /payment/);
});

test('paid orders that are cancelled are marked for refund', async () => {
  const { order, token, payment } = await onlineOrder();
  const paid = (await s.post('/api/mock/pay', { orderId: payment.orderId })).data;
  await s.post(`/api/orders/${order.id}/pay/verify`, { token, ...paid });
  const r = await s.post(`/api/orders/${order.id}/cancel`, { token });
  assert.equal(r.data.order.payment.status, 'refund_due');
});

test('cash on delivery only: online payment is refused when no gateway is set up', async () => {
  const cod = await startServer({ PAYMENT_PROVIDER: 'none' });
  try {
    assert.equal((await cod.get('/api/config')).data.payments.online, false);
    const r = await cod.post('/api/orders', orderBody({ payment: 'online' }));
    assert.equal(r.status, 400);
    assert.match(r.data.error, /cash on delivery/);
    assert.equal((await cod.post('/api/orders', orderBody())).status, 201);
  } finally {
    await cod.close();
  }
});

test('a paid online order can only be reduced, and the refund is recorded', async () => {
  const { order, token, payment } = await onlineOrder({ items: [{ id: '9779', qty: 3 }] });
  const paid = (await s.post('/api/mock/pay', { orderId: payment.orderId })).data;
  assert.equal((await s.post(`/api/orders/${order.id}/pay/verify`, { token, ...paid })).status, 200);
  await s.login('shop');
  const edit = qty => s.post(`/api/staff/orders/${order.id}/items`, { id: '9779', qty }, { as: 'shop' });
  assert.equal((await edit(4)).status, 409);
  const r = await edit(1);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.total, order.total - 68);
  const c = (await s.get(`/api/orders/${order.id}?token=${token}`)).data.order;
  assert.equal(c.payment.refundDue, 68);
});
