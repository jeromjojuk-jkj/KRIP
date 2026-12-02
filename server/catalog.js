'use strict';
// Loads the product catalogue and Chennai delivery data on the server, so prices and fees are always taken
// from here, never from what a browser sends.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const KG_STEP = 0.25; // loose items are sold 250 g at a time (same rule as the storefront)

function loadCatalog(root) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'data/products.js'), 'utf8'), sandbox);
  const raw = sandbox.window.KRIP_CATALOG;
  const departments = raw.departments.map(d => ({ id: d.id, name: d.name }));
  const products = new Map();
  for (const [code, name, d, price, mrp, size, , kg] of raw.products) {
    products.set(String(code), {
      id: String(code), name, dept: departments[d].id, price, mrp: mrp || price, size,
      kg: kg === 1, step: kg === 1 ? KG_STEP : 1, max: kg === 1 ? 20 : 10,
    });
  }
  const delivery = JSON.parse(fs.readFileSync(path.join(root, 'data/chennai-areas.json'), 'utf8'));
  return {
    products,
    areas: new Map(delivery.areas.map(a => [a.id, a])),
    store: delivery.store,
    pricingDefaults: delivery.pricingDefaults,
  };
}

module.exports = { loadCatalog, KG_STEP };
