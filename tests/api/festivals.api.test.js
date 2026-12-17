// The shop's festival look and delivery time: what the shop is told, and the owner's settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, MUGALIVAKKAM, PICKLE } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); await s.login('owner'); });
test.after(() => s.close());

test('the shop can preview any festival look', async () => {
  const r = await s.get('/api/config?festival=pongal');
  assert.equal(r.status, 200);
  assert.equal(r.data.season.id, 'pongal');
  assert.equal(r.data.season.preview, true);
  assert.equal((await s.get('/api/config?festival=none')).data.season, null);
  assert.deepEqual(r.data.eta, { base: 18, perKm: 3 });
});

test('only the owner changes the festival look; bad dates are refused', async () => {
  assert.notEqual((await s.put('/api/staff/seasons', { seasons: { mode: 'off' } })).status, 200);
  const bad = await s.put('/api/staff/seasons', { seasons: { dates: { 'onam:2027': '2026-09-01' } } }, { as: 'owner' });
  assert.equal(bad.status, 400);
  const ok = await s.put('/api/staff/seasons', { seasons: { mode: 'off', off: ['christmas'] } }, { as: 'owner' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.seasonSettings, { mode: 'off', off: ['christmas'], dates: {} });
  assert.equal(ok.data.seasons.festivals.length, 15);
  assert.equal((await s.get('/api/config')).data.season, null, 'off: the usual look');
  assert.equal((await s.get('/api/config?festival=onam')).data.season.id, 'onam', 'a preview still works');
  const pinned = await s.put('/api/staff/seasons', { seasons: { mode: 'deepavali' } }, { as: 'owner' });
  assert.equal(pinned.status, 200);
  assert.equal((await s.get('/api/config')).data.season.id, 'deepavali');
});

test('the owner sets the delivery time; quotes and the shop follow it', async () => {
  assert.equal((await s.put('/api/staff/settings', { eta: { base: 3, perKm: 2 } }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/settings', { eta: { base: 30, perKm: 40 } }, { as: 'owner' })).status, 400);
  assert.equal((await s.put('/api/staff/settings', { eta: { base: 30, perKm: 2 } }, { as: 'owner' })).status, 200);
  assert.deepEqual((await s.get('/api/config')).data.eta, { base: 30, perKm: 2 });
  const q = await s.post('/api/quote', { areaId: MUGALIVAKKAM, items: [{ id: PICKLE.id, qty: 1 }] });
  assert.equal(q.data.etaMinutes, 35); // 30 + 2 × 1.09 km, rounded up to 5 minutes
});
