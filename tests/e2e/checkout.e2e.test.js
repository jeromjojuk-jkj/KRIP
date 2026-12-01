// End-to-end checkout test in a real browser.
// Needs Playwright with Chromium:  npm i -D playwright && npx playwright install chromium
// Run:  npm run test:e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional dependency */ }
const PAGE = 'file://' + path.resolve(__dirname, '../../index.html');
const skip = !chromium && 'playwright is not installed';

async function openShop(browser, viewport = { width: 1280, height: 900 }) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(PAGE);
  return { page, errors };
}

async function addToCart(page, id, times = 1) {
  for (let i = 0; i < times; i++) await page.click(`#shelves [data-inc="${id}"] >> nth=0`);
}

async function pickArea(page, text, expectFirst) {
  await page.fill('#areaInput', text);
  const first = page.locator('#areaList .area-opt').first();
  if (expectFirst) assert.match(await first.innerText(), expectFirst);
  await page.press('#areaInput', 'Enter');
}

async function login(page, phone = '9876543210', name = 'Test Customer') {
  await page.fill('#phoneInput', phone);
  await page.press('#phoneInput', 'Enter');
  await page.keyboard.type(await page.textContent('#demoOtp'));
  if (await page.isVisible('#stepName')) {
    await page.fill('#nameInput', name);
    await page.press('#nameInput', 'Enter');
  }
}

test('checkout: one delivery charge with the store fee folded in, from area to placed order', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser);
    assert.equal(await page.textContent('#locEta'), 'Select delivery area');

    await addToCart(page, 1, 2);  // Banana ₹49 × 2
    await addToCart(page, 17);    // Orange juice ₹110
    await page.click('#cartBtn');

    // Before an address: no delivery amount yet, and no separate store/handling fee anywhere.
    const bill = page.locator('.bill');
    assert.match(await bill.innerText(), /Delivery charge\s+Add address/);
    assert.match(await bill.innerText(), /To pay\s+₹208/);

    // Address: Mugalivakkam is 1.09 road km → courier ₹10.90 + store fee ₹20 = ₹30.90 shown as ONE charge.
    await page.click('#drawerFoot [data-act="addr"] >> nth=0');
    await page.click('#locForm button[type=submit]');
    assert.equal(await page.textContent('#locErr'), 'Please choose your area from the list');
    await page.fill('#areaInput', 'zzzz');
    assert.match(await page.innerText('#areaList'), /No matching area/);
    await pickArea(page, 'mugali', /Mugalivakkam\s+Alandur · Ward 156 · 1\.1 km away/);
    assert.match(await page.innerText('#areaQuote'), /Delivery charge ₹30\.90/);
    await page.fill('#addrInput', '12, 2nd Cross Street');
    await page.click('#locForm button[type=submit]');

    assert.equal(await page.textContent('#locEta'), 'Delivery in 15 mins');
    assert.equal(await page.textContent('#address'), '12, 2nd Cross Street, Mugalivakkam');
    assert.match(await bill.innerText(), /Delivery charge\s+₹30\.90/);
    assert.match(await bill.innerText(), /To pay\s+₹238\.90/);
    assert.doesNotMatch(await page.innerText('#drawer'), /store fee|handling/i, 'store fee must not be shown separately');

    // The tip is optional and stays separate.
    await page.click('[data-tip="20"]');
    assert.match(await bill.innerText(), /Delivery partner tip\s+₹20\s+To pay\s+₹258\.90/);
    await page.click('[data-tip="0"]');

    // Login is required, then the order is placed.
    assert.equal((await page.textContent('#drawerFoot .pay')).trim(), 'Login to proceed');
    await page.click('#drawerFoot .pay');
    await login(page);
    await page.click('[data-act="pay"]');
    assert.match(await page.innerText('#drawerBody'), /3 items · ₹238\.90/);
    assert.doesNotMatch(await page.innerText('#drawer'), /store fee|handling/i);

    // The shop's record keeps the breakdown that customers never see.
    const [order] = await page.evaluate(() => JSON.parse(localStorage.getItem('krip.orders.9876543210')));
    assert.equal(order.merchandise, 208);
    assert.deepEqual(
      { charge: order.delivery.charge, courier: order.delivery.courierEstimate, storeFee: order.delivery.storeFee, km: order.delivery.km },
      { charge: 30.9, courier: 10.9, storeFee: 20, km: 1.09 },
    );
    assert.equal(order.total, 238.9);
    assert.equal(order.address, '12, 2nd Cross Street, Mugalivakkam, Chennai');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('checkout: far areas cost more; search finds alternate names', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser);
    await addToCart(page, 20); // Atta ₹249
    await page.click('#locationBtn');
    await pickArea(page, 't nagar', /Thiyagaraya Nagar\s+Kodambakkam · Ward 133/); // found via its alternate name
    const quote = await page.innerText('#areaQuote');
    const charge = Number(/Delivery charge ₹([\d.]+)/.exec(quote)[1]);
    const area = await page.evaluate(() => CHENNAI_DELIVERY.areas.find(a => a.name === 'Thiyagaraya Nagar'));
    assert.ok(area.km > 9 && charge > 100, 'a farther area costs more');
    assert.equal(charge, Math.round((area.km * 10 + 20) * 100) / 100);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('checkout works on a phone screen without sideways scrolling', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser, { width: 390, height: 844 });
    await addToCart(page, 5);
    await page.click('#cartBar');
    await page.click('#drawerFoot [data-act="addr"] >> nth=0');
    await pickArea(page, 'Velachery');
    await page.fill('#addrInput', 'Flat 4B, Lake View Road');
    await page.click('#locForm button[type=submit]');
    assert.match(await page.innerText('.bill'), /Delivery charge\s+₹[\d.]+/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
