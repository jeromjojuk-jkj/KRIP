'use strict';
// Delivery quotes. Customers only ever receive the delivery charge (store fee folded in);
// the delivery cost and store fee stay on the server and in the owner's reports.
const P = require('../pricing.js');

function createQuoter({ catalog, getSettings }) {
  /** @returns full internal quote (server use) — see customerView() for what a browser may see. */
  async function quote({ areaId, merchandise }) {
    const area = catalog.areas.get(areaId);
    if (!area) return null;
    const settings = await getSettings();
    const q = P.deliveryQuote({ km: area.km, merchandise }, settings.pricing);
    return {
      ...q,
      area: { id: area.id, name: area.name, km: area.km },
      etaMinutes: P.etaMinutes(area.km),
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
