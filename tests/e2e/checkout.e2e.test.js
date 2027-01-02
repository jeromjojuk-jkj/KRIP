// End-to-end tests in a real browser against the KRIP server (test payment gateway).
// Needs Playwright with Chromium:  npm i -D playwright && npx playwright install chromium
// Run:  npm run test:e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../api/helpers');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional dependency */ }
const skip = !chromium && 'playwright is not installed';

const MUGALIVAKKAM_GPS = { latitude: 13.0207, longitude: 80.1686 };
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const inr = n => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const rx = s => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

let server;
let browser;
test.before(async () => {
  if (skip) return;
  server = await startServer();
  await server.login('owner');
  // the festival look follows today's date; these tests check the usual look (the festival look has its own test)
  await server.put('/api/staff/seasons', { seasons: { mode: 'off' } }, { as: 'owner' });
  browser = await chromium.launch();
});
test.after(async () => {
  if (skip) return;
  await browser.close();
  await server.close();
});

async function newPage({ geo = true, viewport = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport, ...(geo ? { geolocation: MUGALIVAKKAM_GPS, permissions: ['geolocation'] } : {}) });
  await ctx.route(/^https:\/\//, route => route.abort()); // product images and fonts live elsewhere; keep tests offline
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return { page, errors };
}

