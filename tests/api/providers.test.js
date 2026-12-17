// Live-provider code (Cashfree, Razorpay, Nominatim) tested against local fake services that answer in
// the providers' formats. This checks the exact requests KRIP sends and how it reads the replies.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, orderBody, fakeService, fakeCashfree, CASHFREE_ENV } = require('./helpers');

test('Razorpay: orders are created with the key pair and amounts in paise; signatures follow Razorpay', async () => {
  const fake = await fakeService({
    'POST /v1/orders': (req, url, body) => {
      const expected = 'Basic ' + Buffer.from('rzp_test_abc:rzp-secret').toString('base64');
      if (req.headers.authorization !== expected) return [401, { error: { description: 'Authentication failed' } }];
      return [200, { id: 'order_FAKE1', entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt }];
    },
  });
  const s = await startServer({
    PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 'rzp-secret',
    RAZORPAY_WEBHOOK_SECRET: 'hook-secret', RAZORPAY_BASE_URL: fake.url,
  });
  try {
    assert.equal((await s.get('/api/config')).data.payments.provider, 'razorpay');
    assert.equal((await s.post('/api/mock/pay', { orderId: 'x' })).status, 404, 'no simulated payments with a live gateway');
    const { order, token, payment } = (await s.post('/api/orders', orderBody({ payment: 'online' }))).data;
    assert.deepEqual([payment.orderId, payment.amountPaise], ['order_FAKE1', 9890]);
    assert.deepEqual(fake.calls[0].body, { amount: 9890, currency: 'INR', receipt: order.id, notes: { order: order.id } });

    const paymentId = 'pay_LIVE1';
    const signature = crypto.createHmac('sha256', 'rzp-secret').update(`order_FAKE1|${paymentId}`).digest('hex');
    const bad = await s.post(`/api/orders/${order.id}/pay/verify`, { token, razorpay_order_id: 'order_FAKE1', razorpay_payment_id: paymentId, razorpay_signature: signature.replace(/.$/, '0') });
    assert.equal(bad.status, 400);
    const ok = await s.post(`/api/orders/${order.id}/pay/verify`, { token, razorpay_order_id: 'order_FAKE1', razorpay_payment_id: paymentId, razorpay_signature: signature });
    assert.equal(ok.data.order.payment.status, 'paid');
  } finally {
    await s.close();
    await fake.close();
  }
});

