'use strict';
// Loads the product catalogue and Chennai delivery data on the server, so prices and fees are always taken
// from here, never from what a browser sends.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const KG_STEP = 0.25; // loose items are sold 250 g at a time (same rule as the storefront)

/** A product's picture: an uploaded photo (served by the shop) or, for demo products, a link. */
const imageOf = p => (p.photo ? `api/photos/${p.id}?v=${p.photo}` : p.img || '');

function loadCatalog(root) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'data/products.js'), 'utf8'), sandbox);
  const raw = sandbox.window.KRIP_CATALOG;
  const departments = raw.departments.map(d => ({ id: d.id, name: d.name }));
  const deptIndex = new Map(raw.departments.map((d, i) => [d.id, i]));
  const products = new Map();
  const delivery = JSON.parse(fs.readFileSync(path.join(root, 'data/chennai-areas.json'), 'utf8'));
  const catalog = {
    raw, departments, deptIndex, products,
    areas: new Map(delivery.areas.map(a => [a.id, a])),
    store: delivery.store,
    pricingDefaults: delivery.pricingDefaults,
    /** Products come from sellers (the database); data/products.js only names the categories. */
    setProducts(list) {
      products.clear();
      for (const p of list) {
        if (!deptIndex.has(p.dept) || !imageOf(p)) continue; // a product with no photo is not shown in the shop
        products.set(p.id, { ...p, mrp: p.mrp || p.price, kg: Boolean(p.kg), step: p.kg ? KG_STEP : 1, max: p.kg ? 20 : 10 });
      }
    },
    /** The storefront file: the categories plus every listed product, in the shape app.js reads. */
    script(chosen = null, extra = {}) {
      const list = [...(chosen || products.values())].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      const out = {
        ...raw, ...extra, generated: new Date().toISOString().slice(0, 10), source: ['sellers'],
        fields: ['code', 'name', 'department', 'price', 'mrp (0 = none)', 'size', 'image', 'soldByKg', 'seller (always empty: not shown to customers)', 'stock left (null = not counted)'],
        products: list.map(p => [p.id, p.name, deptIndex.get(p.dept), p.price, p.mrp === p.price ? 0 : p.mrp, p.size || '',
          imageOf(p), p.kg ? 1 : 0, '', p.stock ?? null]), // the seller is never named to customers
      };
      return `// Products listed by the sellers. Built by the server on each request.\nwindow.KRIP_CATALOG = ${JSON.stringify(out)};\n`;
    },
  };
  return catalog;
}

module.exports = { loadCatalog, imageOf, KG_STEP };