/** First visit: the address dialog opens and detects the location; the customer adds a flat number. */
/** The detected address is saved on its own; the customer taps Edit to add their flat number. */
async function acceptDetectedAddress(page) {
  await page.waitForSelector('#addrAdded');
  assert.match(await page.innerText('#addrAdded'), /Address added from your location[\s\S]*12, Test Street, Mugalivakkam, 600125/);
  await page.click('#addrAdded [data-act="addr-edit"]');
  await page.waitForSelector('#locDialog[open]');
  assert.equal(await page.inputValue('#areaInput'), 'Mugalivakkam');
  assert.equal(await page.inputValue('#pinInput'), '600125');
  await page.fill('#addrInput', `Flat 2B, ${await page.inputValue('#addrInput')}`);
  await page.click('#locForm button[type=submit]');
  await page.waitForSelector('#locDialog:not([open])', { state: 'hidden' });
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

const pickProducts = page => page.evaluate(() => {
  const pack = PRODUCTS.find(p => p.dept === 'biscuits' && !p.kg && p.price >= 20 && p.price <= 100);
  const loose = PRODUCTS.find(p => p.dept === 'veg' && p.kg);
  return { pack: { id: pack.id, name: pack.name, price: pack.price }, loose: { id: loose.id, price: loose.price } };
});

/** Signs in to the admin portal (the owner) or the vendor portal (vendor accounts): two separate links. */
async function staffDashboard(user = 'shop', password = user === 'owner' ? 'owner-pass-1' : 'shop-pass-1') {
  const { page, errors } = await newPage({ geo: false });
  await page.goto(user === 'owner' ? server.adminBase : server.vendorBase);
  await page.waitForSelector('#loginView:not([hidden])');
  await page.fill('#loginUser', user);
  await page.fill('#loginPass', password);
  await page.click('#loginForm button[type=submit]');
  await page.waitForSelector(user === 'owner' ? '#dashboardView:not([hidden])' : '#ordersView:not([hidden])');
  return { page, errors };
}

test('checkout (cash on delivery): address detected, one delivery charge, sent out with a rider, tracking to the door', { skip }, async () => {
  const { page, errors } = await newPage();
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  assert.equal(await page.textContent('#locEta'), '35–40 mins');
  assert.equal(await page.textContent('#addrArea'), 'Mugalivakkam');

  // Cart: a packaged item × 2 and 500 g of a loose vegetable.
  const { pack, loose } = await pickProducts(page);
  await page.fill('#search', pack.name);
  await page.waitForFunction(t => document.querySelector('#listTitle').textContent.includes(t), pack.name);
  await page.click(`#grid [data-inc="${pack.id}"]`);
  await page.click(`#grid [data-inc="${pack.id}"]`);
  await page.fill('#search', '');                  // back to the home page
  await page.click('#catGrid .tile[data-tab="veg"]');
  await page.click(`#grid [data-inc="${loose.id}"]`);
  await page.click(`#grid [data-inc="${loose.id}"]`);
  assert.equal(await page.textContent(`#grid [data-ctl="${loose.id}"] .stepper span`), '500 g');

  const items = round2(pack.price * 2 + loose.price * 0.5);
  const total = round2(items + 30.9); // Mugalivakkam: ₹10.90 delivery cost + ₹20 store fee, shown as one charge
  await page.click('#cartBtn');
  await page.waitForFunction(() => /Delivery & platform fee\s+₹30\.90/.test(document.querySelector('.bill').innerText));
  assert.match(await page.innerText('.bill'), rx(`To pay\n${inr(total)}`));
  assert.doesNotMatch(await page.innerText('#drawer'), /store fee|handling|courier cost/i);

  await page.click('input[name=pay][value=cod]');
  await page.click('#drawerFoot .pay');           // Login to proceed
  await login(page);
  await page.waitForFunction(() => /Place order/.test(document.querySelector('#drawerFoot .pay')?.innerText || ''));

  // A note for the rider (no drop-off choices), and the note the customer will pay with so the rider brings change.
  assert.equal(await page.$('[data-drop]'), null);
  assert.doesNotMatch(await page.innerText('#drawerBody'), /Delivery instructions/);
  assert.match(await page.innerText('#drawerBody'), /Note for the rider[\s\S]*If an item is not available/);
  await page.fill('#riderNote', 'Blue gate');
  const note = Number(await page.getAttribute('[data-cash]:not([data-cash="0"])', 'data-cash'));
  await page.click(`[data-cash="${note}"]`);
  assert.match(await page.innerText('.cash-change'), rx(inr(round2(note - total))));
  assert.equal(await page.inputValue('#riderNote'), 'Blue gate', 'the note survives the cart redrawing');

  await page.click('#drawerFoot .pay');           // Place order
  await page.waitForFunction(() => /Order placed/.test(document.querySelector('#drawerBody').innerText));
  assert.match(await page.innerText('#drawerBody'), rx(inr(total)));
  assert.match(await page.innerText('#drawerBody'), /Cash on delivery/);
  const orderId = (await page.textContent('#drawerTitle')).replace('Order ', '');

  // Shopkeeper sends it out with a rider from the dashboard.
  const staff = await staffDashboard('shop');
  assert.match(await staff.page.innerText('#orderList'), rx(`Change for ${inr(note)}`));
  await staff.page.click(`[data-act="out"][data-id="${orderId}"]`);
  await staff.page.fill(`[data-rider="name"][data-id="${orderId}"]`, 'Ravi');
  await staff.page.fill(`[data-rider="phone"][data-id="${orderId}"]`, '9840012345');
  await staff.page.click(`[data-act="send"][data-id="${orderId}"]`);
  await staff.page.waitForSelector('.courier-line');
  assert.match(await staff.page.innerText('.courier-line'), /Ravi[\s·]*9840012345/);

  // The customer's tracking screen shows the rider, then delivered.
  const refresh = () => page.evaluate(() => renderTracking());
  await refresh();
  await page.waitForFunction(() => /On the way to you/.test(document.querySelector('#drawerBody h3').textContent));
  assert.match(await page.innerText('#drawerBody'), /Ravi/);
  assert.equal(await page.getAttribute('#drawerBody .partner a[href^="tel:"]', 'href'), 'tel:+919840012345');
  staff.page.once('dialog', d => d.accept());
  await staff.page.click(`[data-act="delivered"][data-id="${orderId}"]`);
  await staff.page.waitForFunction(id => !document.querySelector(`[data-act="delivered"][data-id="${id}"]`), orderId);
  await refresh();
  await page.waitForFunction(() => /Delivered/.test(document.querySelector('#drawerBody h3').textContent));

  // Cash collected at the door.
  await staff.page.click('#orderFilter [data-filter="done"]');
  await staff.page.waitForSelector(`[data-act="cash"][data-id="${orderId}"]`);
  await staff.page.click(`[data-act="cash"][data-id="${orderId}"]`);
  await staff.page.waitForFunction(id => [...document.querySelectorAll('.orow')].some(r => r.innerText.includes(id) && /Cash collected/.test(r.innerText)), orderId);
  assert.deepEqual([...errors, ...staff.errors], []);
});

test('online payment: test gateway confirms the payment; the shop sees it paid and can send it out', { skip }, async () => {
  const { page, errors } = await newPage();
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  await page.click('#shelves [data-inc] >> nth=0');
  await page.click('#cartBtn');
  await page.click('input[name=pay][value=online]');
  await page.click('#drawerFoot .pay');
  await login(page, '9123456780', 'Online Payer');
  await page.waitForFunction(() => /Pay and place order/.test(document.querySelector('#drawerFoot .pay')?.innerText || ''));
  await page.click('#drawerFoot .pay');
  await page.waitForSelector('#payDialog[open]');
  await page.click('#payConfirm');
  await page.waitForFunction(() => /Paid online/.test(document.querySelector('#drawerBody').innerText));
  assert.match(await page.innerText('#drawerBody'), /Order placed/);
  const orderId = (await page.textContent('#drawerTitle')).replace('Order ', '');

  const staff = await staffDashboard('shop');
  const card = staff.page.locator('.orow', { hasText: orderId });
  assert.match(await card.innerText(), /Paid online/);
  assert.equal(await card.locator('[data-act="out"]').count(), 1, 'a paid order can be sent out');
  assert.deepEqual([...errors, ...staff.errors], []);
});

test('cancelled payment leaves the order waiting, and the customer can pay later', { skip }, async () => {
  const { page, errors } = await newPage();
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  await page.click('#shelves [data-inc] >> nth=1');
  await page.click('#cartBtn');
  await page.click('input[name=pay][value=online]');
  await page.click('#drawerFoot .pay');
  await login(page, '9000012345', 'Later Payer');
  await page.waitForFunction(() => /Pay and place order/.test(document.querySelector('#drawerFoot .pay')?.innerText || ''));
  await page.click('#drawerFoot .pay');
  await page.waitForSelector('#payDialog[open]');
  await page.click('#payCancel');
  await page.waitForFunction(() => /Waiting for payment/.test(document.querySelector('#drawerBody').innerText));
  await page.click('[data-act="pay-now"]');
  await page.waitForSelector('#payDialog[open]');
  await page.click('#payConfirm');
  await page.waitForFunction(() => /Paid online/.test(document.querySelector('#drawerBody').innerText));
  assert.deepEqual(errors, []);
});

test('owner sets free delivery in the dashboard; the cart shows FREE delivery at the threshold', { skip }, async () => {
  const owner = await staffDashboard('owner');
  await owner.page.click('[data-view="settings"]');
  await owner.page.waitForFunction(() => document.querySelector('#setStoreFee').value !== '');
  await owner.page.fill('#setFree', '100');
  await owner.page.click('#settingsForm button[type=submit]');
  await owner.page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast').textContent));

  try {
    const { page, errors } = await newPage();
    await page.goto(server.base + '/');
    await acceptDetectedAddress(page);
    const item = await page.evaluate(() => PRODUCTS.find(p => !p.kg && p.price >= 50 && p.price < 100)); // two of them reach ₹100
    await page.fill('#search', item.name);
    await page.waitForFunction(t => document.querySelector('#listTitle').textContent.includes(t), item.name);
    await page.click(`#grid [data-inc="${item.id}"]`);
    await page.click('#cartBtn');
    await page.waitForFunction(() => /to get FREE delivery/.test(document.querySelector('#drawerBody').innerText));
    assert.match(await page.innerText('.hint'), rx(`Add ${inr(round2(100 - item.price))} more to get FREE delivery`));
    await page.click(`#drawerBody [data-inc="${item.id}"]`); // now at or over ₹100
    // Saving the dashboard's settings switches on the rate card; with these test numbers ₹30.90 rounds up to ₹31.
    await page.waitForFunction(() => /Delivery & platform fee\s+₹31\s*FREE/.test(document.querySelector('.bill').innerText));
    assert.match(await page.innerText('#dealBar'), /FREE delivery unlocked/);
    assert.deepEqual(errors, []);
  } finally {
    await owner.page.fill('#setFree', '');
    await owner.page.click('#settingsForm button[type=submit]');
    await owner.page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast').textContent));
    await server.put('/api/staff/settings', { pricing: { model: null, ratePerKm: 10, storeFee: 20 } }, { as: 'owner' }); // back to the fixed km rules
  }
});

test('no location permission: search the area by name (alternate names work) and type the PIN', { skip }, async () => {
  const { page, errors } = await newPage({ geo: false });
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]');
  await page.waitForFunction(() => /Search for your area/.test(document.querySelector('#geoStatus').textContent));
  await page.fill('#areaInput', 't nagar');
  assert.match(await page.locator('#areaList .area-opt').first().innerText(), /Thiyagaraya Nagar\s+Kodambakkam · Ward 133/);
  await page.press('#areaInput', 'Enter');
  await page.fill('#addrInput', '4, Usman Road');
  await page.click('#locForm button[type=submit]');
  assert.equal(await page.textContent('#locErr'), 'Please enter your 6-digit PIN code');
  await page.fill('#pinInput', '600017');
  await page.click('#locForm button[type=submit]');
  assert.equal(await page.textContent('#address'), '4, Usman Road');
  assert.equal(await page.textContent('#addrArea'), 'Thiyagaraya Nagar');
  assert.deepEqual(errors, []);
});

