// The home posters in a real browser: the slider shows the shop's posters, moves on by itself (not when the customer
// asks for less motion), can be swiped and moved with the arrows and dots, loops from the last poster to the first,
// and a poster opens its category.
// Run:  npm run test:e2e
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../api/helpers');

let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional dependency */ }
const skip = !chromium && 'playwright is not installed';

let server;
let browser;
test.before(async () => {
  if (skip) return;
  server = await startServer();
  await server.login('owner');
  await server.put('/api/staff/seasons', { seasons: { mode: 'off' } }, { as: 'owner' });
  browser = await chromium.launch();
});
test.after(async () => {
  if (skip) return;
  await browser.close();
  await server.close();
});

async function home(opts) {
  const ctx = await browser.newContext(opts);
  await ctx.route(/^https:\/\//, route => route.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#festBlock .pst-slide');
  return { ctx, page, errors };
}
const active = page => page.$eval('#festBlock .pst-dot.on', d => Number(d.dataset.pstTo));
const count = page => page.$$eval('#festBlock .pst-dot', d => d.length);
/** Waits for the slide to finish and the loop to settle on a real poster. */
const settled = page => page.waitForFunction(() => {
  const t = document.querySelector('#festBlock .pst-track');
  const n = document.querySelectorAll('#festBlock .pst-dot').length;
  const pos = Number(t.style.getPropertyValue('--pos'));
  return pos >= 2 && pos < 2 + n && !t.getAnimations().length;
});

test('posters: the shop\'s posters slide on by themselves, swipe, and loop round', { skip }, async () => {
  const { ctx, page, errors } = await home({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const n = await count(page);
  assert.ok(n >= 5, `the shop's own posters show (${n})`);
  const text = await page.innerText('#festBlock');
  assert.match(text, /Fresh by\s+nature/, 'the admin\'s banner is one of them');
  assert.match(text, /Groceries to\s+your door/);
  assert.match(text, /Own a\s+supermarket\?/);
  assert.equal(await active(page), 0);

  // the green bar fills in 5 seconds, then the next poster slides in
  await page.waitForFunction(() => document.querySelector('#festBlock .pst-dot.on')?.dataset.pstTo === '1', null, { timeout: 9000 });
  await settled(page);

  // a swipe to the left brings the next poster, and does not open the poster under the finger
  const box = await page.locator('#festBlock .pst-view').boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.8, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, y, { steps: 8 });
  await page.mouse.up();
  await settled(page);
  assert.equal(await active(page), 2);
  assert.equal(await page.locator('.shop.listing-view').count(), 0, 'still on the home page');

  // from the last poster, the next one is the first again
  await page.click(`#festBlock .pst-dot[data-pst-to="${n - 1}"]`);
  await settled(page);
  await page.waitForFunction(() => document.querySelector('#festBlock .pst-dot.on')?.dataset.pstTo === '0', null, { timeout: 9000 });
  await settled(page);
  assert.equal(await page.$eval('#festBlock .pst-track', t => t.style.getPropertyValue('--pos')), '2', 'back on the first poster, not a copy');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('posters: two side by side on a computer, arrows, and a poster opens its category', { skip }, async () => {
  const { ctx, page, errors } = await home({ viewport: { width: 1366, height: 860 }, reducedMotion: 'reduce' });
  const n = await count(page);
  const view = await page.locator('#festBlock .pst-view').boundingBox();
  const shown = await page.$$eval('#festBlock .pst-slide', (s, v) => s.filter(x => { const r = x.getBoundingClientRect(); return r.left >= v.x - 1 && r.right <= v.x + v.width + 1; }).length, view);
  assert.equal(shown, 2, 'two posters in view');

  // no autoplay when the customer asks for less motion
  await page.waitForTimeout(5600);
  assert.equal(await active(page), 0);

  await page.hover('#festBlock .pst-view');
  await page.click('#festBlock .pst-arrow.next');
  await settled(page);
  assert.equal(await active(page), 1);
  await page.click('#festBlock .pst-arrow.prev');
  await settled(page);
  await page.click('#festBlock .pst-arrow.prev');
  await settled(page);
  assert.equal(await active(page), n - 1, 'back from the first poster to the last');

  // a category poster opens that category
  const k = await page.$$eval('#festBlock .pst-slide:not([aria-hidden]) .poster', ps => ps.findIndex(p => p.dataset.tab && p.dataset.tab !== 'offers' && p.dataset.tab !== 'fresh'));
  assert.ok(k > 0, 'a poster for one category');
  const tab = await page.$eval(`#festBlock .pst-slide:not([aria-hidden]):nth-child(${k + 3}) .poster`, p => p.dataset.tab);
  await page.click(`#festBlock .pst-dot[data-pst-to="${k}"]`);
  await settled(page);
  await page.click(`#festBlock .pst-slide:not([aria-hidden]):nth-child(${k + 3}) .poster`);
  await page.waitForSelector('.shop.listing-view');
  assert.equal(await page.evaluate(() => tab), tab);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('posters: the admin can switch the shop\'s own posters off', { skip }, async () => {
  const r = await server.get('/api/staff/marketing', { as: 'owner' });
  const content = r.data.content;
  assert.equal((await server.put('/api/staff/content', { content: { ...content, sections: { ...content.sections, posters: false } } }, { as: 'owner' })).status, 200);
  const { ctx, page, errors } = await home({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  assert.equal(await page.locator('#festBlock .pst-slide').count(), 1, 'only the admin\'s banner');
  assert.match(await page.innerText('#festBlock'), /Fresh by\s+nature/);
  assert.deepEqual(errors, []);
  await ctx.close();
  await server.put('/api/staff/content', { content }, { as: 'owner' });
});
