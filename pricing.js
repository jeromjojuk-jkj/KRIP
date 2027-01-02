/*
 * KRIP delivery pricing, following data/Chennai_Delivery_Estimates.xlsx ("Quote calculator").
 *
 *   delivery cost    = max(road km × rate per km, minimum delivery cost), rounded to paise
 *                      (what a delivery costs the shop: its own riders' pay and fuel)
 *   delivery charge  = delivery cost + store fee     ← the ONLY delivery line the customer sees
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
    ratePerKm: 10,               // ₹ per road km (the shop's delivery cost)
    storeFee: 20,                // ₹ added to every paid online delivery (the platform fee)
    courierMinimum: null,        // ₹, optional minimum delivery cost for short trips
    freeDeliveryThreshold: null, // ₹, null/blank/0 = free delivery switched off (the default)
  });

  // Slab pricing that follows a bike delivery partner's Chennai rate card (model: 'slab'). Every key is optional.
  const SLAB_KEYS = Object.freeze({
    baseFare: 0,      // ₹ per order, the partner's starting fare
    longRatePerKm: null, // ₹ per km after longFromKm (null = same as ratePerKm)
    longFromKm: 5,
    partnerFee: 0,    // ₹ per order, the partner's own platform fee
    nightPct: 0,      // % on the fare from 11 pm to 5 am
    peakPct: 0,       // % on the fare 8–11 am and 5–9 pm
    rainPct: 0,       // % on the fare while "raining" is switched on
    raining: false,
    freeKg: 5,        // kg carried at no extra charge
    perExtraKg: 0,    // ₹ for each kg (or part) above freeKg
  });

  /** Chennai bike-parcel rate card (base ₹25, ₹11/km to 5 km, ₹9/km after, ₹1 partner fee, +40% at night). */
  const RATE_CARD = Object.freeze({
    model: 'slab', baseFare: 25, ratePerKm: 11, longRatePerKm: 9, longFromKm: 5, partnerFee: 1,
    nightPct: 40, peakPct: 20, rainPct: 20, raining: false, freeKg: 5, perExtraKg: 5, courierMinimum: null, storeFee: 25,
  });

  /** The hour in Chennai (IST, UTC+5:30), with minutes as a fraction. */
  function istHour(at) {
    const d = at instanceof Date ? at : new Date(at === undefined ? Date.now() : at);
    const m = (d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440;
    return m / 60;
  }
  /** Which time-of-day charge applies: 'night' (11 pm–5 am), 'peak' (8–11 am, 5–9 pm) or null. */
  function timeBand(at) {
    const h = istHour(at);
    if (h >= 23 || h < 5) return 'night';
    if ((h >= 8 && h < 11) || (h >= 17 && h < 21)) return 'peak';
    return null;
  }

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
    if (input.model === 'slab') {
      s.model = 'slab';
      for (const [key, def] of Object.entries(SLAB_KEYS)) {
        let v = key in input ? input[key] : def;
        if (key === 'raining') { s.raining = v === true || v === 'true' || v === 'on'; continue; }
        if (v === '' || v === undefined) v = def;
        if (v !== null) v = Number(v);
        if (v !== null && (!isNum(v) || v < 0)) throw new RangeError(`${key} must be a number ≥ 0`);
        if (key.endsWith('Pct') && v > 300) throw new RangeError(`${key} must be 300% or less`);
        s[key] = v;
      }
    }
    if (s.ratePerKm === null) throw new RangeError('ratePerKm is required');
    if (s.storeFee === null) s.storeFee = 0;
    if (s.freeDeliveryThreshold === 0) s.freeDeliveryThreshold = null; // 0 means "off", like a blank cell
    return s;
  }

  /** The shop's delivery cost for a road distance. */
  function courierEstimate(km, s = DEFAULTS, at) {
    if (!isNum(km) || km < 0) return null;
    if (s.model !== 'slab') return round2(Math.max(km * s.ratePerKm, isNum(s.courierMinimum) ? s.courierMinimum : 0));
    const long = isNum(s.longRatePerKm) ? s.longRatePerKm : s.ratePerKm;
    const cut = isNum(s.longFromKm) ? s.longFromKm : 5;
    let fare = s.baseFare + Math.min(km, cut) * s.ratePerKm + Math.max(0, km - cut) * long;
    fare = Math.max(fare, isNum(s.courierMinimum) ? s.courierMinimum : 0);
    const band = timeBand(at);
    const pct = (band === 'night' ? s.nightPct : band === 'peak' ? s.peakPct : 0) + (s.raining ? s.rainPct : 0);
    return round2(fare * (1 + pct / 100) + s.partnerFee);
  }
  /** Extra for a heavy cart (slab pricing only). */
  function weightCharge(kg, s) {
    if (s.model !== 'slab' || !isNum(kg) || kg <= s.freeKg || !s.perExtraKg) return 0;
    return round2(Math.ceil(kg - s.freeKg - 1e-9) * s.perExtraKg);
  }

  /** Does this basket get free delivery under the owner's rule? (Exact match qualifies.) */
  function qualifiesForFreeDelivery(merchandise, s = DEFAULTS) {
    return isNum(s.freeDeliveryThreshold) && s.freeDeliveryThreshold > 0 &&
      isNum(merchandise) && merchandise >= s.freeDeliveryThreshold;
  }

  /**
   * Delivery quote for one order.
   * @param {{km?: number, merchandise?: number}} order
   *   merchandise = item total after discounts (₹).
   * @param {object} ownerSettings see DEFAULTS
   * @returns {null | {deliveryCharge, paidDelivery, free, courierCost, storeFee, discount, contribution, source}}
   *   Show customers only deliveryCharge (and paidDelivery struck through when free).
   */
  function deliveryQuote(order, ownerSettings) {
    const s = settings(ownerSettings);
    const courierCost = courierEstimate(order.km, s, order.at);
    if (courierCost === null) return null;
    const heavy = weightCharge(order.weightKg, s);
    let paidDelivery = round2(courierCost + heavy + s.storeFee);
    if (s.model === 'slab') paidDelivery = Math.ceil(paidDelivery - 1e-9); // whole rupees
    const free = qualifiesForFreeDelivery(order.merchandise, s);
    const deliveryCharge = free ? 0 : paidDelivery;
    return {
      deliveryCharge,                          // what the customer pays for delivery
      paidDelivery,                            // what they would pay without free delivery
      free,
      courierCost,                             // the shop's own delivery cost, paid in every case
      storeFee: s.storeFee,                    // internal: already inside paidDelivery
      discount: free ? paidDelivery : 0,
      contribution: round2(deliveryCharge - courierCost), // store's delivery margin (negative when free)
      weightCharge: heavy,
      timeBand: s.model === 'slab' ? timeBand(order.at) : null,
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

  return { DEFAULTS, RATE_CARD, SLAB_KEYS, timeBand, weightCharge, settings, courierEstimate, qualifiesForFreeDelivery, deliveryQuote, amountToFreeDelivery, etaMinutes, round2 };
});
