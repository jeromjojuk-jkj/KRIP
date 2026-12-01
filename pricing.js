/*
 * KRIP delivery pricing, following data/Chennai_Delivery_Estimates.xlsx ("Quote calculator").
 *
 *   courier cost     = live Shiprocket Quick quote if there is one,
 *                      otherwise max(road km × rate per km, known courier minimum), rounded to paise
 *   delivery charge  = courier cost + store fee      ← the ONLY delivery line the customer sees
 *   free delivery    = when the owner has set a threshold and merchandise ≥ threshold,
 *                      the customer pays ₹0 delivery, store fee included
 *
 * The store fee is never shown to customers on its own; it is folded into the delivery charge.
 * Works in the browser (window.KripPricing) and in Node (require('./pricing.js')).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KripPricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = Object.freeze({
    ratePerKm: 10,               // ₹ per road km (Shiprocket Quick bike, advertised starting rate)
    storeFee: 20,                // ₹ added to every paid online delivery
    courierMinimum: null,        // ₹, optional known courier minimum
    freeDeliveryThreshold: null, // ₹, null/blank/0 = free delivery switched off (the default)
  });

  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  // Excel's ROUND(x, 2): half away from zero, with a nudge for binary floating-point error.
  const round2 = n => Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100) / 100;

  /** Normalise owner settings; blank strings become null, invalid values throw. */
  function settings(input = {}) {
    const s = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (!(key in input)) continue;
      let v = input[key];
      if (v === '' || v === undefined) v = null;
      if (v !== null) v = Number(v);
      if (v !== null && (!isNum(v) || v < 0)) throw new RangeError(`${key} must be a number ≥ 0`);
      s[key] = v;
    }
    if (s.ratePerKm === null) throw new RangeError('ratePerKm is required');
    if (s.storeFee === null) s.storeFee = 0;
    if (s.freeDeliveryThreshold === 0) s.freeDeliveryThreshold = null; // 0 means "off", like a blank cell
    return s;
  }

  /** Planning estimate of the courier cost for a road distance. */
  function courierEstimate(km, s = DEFAULTS) {
    if (!isNum(km) || km < 0) return null;
    return round2(Math.max(km * s.ratePerKm, isNum(s.courierMinimum) ? s.courierMinimum : 0));
  }

  /** Does this basket get free delivery under the owner's rule? (Exact match qualifies.) */
  function qualifiesForFreeDelivery(merchandise, s = DEFAULTS) {
    return isNum(s.freeDeliveryThreshold) && s.freeDeliveryThreshold > 0 &&
      isNum(merchandise) && merchandise >= s.freeDeliveryThreshold;
  }

  /**
   * Delivery quote for one order.
   * @param {{km?: number, liveCourierQuote?: number, merchandise?: number}} order
   *   merchandise = item total after discounts (₹). liveCourierQuote replaces the distance model when present.
   * @param {object} ownerSettings see DEFAULTS
   * @returns {null | {deliveryCharge, paidDelivery, free, courierCost, storeFee, discount, contribution, source}}
   *   Show customers only deliveryCharge (and paidDelivery struck through when free).
   */
  function deliveryQuote(order, ownerSettings) {
    const s = settings(ownerSettings);
    const live = isNum(order.liveCourierQuote);
    const courierCost = live ? round2(order.liveCourierQuote) : courierEstimate(order.km, s);
    if (courierCost === null) return null;
    const paidDelivery = round2(courierCost + s.storeFee);
    const free = qualifiesForFreeDelivery(order.merchandise, s);
    const deliveryCharge = free ? 0 : paidDelivery;
    return {
      deliveryCharge,                          // what the customer pays for delivery
      paidDelivery,                            // what they would pay without free delivery
      free,
      courierCost,                             // paid by the store to the courier in every case
      storeFee: s.storeFee,                    // internal: already inside paidDelivery
      discount: free ? paidDelivery : 0,
      contribution: round2(deliveryCharge - courierCost), // store's delivery margin (negative when free)
      source: live ? 'live' : 'estimate',
    };
  }

  /** Amount still needed for free delivery, or null when the offer is off / already met. */
  function amountToFreeDelivery(merchandise, ownerSettings) {
    const s = settings(ownerSettings);
    if (!isNum(s.freeDeliveryThreshold) || qualifiesForFreeDelivery(merchandise, s)) return null;
    return round2(s.freeDeliveryThreshold - (isNum(merchandise) ? merchandise : 0));
  }

  /** Rough delivery time: packing time + riding time, rounded up to 5 minutes. */
  function etaMinutes(km, { packMinutes = 10, minutesPerKm = 3 } = {}) {
    if (!isNum(km)) return null;
    return Math.max(10, Math.ceil((packMinutes + km * minutesPerKm) / 5) * 5);
  }

  return { DEFAULTS, settings, courierEstimate, qualifiesForFreeDelivery, deliveryQuote, amountToFreeDelivery, etaMinutes, round2 };
});
