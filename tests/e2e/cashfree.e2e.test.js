// End-to-end: online payment through Cashfree in a real browser. Cashfree's API is a local stand-in
// (tests/api/helpers.js) and its payment pop-up (sdk.cashfree.com/js/v3/cashfree.js) is replaced by a small
// script that pays, fails or closes, the way the real pop-up ends.
// Run:  npm run test:e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, fakeCashfree, CASHFREE_ENV } = require('../api/helpers');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional dependency */ }
const skip = !chromium && 'playwright is not installed';

let server;
let browser;
let cashfree;
let outcome = 'pay'; // what the next pop-up does: pay | fail | close
const opened = [];   // { mode, paymentSessionId } of each pop-up

// The pop-up: asks the test (below) what to do, then resolves the way Cashfree's checkout() does.
const SDK = `window.Cashfree = function ({ mode }) {
  return { checkout: async ({ paymentSessionId, redirectTarget }) => {
    const r = await fetch('https://sdk.cashfree.com/__popup?mode=' + mode + '&session=' + paymentSessionId + '&target=' + redirectTarget);
    return r.json();
  } };
};`;

test.before(async () => {
  if (skip) return;
  cashfree = await fakeCashfree();
  server = await startServer(CASHFREE_ENV(cashfree));
  browser = await chromium.launch();
});
test.after(async () => {
  if (skip) return;
  await browser.close();
  await server.close();
  await cashfree.close();
});

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, geolocation: { latitude: 13.0207, longitude: 80.1686 }, permissions: ['geolocation'] });
  await ctx.route(/^https:\/\//, route => route.abort());
  await ctx.route('https://sdk.cashfree.com/js/v3/cashfree.js', route => route.fulfill({ contentType: 'application/javascript', body: SDK }));
  await ctx.route(/^https:\/\/sdk\.cashfree\.com\/__popup/, route => {
    const q = new URL(route.request().url()).searchParams;
    opened.push({ mode: q.get('mode'), paymentSessionId: q.get('session'), target: q.get('target') });
    const orderId = q.get('session').replace(/^session_/, '');
    if (outcome === 'pay') cashfree.pay(orderId);
    if (outcome === 'fail') cashfree.pay(orderId, 'FAILED', 'Transaction declined by bank');
    const body = outcome === 'pay' ? { paymentDetails: { paymentMessage: 'Payment finished. Check status.' } }
      : outcome === 'fail' ? { error: { message: 'Transaction declined by bank' } } : { error: { message: 'Payment popup closed' } };
    route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => { // every message the shop shows (each fades after a moment)
    window.__toasts = [];
    new MutationObserver(() => { const el = document.querySelector('#toast'); if (el?.textContent) window.__toasts.push(el.textContent); })
      .observe(document, { subtree: true, childList: true, characterData: true });
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return { page, errors };
}

async function checkoutOnline(page, phone, name) {
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]');
  await page.waitForFunction(() => /Add your house/.test(document.querySelector('#geoStatus').textContent));
  await page.fill('#addrInput', `Flat 1A, ${await page.inputValue('#addrInput')}`);
  await page.click('#locForm button[type=submit]');
  await page.click('#shelves [data-inc] >> nth=0');
  await page.click('#cartBtn');
  await page.click('input[name=pay][value=online]');
  await page.click('#drawerFoot .pay');
  await page.fill('#phoneInput', phone);
  await page.press('#phoneInput', 'Enter');
  await page.keyboard.type(await page.textContent('#demoOtp'));
  if (await page.isVisible('#stepName')) {
    await page.fill('#nameInput', name);
    await page.press('#nameInput', 'Enter');
  }
  await page.waitForFunction(() => /Pay and place order/.test(document.querySelector('#drawerFoot .pay')?.innerText || ''));
  await page.click('#drawerFoot .pay');
}

test('Cashfree: the pop-up opens in test mode; once Cashfree says paid, the order is placed', { skip }, async () => {
  outcome = 'pay';
  const { page, errors } = await newPage();
  await checkoutOnline(page, '9123400001', 'Cashfree Payer');
  await page.waitForFunction(() => /Paid online/.test(document.querySelector('#drawerBody').innerText));
  assert.match(await page.innerText('#drawerBody'), /Order placed/);
  assert.deepEqual({ ...opened.at(-1), paymentSessionId: undefined }, { mode: 'sandbox', paymentSessionId: undefined, target: '_modal' });
  const id = (await page.textContent('#drawerTitle')).replace('Order ', '');
  const saved = await server.app.store.getOrder(id);
  assert.deepEqual([saved.status, saved.payment.status, saved.payment.gateway, saved.payment.confirmedBy], ['placed', 'paid', 'cashfree', 'checkout']);
  assert.deepEqual(errors, []);
});

test('Cashfree: a declined payment or a closed pop-up leaves the order waiting; paying again works', { skip }, async () => {
  outcome = 'fail';
  const { page, errors } = await newPage();
  await checkoutOnline(page, '9123400002', 'Second Try');
  await page.waitForFunction(() => /Waiting for payment/.test(document.querySelector('#drawerBody').innerText));
  await page.waitForFunction(() => window.__toasts.some(m => /declined by bank/.test(m)));
  outcome = 'close';
  await page.evaluate(() => { window.__toasts = []; });
  await page.click('[data-act="pay-now"]');
  await page.waitForFunction(() => window.__toasts.some(m => /^Payment not completed: Payment popup closed/.test(m)));
  assert.match(await page.innerText('#drawerBody'), /Waiting for payment/);
  outcome = 'pay';
  await page.click('[data-act="pay-now"]');
  await page.waitForFunction(() => /Paid online/.test(document.querySelector('#drawerBody').innerText));
  const sessions = opened.slice(-3).map(o => o.paymentSessionId);
  assert.equal(new Set(sessions).size, 3, 'a new Cashfree order for each attempt');
  assert.deepEqual(errors, []);
});

test('Cashfree: back from a full payment page (?paid=) the shop checks the payment and shows the order', { skip }, async () => {
  outcome = 'close';
  const { page, errors } = await newPage();
  await checkoutOnline(page, '9123400003', 'Redirect Payer');
  await page.waitForFunction(() => /Waiting for payment/.test(document.querySelector('#drawerBody').innerText));
  const id = (await page.textContent('#drawerTitle')).replace('Order ', '');
  cashfree.pay(opened.at(-1).paymentSessionId.replace(/^session_/, '')); // paid on the bank's page
  await page.goto(`${server.base}/?paid=${id}`);
  await page.waitForFunction(() => /Paid online/.test(document.querySelector('#drawerBody')?.innerText || ''));
  assert.equal(new URL(page.url()).search, '', 'the address is tidied up');
  assert.deepEqual(errors, []);
});
