// Product photos: the shop uploads a cleaned-up photo or hides a poor one; the storefront shows it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, PICKLE } = require('./helpers');

// The smallest valid WebP header the server checks for, plus some bytes.
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 3)]);

test('the shop replaces, hides and restores a product photo', async t => {
  const s = await startServer();
  t.after(() => s.close());
  await s.login('shop');
  const put = (body, as = 'shop', id = PICKLE.id) => s.call('PUT', `/api/staff/photos/${id}`, body, { as });

  assert.deepEqual((await s.get('/api/config')).data.photos, {});
  assert.equal((await s.call('PUT', `/api/staff/photos/${PICKLE.id}`, { hidden: true })).status, 404, 'staff route only on the portals');

  const r = await put({ image: WEBP.toString('base64'), type: 'image/webp' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const v = r.data.photo;
  assert.match(v, /^[0-9a-f]{8}$/);
  assert.deepEqual((await s.get('/api/config')).data.photos, { [PICKLE.id]: v });

  const img = await s.call('GET', `/api/photos/${PICKLE.id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.match(img.headers.get('cache-control'), /immutable/);

  // A JPEG works too; anything else is refused.
  assert.equal((await put({ image: JPEG.toString('base64'), type: 'image/jpeg' })).status, 200);
  assert.equal((await put({ image: Buffer.from('<svg/>').toString('base64'), type: 'image/webp' })).status, 400);
  assert.equal((await put({ image: WEBP.toString('base64'), type: 'image/svg+xml' })).status, 400);
  assert.equal((await put({ image: 'not base64!', type: 'image/webp' })).status, 400);
  assert.equal((await put({ image: WEBP.toString('base64'), type: 'image/webp' }, 'shop', 'nope')).status, 404);
  const big = Buffer.concat([WEBP, Buffer.alloc(310 * 1024)]);
  assert.equal((await put({ image: big.toString('base64'), type: 'image/webp' })).status, 413);

  // Hide a poor photo: the shop shows a plain tile and the picture is gone.
  assert.equal((await put({ hidden: true })).status, 200);
  assert.deepEqual((await s.get('/api/config')).data.photos, { [PICKLE.id]: '' });
  assert.equal((await s.call('GET', `/api/photos/${PICKLE.id}`)).status, 404);

  // Back to the catalogue photo.
  assert.equal((await s.call('DELETE', `/api/staff/photos/${PICKLE.id}`, undefined, { as: 'shop' })).status, 200);
  assert.deepEqual((await s.get('/api/config')).data.photos, {});
  assert.equal((await s.call('PUT', `/api/staff/photos/${PICKLE.id}`, { hidden: true })).status, 404, 'customers cannot change photos');
});