/** A payment notification signed the way Cashfree signs them. */
function cashfreeHook(s, data, { secret = 'cfsk_ma_test_secret', ts = String(Date.now()) } = {}) {
  const raw = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', event_time: new Date().toISOString(), data });
  const signature = crypto.createHmac('sha256', secret).update(ts + raw).digest('base64');
  return s.call('POST', '/api/webhooks/cashfree', raw, { headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': signature } });
}

test('Cashfree: chosen when its keys are set; orders in rupees with the customer; paid only when Cashfree says so', async () => {
  const fake = await fakeCashfree();
  const s = await startServer({ ...CASHFREE_ENV(fake), TRUST_PROXY: '1' });
  try {
    assert.deepEqual((await s.get('/api/config')).data.payments, { online: true, provider: 'cashfree', mode: 'sandbox', cod: true });
    assert.equal((await s.post('/api/mock/pay', { orderId: 'x' })).status, 404, 'no simulated payments with a live gateway');
    const { order, token, payment } = (await s.post('/api/orders', orderBody({ payment: 'online' }))).data;
    assert.equal(order.status, 'awaiting_payment');
    assert.match(payment.orderId, new RegExp(`^${order.id}_[0-9a-f]{10}$`), 'a new Cashfree order id for each attempt');
    assert.deepEqual({ ...payment, orderId: undefined }, { provider: 'cashfree', mode: 'sandbox', orderId: undefined, sessionId: `session_${payment.orderId}`, amountPaise: 9890, currency: 'INR' });
    const sent = fake.calls[0].body;
    assert.deepEqual([sent.order_amount, sent.order_currency, sent.customer_details], [98.9, 'INR', { customer_id: 'c9876543210', customer_phone: '9876543210', customer_name: 'Asha Kumar' }]);
    assert.deepEqual(sent.order_tags, { order: order.id });
    assert.deepEqual(sent.order_meta, {}, 'no return or notify address on plain http');

    // Back from the payment page before paying: just a check, then an error when asked to confirm.
    const early = await s.post(`/api/orders/${order.id}/pay/verify`, { token, check: true });
    assert.deepEqual([early.status, early.data.paid, early.data.order.payment.status], [200, false, 'pending']);
    fake.pay(payment.orderId, 'FAILED', 'Insufficient balance');
    const failed = await s.post(`/api/orders/${order.id}/pay/verify`, { token });
    assert.equal(failed.status, 400);
    assert.match(failed.data.error, /Insufficient balance/);
    // A browser claiming it paid changes nothing; Cashfree saying PAID does.
    assert.equal((await s.post(`/api/orders/${order.id}/pay/verify`, { token, razorpay_order_id: payment.orderId, paid: true })).status, 400);
    fake.pay(payment.orderId);
    const ok = await s.post(`/api/orders/${order.id}/pay/verify`, { token });
    assert.deepEqual([ok.status, ok.data.paid, ok.data.order.payment.status, ok.data.order.status], [200, true, 'paid', 'placed']);
    const staffView = (await s.app.store.getOrder(order.id)).payment;
    assert.deepEqual([staffView.gateway, staffView.paymentId, staffView.confirmedBy], ['cashfree', '552', 'checkout']);

    // Paying again later makes a fresh Cashfree order (Cashfree order ids cannot be reused).
    const second = (await s.post('/api/orders', orderBody({ payment: 'online' }))).data;
    const https = { headers: { 'x-forwarded-proto': 'https' } };
    const retry = (await s.call('POST', `/api/orders/${second.order.id}/pay`, { token: second.token }, https)).data.payment;
    assert.notEqual(retry.orderId, second.payment.orderId);
    const host = new URL(s.base).host;
    assert.deepEqual(fake.calls.at(-1).body.order_meta, { return_url: `https://${host}/?paid=${second.order.id}`, notify_url: `https://${host}/api/webhooks/cashfree` },
      'on https Cashfree brings the customer back to the order and sends payment updates to the shop');
    assert.equal(Object.keys(fake.orders).length, 3);
  } finally {
    await s.close();
    await fake.close();
  }
});

test('Cashfree webhook: signed notifications mark orders and seller fees paid; forged or wrong-amount ones do not', async () => {
  const fake = await fakeCashfree();
  const s = await startServer(CASHFREE_ENV(fake));
  try {
    const { order, payment } = (await s.post('/api/orders', orderBody({ payment: 'online' }))).data;
    const data = amount => ({ order: { order_id: payment.orderId, order_amount: amount, order_currency: 'INR' },
      payment: { cf_payment_id: 777, payment_status: 'SUCCESS', payment_amount: amount } });
    assert.equal((await cashfreeHook(s, data(98.9), { secret: 'wrong' })).status, 401);
    assert.equal((await s.call('POST', '/api/webhooks/cashfree', JSON.stringify({ data: data(98.9) }), { headers: { 'content-type': 'application/json' } })).status, 401);
    await cashfreeHook(s, data(1));
    assert.equal((await s.app.store.getOrder(order.id)).payment.status, 'pending', 'a different amount is ignored');
    const failed = await cashfreeHook(s, { order: { order_id: payment.orderId, order_amount: 98.9 }, payment: { cf_payment_id: 1, payment_status: 'FAILED', payment_message: 'Bank declined' } });
    assert.equal(failed.status, 200);
    assert.equal((await s.app.store.getOrder(order.id)).payment.lastError, 'Bank declined');
    const good = await cashfreeHook(s, data(98.9));
    assert.deepEqual(good.data, { ok: true, matched: true });
    const saved = await s.app.store.getOrder(order.id);
    assert.deepEqual([saved.status, saved.payment.status, saved.payment.paymentId, saved.payment.confirmedBy], ['placed', 'paid', '777', 'webhook']);
    assert.deepEqual((await cashfreeHook(s, { order: { order_id: 'unknown_1' }, payment: { payment_status: 'SUCCESS' } })).data, { ok: true, matched: false });

    // A seller's registration fee, paid through Cashfree and confirmed by the notification.
    assert.equal((await s.call('POST', '/api/seller/signup', { shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '98765 43210', username: 'ravi', password: 'ravi-pass-1', agree: true }, { as: 'ravi' })).status, 201);
    await s.login('owner');
    await s.post('/api/staff/sellers/ravi/size', { size: 'large' }, { as: 'owner' });
    const fee = (await s.post('/api/seller/fee/pay', {}, { as: 'ravi' })).data.payment;
    assert.deepEqual([fee.provider, fee.amountPaise, fee.sessionId], ['cashfree', 500000, `session_${fee.orderId}`]);
    assert.match(fee.orderId, /^fee-ravi_[0-9a-f]{10}$/);
    assert.equal(fake.calls.at(-1).body.customer_details.customer_id, 's-ravi');
    assert.equal((await s.post('/api/seller/fee/verify', { check: true }, { as: 'ravi' })).data.paid, false);
    await cashfreeHook(s, { order: { order_id: fee.orderId, order_amount: 5000 }, payment: { cf_payment_id: 9, payment_status: 'SUCCESS' } });
    const me = (await s.post('/api/seller/fee/verify', {}, { as: 'ravi' })).data;
    assert.deepEqual([me.fee.status, me.fee.paymentId, me.fee.via], ['paid', '9', 'webhook']);
  } finally {
    await s.close();
    await fake.close();
  }
});

test('Cashfree settings: live keys mean live mode, PAYMENT_PROVIDER still wins, missing keys are a clear error', () => {
  const { loadConfig } = require('../../server/config');
  const base = { KRIP_DB_FILE: ':memory:' };
  assert.equal(loadConfig({ ...base, CASHFREE_APP_ID: '12345abc', CASHFREE_SECRET_KEY: 'cfsk_ma_prod_x' }).payments.cashfreeEnv, 'production');
  assert.equal(loadConfig({ ...base, CASHFREE_APP_ID: 'TEST12345', CASHFREE_SECRET_KEY: 'cfsk_ma_test_x' }).payments.cashfreeEnv, 'sandbox');
  assert.equal(loadConfig({ ...base, CASHFREE_APP_ID: '12345abc', CASHFREE_SECRET_KEY: 'x', CASHFREE_ENV: 'sandbox' }).payments.cashfreeEnv, 'sandbox');
  assert.equal(loadConfig({ ...base, CASHFREE_APP_ID: 'a', CASHFREE_SECRET_KEY: 'b', PAYMENT_PROVIDER: 'none' }).payments.provider, 'none');
  assert.throws(() => loadConfig({ ...base, PAYMENT_PROVIDER: 'cashfree' }), /needs CASHFREE_APP_ID and CASHFREE_SECRET_KEY/);
});

test('address detection: coordinates become a street and PIN code (OpenStreetMap Nominatim)', async () => {
  const fake = await fakeService({
    'GET /reverse': () => [200, {
      display_name: '7, Lakshmi Nagar 3rd Street, Porur, Chennai, Tamil Nadu, 600116, India',
      address: { house_number: '7', road: 'Lakshmi Nagar 3rd Street', suburb: 'Porur', city: 'Chennai', postcode: '600116' },
    }],
  });
  const s = await startServer({ GEOCODER: 'nominatim', NOMINATIM_URL: fake.url, NOMINATIM_EMAIL: 'shop@example.com' });
  try {
    const r = await s.get('/api/geo/reverse?lat=13.0382&lon=80.1565');
    assert.deepEqual(r.data, { line: '7, Lakshmi Nagar 3rd Street, Porur', locality: 'Porur', pin: '600116', display: '7, Lakshmi Nagar 3rd Street, Porur, Chennai, Tamil Nadu, 600116, India' });
    const call = fake.calls[0];
    assert.deepEqual([call.query.format, call.query.lat, call.query.addressdetails, call.query.email], ['jsonv2', '13.0382', '1', 'shop@example.com']);
    assert.match(call.headers['user-agent'], /KRIP/);
    await s.get('/api/geo/reverse?lat=13.0382&lon=80.1565');
    assert.equal(fake.calls.length, 1, 'repeat lookups are cached');
    assert.equal((await s.get('/api/geo/reverse?lat=28.6&lon=77.2')).status, 400, 'outside Chennai');
  } finally {
    await s.close();
    await fake.close();
  }
});