test('catalogue: only categories that sellers stocked are shown; search finds seller products', { skip }, async () => {
  const { page, errors } = await newPage({ geo: false });
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]'); // first visit asks for the address; close it
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => DEPTS.length), 29);
  const stocked = await page.evaluate(() => DEPTS.filter(d => byDept[d.id].length).length);
  assert.equal(await page.locator('#catGrid .tile').count(), stocked);
  await page.click('#catGrid .tile[data-tab="bath"]');
  assert.equal(await page.textContent('#listTitle'), 'Bath & Body');
  assert.equal(await page.locator('#grid .card').count(), 2);
  assert.equal(await page.locator('#grid .card-seller').count(), 0, 'cards do not name the seller');
  await page.fill('#search', 'bru');
  await page.waitForFunction(() => /bru/.test(document.querySelector('#listTitle').textContent));
  assert.match(await page.locator('#grid h4').first().textContent(), /^Bru\b/i);
  assert.deepEqual(errors, []);
});

test('phone screen: checkout works without sideways scrolling', { skip }, async () => {
  const { page, errors } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  await page.click('#shelves [data-inc] >> nth=0');
  await page.click('#cartBar');
  await page.waitForFunction(() => /Delivery & platform fee\s+₹[\d.]+/.test(document.querySelector('.bill').innerText));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
});

