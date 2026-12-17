// A store's own rider team: the store chooses, for each order, its own rider or another delivery partner.
// Its riders see only that store's orders it chose to deliver itself; Kripfresh's riders never see those.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody } = require('./helpers');

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 7)]).toString('base64');

let s;
let oilId;
const R = user => ({ as: user, site: 'rider' });
test.before(async () => {
  s = await startServer();
  let r = await s.call('POST', '/api/seller/signup', { shopName: 'Ravi Stores', name: 'Ravi Kumar', phone: '9123400000', username: 'ravi', password: 'ravi-pass-1', agree: true }, { as: 'ravi' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await s.login('owner');
  await s.post('/api/staff/sellers/ravi/size', { size: 'small' }, { as: 'owner' });
  const { payment } = (await s.post('/api/seller/fee/pay', {}, { as: 'ravi' })).data;
  const signed = (await s.post('/api/mock/pay', { orderId: payment.orderId }, { site: 'vendor' })).data;
  assert.equal((await s.post('/api/seller/fee/verify', signed, { as: 'ravi' })).status, 200);
  r = await s.post('/api/seller/products', { name: 'Groundnut Oil 1L', dept: 'staples', price: 180, mrp: 200, size: '1 L', image: WEBP, type: 'image/webp' }, { as: 'ravi' });
  oilId = r.data.product.id;
  await s.login('owner');
  await s.post('/api/staff/sellers/ravi/status', { status: 'approved' }, { as: 'owner' });
  for (const p of (await s.get('/api/staff/listings/review', { as: 'owner' })).data.products) {
    await s.post(`/api/staff/products/${p.id}/review`, { decision: 'approved' }, { as: 'owner' });
  }
  // a Kripfresh rider, added by the owner
  await s.post('/api/staff/riders', { username: 'kumar', password: 'rider-pass-1', name: 'Kumar', phone: '9840012345' }, { as: 'owner' });
  await s.call('POST', '/api/staff/login', { username: 'kumar', password: 'rider-pass-1' }, R('kumar'));
});
test.after(() => s.close());

async function order(items) {
  const r = await s.post('/api/orders', orderBody({ items }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { ...r.data.order, token: r.data.token };
}
const track = o => s.get(`/api/orders/${o.id}?token=${o.token}`).then(r => r.data.order);

test('a store adds its own riders; only that store manages them', async () => {
  let r = await s.post(`/api/seller/orders/${(await order([{ id: oilId, qty: 1 }])).id}/mode`, { mode: 'own' }, { as: 'ravi' });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.match(r.data.error, /Add a rider/);

  r = await s.post('/api/seller/riders', { name: 'Selvam', phone: '9840099999', username: 'selvam', password: 'short' }, { as: 'ravi' });
  assert.equal(r.status, 400);
  r = await s.post('/api/seller/riders', { name: 'Selvam', phone: '9840099999', username: 'selvam', password: 'selvam-pass-1' }, { as: 'ravi' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.riders[0].user, 'selvam');
  assert.equal((await s.post('/api/seller/riders', { name: 'Xavier', phone: '9840099998', username: 'kumar', password: 'some-pass-1' }, { as: 'ravi' })).status, 409, 'username taken');

  // the admin sees whose team the rider is in; another store cannot touch them
  const list = (await s.get('/api/staff/riders', { as: 'owner' })).data.riders;
  assert.deepEqual(list.find(x => x.user === 'selvam').team, { user: 'ravi', name: 'Ravi Stores' });
  assert.equal(list.find(x => x.user === 'kumar').team, null);
  assert.equal((await s.call('PUT', '/api/staff/riders/selvam', { name: 'Selvam K' }, { as: 'owner' })).status, 200, 'the admin can still change any rider');

  r = await s.call('POST', '/api/staff/login', { username: 'selvam', password: 'selvam-pass-1' }, R('selvam'));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.team, 'Ravi Stores');
});

test('own rider: only the store\'s riders see the order; they pick it up and deliver it', async () => {
  const o = await order([{ id: oilId, qty: 1 }]);
  let jobs = (await s.get('/api/rider/jobs', R('selvam'))).data;
  assert.ok(!jobs.ready.some(j => j.id === o.id), 'not until the store chooses its own rider');
  assert.ok((await s.get('/api/rider/jobs', R('kumar'))).data.ready.some(j => j.id === o.id), 'before a choice, Kripfresh riders can take it');

  let r = await s.post(`/api/seller/orders/${o.id}/mode`, { mode: 'own' }, { as: 'ravi' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.mode, 'own');
  assert.ok(!(await s.get('/api/rider/jobs', R('kumar'))).data.ready.some(j => j.id === o.id), 'Kripfresh riders no longer see it');
  assert.equal((await s.post(`/api/rider/jobs/${o.id}/take`, {}, R('kumar'))).status, 409);

  jobs = (await s.get('/api/rider/jobs', R('selvam'))).data;
  assert.equal(jobs.team, 'Ravi Stores');
  const job = jobs.ready.find(j => j.id === o.id);
  assert.ok(job, 'the store\'s rider sees it');
  assert.equal(job.pickups[0].name, 'Ravi Stores');

  r = await s.post(`/api/rider/jobs/${o.id}/take`, {}, R('selvam'));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.job.status, 'rider_assigned');
  let t = await track(o);
  assert.equal(t.status, 'rider_assigned');
  assert.deepEqual(t.rider, { name: 'Selvam K', phone: '9840099999' });
  const mine = (await s.get('/api/seller/orders', { as: 'ravi' })).data.orders.find(x => x.id === o.id);
  assert.equal(mine.delivery.name, 'Selvam K', 'the store sees which of its riders has it');
  assert.equal((await s.put(`/api/seller/orders/${o.id}/delivery`, { via: 'rapido', phone: '9840011111' }, { as: 'ravi' })).status, 409, 'its rider has it');

  r = await s.post(`/api/rider/jobs/${o.id}/picked-up`, {}, R('selvam'));
  assert.equal(r.data.job.status, 'picked_up');
  await s.post('/api/rider/location', { lat: 13.04, lon: 80.17 }, R('selvam'));
  assert.ok((await s.get('/api/seller/orders', { as: 'ravi' })).data.orders.find(x => x.id === o.id).live, 'the store sees where its rider is');
  r = await s.post(`/api/rider/jobs/${o.id}/delivered`, { cash: true }, R('selvam'));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  t = await track(o);
  assert.equal(t.status, 'delivered');
});

test('another delivery partner: the store adds who is coming, marks picked up, then delivered', async () => {
  const o = await order([{ id: oilId, qty: 1 }]);
  let r = await s.post(`/api/seller/orders/${o.id}/mode`, { mode: 'partner' }, { as: 'ravi' });
  assert.equal(r.data.order.mode, 'partner');
  assert.ok(!(await s.get('/api/rider/jobs', R('selvam'))).data.ready.some(j => j.id === o.id));
  assert.ok(!(await s.get('/api/rider/jobs', R('kumar'))).data.ready.some(j => j.id === o.id), 'no rider portal sees a partner delivery');
  assert.equal((await s.post(`/api/seller/orders/${o.id}/picked-up`, {}, { as: 'ravi' })).status, 409, 'add the partner first');

  r = await s.put(`/api/seller/orders/${o.id}/delivery`, { via: 'rapido', name: 'Suresh', phone: '9840011111', link: 'https://rapido.bike/t/1' }, { as: 'ravi' });
  assert.equal(r.data.order.status, 'rider_assigned');
  assert.equal((await track(o)).rider.name, 'Suresh');
  assert.equal((await s.post(`/api/seller/orders/${o.id}/mode`, { mode: 'own' }, { as: 'ravi' })).status, 409, 'already arranged');
  r = await s.post(`/api/seller/orders/${o.id}/picked-up`, {}, { as: 'ravi' });
  assert.equal(r.data.order.status, 'picked_up');
  r = await s.post(`/api/seller/orders/${o.id}/delivered`, {}, { as: 'ravi' });
  assert.equal(r.status, 200);
  assert.equal((await track(o)).status, 'delivered');
});

test('a store switches off or removes its own rider', async () => {
  let r = await s.call('PUT', '/api/seller/riders/selvam', { active: false }, { as: 'ravi' });
  assert.equal(r.status, 200);
  assert.equal(r.data.riders[0].active, false);
  assert.equal((await s.get('/api/rider/jobs', R('selvam'))).status, 401, 'signed out');
  assert.equal((await s.call('DELETE', '/api/seller/riders/kumar', undefined, { as: 'ravi' })).status, 404, 'not this store\'s rider');
  r = await s.call('DELETE', '/api/seller/riders/selvam', undefined, { as: 'ravi' });
  assert.equal(r.status, 200);
  assert.equal(r.data.riders.length, 0);
});
