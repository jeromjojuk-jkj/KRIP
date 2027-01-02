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

test("sheet's worked example: ₹135 delivery cost, ₹600 threshold, ₹600 basket pays ₹600 in total", () => {
  const q = P.deliveryQuote({ km: 13.5, merchandise: 600 }, { freeDeliveryThreshold: 600 });
  assert.equal(q.courierCost, 135);
  assert.equal(q.deliveryCharge, 0);
  assert.equal(600 + q.deliveryCharge, 600);
  assert.equal(q.contribution, -135);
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

// ---------- Rate card (bike delivery partner, Chennai): base fare, km slabs, night/peak/rain, weight, platform fee ----------
const CARD = P.RATE_CARD;
const OFF_PEAK = '2027-01-02T08:30:00Z'; // 2 pm in Chennai
const PEAK = '2027-01-02T04:00:00Z';     // 9:30 am
const NIGHT = '2027-01-02T19:00:00Z';    // 00:30

test('time bands follow Chennai time: night 11 pm–5 am, busy 8–11 am and 5–9 pm', () => {
  assert.equal(P.timeBand(OFF_PEAK), null);
  assert.equal(P.timeBand(PEAK), 'peak');
  assert.equal(P.timeBand('2027-01-02T12:30:00Z'), 'peak'); // 6 pm
  assert.equal(P.timeBand(NIGHT), 'night');
  assert.equal(P.timeBand('2027-01-02T17:29:00Z'), null); // 10:59 pm
  assert.equal(P.timeBand('2027-01-02T17:30:00Z'), 'night'); // 11 pm
});

test('rate card: base ₹25 + ₹11/km to 5 km + ₹9/km after + ₹1, then the platform fee, rounded up to whole rupees', () => {
  const two = P.deliveryQuote({ km: 2, merchandise: 100, weightKg: 3, at: OFF_PEAK }, CARD);
  assert.equal(two.courierCost, 48); // 25 + 22 + 1
  assert.equal(two.deliveryCharge, 73); // + ₹25 platform fee
  assert.equal(100 + two.deliveryCharge, 173);
  const seven = P.deliveryQuote({ km: 7, merchandise: 100, weightKg: 3, at: OFF_PEAK }, CARD);
  assert.equal(seven.courierCost, 99); // 25 + 55 + 18 + 1
  assert.equal(seven.deliveryCharge, 124);
  assert.equal(P.deliveryQuote({ km: 1.09, merchandise: 100, at: OFF_PEAK }, CARD).deliveryCharge, 63); // 62.99 → 63
});

test('rate card: +20% in busy hours, +40% late at night, rain on top when switched on', () => {
  assert.equal(P.deliveryQuote({ km: 4, merchandise: 100, at: PEAK }, CARD).courierCost, 83.8); // 69 × 1.2 + 1
  assert.equal(P.deliveryQuote({ km: 4, merchandise: 100, at: NIGHT }, CARD).courierCost, 97.6); // 69 × 1.4 + 1
  const wet = P.deliveryQuote({ km: 4, merchandise: 100, at: OFF_PEAK }, { ...CARD, raining: true });
  assert.equal(wet.courierCost, 83.8); // 69 × 1.2 + 1
  assert.equal(P.deliveryQuote({ km: 4, merchandise: 100, at: PEAK }, { ...CARD, raining: true }).courierCost, 97.6); // busy + rain: 69 × 1.4 + 1
});

test('rate card: ₹5 for each kg (or part) above 5 kg; free delivery still waives the whole fee', () => {
  const heavy = P.deliveryQuote({ km: 2, merchandise: 100, weightKg: 7.5, at: OFF_PEAK }, CARD);
  assert.equal(heavy.weightCharge, 15);
  assert.equal(heavy.deliveryCharge, 88);
  assert.equal(P.deliveryQuote({ km: 2, merchandise: 100, weightKg: 5, at: OFF_PEAK }, CARD).weightCharge, 0);
  const free = P.deliveryQuote({ km: 2, merchandise: 500, weightKg: 7.5, at: PEAK }, { ...CARD, freeDeliveryThreshold: 499 });
  assert.equal(free.deliveryCharge, 0);
  assert.ok(free.courierCost > 0);
});

test('saved settings without the rate card move onto it, keeping free delivery', () => {
  const { pricingOf } = require('../server/quote.js');
  const was = process.env.KRIP_RATE_CARD; delete process.env.KRIP_RATE_CARD;
  try {
    const p = pricingOf({ pricing: { ratePerKm: 10, storeFee: 20, freeDeliveryThreshold: 499, courierMinimum: null } });
    assert.equal(p.model, 'slab');
    assert.equal(p.storeFee, 25);
    assert.equal(p.baseFare, 25);
    assert.equal(p.freeDeliveryThreshold, 499);
    const saved = { model: 'slab', ...CARD, storeFee: 30 };
    assert.equal(pricingOf({ pricing: saved }), saved);
  } finally { if (was !== undefined) process.env.KRIP_RATE_CARD = was; }
});
