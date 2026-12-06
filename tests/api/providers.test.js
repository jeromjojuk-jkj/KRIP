// Live-provider code (Razorpay, Nominatim) tested against local fake services that answer in
// the providers' formats. This checks the exact requests KRIP sends and how it reads the replies.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, orderBody, fakeService, PRIVATE_KEYS } = require('./helpers');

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
    assert.equal((await s.get('/api/config')).data.payments.keyId, 'rzp_test_abc');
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
