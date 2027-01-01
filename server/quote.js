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

function createQuoter({ catalog, getSettings }) {
  /** @returns full internal quote (server use) — see customerView() for what a browser may see. */
  // km: the road distance of this delivery (from the store, or the farthest store of a split order).
  async function quote({ areaId, merchandise, km }) {
    const area = catalog.areas.get(areaId);
    if (!area) return null;
    const settings = await getSettings();
    const dist = Number.isFinite(km) ? km : area.km;
    const q = P.deliveryQuote({ km: dist, merchandise }, settings.pricing);
    return {
      ...q,
      area: { id: area.id, name: area.name, km: dist },
      etaMinutes: Math.max(MIN_ETA, P.etaMinutes(dist, etaRule(settings))),
      amountToFreeDelivery: P.amountToFreeDelivery(merchandise, settings.pricing),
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

module.exports = { createQuoter, customerView };
