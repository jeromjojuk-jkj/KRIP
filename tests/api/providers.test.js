// Live-provider code (Shiprocket Quick, Razorpay, Nominatim) tested against local fake services that answer in
// the providers' formats. This checks the exact requests KRIP sends and how it reads the replies.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, orderBody, fakeService, PRIVATE_KEYS } = require('./helpers');

function fakeShiprocket() {
  let logins = 0;
  let expireNextCall = false;
  const svc = {};
  const authed = req => req.headers.authorization === `Bearer tok-${logins}`;
  const routes = {
    'POST /v1/external/auth/login': (req, url, body) => {
      if (body.email !== 'api@shop.test' || body.password !== 'sr-pass') return [400, { message: 'Invalid email and password combination' }];
      logins += 1;
      return [200, { token: `tok-${logins}` }];
    },
    'GET /v1/external/courier/serviceability/': req => {
      if (expireNextCall) { expireNextCall = false; return [401, { message: 'Token has expired' }]; }
      if (!authed(req)) return [401, { message: 'Unauthenticated' }];
      return [200, {
        status: 200,
        data: {
          available_courier_companies: [
            { courier_company_id: 51, courier_name: 'Rapido Bike', rate: 62, is_hyperlocal: true, etd: '45 min' },
            { courier_company_id: 52, courier_name: 'Porter Bike', rate: 55.5, is_hyperlocal: true, etd: '30 min' },
            { courier_company_id: 9, courier_name: 'Surface Courier', rate: 40, is_hyperlocal: false },
          ],
        },
      }];
    },
    'POST /v1/external/orders/create/adhoc': req => (authed(req) ? [200, { order_id: 111, shipment_id: 222, status: 'NEW', status_code: 1 }] : [401, {}]),
    'POST /v1/external/courier/assign/awb': (req, url, body) => [200, {
      awb_assign_status: 1, response: { data: { awb_code: 'SRQ123', courier_name: body.courier_id === 52 ? 'Porter Bike' : 'Other', shipment_id: 222 } },
    }],
    'POST /v1/external/courier/generate/pickup': () => [200, { pickup_status: 1, response: { pickup_scheduled_date: '2026-12-02 10:30:00' } }],
    'GET /v1/external/courier/track/awb/SRQ123': () => [200, {
      tracking_data: {
        track_status: 1, shipment_status: 17, track_url: 'https://shiprocket.co/tracking/SRQ123',
        shipment_track: [{ awb_code: 'SRQ123', current_status: 'OUT FOR DELIVERY', courier_agent_details: { name: 'Kumar', phone: '9000011111' } }],
        shipment_track_activities: [{ date: '2026-12-02 10:50:00', status: 'OFD', activity: 'Rider is on the way', location: 'Chennai', 'sr-status-label': 'OUT FOR DELIVERY' }],
      },
    }],
    'POST /v1/external/orders/cancel': () => [200, { message: 'Order cancelled' }],
  };
  svc.routes = routes;
  svc.expire = () => { expireNextCall = true; };
  svc.logins = () => logins;
  return svc;
}

