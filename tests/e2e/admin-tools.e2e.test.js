// End-to-end: the admin tools in a real browser (dashboard periods, search, notifications, the customer page with
// notes, two-step sign-in, and an admin team member who sees only the areas the owner gave them).
// Run:  npm run test:e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, orderBody, PICKLE } = require('../api/helpers');
const I = require('../../server/insights');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional dependency */ }
const skip = !chromium && 'playwright is not installed';

let server;
let browser;
test.before(async () => {
  if (skip) return;
  server = await startServer();
  for (const [phone, name, qty] of [['9876543210', 'Asha Kumar', 2], ['9123456780', 'Ravi Shankar', 1]]) {
    const r = await server.post('/api/orders', orderBody({ customer: { phone, name }, items: [{ id: PICKLE.id, qty }] }));
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  browser = await chromium.launch();
});
test.after(async () => {
  if (skip) return;
  await browser.close();
  await server.close();
});

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(/^https:\/\//, route => route.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return { page, errors };
}

async function signIn(page, user, password, code) {
  await page.goto(server.adminBase);
  await page.waitForSelector('#loginView:not([hidden])');
  await page.fill('#loginUser', user);
  await page.fill('#loginPass', password);
  await page.click('#loginForm button[type=submit]');
  if (code) {
    await page.waitForSelector('#loginCodeWrap:not([hidden])');
    await page.fill('#loginCode', code());
    await page.click('#loginForm button[type=submit]');
  }
}

test('owner: dashboard periods, search, notifications and a customer note', { skip }, async () => {
  const { page, errors } = await newPage();
  await signIn(page, 'owner', 'owner-pass-1');
  await page.waitForSelector('#dashboardView:not([hidden])');
  await page.waitForFunction(() => /Orders/i.test(document.querySelector('#dashKpis').textContent));
  assert.match(await page.textContent('#dashKpis'), /Orders2/);
  assert.match(await page.textContent('#dashTop'), /Pickle/i);
  await page.click('#dashDays [data-days="7"]');
  await page.waitForFunction(() => /7 days/.test(document.querySelector('#dashSub').textContent));

  // search: a customer, then open their page and keep a note
  await page.fill('#admSearch', 'ravi');
  await page.waitForSelector('#admSearchPop:not([hidden]) .sp-item');
  assert.match(await page.textContent('#admSearchPop'), /Ravi Shankar/);
  await page.click('#admSearchPop .sp-item:has-text("Ravi Shankar") >> nth=-1');
  await page.waitForSelector('.cust-dlg[open]');
  await page.fill('.cust-dlg .note-form textarea', 'Prefers delivery after 6 pm');
  await page.click('.cust-dlg .note-form button[type=submit]');
  await page.waitForFunction(() => /after 6 pm/.test(document.querySelector('.cust-dlg .note-list').textContent));
  await page.keyboard.press('Escape');

  // notifications: new orders; opening the bell marks them read
  await page.waitForSelector('#bellCount:not([hidden])');
  await page.click('#bellBtn');
  await page.waitForSelector('#bellPop:not([hidden])');
  assert.match(await page.textContent('#bellPop'), /New order KR/);
  await page.waitForFunction(() => document.querySelector('#bellCount').textContent.trim() === '1'); // only the two-step reminder
  assert.deepEqual(errors, []);
});

test('two-step sign-in: set up on the Security page, then needed to sign in', { skip }, async () => {
  const { page, errors } = await newPage();
  await signIn(page, 'owner', 'owner-pass-1');
  await page.waitForSelector('#dashboardView:not([hidden])');
  await page.goto(server.adminBase + '#security');
  await page.click('#mfaStart');
  const secret = (await page.textContent('#mfaPanel .setup-key')).trim();
  await page.fill('#mfaPanel [name=code]', I.totp(secret));
  await page.click('#mfaConfirm button[type=submit]');
  await page.waitForFunction(() => /On/.test(document.querySelector('#mfaPanel h2').textContent));
  assert.match(await page.textContent('#loginTable'), /owner/);

  await page.click('#signOut');
  await signIn(page, 'owner', 'owner-pass-1', () => '000000');
  await page.waitForFunction(() => document.querySelector('#loginErr').textContent.length > 0);
  await page.fill('#loginCode', I.totp(secret));
  await page.click('#loginForm button[type=submit]');
  await page.waitForSelector('#dashboardView:not([hidden])');

  // turn it off again so other tests sign in with the password alone
  await page.goto(server.adminBase + '#security');
  await page.fill('#mfaOff [name=password]', 'owner-pass-1');
  await page.click('#mfaOff button[type=submit]');
  await page.waitForFunction(() => /Off/.test(document.querySelector('#mfaPanel h2').textContent));
  assert.deepEqual(errors, []);
});

test('an admin team member sees only the areas the owner ticked', { skip }, async () => {
  const owner = await newPage();
  await signIn(owner.page, 'owner', 'owner-pass-1');
  await owner.page.waitForSelector('#dashboardView:not([hidden])');
  await owner.page.goto(server.adminBase + '#staff');
  await owner.page.click('#teamAdd');
  const dlg = owner.page.locator('dialog.adm-dlg[open]');
  await dlg.locator('[name=username]').fill('priya');
  await dlg.locator('[name=name]').fill('Priya');
  await dlg.locator('[name=password]').fill('priya-pass-1');
  await dlg.locator('[name=perm][value=orders]').check();
  await dlg.locator('[name=perm][value=customers]').check();
  await dlg.locator('button[type=submit]').click();
  await owner.page.waitForFunction(() => /Priya/.test(document.querySelector('#teamTable').textContent));

  const { page, errors } = await newPage();
  await signIn(page, 'priya', 'priya-pass-1');
  await page.waitForSelector('#staffNav [data-view="orders"]:not([hidden])');
  const visible = await page.$$eval('#staffNav [data-view]', bs => bs.filter(b => !b.hidden).map(b => b.dataset.view));
  assert.deepEqual(visible.sort(), ['customers', 'orders', 'security']);
  assert.match(await page.textContent('#staffUser'), /Priya · Team/);
  const r = await page.evaluate(() => fetch('/api/staff/insights?days=7').then(x => x.status));
  assert.equal(r, 403);
  assert.deepEqual(errors, []);
  assert.deepEqual(owner.errors, []);
});
