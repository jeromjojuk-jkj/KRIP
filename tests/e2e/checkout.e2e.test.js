// End-to-end checkout tests in a real browser, using the store's real catalogue.
// Needs Playwright with Chromium:  npm i -D playwright && npx playwright install chromium
// Run:  npm run test:e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional dependency */ }
const PAGE = 'file://' + path.resolve(__dirname, '../../index.html');
const skip = !chromium && 'playwright is not installed';

const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const inr = n => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const rx = s => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

async function openShop(browser, viewport = { width: 1280, height: 900 }) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Product images live on other websites; keep tests offline and fast.
  await page.route(/^https?:\/\//, route => route.abort());
  await page.goto(PAGE);
  return { page, errors };
}

// A packaged product (sold per piece) and a loose vegetable (sold per kg) from the real catalogue.
const pickProducts = page => page.evaluate(() => {
  const pack = PRODUCTS.find(p => p.dept === 'snacks' && !p.kg && p.price >= 20 && p.price <= 100);
  const loose = PRODUCTS.find(p => p.dept === 'fresh' && p.kg);
  return { pack: { id: pack.id, name: pack.name, price: pack.price }, loose: { id: loose.id, name: loose.name, price: loose.price } };
});

async function search(page, text) {
  await page.fill('#search', text);
  await page.waitForFunction(t => document.querySelector('#listTitle').textContent.includes(t), text);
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

test('checkout: search, loose vegetables by weight, one delivery charge, login, order', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser);
    const { pack, loose } = await pickProducts(page);

    // Packaged item: find it by search, add two.
    await search(page, pack.name);
    await page.click(`#grid [data-inc="${pack.id}"]`);
    await page.click(`#grid [data-inc="${pack.id}"]`);
    assert.equal(await page.textContent(`#grid [data-ctl="${pack.id}"] .stepper span`), '2');

    // Loose vegetable: 250 g per tap.
    await page.click('.tab[data-tab="fresh"]');
    await page.click(`#grid [data-inc="${loose.id}"]`);
    assert.equal(await page.textContent(`#grid [data-ctl="${loose.id}"] .stepper span`), '250 g');
    await page.click(`#grid [data-inc="${loose.id}"]`);
    assert.equal(await page.textContent(`#grid [data-ctl="${loose.id}"] .stepper span`), '500 g');

    const items = round2(pack.price * 2 + loose.price * 0.5);
    await page.click('#cartBtn');
    const bill = page.locator('.bill');
    assert.match(await bill.innerText(), /Delivery charge\s+Add address/);
    assert.match(await bill.innerText(), rx(`To pay\n${inr(items)}`));

    // Mugalivakkam is 1.09 road km: ₹10.90 courier + ₹20 store fee = ₹30.90, shown as ONE charge.
    await page.click('#drawerFoot [data-act="addr"] >> nth=0');
    await pickArea(page, 'mugali', /Mugalivakkam\s+Alandur · Ward 156 · 1\.1 km away/);
    await page.fill('#addrInput', '12, 2nd Cross Street');
    await page.click('#locForm button[type=submit]');
    const total = round2(items + 30.9);
    assert.match(await bill.innerText(), /Delivery charge\s+₹30\.90/);
    assert.match(await bill.innerText(), rx(`To pay\n${inr(total)}`));
    assert.doesNotMatch(await page.innerText('#drawer'), /store fee|handling/i, 'store fee must not be shown separately');
    assert.equal(await page.textContent('#locEta'), 'Delivery in 15 mins');

    // Login is required, then the order is placed.
    await page.click('#drawerFoot .pay');
    await login(page);
    await page.click('[data-act="pay"]');
    assert.match(await page.innerText('#drawerBody'), rx(`3 items · ${inr(total)}`)); // 2 packs + 1 loose item
    assert.doesNotMatch(await page.innerText('#drawer'), /store fee|handling/i);

    const [order] = await page.evaluate(() => JSON.parse(localStorage.getItem('krip.orders.9876543210')));
    assert.equal(order.merchandise, items);
    assert.deepEqual(order.items.map(i => [i.id, i.qty, i.total]),
      [[pack.id, 2, round2(pack.price * 2)], [loose.id, 2, round2(loose.price * 0.5)]]);
    assert.deepEqual({ charge: order.delivery.charge, storeFee: order.delivery.storeFee }, { charge: 30.9, storeFee: 20 });
    assert.equal(order.total, total);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('catalogue: departments, "show more", and search across 6,000+ products', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser);
    assert.equal(await page.locator('#catGrid .tile').count(), await page.evaluate(() => DEPTS.length));
    await page.click('.tab[data-tab="personal"]');
    const count = Number((await page.textContent('#listCount')).replace(/\D/g, ''));
    assert.ok(count > 48);
    assert.equal(await page.locator('#grid .card').count(), 48);
    await page.click('#moreWrap button');
    assert.equal(await page.locator('#grid .card').count(), Math.min(96, count));

    await page.click('.tab[data-tab="all"]');
    await search(page, 'bru');
    assert.match(await page.locator('#grid h4').first().textContent(), /^Bru\b/i, 'whole-word matches come first');
    await search(page, 'zzzzqq');
    assert.equal(await page.isVisible('#empty'), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('checkout: far areas cost more; search finds alternate area names', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser);
    await page.click('#shelves [data-inc] >> nth=0');
    await page.click('#locationBtn');
    await pickArea(page, 't nagar', /Thiyagaraya Nagar\s+Kodambakkam · Ward 133/); // found via its alternate name
    const charge = Number(/Delivery charge ₹([\d.]+)/.exec(await page.innerText('#areaQuote'))[1]);
    const area = await page.evaluate(() => CHENNAI_DELIVERY.areas.find(a => a.name === 'Thiyagaraya Nagar'));
    assert.equal(charge, round2(area.km * 10 + 20));
    assert.ok(charge > 100, 'a farther area costs more');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('checkout works on a phone screen without sideways scrolling', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openShop(browser, { width: 390, height: 844 });
    await page.click('#shelves [data-inc] >> nth=0');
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
