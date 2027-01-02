'use strict';
// Delivery quotes. Customers only ever receive the delivery charge (store fee folded in);
// the delivery cost and store fee stay on the server and in the owner's reports.
const P = require('../pricing.js');

// The delivery time: packing and handing over, then the ride (the owner sets both in Delivery & charges).
// Deliveries go out with a booked bike delivery partner, which takes time to arrive: no promise is shorter than this.
const MIN_ETA = 35;
function etaRule(settings) {
  const e = settings.eta || {};
  return { packMinutes: Number.isFinite(e.base) ? e.base : 18, minutesPerKm: Number.isFinite(e.perKm) ? e.perKm : 3 };
}

// Delivery & platform fee: the bike delivery partner's Chennai rate card (base fare, km slabs, night, peak and rain
// charges), an extra for heavy carts, and Kripfresh's platform fee. Settings saved before the rate card move onto it.
function pricingOf(settings) {
  const p = (settings && settings.pricing) || {};
  if (p.model === 'slab' || process.env.KRIP_RATE_CARD === '0') return p;
  return { ...P.RATE_CARD, freeDeliveryThreshold: p.freeDeliveryThreshold ?? null };
}

function createQuoter({ catalog, getSettings }) {
  /** @returns full internal quote (server use) — see customerView() for what a browser may see. */
  // km: the road distance of this delivery (from the store, or the farthest store of a split order).
  async function quote({ areaId, merchandise, km, weightKg }) {
    const area = catalog.areas.get(areaId);
    if (!area) return null;
    const settings = await getSettings();
    const dist = Number.isFinite(km) ? km : area.km;
    const pricing = pricingOf(settings);
    const q = P.deliveryQuote({ km: dist, merchandise, weightKg, at: new Date() }, pricing);
    return {
      ...q,
      area: { id: area.id, name: area.name, km: dist },
      etaMinutes: Math.max(MIN_ETA, P.etaMinutes(dist, etaRule(settings))),
      amountToFreeDelivery: P.amountToFreeDelivery(merchandise, pricing),
    };
  }

  return { quote };
}

/** The only quote fields a customer's browser receives. */
function customerView(q) {
  return {
    deliveryCharge: q.deliveryCharge,
    paidDelivery: q.paidDelivery,
    free: q.free,
    amountToFreeDelivery: q.amountToFreeDelivery,
    etaMinutes: q.etaMinutes,
  };
}

module.exports = { createQuoter, customerView, pricingOf };
