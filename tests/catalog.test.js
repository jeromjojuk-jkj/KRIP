// Checks the generated storefront catalogue (data/products.js).
// Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.join(__dirname, '..', 'data', 'products.js');
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
const catalog = sandbox.window.KRIP_CATALOG;

test('catalogue holds only customer-facing fields (no cost, GST, barcodes or stock levels)', () => {
  assert.deepEqual([...catalog.fields], ['code', 'name', 'department', 'price', 'mrp (0 = none)', 'size', 'image', 'soldByKg']);
  for (const p of catalog.products) assert.equal(p.length, 8, `product ${p[0]} has extra fields`);
});

test('every product can be sold: unique code, name, price > 0, MRP above price or none', () => {
  const codes = new Set();
  for (const [code, name, dept, price, mrp, size, img, kg] of catalog.products) {
    assert.ok(code && !codes.has(code), `duplicate or empty code ${code}`);
    codes.add(code);
    assert.ok(typeof name === 'string' && name.trim(), `product ${code} has no name`);
    assert.ok(Number.isInteger(dept) && catalog.departments[dept], `product ${code} has no department`);
    assert.ok(price > 0, `product ${code} has no price`);
    assert.ok(mrp === 0 || mrp > price, `product ${code}: MRP ${mrp} must be 0 or above price ${price}`);
    assert.equal(typeof size, 'string');
    assert.ok(img === '' || /^https:\/\/\S+$/.test(img), `product ${code}: image must be an https link`);
    assert.ok(kg === 0 || kg === 1);
  }
  assert.ok(catalog.products.length > 6000, 'the full store catalogue is present');
});

test('billing-counter lines are not offered as products', () => {
  const names = catalog.products.map(p => p[1].toLowerCase());
  assert.ok(!names.some(n => /^(carry ?bag|parcel\b)/.test(n)));
});

test('29 categories in 4 home-page groups, each with products and a picture; vegetables are sold by weight', () => {
  const ids = catalog.departments.map(d => d.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 29);
  const groups = new Set(catalog.groups.map(g => g.id));
  for (const d of catalog.departments) {
    assert.ok(groups.has(d.group), `${d.id} has no home-page group`);
    assert.equal(d.img, `assets/categories/${d.id}.webp`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', d.img)), `${d.id} picture is missing`);
  }
  const counts = ids.map((_, i) => catalog.products.filter(p => p[2] === i).length);
  counts.forEach((n, i) => assert.ok(n > 0, `${ids[i]} is empty`));
  const veg = catalog.products.filter(p => p[2] === ids.indexOf('veg'));
  assert.ok(veg.filter(p => p[7] === 1).length / veg.length > 0.8, 'most vegetables are sold per kg');
});

test('keyword sorting puts well-known products in the right category', () => {
  const dept = name => {
    const p = catalog.products.find(x => x[1] === name);
    assert.ok(p, `${name} missing`);
    return catalog.departments[p[2]].id;
  };
  assert.equal(dept('Tiger Balm'), 'health');            // not Britannia Tiger biscuits
  assert.equal(dept('Bri Tiger50g'), 'biscuits');
  assert.equal(dept('Dairy Milk Family Pack'), 'sweets');  // not milk
  assert.equal(dept('Aa Groundnut Oil 1Ltr'), 'staples');  // cooking oil, not masala
  assert.equal(dept('Nescafe Classic 25gm'), 'tea');
  assert.equal(dept('Tomato Raw'), 'veg');
  assert.equal(dept('Kiwi fruit'), 'exotics');
  assert.equal(dept('Banana Yellow'), 'fruits');
  assert.equal(dept('Mango Lassi'), 'freshjuice');         // made at the shop's juice counter
  assert.equal(dept('SF Reg 8Pads'), 'bath');              // Stayfree, not Sunfeast biscuits
  assert.equal(dept('Mag H&S 200gm'), 'breakfast');        // Maggi Hot & Sweet sauce, not Head & Shoulders
  assert.equal(dept('Dust Pan Sml'), 'cleaning');
  assert.equal(dept('Paper Plates 10N'), 'kitchen');
});