test('home screen: section tabs, featured tiles, category pictures, free-delivery bar and bottom bar', { skip }, async () => {
  const owner = await staffDashboard('owner');
  await owner.page.click('[data-view="settings"]');
  await owner.page.waitForFunction(() => document.querySelector('#setStoreFee').value !== '');
  await owner.page.fill('#setFree', '199');
  await owner.page.click('#settingsForm button[type=submit]');
  await owner.page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast').textContent));
  try {
    const { page, errors } = await newPage({ geo: false, viewport: { width: 390, height: 844 } });
    await page.goto(server.base + '/');
    await page.waitForSelector('#locDialog[open]'); // first visit asks for the address; close it
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#featRail .feat').count() >= 3, 'featured tiles for stocked categories');
    assert.match(await page.innerText('#dealBar'), /Shop for ₹199\s+Unlock FREE delivery/);

    // Every category picture is served by the shop and loads.
    await page.evaluate(async () => {
      const imgs = [...document.querySelectorAll('#catGrid .tile img')];
      imgs.forEach(i => { i.loading = 'eager'; });
      await Promise.all(imgs.map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
    });
    const broken = await page.evaluate(() => [...document.querySelectorAll('#catGrid .tile img')].filter(i => !i.naturalWidth).map(i => i.src));
    assert.deepEqual(broken, []);

    // Section tab: only Beauty & Personal Care.
    await page.click('.qtab[data-qtab="beauty"]');
    assert.equal(await page.locator('#catGrid .cat-section').count(), 1);
    assert.equal(await page.locator('#catGrid .tile').count(), 2, 'Bath & Body and Hair Care have products');
    assert.equal(await page.getAttribute('.qtab.on', 'data-qtab'), 'beauty');

    // A featured tile opens its category; the back button returns home.
    const first = await page.getAttribute('#featRail .feat:not(.feat-deals) >> nth=0', 'data-tab');
    await page.click('#featRail .feat:not(.feat-deals) >> nth=0');
    assert.equal(await page.textContent('#listTitle'), await page.evaluate(id => deptById[id].name, first));
    await page.click('.back-btn');
    assert.equal(await page.isVisible('#home'), true);

    // Bottom bar: all categories, then offers.
    await page.click('.bnav-item[data-nav="cats"]');
    assert.equal(await page.locator('#catsAll .tile').count(), await page.evaluate(() => DEPTS.filter(d => byDept[d.id].length).length));
    await page.click('.bnav-item[data-nav="offers"]');
    assert.equal(await page.textContent('#listTitle'), 'All offers');
    const offs = await page.locator('#grid .tag-off').count();
    assert.ok(offs > 0, 'offers show their discount');

    // Adding to cart from a category page: the cart button appears and the bar counts down to free delivery.
    await page.click('#grid [data-inc] >> nth=0');
    assert.equal(await page.isVisible('#cartBar'), true);
    assert.match(await page.innerText('#dealBar'), /(Shop for ₹[\d.]+ more|FREE delivery unlocked)/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
  } finally {
    await owner.page.fill('#setFree', '');
    await owner.page.click('#settingsForm button[type=submit]');
    await owner.page.waitForFunction(() => /Settings saved/.test(document.querySelector('#toast').textContent));
    await server.put('/api/staff/settings', { pricing: { model: null, ratePerKm: 10, storeFee: 20 } }, { as: 'owner' }); // back to the fixed km rules
  }
});

test('admin portal adds a vendor account; the vendor portal marks stock; the shop follows', { skip }, async () => {
  const admin = await staffDashboard('owner');
  assert.match(await admin.page.title(), /Admin portal/);
  await admin.page.click('[data-view="staff"]');
  await admin.page.waitForFunction(() => /^http/.test(document.querySelector('#vendorLink').textContent));
  assert.equal(await admin.page.textContent('#vendorLink'), server.vendorBase);
  await admin.page.fill('#nvUser', 'ravi');
  await admin.page.fill('#nvPass', 'ravi-pass-1');
  await admin.page.click('#newVendorForm button[type=submit]');
  await admin.page.waitForSelector('#userList .user-row >> text=ravi');

  // The new account works on the vendor portal (and not on the admin portal).
  const vendor = await staffDashboard('ravi', 'ravi-pass-1');
  assert.match(await vendor.page.title(), /Seller portal/);
  assert.equal(await vendor.page.locator('#staffNav [data-view]:visible').count(), 2, 'shop staff see Orders and Stock only');
  await vendor.page.click('[data-view="stock"]');
  await vendor.page.fill('#stockSearch', 'E-Pickle Powder');
  await vendor.page.click('#stockResults [data-stock="9779"]');
  await vendor.page.waitForFunction(() => document.querySelector('#outCount').textContent === '1');

  const { page, errors } = await newPage({ geo: false });
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]');
  await page.keyboard.press('Escape');
  await page.fill('#search', 'E-Pickle Powder 100g');
  await page.waitForSelector('#grid [data-ctl="9779"] .sold-out');
  assert.equal(await page.locator('#grid [data-inc="9779"]').count(), 0, 'no ADD button for an out-of-stock item');

  await vendor.page.click('#outList [data-stock="9779"]');
  await vendor.page.waitForFunction(() => document.querySelector('#outCount').textContent === '0');
  await page.reload();
  await page.fill('#search', 'E-Pickle Powder 100g');
  await page.waitForSelector('#grid [data-inc="9779"]');
  assert.deepEqual([...errors, ...admin.errors, ...vendor.errors], []);
});

test('a seller registers from the seller page, pays the fee, adds a product with a photo, and it appears in the shop', { skip }, async () => {
  const { page, errors } = await newPage({ geo: false });
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.site-footer').count(), 0, 'the shop has no footer');

  // The seller page, then registration inside the shop's own address (/seller/portal/).
  await page.goto(server.base + '/seller');
  await page.waitForSelector('.sp-hero');
  assert.match(await page.innerText('.sp-hero'), /Sell your products on Kripfresh[\s\S]*₹1,000 to ₹5,000[\s\S]*store size[\s\S]*100% of every sale/);
  await page.click('.sp-hero a[href="/seller/portal/#signup"]');
  await page.waitForSelector('#signupView:not([hidden])');
  await page.fill('#suShop', 'Meena Traders');
  await page.fill('#suName', 'Meena');
  await page.fill('#suPhone', '9123456780');
  await page.fill('#suUser', 'meena');
  await page.fill('#suPass', 'meena-pass-1');
  await page.click('#signupForm [type=submit]');
  await page.waitForFunction(() => /terms/.test(document.querySelector('#suErr').textContent)); // the fee has to be agreed to
  await page.check('#suAgree');
  await page.click('#signupForm [type=submit]');
  // No fee to pay until Kripfresh sets the store size.
  await page.waitForSelector('.fee-card:visible');
  assert.match(await page.innerText('.fee-card:visible'), /will be set soon[\s\S]*Small ₹1,000 · Medium ₹2,500 · Large ₹5,000/);
  assert.equal(await page.locator('#payDialog[open]').count(), 0);
  // The owner sets it as a medium store; the seller then pays (the test gateway here, Cashfree on the live site).
  await server.login('owner');
  assert.equal((await server.post('/api/staff/sellers/meena/size', { size: 'medium' }, { as: 'owner' })).status, 200);
  await page.reload();
  await page.waitForSelector('.fee-card:visible [data-pay-fee]');
  assert.match(await page.innerText('.fee-card:visible'), /medium store of ₹2,500/);
  await page.click('.fee-card:visible [data-pay-fee]');
  await page.waitForSelector('#payDialog[open]');
  assert.equal(await page.textContent('#payAmount'), '₹2,500');
  await page.click('#payConfirm');
  await page.waitForSelector('#productsView:not([hidden]) .mp-empty');
  assert.equal(await page.locator('#staffNav [data-view]:visible').count(), 6, 'Home, Products, Orders, Riders, Earnings, Account');
  assert.equal(await page.locator('.fee-card:visible').count(), 0, 'paid: no payment banner');

  await page.click('#addProduct');
  await page.setInputFiles('#pdFile', require('node:path').join(__dirname, '..', '..', 'assets', 'categories', 'dairy.webp'));
  await page.waitForSelector('#pdPhoto img');
  await page.fill('#pdName', 'Fresh Paneer 200g');
  await page.selectOption('#pdDept', 'dairy');
  await page.fill('#pdPrice', '90');
  await page.fill('#pdSize', '200 g');
  await page.click('#pdSave');
  await page.waitForSelector('.mp-card');
  assert.match(await page.innerText('.mp-card'), /Fresh Paneer 200g[\s\S]*₹90/);
  assert.match(await page.innerText('.mp-card'), /In review/);
  assert.match(await page.innerText('#productsView'), /Your account is being reviewed/);

  // The admin approves the new seller, then the listing, from the Sellers page.
  const admin = await staffDashboard('owner');
  await admin.page.click('[data-view="vendors"]');
  await admin.page.click('#sellerFilter [data-sf="pending"]');
  await admin.page.click('.sl-name:has-text("Meena Traders")');
  await admin.page.click('[data-uact="approve"]');
  await admin.page.waitForFunction(() => /approved/.test(document.querySelector('#toast').textContent));
  await admin.page.click('#reviewBtn');
  await admin.page.click('.rv-item:has-text("Fresh Paneer 200g") [data-rvd="approved"]');
  await admin.page.waitForSelector('#rvBody .empty-state');
  assert.deepEqual(admin.errors, []);

  const shop = await newPage({ geo: false });
  await shop.page.goto(server.base + '/');
  await shop.page.waitForSelector('#locDialog[open]');
  await shop.page.keyboard.press('Escape');
  await shop.page.fill('#search', 'paneer');
  await shop.page.waitForSelector('#grid .card');
  assert.match(await shop.page.innerText('#grid .card'), /₹90[\s\S]*Fresh Paneer\s+200 g/); // the pack size in the name shows as the size
  // Tapping the product shows its page with every detail, and it can be added from there.
  await shop.page.click('#grid .card .card-open');
  await shop.page.waitForSelector('#productDialog[open] .pd-list');
  await shop.page.waitForFunction(() => /Pack size/.test(document.querySelector('#pdBody').textContent));
  const details = await shop.page.innerText('#pdBody');
  assert.match(details, /Fresh Paneer\s+200 g[\s\S]*₹90[\s\S]*Product details[\s\S]*Category\s+Dairy, Bread & Eggs[\s\S]*Pack size\s+200 g/);
  assert.doesNotMatch(details, /Sold by|Meena Traders|FSSAI/, 'the product page does not name the seller');
  await shop.page.click('#productDialog .pdp-buy [data-inc]');
  await shop.page.waitForSelector('#productDialog .pdp-buy .stepper');
  await shop.page.keyboard.press('Escape');
  await shop.page.waitForSelector('#grid .card .stepper'); // the card shows the same quantity
  assert.ok(await shop.page.$eval('#grid .card img', i => i.complete && i.naturalWidth > 0), 'the cleaned photo loads');
  assert.deepEqual([...errors, ...shop.errors], []);
});

test("phone Back button goes back inside the shop: category, product page, cart and search", { skip }, async () => {
  const { page, errors } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  await page.waitForFunction(() => !document.querySelector('#locDialog').open);
  const at = () => page.evaluate(() => ({ home: !document.querySelector('#home').hidden, listing: !document.querySelector('#listing').hidden,
    title: document.querySelector('#listTitle')?.textContent || '', url: location.href }));
  const back = async () => { await page.goBack(); await page.waitForTimeout(250); };
  const start = (await at()).url;

  // a category, then Back: home again, still in the shop
  await page.click('#catGrid .tile[data-tab="veg"]');
  assert.equal((await at()).listing, true);
  await back();
  let now = await at();
  assert.deepEqual([now.home, now.listing, now.url], [true, false, start], 'Back from a category returns to the home page');

  // category → another category → product page: Back closes the product page, then each category in turn
  await page.click('#catGrid .tile[data-tab="veg"]');
  await page.click('.side-link[data-tab="fruits"]');
  assert.match((await at()).title, /Fruits/);
  await page.click('#grid .card-open');
  await page.waitForSelector('#productDialog[open]');
  await back();
  assert.equal(await page.$eval('#productDialog', d => d.open), false, 'Back closes the product page');
  assert.match((await at()).title, /Fruits/, '…and stays on the category');
  await back();
  assert.match((await at()).title, /Vegetables/);
  await back();
  assert.equal((await at()).home, true);

  // the cart opens over the page; Back closes it
  await page.click('#catGrid .tile[data-tab="veg"]');
  await page.click('#grid [data-inc="52"]');
  await page.click('#cartBar');
  await page.waitForSelector('#drawer.open');
  await back();
  assert.equal(await page.$eval('#drawer', d => d.classList.contains('open')), false, 'Back closes the cart');
  assert.equal((await at()).listing, true);

  // a search is one step, however many letters are typed; the ← in the header goes back the same way
  await back();
  await page.fill('#search', 'so');
  await page.waitForTimeout(150);
  await page.fill('#search', 'soap');
  await page.waitForFunction(() => /soap/.test(document.querySelector('#listTitle').textContent));
  await back();
  assert.equal((await at()).home, true, 'Back from search results returns home');
  await page.click('#catGrid .tile[data-tab="veg"]');
  await page.click('.back-btn');
  await page.waitForTimeout(250);
  assert.equal((await at()).home, true, 'the header arrow goes back too');
  assert.equal((await at()).url, start);
  assert.deepEqual(errors, []);
});

test('phone Back button in the admin and seller portals: tabs, dialogs, registration', { skip }, async () => {
  const { page, errors } = await newPage({ geo: false, viewport: { width: 390, height: 844 } });
  const back = async () => { await page.goBack(); await page.waitForTimeout(250); };
  const tab = () => page.$eval('#staffNav .tab.on', b => b.dataset.view);

  await page.goto(server.adminBase);
  await page.waitForSelector('#loginView:not([hidden])');
  await page.fill('#loginUser', 'owner');
  await page.fill('#loginPass', 'owner-pass-1');
  await page.click('#loginForm button[type=submit]');
  await page.waitForSelector('#dashboardView:not([hidden])');
  const start = page.url();
  const menu = async view => { await page.click('#sideToggle'); await page.click(`.tab[data-view="${view}"]`); }; // phones: the menu slides in
  await menu('products');
  await menu('coupons');
  assert.equal(await tab(), 'coupons');
  await back();
  assert.equal(await tab(), 'products', 'Back returns to the previous tab');
  assert.equal(await page.isVisible('#productsView'), true);

  await page.click('#addProduct');
  await page.waitForSelector('#productDlg[open]');
  await back();
  assert.equal(await page.$eval('#productDlg', d => d.open), false, 'Back closes the product form');
  assert.equal(await tab(), 'products', '…and stays on the tab');
  await page.click('#addProduct');
  await page.click('#productDlg [data-pd="close"]');
  await back();
  assert.equal(await tab(), 'dashboard', 'closing a form with × leaves no extra step');
  assert.equal(page.url(), start);

  // seller portal: registration is a step back to sign in
  await page.goto(server.base + '/seller/portal/');
  await page.click('#signOut').catch(() => {});
  await page.waitForSelector('#loginView:not([hidden])');
  await page.click('#toSignup');
  await page.waitForSelector('#signupView:not([hidden])');
  await back();
  assert.equal(await page.isVisible('#loginView'), true, 'Back from registration returns to sign in');
  assert.match(page.url(), /\/seller\/portal\/$/);
  assert.deepEqual(errors, []);
});

test('admin offers in the shop: announcement, festival banner, offer tile, and a coupon at checkout', { skip }, async () => {
  await server.login('owner');
  const put = (path, body) => server.put(path, body, { as: 'owner' });
  assert.equal((await put('/api/staff/festivals', { festivals: [{ name: 'Diwali Dhamaka', pct: 10, banner: '10% off every order' }] })).status, 200);
  assert.equal((await put('/api/staff/coupons', { coupons: [{ code: 'FLAT5', type: 'flat', value: 5 }] })).status, 200);
  assert.equal((await put('/api/staff/tiles', { tiles: [{ title: 'Fresh veggies', sub: 'Picked this morning', tab: 'veg' }] })).status, 200);
  assert.equal((await put('/api/staff/storefront', { storefront: { announcement: 'Open on Sunday till 10 pm', phone: '98765 43210' } })).status, 200);

  const { page, errors } = await newPage();
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  assert.equal(await page.textContent('#promoStrip'), 'Open on Sunday till 10 pm');
  assert.match(await page.innerText('#festBlock'), /Diwali Dhamaka[\s\S]*10% off every order/);
  await page.click('#otiles .otile');
  await page.waitForSelector('#grid .card');
  const { id, price } = await page.evaluate(() => { const p = PRODUCTS.find(x => x.dept === 'veg' && !x.kg) || PRODUCTS.find(x => x.dept === 'veg'); return { id: p.id, price: p.kg ? p.price / 4 : p.price }; });
  await page.click(`#grid [data-inc="${id}"]`);
  await page.click('#cartBtn');
  await page.waitForFunction(() => /Diwali Dhamaka/.test(document.querySelector('.bill')?.innerText || ''));
  await page.fill('#couponInput', 'nope');
  await page.click('#couponForm button');
  await page.waitForFunction(() => /not a valid coupon/.test(document.querySelector('.coupon-box')?.innerText || ''));
  await page.click('[data-act="coupon-remove"]');
  await page.fill('#couponInput', 'flat5');
  await page.click('#couponForm button');
  await page.waitForFunction(() => /Coupon FLAT5/.test(document.querySelector('.bill').innerText));
  const festival = round2(price * 0.1);
  const total = round2(price - festival - Math.min(5, price - festival) + 30.9);
  assert.match(await page.innerText('.bill'), rx(`To pay\n${inr(total)}`));

  await page.click('input[name=pay][value=cod]');
  await page.click('#drawerFoot .pay');
  await login(page, '9123456780', 'Offer Customer');
  await page.waitForFunction(() => /Place order/.test(document.querySelector('#drawerFoot .pay')?.innerText || ''));
  await page.click('#drawerFoot .pay');
  await page.waitForFunction(() => /Order placed/.test(document.querySelector('#drawerBody').innerText));
  assert.match(await page.innerText('#drawerBody'), /Coupon FLAT5/);
  assert.match(await page.innerText('#drawerBody'), rx(inr(total)));
  assert.deepEqual(errors, []);
  await put('/api/staff/festivals', { festivals: [] });
});

test('phone: wishlist, filters, search screen, profile and help pages (Back steps through each)', { skip }, async () => {
  const { page, errors } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  await page.waitForFunction(() => !document.querySelector('#locDialog').open);

  // the heart saves a product; the wishlist page shows it
  const id = await page.getAttribute('#heroRail [data-wish] >> nth=0', 'data-wish');
  await page.click('#heroRail [data-wish] >> nth=0');
  assert.equal(await page.getAttribute(`#heroRail [data-wish="${id}"]`, 'aria-pressed'), 'true');

  // a category page: title bar, then a price filter from the sheet
  await page.click('#catGrid .tile[data-tab="veg"]');
  assert.equal(await page.isVisible('#hdrTitle'), true);
  const all = await page.locator('#grid .card').count();
  await page.click('#fchips [data-act="filter"] >> nth=0');
  await page.click('input[name=f-under][value="49"]');
  assert.match(await page.textContent('#filterApply'), /Show \d+ products?/);
  await page.click('#filterApply');
  const cheap = await page.evaluate(() => [...document.querySelectorAll('#grid .card')].map(c => byId[c.dataset.pid].price));
  assert.ok(cheap.length < all && cheap.every(p => p <= 49), 'only products under ₹49');

  // the search screen: popular searches run a search and are remembered
  await page.click('.bnav-item[data-nav="home"]');
  await page.click('#search');
  await page.waitForSelector('#searchPanel:not([hidden])');
  await page.click('#searchPanel [data-q="milk"]');
  await page.waitForFunction(() => /milk/.test(document.querySelector('#listTitle').textContent));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage['krip.recent'])), ['milk']);

  // bottom bar: Fresh shows only fruits and vegetables (and other fresh produce); Help opens customer care
  await page.click('.bnav-item[data-nav="fresh"]');
  assert.equal(await page.textContent('#listTitle'), 'Fresh store');
  const depts = await page.evaluate(() => [...new Set([...document.querySelectorAll('#grid .card')].map(c => byId[c.dataset.pid].dept))]);
  assert.ok(depts.length && depts.every(d => ['veg', 'fruits', 'exotics', 'freshjuice'].includes(d)), `only fresh: ${depts}`);
  await page.click('.bnav-item[data-nav="help"]');
  assert.equal(await page.textContent('#drawerTitle'), 'Help & Support');
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('#drawer').classList.contains('open'));

  // profile → wishlist and help; Back goes Help → Profile → shop
  await page.click('.bnav-item[data-nav="home"]');
  await page.click('#accountBtn');
  assert.equal(await page.textContent('#drawerTitle'), 'Profile');
  await page.click('.pf-tile[data-page="wish"]');
  assert.equal(await page.locator(`#drawerBody .card[data-pid="${id}"]`).count(), 1, 'the hearted product is in the wishlist');
  await page.click('[data-act="drawer-back"]');
  await page.waitForFunction(() => document.querySelector('#drawerTitle').textContent === 'Profile');
  await page.click('.pf-tile[data-page="help"]');
  assert.match(await page.innerText('#drawerBody'), /How can we help you\?[\s\S]*Ask the shop[\s\S]*Suggest a product[\s\S]*Frequently asked questions/);
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#drawerTitle').textContent === 'Profile');
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('#drawer').classList.contains('open'));
  assert.equal(await page.isVisible('#home'), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
});

