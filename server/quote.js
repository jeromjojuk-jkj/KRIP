'use strict';
// Delivery quotes. Customers only ever receive the delivery charge (store fee folded in);
// the courier cost and store fee stay on the server and in the owner's reports.
const P = require('../pricing.js');

const LIVE_CACHE_MS = 10 * 60 * 1000;

function createQuoter({ catalog, courier, getSettings }) {
  const liveCache = new Map(); // "lat,lon,pin,cod,weight" → { at, fare }

  function dropPoint(area, address = {}) {
    const exact = Number.isFinite(address.lat) && Number.isFinite(address.lon);
    return { lat: exact ? address.lat : area.lat, lon: exact ? address.lon : area.lon, pin: address.pin || '' };
  }

  async function liveFare(area, address, { cod, weightKg, value }) {
    const settings = await getSettings();
    const drop = dropPoint(area, address);
    if (!drop.pin) return null; // Shiprocket needs the PIN code
    const key = [drop.lat.toFixed(4), drop.lon.toFixed(4), drop.pin, cod ? 1 : 0, Math.ceil(weightKg)].join(',');
    const hit = liveCache.get(key);
    if (hit && Date.now() - hit.at < LIVE_CACHE_MS) return hit.fare;
    const q = await courier.quote({ pickup: settings.pickup, drop, weightKg, cod, value });
    liveCache.set(key, { at: Date.now(), fare: q.best.rate });
    if (liveCache.size > 5000) liveCache.clear();
    return q.best.rate;
  }

  /**
   * @returns full internal quote (server use) — see customerView() for what a browser may see.
   * Live Shiprocket Quick fares are used when the owner has switched them on and the courier answers;
   * otherwise the planning estimate from the spreadsheet (road km × rate) is used.
   */
  async function quote({ areaId, address, merchandise, cod = false, weightKg = 2 }) {
    const area = catalog.areas.get(areaId);
    if (!area) return null;
    const settings = await getSettings();
    let liveCourierQuote;
    let liveError = null;
    if (settings.liveQuotes) {
      try {
        liveCourierQuote = await liveFare(area, address, { cod, weightKg, value: merchandise });
      } catch (e) {
        liveError = e.message; // fall back to the estimate rather than blocking checkout
      }
    }
    const q = P.deliveryQuote({ km: area.km, merchandise, liveCourierQuote: liveCourierQuote ?? undefined }, settings.pricing);
    return {
      ...q,
      liveError,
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
    live: q.source === 'live',
  };
}

module.exports = { createQuoter, customerView };