test('Shiprocket Quick: quote, dispatch, tracking and cancel through the real Shiprocket code', async () => {
  const sr = fakeShiprocket();
  const fake = await fakeService(sr.routes);
  const s = await startServer({
    COURIER_PROVIDER: 'shiprocket', SHIPROCKET_EMAIL: 'api@shop.test', SHIPROCKET_PASSWORD: 'sr-pass', SHIPROCKET_BASE_URL: fake.url,
  });
  try {
    await s.login('shop');
    const created = (await s.post('/api/orders', orderBody({ tip: 10, address: { areaId: 'node/294073614', line: '12, 2nd Cross Street', pin: '600125', lat: 13.0206, lon: 80.1685 } }))).data;
    const id = created.order.id;

    // Rider quotes: only hyperlocal riders, cheapest first.
    const q = await s.post(`/api/staff/orders/${id}/courier-quote`, {}, { as: 'shop' });
    assert.equal(q.status, 200, JSON.stringify(q.data));
    assert.deepEqual(q.data.couriers.map(c => [c.id, c.rate]), [[52, 55.5], [51, 62]]);
    const svcCall = fake.calls.find(c => c.path === '/v1/external/courier/serviceability/');
    assert.equal(svcCall.headers.authorization, 'Bearer tok-1');
    assert.deepEqual(
      { hyperlocal: svcCall.query.is_new_hyperlocal, from: svcCall.query.pickup_postcode, to: svcCall.query.delivery_postcode, cod: svcCall.query.cod, latTo: svcCall.query.lat_to, longTo: svcCall.query.long_to },
      { hyperlocal: '1', from: '600125', to: '600125', cod: '1', latTo: '13.0206', longTo: '80.1685' },
    );

    // Dispatch: adhoc order → assign AWB (chosen rider) → pickup.
    const d = await s.post(`/api/staff/orders/${id}/dispatch`, { courierId: 52 }, { as: 'shop' });
    assert.equal(d.status, 200, JSON.stringify(d.data));
    assert.deepEqual([d.data.order.courier.awb, d.data.order.courier.courierName, d.data.order.courier.fare], ['SRQ123', 'Porter Bike', 55.5]);
    const adhoc = fake.calls.find(c => c.path === '/v1/external/orders/create/adhoc').body;
    assert.equal(adhoc.order_id, id);
    assert.equal(adhoc.payment_method, 'COD');
    assert.equal(adhoc.billing_pincode, '600125');
    assert.equal(adhoc.billing_phone, '9876543210');
    assert.equal(adhoc.pickup_location, 'Primary');
    assert.equal(adhoc.sub_total, 68);
    assert.equal(adhoc.shipping_charges, 40.9, 'delivery charge + tip, so the rider collects the full COD total');
    assert.deepEqual(adhoc.order_items, [{ name: 'E-Pickle Powder 100g', sku: '9779', units: 2, selling_price: 34 }]);
    assert.match(adhoc.order_date, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    assert.deepEqual(fake.calls.find(c => c.path === '/v1/external/courier/assign/awb').body, { shipment_id: 222, courier_id: 52 });
    assert.deepEqual(fake.calls.find(c => c.path === '/v1/external/courier/generate/pickup').body, { shipment_id: [222] });

    // Tracking: Shiprocket status → customer stage, with the tracking link and rider.
    const t = await s.post(`/api/staff/orders/${id}/track`, {}, { as: 'shop' });
    assert.equal(t.data.order.status, 'picked_up');
    const customer = (await s.get(`/api/orders/${id}?token=${created.token}`)).data.order;
    assert.equal(customer.courier.trackUrl, 'https://shiprocket.co/tracking/SRQ123');
    assert.equal(customer.courier.rider.name, 'Kumar');
    assert.doesNotMatch(JSON.stringify(customer), PRIVATE_KEYS);

    // An expired token is renewed once, transparently.
    sr.expire();
    const again = await s.post('/api/orders', orderBody());
    assert.equal((await s.post(`/api/staff/orders/${again.data.order.id}/courier-quote`, {}, { as: 'shop' })).status, 200);
    assert.equal(sr.logins(), 2);

    // Cancel calls Shiprocket's cancel with its order id.
    const c = await s.post(`/api/staff/orders/${id}/cancel`, {}, { as: 'shop' });
    assert.equal(c.data.order.status, 'cancelled');
    assert.deepEqual(fake.calls.find(x => x.path === '/v1/external/orders/cancel').body, { ids: [111] });
  } finally {
    await s.close();
    await fake.close();
  }
});

test('Shiprocket: wrong API credentials give a clear error and change nothing', async () => {
  const fake = await fakeService(fakeShiprocket().routes);
  const s = await startServer({ COURIER_PROVIDER: 'shiprocket', SHIPROCKET_EMAIL: 'api@shop.test', SHIPROCKET_PASSWORD: 'wrong', SHIPROCKET_BASE_URL: fake.url });
  try {
    await s.login('shop');
    const { order } = (await s.post('/api/orders', orderBody())).data;
    const r = await s.post(`/api/staff/orders/${order.id}/dispatch`, {}, { as: 'shop' });
    assert.equal(r.status, 502);
    assert.match(r.data.error, /Shiprocket sign-in failed/);
    assert.equal((await s.get(`/api/staff/orders/${order.id}`, { as: 'shop' })).data.order.status, 'placed');
  } finally {
    await s.close();
    await fake.close();
  }
});

test('live Shiprocket quotes at checkout, when the owner switches them on', async () => {
  const fake = await fakeService(fakeShiprocket().routes);
  const s = await startServer({ COURIER_PROVIDER: 'shiprocket', SHIPROCKET_EMAIL: 'api@shop.test', SHIPROCKET_PASSWORD: 'sr-pass', SHIPROCKET_BASE_URL: fake.url });
  try {
    await s.login('owner');
    await s.put('/api/staff/settings', { liveQuotes: true }, { as: 'owner' });
    const q = await s.post('/api/quote', { areaId: 'node/294073614', pin: '600125', merchandise: 100 });
    assert.equal(q.data.live, true);
    assert.equal(q.data.deliveryCharge, 75.5, 'cheapest live rider ₹55.50 + ₹20 store fee');
    // Without a PIN code the planning estimate is used.
    assert.equal((await s.post('/api/quote', { areaId: 'node/294073614', merchandise: 100 })).data.deliveryCharge, 30.9);
  } finally {
    await s.close();
    await fake.close();
  }
});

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
