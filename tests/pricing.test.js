// Checks pricing.js against the figures Chennai_Delivery_Estimates.xlsx calculated itself.
// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const P = require('../pricing.js');

const expected = require('./fixtures/sheet-expected.json');
const data = require(path.join('..', 'data', 'chennai-areas.json'));
const sample = expected.quoteCalculator;

test('spreadsheet defaults are loaded: ₹10/km, ₹20 store fee, free delivery off', () => {
  assert.deepEqual(data.pricingDefaults, { ratePerKm: 10, storeFee: 20, freeDeliveryThreshold: null, courierMinimum: null });
  assert.deepEqual(P.settings(data.pricingDefaults), { ...P.DEFAULTS });
});

test('Quote calculator: paid delivery column (10 km, ₹600 basket)', () => {
  const q = P.deliveryQuote({ km: sample.inputs.km, merchandise: sample.inputs.merchandise }, data.pricingDefaults);
  const col = sample.columns.paid;
  assert.equal(q.courierCost, col.courier);
  assert.equal(q.storeFee, col.storeFee);
  assert.equal(q.discount, col.discount);
  assert.equal(q.deliveryCharge, col.deliveryPayable);
  assert.equal(sample.inputs.merchandise + q.deliveryCharge, col.orderTotal);
  assert.equal(q.contribution, col.contribution);
});

test('Quote calculator: free delivery column (store fee is waived too)', () => {
  const s = { ...data.pricingDefaults, freeDeliveryThreshold: sample.inputs.merchandise };
  const q = P.deliveryQuote({ km: sample.inputs.km, merchandise: sample.inputs.merchandise }, s);
  const col = sample.columns.free;
  assert.equal(q.free, true);
  assert.equal(q.discount, col.discount);
  assert.equal(q.deliveryCharge, col.deliveryPayable);
  assert.equal(sample.inputs.merchandise + q.deliveryCharge, col.orderTotal);
  assert.equal(q.courierCost, col.courierCostToStore);
  assert.equal(q.contribution, col.contribution);
});

test('Quote calculator: configured rule column (no threshold → paid)', () => {
  const q = P.deliveryQuote({ km: sample.inputs.km, merchandise: sample.inputs.merchandise }, data.pricingDefaults);
  assert.equal(P.qualifiesForFreeDelivery(sample.inputs.merchandise, data.pricingDefaults), sample.qualifies);
  assert.equal(q.deliveryCharge, sample.columns.configured.deliveryPayable);
  assert.equal(P.courierEstimate(sample.inputs.km, P.settings(data.pricingDefaults)), sample.courierEstimate);
});

test(`all ${expected.areas.length} localities match the sheet (courier, paid delivery, after offer)`, () => {
  const s = P.settings(data.pricingDefaults);
  const byId = new Map(data.areas.map(a => [a.id, a]));
  assert.equal(data.areas.length, expected.areas.length);
  for (const row of expected.areas) {
    const area = byId.get(row.id);
    assert.ok(area, `area ${row.id} missing from app data`);
    assert.equal(area.km, row.km, `${area.name}: km`);
    assert.equal(P.courierEstimate(area.km, s), row.courier, `${area.name}: courier`);
    const q = P.deliveryQuote({ km: area.km, merchandise: sample.inputs.merchandise }, s);
    assert.equal(q.storeFee, row.storeFee, `${area.name}: store fee`);
    assert.equal(q.paidDelivery, row.paidDelivery, `${area.name}: paid delivery`);
    assert.equal(q.deliveryCharge, row.afterOffer, `${area.name}: after offer`);
  }
});

test(`all ${expected.wards.length} ward reference points match the sheet`, () => {
  const s = P.settings(data.pricingDefaults);
  assert.equal(data.wards.length, 200);
  expected.wards.forEach((row, i) => {
    assert.equal(data.wards[i].km, row.km);
    const q = P.deliveryQuote({ km: row.km, merchandise: sample.inputs.merchandise }, s);
    assert.equal(q.courierCost, row.courier, `ward ${row.ward}: courier`);
    assert.equal(q.paidDelivery, row.paidDelivery, `ward ${row.ward}: paid delivery`);
    assert.equal(q.deliveryCharge, row.afterOffer, `ward ${row.ward}: after offer`);
  });
});

test("sheet's worked example: ₹135 live quote, ₹600 threshold, ₹600 basket pays ₹600 in total", () => {
  const q = P.deliveryQuote({ km: 10, liveCourierQuote: 135, merchandise: 600 }, { freeDeliveryThreshold: 600 });
  assert.equal(q.source, 'live');
  assert.equal(q.courierCost, 135);
  assert.equal(q.deliveryCharge, 0);
  assert.equal(600 + q.deliveryCharge, 600);
  assert.equal(q.contribution, -135);
});

test('a live courier quote replaces the distance estimate', () => {
  const q = P.deliveryQuote({ km: 10, liveCourierQuote: 87.456, merchandise: 300 }, {});
  assert.equal(q.courierCost, 87.46);
  assert.equal(q.deliveryCharge, 107.46);
});

test('free-delivery threshold: exact match qualifies, ₹1 short does not', () => {
  const s = { freeDeliveryThreshold: 499 };
  assert.equal(P.deliveryQuote({ km: 2, merchandise: 499 }, s).deliveryCharge, 0);
  assert.equal(P.deliveryQuote({ km: 2, merchandise: 498 }, s).deliveryCharge, 40);
  assert.equal(P.amountToFreeDelivery(498, s), 1);
  assert.equal(P.amountToFreeDelivery(499, s), null);
});

test('free delivery is off when the threshold is blank, null or 0', () => {
  for (const t of ['', null, 0, undefined]) {
    const q = P.deliveryQuote({ km: 1, merchandise: 100000 }, { freeDeliveryThreshold: t });
    assert.equal(q.free, false, `threshold ${JSON.stringify(t)}`);
    assert.equal(q.deliveryCharge, 30);
    assert.equal(P.amountToFreeDelivery(50, { freeDeliveryThreshold: t }), null);
  }
});

test('a known courier minimum raises short trips', () => {
  const s = { courierMinimum: 45 };
  assert.equal(P.deliveryQuote({ km: 0.41, merchandise: 100 }, s).deliveryCharge, 65); // 45 + 20
  assert.equal(P.deliveryQuote({ km: 10, merchandise: 100 }, s).deliveryCharge, 120);   // 100 + 20
});

test('store fee and rate are owner settings', () => {
  const q = P.deliveryQuote({ km: 3, merchandise: 100 }, { ratePerKm: 12, storeFee: 15 });
  assert.equal(q.courierCost, 36);
  assert.equal(q.deliveryCharge, 51);
});

test('invalid settings are rejected; unknown distance gives no quote', () => {
  assert.throws(() => P.settings({ storeFee: -1 }), RangeError);
  assert.throws(() => P.settings({ ratePerKm: 'ten' }), RangeError);
  assert.throws(() => P.settings({ ratePerKm: null }), RangeError);
  assert.equal(P.deliveryQuote({ merchandise: 100 }, {}), null);
  assert.equal(P.deliveryQuote({ km: -2, merchandise: 100 }, {}), null);
});

test('delivery time estimate: packing + ~3 min per km, rounded up to 5', () => {
  assert.equal(P.etaMinutes(0.41), 15);
  assert.equal(P.etaMinutes(5), 25);
  assert.equal(P.etaMinutes(41.36), 135);
  assert.equal(P.etaMinutes(undefined), null);
});
