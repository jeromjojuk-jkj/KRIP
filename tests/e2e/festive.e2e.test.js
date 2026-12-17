// The festival look in a real browser: the shop decorates itself for a festival, shows the owner's festival offer on
// the festival banner, and goes back to its usual look when the owner switches it off.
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
  browser = await chromium.launch();
});
test.after(async () => {
  if (skip) return;
  await browser.close();
  await server.close();
});

const put = (path, body) => server.put(path, body, { as: 'owner' });

test('festival look: decorations and greeting, the owner\'s offer on the banner, then off again', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await ctx.route(/^https:\/\//, route => route.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  assert.equal((await put('/api/staff/seasons', { seasons: { mode: 'pongal' } })).status, 200);
  await page.goto(server.base + '/');
  await page.waitForSelector('#locDialog[open]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('html[data-season="pongal"] #festBlock .banner-season');
  assert.match(await page.innerText('#festBlock'), /Happy Pongal[\s\S]*இனிய பொங்கல் நல்வாழ்த்துகள்/);
  assert.equal(await page.locator('#hdr .fx-garland').count(), 1, 'a garland along the top');
  assert.equal(await page.locator('.fx-sky').count(), 0, 'no falling pieces when the customer asks for less motion');

  // a festival offer keeps its own name on the festival banner
  assert.equal((await put('/api/staff/festivals', { festivals: [{ name: 'Pongal Special', pct: 5, banner: '5% off every order' }] })).status, 200);
  await page.reload();
  await page.waitForFunction(() => /Pongal Special/.test(document.querySelector('#festBlock')?.innerText || ''));
  assert.match(await page.innerText('#festBlock'), /Pongal Special[\s\S]*FLAT 5% OFF[\s\S]*5% off every order/);
  assert.equal(await page.getAttribute('html', 'data-season'), 'pongal');

  // switched off: the usual look comes back
  await put('/api/staff/festivals', { festivals: [] });
  assert.equal((await put('/api/staff/seasons', { seasons: { mode: 'off' } })).status, 200);
  await page.reload();
  await page.waitForFunction(() => !document.documentElement.dataset.season && document.querySelector('#festBlock .banner-fresh'));
  assert.equal(await page.locator('.fx-garland').count(), 0);

  // the owner can still preview any festival from the admin
  await page.goto(server.base + '/?festival=deepavali');
  await page.waitForSelector('html[data-season="deepavali"] #festBlock .banner-season');
  assert.match(await page.innerText('#festBlock'), /Happy Deepavali/);
  assert.deepEqual(errors, []);
  await ctx.close();
});
