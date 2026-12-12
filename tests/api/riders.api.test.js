// Delivery riders: the owner adds rider accounts; riders sign in on their own portal (shop/rider/ or RIDER_HOST),
// take orders that are ready, and mark them delivered with the cash collected. Riders reach nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('./helpers');

let s;
const R = { site: 'rider' };
const as = who => ({ as: who, site: 'rider' });
test.before(async () => {
  s = await startServer();
  await s.login('owner');
});
test.after(() => s.close());

async function newOrder(extra = {}) {
  const r = await s.post('/api/orders', orderBody({ items: [{ id: PICKLE.id, qty: 1 }], ...extra }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { ...r.data.order, token: r.data.token };
}

test('the owner adds, edits and lists riders; riders are not shop accounts', async () => {
  let r = await s.post('/api/staff/riders', { username: 'kumar', password: 'rider-pass-1', name: 'Kumar', phone: '98400 12345' }, { as: 'owner' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.riders[0].phone, '9840012345');
  r = await s.post('/api/staff/riders', { username: 'kumar', password: 'rider-pass-1', name: 'Kumar two', phone: '9840012345' }, { as: 'owner' });
  assert.equal(r.status, 409);
  r = await s.post('/api/staff/riders', { username: 'bad', password: 'rider-pass-1', name: 'Bad', phone: '12345' }, { as: 'owner' });
  assert.equal(r.status, 400);
  r = await s.post('/api/staff/riders', { username: 'mani', password: 'rider-pass-2', name: 'Mani', phone: '9840054321' }, { as: 'owner' });
  assert.equal(r.status, 201);
  const users = (await s.get('/api/staff/users', { as: 'owner' })).data.users.map(u => u.user);
  assert.ok(!users.includes('kumar'), 'riders are listed on their own');
  // riders cannot sign in to the admin or vendor portal, and staff cannot sign in to the rider portal
  for (const site of ['admin', 'vendor']) {
    assert.equal((await s.post('/api/staff/login', { username: 'kumar', password: 'rider-pass-1' }, { site })).status, 401);
  }
  assert.equal((await s.post('/api/staff/login', { username: 'shop', password: 'shop-pass-1' }, R)).status, 401);
});

test('the rider portal is served at /rider/ on the shop and its API only works there', async () => {
  const page = await fetch(s.base + '/rider/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Deliver with Kripfresh/);
  const redirect = await fetch(s.base + '/rider', { redirect: 'manual' });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), '/rider/');
  assert.equal((await fetch(s.base + '/rider/admin.js')).status, 404, 'no admin files on the rider portal');
  const login = await fetch(s.base + '/rider/api/staff/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'kumar', password: 'rider-pass-1' }) });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /^krip_rider=/);
  assert.equal((await s.get('/api/rider/jobs')).status, 404, 'not on the shop itself');
});

test('a rider takes a ready order, the customer sees them, and cash must be collected to deliver', async () => {
  await s.call('POST', '/api/staff/login', { username: 'kumar', password: 'rider-pass-1' }, as('kumar'));
  await s.call('POST', '/api/staff/login', { username: 'mani', password: 'rider-pass-2' }, as('mani'));
  const o = await newOrder();
  let jobs = (await s.get('/api/rider/jobs', as('kumar'))).data;
  const job = jobs.ready.find(j => j.id === o.id);
  assert.ok(job, 'the new order is ready to pick up');
  assert.equal(job.toCollect, o.total);
  assert.equal(job.customer.phone, '9876543210');

  let r = await s.post(`/api/rider/jobs/${o.id}/take`, {}, as('kumar'));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.job.status, 'rider_assigned', 'on the way to the store');
  r = await s.post(`/api/rider/jobs/${o.id}/picked-up`, {}, as('kumar'));
  assert.equal(r.data.job.status, 'picked_up', 'collected: on the way to the customer');
  r = await s.post(`/api/rider/jobs/${o.id}/take`, {}, as('mani'));
  assert.equal(r.status, 409, 'another rider cannot take it');
  assert.equal((await s.post(`/api/rider/jobs/${o.id}/delivered`, { cash: true }, as('mani'))).status, 409, 'nor deliver it');

  const track = await s.get(`/api/orders/${o.id}?token=${o.token}`);
  assert.deepEqual(track.data.order.rider, { name: 'Kumar', phone: '9840012345' });

  jobs = (await s.get('/api/rider/jobs', as('kumar'))).data;
  assert.ok(!jobs.ready.some(j => j.id === o.id));
  assert.equal(jobs.mine[0].id, o.id);
  assert.equal(jobs.mine[0].address.line.length > 0, true);

  r = await s.post(`/api/rider/jobs/${o.id}/delivered`, {}, as('kumar'));
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Collect/);
  r = await s.post(`/api/rider/jobs/${o.id}/delivered`, { cash: true }, as('kumar'));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.job.status, 'delivered');
  assert.equal(r.data.job.payment.status, 'cod_collected');

  jobs = (await s.get('/api/rider/jobs', as('kumar'))).data;
  assert.equal(jobs.done.length, 1);
  assert.equal(jobs.cash, o.total);
  const list = (await s.get('/api/staff/riders', { as: 'owner' })).data.riders;
  assert.deepEqual(list.find(x => x.user === 'kumar').today, { delivered: 1, cash: o.total, earned: 0 });
});

