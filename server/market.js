'use strict';
// Many supermarkets, one list of products. Each product a customer sees is a "group": the same item sold by one or
// more stores (a store maps its own price and stock to a product Kripfresh already lists, so nothing is listed
// twice). For each customer, every group is served by the nearest store within the delivery radius that has it in
// stock; an order with items from several stores is split between them.
//
// Distances: a store with a location on the map uses the straight-line distance times ROAD_FACTOR (roads are not
// straight). The shop's own products, and sellers who have not set a location yet, use the area's road distance
// from the Kripfresh shop, and are not limited by the radius (as before stores had locations).
const ROAD_FACTOR = 1.3;
const DEFAULT_RADIUS_KM = 3;
const round2 = n => Math.round(n * 100) / 100;

const groupOf = p => p.master || p.id;
const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function straightKm(a, b) {
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** A shop location from "13.0123, 80.1765" or a Google Maps link that has the numbers in it. */
function parseLocation(input) {
  if (input && typeof input === 'object') return checkLocation(Number(input.lat), Number(input.lon));
  const s = decodeURIComponent(String(input || '').trim());
  if (!s) return null;
  const pats = [/@(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/, /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll|destination|center)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/, /^(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)$/];
  for (const re of pats) {
    const m = re.exec(s);
    if (m) return checkLocation(Number(m[1]), Number(m[2]));
  }
  return undefined; // not understood
}
function checkLocation(lat, lon) {
  if (!(lat > 8 && lat < 14 && lon > 76 && lon < 81)) return undefined; // Tamil Nadu (and around)
  return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
}

/**
 * @param products listed products (the shop's catalogue)
 * @param staff    seller accounts by username (for their locations)
 * @param shopSeller the username of the shop's own products
 */
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minsOf = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
/** Minutes since midnight in India. */
const istMinutes = (now = new Date()) => (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;

/** A store's hours ({ open: '08:00', close: '22:00' }); a close before the open runs past midnight. */
function validHours(h) {
  if (!h || typeof h !== 'object' || !HHMM.test(String(h.open)) || !HHMM.test(String(h.close)) || h.open === h.close) return null;
  return { open: h.open, close: h.close };
}
function isOpen(record, now = new Date()) {
  const h = validHours(record?.hours);
  if (!h) return true;
  const m = istMinutes(now);
  const o = minsOf(h.open);
  const c = minsOf(h.close);
  return o < c ? m >= o && m < c : m >= o || m < c;
}

function createMarket({ products, staff, shopSeller, radiusKm = DEFAULT_RADIUS_KM, now = new Date() }) {
  const groups = new Map();
  for (const p of products) {
    const k = groupOf(p);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const located = user => user !== shopSeller && staff[user]?.geo?.lat !== undefined;
  /** How far a store is from an area (road km), and whether it delivers there. */
  function reach(user, area) {
    // A store that paused its orders gets none until it starts again (the shop's own items always stay).
    if (user !== shopSeller && staff[user]?.paused) return { km: Number(area.km) || 0, inRange: false, paused: true };
    if (user !== shopSeller && !isOpen(staff[user], now)) return { km: Number(area.km) || 0, inRange: false, closed: true };
    if (!located(user)) return { km: Number(area.km) || 0, inRange: true };
    const km = round2(straightKm(staff[user].geo, area) * ROAD_FACTOR);
    return { km, inRange: km <= radiusKm };
  }
  const inStock = (p, out) => !out.has(p.id) && !(p.stock !== null && p.stock !== undefined && p.stock <= 0);

  /** The store's product that serves this group for this area: nearest in stock, else nearest at all. */
  function offerFor(key, area, out, skip = null) {
    let best = null;
    for (const p of groups.get(key) || []) {
      if (skip?.has(p.seller)) continue;
      const r = reach(p.seller, area);
      if (!r.inRange) continue;
      const c = { p, km: r.km, inStock: inStock(p, out) };
      if (!best || (c.inStock && !best.inStock) || (c.inStock === best.inStock && (c.km < best.km || (c.km === best.km && c.p.price < best.p.price)))) best = c;
    }
    return best;
  }

  return {
    groups, reach, offerFor,
    /** Every group a customer in this area can buy, with the store that serves it. */
    offersFor(area, out) {
      const list = [];
      for (const key of groups.keys()) {
        const o = offerFor(key, area, out);
        if (o) list.push({ key, ...o });
      }
      return list;
    },
    /** The stores that deliver to this area (a key that changes when that set changes). */
    storesFor(area) {
      const users = [...new Set(products.map(p => p.seller))].filter(u => reach(u, area).inRange).sort();
      return { stores: users.length, located: users.filter(located).length, storeKey: users.join(',') };
    },
  };
}

module.exports = { createMarket, isOpen, validHours, istMinutes, parseLocation, groupOf, normName, straightKm, ROAD_FACTOR, DEFAULT_RADIUS_KM };
