'use strict';
// New-order notifications for stores (web push): encrypted messages a phone can read, VAPID sign-in,
// and a push sent to the store's phone when an order comes in or moves to it.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const W = require('../../server/webpush');
const { startServer, orderBody } = require('./helpers');

/** A phone's push keys, as a browser makes them. */
function phoneKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}
/** Decrypts an aes128gcm push message the way the phone does (RFC 8291). */
function decrypt(body, phone) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const serverPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const secret = phone.ecdh.computeSecret(serverPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.ecdh.getPublicKey(), serverPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, phone.auth, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const out = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  assert.equal(out[out.length - 1], 2, 'last-record padding delimiter');
  return out.subarray(0, out.length - 1).toString();
}

test('push messages are encrypted for the phone and signed with the VAPID key', () => {
  const phone = phoneKeys();
  const body = W.encrypt(JSON.stringify({ title: 'New order' }), { endpoint: 'https://push.example/x', keys: phone.keys });
  assert.equal(body.readUInt32BE(16), 4096);
  assert.deepEqual(JSON.parse(decrypt(body, phone)), { title: 'New order' });

  const keys = W.newKeys();
  const auth = W.vapidAuth('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://kripfresh.com');
  const [, jwt, k] = auth.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, W.publicKeyOf(keys));
  assert.equal(Buffer.from(k, 'base64url').length, 65);
  const [h, p, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(claims.exp > Date.now() / 1000);
  const pub = crypto.createPublicKey({ key: keys.publicJwk, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('only real push subscriptions are accepted', () => {
  const phone = phoneKeys();
  assert.ok(W.validSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: phone.keys }));
  assert.equal(W.validSubscription({ endpoint: 'http://evil.example/x', keys: phone.keys }), null);
  assert.equal(W.validSubscription({ endpoint: 'https://push.example/x', keys: { p256dh: 'short', auth: phone.keys.auth } }), null);
  assert.equal(W.validSubscription(null), null);
});

test('a new order sends a push to the store it goes to, once; dead phones are dropped', async t => {
  process.env.KRIP_PUSH_ALLOW_HTTP = '1';
  const got = [];
  let gone = false;
  const push = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      got.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(req.url === '/dead' || gone ? 410 : 201).end();
    });
  });
  await new Promise(r => push.listen(0, '127.0.0.1', r));
  const s = await startServer();
  t.after(() => { s.close(); push.close(); delete process.env.KRIP_PUSH_ALLOW_HTTP; });

  await s.login('owner');
  const r = await s.call('POST', '/api/seller/signup', { shopName: 'Push Mart', name: 'Push Mart', phone: '9123400011', username: 'pushmart', password: 'pushmart-pass-1', agree: true }, { as: 'pushmart' });
  assert.equal(r.status, 201);
  await s.post('/api/staff/sellers/pushmart/status', { status: 'approved' }, { as: 'owner' });
  await s.post('/api/staff/sellers/pushmart/fee', { status: 'waived' }, { as: 'owner' });
  assert.equal((await s.put('/api/seller/profile', { location: '13.014753, 80.174494' }, { as: 'pushmart' })).status, 200);
  await s.app.store.putProduct({ id: 'pushmango', seller: 'pushmart', sellerName: 'Push Mart', name: 'Mango', price: 80, mrp: 100, dept: 'fruits', size: '1 kg', img: 'assets/brand/mark-192.png', review: 'approved', createdAt: '2026-12-05T00:00:00.000Z' });
  await s.post('/api/staff/sellers/pushmart/status', { status: 'approved' }, { as: 'owner' }); // the catalogue picks the product up

  const key = await s.get('/api/seller/push', { as: 'pushmart' });
  assert.equal(key.status, 200);
  assert.equal(Buffer.from(key.data.key, 'base64url').length, 65);
  assert.notEqual((await s.get('/api/seller/push')).status, 200, 'stores only');

  const phone = phoneKeys();
  const base = `http://127.0.0.1:${push.address().port}`;
  assert.equal((await s.post('/api/seller/push', { subscription: { endpoint: `${base}/phone1`, keys: phone.keys } }, { as: 'pushmart' })).status, 200);
  assert.equal((await s.post('/api/seller/push', { subscription: { endpoint: `${base}/dead`, keys: phone.keys } }, { as: 'pushmart' })).status, 200);
  assert.equal((await s.post('/api/seller/push', { subscription: { endpoint: 'nope', keys: phone.keys } }, { as: 'pushmart' })).status, 400);

  const o = await s.post('/api/orders', orderBody({ address: { areaId: 'node/294073596', line: '1 Main Road', pin: '600125' }, items: [{ id: 'pushmango', qty: 1 }] }));
  assert.equal(o.status, 201, JSON.stringify(o.data));
  const toPhone = got.filter(g => g.url === '/phone1');
  assert.equal(toPhone.length, 1);
  assert.match(toPhone[0].headers.authorization, /^vapid t=.+, k=.+$/);
  assert.equal(toPhone[0].headers['content-encoding'], 'aes128gcm');
  const msg = JSON.parse(decrypt(toPhone[0].body, phone));
  assert.equal(msg.title, 'New Kripfresh order');
  assert.match(msg.body, new RegExp(`Order ${o.data.order.id}: 1 item`));
  assert.doesNotMatch(msg.body, /9876543210|Test Customer/, 'no customer details on the lock screen');

  // the dead phone was dropped; the live one stays
  const subs = await s.app.store.kvGet('webpush:subs:pushmart');
  assert.deepEqual(subs.map(x => x.url || x.endpoint), [`${base}/phone1`]);

  // the store's orders list does not send it again
  await s.get('/api/seller/orders', { as: 'pushmart' });
  assert.equal(got.filter(g => g.url === '/phone1').length, 1);

  // a phone whose push service says it's gone is removed
  gone = true;
  await s.post('/api/orders', orderBody({ address: { areaId: 'node/294073596', line: '1 Main Road', pin: '600125' }, items: [{ id: 'pushmango', qty: 1 }] }));
  assert.deepEqual(await s.app.store.kvGet('webpush:subs:pushmart'), []);
});