test('a rider reports a problem or gives the order back', async () => {
  const o = await newOrder();
  await s.post(`/api/rider/jobs/${o.id}/take`, {}, as('mani'));
  let r = await s.post(`/api/rider/jobs/${o.id}/problem`, { note: 'Customer not answering' }, as('mani'));
  assert.equal(r.status, 200);
  assert.equal(r.data.job.status, 'issue');
  assert.match(r.data.job.problem, /not answering/);
  r = await s.post(`/api/rider/jobs/${o.id}/return`, {}, as('mani'));
  assert.equal(r.status, 200);
  const jobs = (await s.get('/api/rider/jobs', as('mani'))).data;
  assert.ok(jobs.ready.some(j => j.id === o.id), 'back with the shop');
  assert.equal(jobs.mine.length, 0);
  const track = await s.get(`/api/orders/${o.id}?token=${o.token}`);
  assert.equal(track.data.order.rider, null);
});

test('riders reach nothing but their own routes, and a switched-off rider is signed out', async () => {
  for (const [m, p] of [['GET', '/api/staff/orders'], ['GET', '/api/staff/me'], ['GET', '/api/staff/riders']]) {
    assert.equal((await s.call(m, p, undefined, as('kumar'))).status, 404, `${p} is not on the rider portal`);
  }
  assert.equal((await s.get('/api/rider/jobs', { as: 'owner' })).status, 404, 'staff cannot use the rider API on the admin portal');
  assert.equal((await s.get('/api/staff/session', as('kumar'))).data.name, 'Kumar');

  let r = await s.put('/api/staff/riders/kumar', { active: false }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await s.get('/api/rider/jobs', as('kumar'))).status, 401);
  r = await s.post('/api/staff/login', { username: 'kumar', password: 'rider-pass-1' }, R);
  assert.equal(r.status, 403);
  r = await s.call('DELETE', '/api/staff/riders/kumar', undefined, { as: 'owner' });
  assert.equal(r.status, 200);
  assert.ok(!r.data.riders.some(x => x.user === 'kumar'));
  assert.equal((await s.post('/api/staff/riders', { username: 'x1', password: 'rider-pass-1', name: 'X', phone: '9840000000' }, { as: 'shop' })).status, 404);
});

test('anyone can register as a rider; they wait for the owner to approve them', async () => {
  const form = { name: 'Selvam R', phone: '9840077777', area: 'Porur', vehicle: 'bike', vehicleNo: 'tn 09 ab 1234', licence: 'TN09 20190012345',
    upi: 'selvam@okaxis', username: 'selvam', password: 'selvam-pass-1', agree: true };
  let r = await s.call('POST', '/api/rider/signup', { ...form, vehicleNo: '' }, as('selvam'));
  assert.equal(r.status, 400);
  assert.match(r.data.error, /vehicle number/);
  r = await s.call('POST', '/api/rider/signup', { ...form, agree: false }, as('selvam'));
  assert.equal(r.status, 400);
  assert.equal((await s.post('/api/rider/signup', form)).status, 404, 'only on the rider portal');
  r = await s.call('POST', '/api/rider/signup', form, as('selvam'));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.status, 'pending');
  assert.equal((await s.call('POST', '/api/rider/signup', form, as('x'))).status, 409, 'username taken');
  // a bicycle needs no vehicle number or licence
  r = await s.call('POST', '/api/rider/signup', { ...form, vehicle: 'cycle', vehicleNo: '', licence: '', username: 'cyclist', phone: '9840077778' }, as('cyclist'));
  assert.equal(r.status, 201, JSON.stringify(r.data));

  // signed in straight away, but no orders until approved
  assert.equal((await s.get('/api/staff/session', as('selvam'))).data.status, 'pending');
  r = await s.get('/api/rider/jobs', as('selvam'));
  assert.equal(r.status, 403);
  assert.match(r.data.error, /being checked/);

  const list = (await s.get('/api/staff/riders', { as: 'owner' })).data.riders;
  const me = list.find(x => x.user === 'selvam');
  assert.equal(list[0].status, 'pending', 'waiting riders come first');
  assert.equal(me.vehicleNo, 'TN09AB1234');
  assert.equal(me.vehicle, 'Motorbike');
  assert.equal(me.self, true);
  const bell = (await s.get('/api/staff/notifications', { as: 'owner' })).data.items;
  assert.ok(bell.some(n => /Riders waiting: 2/.test(n.title)));

  r = await s.put('/api/staff/riders/selvam', { status: 'approved' }, { as: 'owner' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await s.get('/api/rider/jobs', as('selvam'))).status, 200);

  r = await s.put('/api/staff/riders/cyclist', { status: 'rejected', statusNote: 'We need motor vehicles for now.' }, { as: 'owner' });
  assert.equal(r.status, 200);
  r = await s.post('/api/staff/login', { username: 'cyclist', password: 'selvam-pass-1' }, as('cyclist'));
  assert.equal(r.status, 200, 'can still sign in to see why');
  assert.equal(r.data.status, 'rejected');
  assert.equal(r.data.statusNote, 'We need motor vehicles for now.');
  assert.equal((await s.get('/api/rider/jobs', as('cyclist'))).status, 403);
});
