// Checks the storefront catalogue: data/products.js names the categories; products come only from sellers.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadCatalog } = require('../server/catalog');

const root = path.join(__dirname, '..');
const read = text => { const sandbox = { window: {} }; vm.runInNewContext(text, sandbox); return JSON.parse(JSON.stringify(sandbox.window.KRIP_CATALOG)); };
const catalog = read(fs.readFileSync(path.join(root, 'data', 'products.js'), 'utf8'));

test('the shop starts empty: no products until sellers list them', () => {
  assert.deepEqual(catalog.products, []);
});

test('29 categories in 4 home-page groups, each with a picture', () => {
  const ids = catalog.departments.map(d => d.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 29);
  const groups = new Set(catalog.groups.map(g => g.id));
  assert.equal(groups.size, 4);
  for (const d of catalog.departments) {
    assert.ok(groups.has(d.group), `${d.id} has no home-page group`);
    assert.equal(d.img, `assets/categories/${d.id}.webp`);
    assert.ok(fs.existsSync(path.join(root, d.img)), `${d.id} picture is missing`);
  }
});

test('seller products are served in the shape the shop reads, with customer-facing fields only', () => {
  const c = loadCatalog(root);
  c.setProducts([
    { id: 'pa1', seller: 'ravi', sellerName: 'Ravi Stores', name: 'Groundnut Oil 1L', dept: 'staples', price: 180, mrp: 200, size: '1 L',
      photo: 'abcd1234', createdAt: '2026-12-02T00:00:00Z', phone: '9999999999' },
    { id: 'pa2', seller: 'ravi', sellerName: 'Ravi Stores', name: 'Tomato', dept: 'veg', price: 30, mrp: 30, size: 'per kg', kg: true,
      createdAt: '2026-12-03T00:00:00Z' },
    { id: 'pa3', seller: 'ravi', name: 'Old category', dept: 'gone', price: 5, mrp: 5 },
  ]);
  const out = read(c.script());
  assert.equal(out.departments.length, 29);
  assert.equal(out.fields.length, 9);
  assert.deepEqual(out.products, [ // newest first; unknown categories are left out
    ['pa2', 'Tomato', out.departments.findIndex(d => d.id === 'veg'), 30, 0, 'per kg', '', 1, 'Ravi Stores'],
    ['pa1', 'Groundnut Oil 1L', out.departments.findIndex(d => d.id === 'staples'), 180, 200, '1 L', 'api/photos/pa1?v=abcd1234', 0, 'Ravi Stores'],
  ]);
  assert.equal(c.products.get('pa2').step, 0.25, 'loose items sell 250 g at a time');
});