test('admin Shop text: the help page, FAQ, bottom bar and banner change in the shop', { skip }, async () => {
  const admin = await staffDashboard('owner');
  await admin.page.click('[data-view="content"]');
  await admin.page.waitForFunction(() => document.querySelector('#ctHelpTitle').value === 'How can we help you?');
  assert.ok(await admin.page.locator('#ctFaqs .qa-item').count() >= 5);
  await admin.page.fill('#ctHelpTitle', 'Need a hand?');
  await admin.page.uncheck('#ctHelpSuggest');
  await admin.page.fill('#ctNavOffers', 'Offers');
  await admin.page.fill('#ctBannerHeadline', 'Morning\nharvest');
  // a new question at the top of the FAQ; the last one deleted
  await admin.page.click('#ctFaqAdd');
  await admin.page.fill('#ctFaqs .qa-item:last-child input', 'Do you deliver on Sunday?');
  await admin.page.fill('#ctFaqs .qa-item:last-child textarea', 'Yes, from 7 am to 10 pm.');
  const n = await admin.page.locator('#ctFaqs .qa-item').count();
  for (let i = n - 1; i > 0; i--) await admin.page.click(`#ctFaqs .qa-item >> nth=${i} >> [data-qa="up"]`);
  await admin.page.click('#ctFaqs .qa-item:last-child [data-qa="del"]');
  await admin.page.click('#ctForm button[type=submit]');
  await admin.page.waitForFunction(() => /Saved/.test(document.querySelector('#toast').textContent));
  assert.equal(await admin.page.locator('#ctFaqs .qa-item').count(), n - 1);

  const { page, errors } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(server.base + '/');
  await acceptDetectedAddress(page);
  await page.waitForFunction(() => !document.querySelector('#locDialog').open);
  assert.match(await page.innerText('#festBlock'), /Morning\s+harvest/);
  assert.equal(await page.textContent('.bnav-item[data-nav="offers"] span'), 'Offers');
  await page.click('.bnav-item[data-nav="help"]');
  const help = await page.innerText('#drawerBody');
  assert.match(help, /Need a hand\?[\s\S]*Ask the shop[\s\S]*Frequently asked questions\s+Do you deliver on Sunday\?/);
  assert.doesNotMatch(help, /Suggest a product|Which areas do you deliver to/);

  // Reset to default puts the original words back
  admin.page.once('dialog', d => d.accept());
  await admin.page.click('#ctReset');
  await admin.page.waitForFunction(() => document.querySelector('#ctHelpTitle').value === 'How can we help you?');
  assert.deepEqual([...errors, ...admin.errors], []);
});
