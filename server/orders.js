'use strict';
// Orders: validation, server-side pricing, status changes and the different views of an order.
const crypto = require('node:crypto');
const P = require('../pricing.js');
const { HttpError } = require('./errors');

// The shop delivers with its own riders: placed → packed → out for delivery → delivered.
// (dispatched, rider_assigned and issue only appear on orders from before, when a courier company delivered.)
const STAGE_RANK = { awaiting_payment: 0, placed: 1, packed: 2, dispatched: 3, rider_assigned: 4, picked_up: 5, delivered: 6 };
const OUT_FOR_DELIVERY = ['picked_up', 'dispatched', 'rider_assigned', 'issue'];
const LABELS = {
  awaiting_payment: 'Waiting for payment', placed: 'Order placed', packed: 'Packed', dispatched: 'Rider booked',
  rider_assigned: 'Rider on the way to the shop', picked_up: 'On the way to you', delivered: 'Delivered',
  cancelled: 'Cancelled', issue: 'Delivery problem — the shop will call you',
};
const CHENNAI = { minLat: 12.5, maxLat: 13.6, minLon: 79.8, maxLon: 80.6 };

function defaultSettings(catalog) {
  const s = catalog.store;
  return {
    pricing: { ...catalog.pricingDefaults },
    sellerFees: { small: 1000, medium: 2500, large: 5000 }, // one-time registration fee by store size, in rupees (0 = free)
    commission: { lowPct: 0, limit: 100, highPct: 0 }, // % of each seller sale the shop keeps (0 = none)
    pickup: { name: s.name, address: s.address, pin: s.pin, lat: s.lat, lon: s.lon, phone: '', email: '' },
  };
}

const fmtKg = kg => (kg < 1 ? `${Math.round(kg * 1000)} g` : `${+kg.toFixed(2)} kg`);

/** Rough parcel weight from pack sizes ("500 g", "1 L"); 0.5 kg per pack when unknown. */
function weightOf(product, qty) {
  if (product.kg) return qty * product.step;
  const m = /^(\d+(?:\.\d+)?) (kg|g|L|ml)$/.exec(product.size || '');
  const each = m ? Number(m[1]) * (m[2] === 'kg' || m[2] === 'L' ? 1 : 0.001) : 0.5;
  return each * qty;
}

function validCustomer(c = {}) {
  const phone = String(c.phone || '').replace(/\D/g, '').slice(-10);
  const name = String(c.name || '').trim().replace(/\s+/g, ' ');
  const email = String(c.email || '').trim();
  if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a valid 10-digit mobile number');
  if (name.length < 2 || name.length > 60) throw new HttpError(400, 'Enter your name');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email or leave it blank');
  return { phone, name, email };
}

function validAddress(a = {}, catalog) {
  const area = catalog.areas.get(a.areaId);
  if (!area) throw new HttpError(400, 'Choose your delivery area');
  const line = String(a.line || '').trim().replace(/\s+/g, ' ');
  if (line.length < 5 || line.length > 200) throw new HttpError(400, 'Enter your house / flat number and street');
  const pin = String(a.pin || '').trim();
  if (!/^6\d{5}$/.test(pin)) throw new HttpError(400, 'Enter your 6-digit PIN code');
  const lat = Number(a.lat);
  const lon = Number(a.lon);
  const exact = Number.isFinite(lat) && Number.isFinite(lon) &&
    lat > CHENNAI.minLat && lat < CHENNAI.maxLat && lon > CHENNAI.minLon && lon < CHENNAI.maxLon;
  return {
    areaId: area.id, areaName: area.name, line, pin,
    lat: exact ? lat : area.lat, lon: exact ? lon : area.lon, exact,
  };
}

function pricedItems(items, catalog) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Your cart is empty');
  if (items.length > 100) throw new HttpError(400, 'Too many different items in one order');
  const seen = new Set();
  return items.map(({ id, qty }) => {
    const p = catalog.products.get(String(id));
    if (!p) throw new HttpError(409, 'An item in your cart is no longer available. Please remove it and try again.');
    if (seen.has(p.id)) throw new HttpError(400, 'Duplicate item in cart');
    seen.add(p.id);
    if (!Number.isInteger(qty) || qty < 1 || qty > p.max) throw new HttpError(400, `Choose a valid quantity for ${p.name}`);
    return {
      id: p.id, name: p.name, qty, kg: p.kg, step: p.step, price: p.price, mrp: p.mrp, seller: p.seller, sellerName: p.sellerName,
      qtyText: p.kg ? fmtKg(qty * p.step) : String(qty), total: P.round2(p.price * qty * p.step),
      weightKg: weightOf(p, qty),
    };
  });
}

/** Sets an order line's quantity (0 removes it from the bill but keeps the line, so it can be put back). */
function setItemQty(item, qty, product) {
  const unitKg = item.qty ? item.weightKg / item.qty : product ? weightOf(product, 1) : 0.5;
  item.qty = qty;
  item.qtyText = item.kg ? fmtKg(qty * item.step) : String(qty);
  item.total = P.round2(item.price * qty * item.step); // the price the customer ordered at
  item.weightKg = unitKg * qty;
}

/** Everything a customer may see about their order (no store fee, delivery cost or staff notes). */
function customerView(o) {
  return {
    id: o.id, createdAt: o.createdAt, status: o.status, statusLabel: LABELS[o.status],
    items: o.items.filter(i => i.qty > 0).map(i => ({ id: i.id, name: i.name, qty: i.qty, qtyText: i.qtyText, total: i.total })),
    ...(o.originalTotal !== undefined && o.originalTotal !== o.total ? { originalTotal: o.originalTotal } : {}),
    merchandise: o.merchandise, deliveryCharge: o.delivery.charge, deliveryFree: o.delivery.free, tip: o.tip, total: o.total,
    ...(o.discount?.total ? { discount: { total: o.discount.total, festival: o.discount.festival ? { name: o.discount.festival.name, amount: o.discount.festival.amount } : null,
      coupon: o.discount.coupon ? { code: o.discount.coupon.code, amount: o.discount.coupon.amount } : null } } : {}),
    payment: { method: o.payment.method, status: o.payment.status, ...(o.payment.refundDue ? { refundDue: o.payment.refundDue } : {}), ...(o.payment.wallet ? { wallet: true } : {}) },
    ...(o.walletUsed ? { walletUsed: o.walletUsed } : {}),
    address: { line: o.address.line, area: o.address.areaName, pin: o.address.pin },
    rider: riderOf(o),
    deliveries: handoffsView(o),
    live: liveView(o),
    timeline: o.timeline.map(t => ({ status: t.status, label: LABELS[t.status], at: t.at })),
    prefs: prefsView(o.prefs),
    ...(o.slot ? { slot: { ...o.slot, label: slotLabel(o.slot) } } : {}),
    ...(o.rating ? { rating: { stars: o.rating.stars, comment: o.rating.comment || '', at: o.rating.at } } : {}),
    ...(o.problem ? { problem: problemView(o.problem) } : {}),
  };
}

/** "Today, 10 am – 12 pm" for a delivery slot { date: 'YYYY-MM-DD', from: 10, to: 12 } (India time). */
function slotLabel(s, today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)) {
  const hr = h => (h === 12 ? '12 pm' : h === 0 || h === 24 ? '12 am' : h > 12 ? `${h - 12} pm` : `${h} am`);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  const day = s.date === today ? 'Today' : s.date === tomorrow ? 'Tomorrow'
    : new Date(`${s.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${day}, ${hr(s.from)} – ${hr(s.to)}`;
}

const IF_MISSING = { call: 'Call me', similar: 'Send a similar item', remove: 'Leave it out and refund' };

function prefsView(p = {}) {
  const v = {};
  if (p.ifMissing) v.ifMissing = IF_MISSING[p.ifMissing];
  if (p.dropOff) v.dropOff = DROP_LABELS[p.dropOff];
  if (p.riderNote) v.riderNote = p.riderNote;
  if (p.cashFor) Object.assign(v, { cashFor: p.cashFor, change: p.change });
  return v;
}

/** Staff view; only the owner sees the delivery economics. */
// Groceries are not returned: a refund is only for items that were damaged, missing, wrong or spoilt, or an order that never arrived.
const PROBLEMS = { damaged: 'Damaged or leaking', missing: 'Item missing', wrong: 'Wrong item', quality: 'Spoilt / not fresh', not_received: "Order didn't reach me", late: 'Delivered very late', other: 'Something else' };
function problemView(p) {
  if (!p) return null;
  return { type: p.type, label: PROBLEMS[p.type] || p.type, items: p.items || [], note: p.note || '', at: p.at, status: p.status,
    ...(p.status === 'resolved' ? { resolution: p.resolution || '', resolvedAt: p.resolvedAt } : {}) };
}

function staffView(o, role) {
  const v = {
    ...customerView(o),
    customer: o.customer,
    address: { ...o.address },
    items: o.items.map(i => ({ id: i.id, name: i.name, qty: i.qty, qtyText: i.qtyText, total: i.total, kg: i.kg,
      ordered: i.ordered ?? i.qty, max: i.kg ? 20 : 10, sellerName: i.sellerName || '', ready: Boolean(i.seller && o.ready?.[i.seller]) })),
    edits: o.edits || [],
    reroutes: o.reroutes || [], late: Object.keys(o.late || {}),
    weightKg: o.weightKg,
    rider: riderOf(o),
    handoffs: Object.entries(o.handoffs || {}).map(([from, h]) => ({ from, ...h, viaLabel: VIA[h.via] || VIA.other })),
    outBy: o.outBy || null,
    payment: { ...o.payment },
    notes: o.notes || [],
  };
  if (role === 'owner') {
    v.economics = {
      deliveryCharge: o.delivery.charge, storeFee: o.delivery.storeFee, deliveryCost: o.delivery.courierCost,
      contribution: P.round2(o.delivery.charge - o.delivery.courierCost),
    };
  }
  return v;
}

function setStatus(o, status, note) {
  if (o.status === status) return false;
  o.status = status;
  o.timeline.push({ status, at: new Date().toISOString(), ...(note ? { note } : {}) });
  return true;
}

/** The rider taking the order: { name, phone } once it is out for delivery (older orders kept the courier's rider). */
function riderOf(o) {
  const r = o.rider || o.courier?.rider;
  return r && (r.name || r.phone) ? { name: r.name || '', phone: r.phone || '' } : null;
}

/** How an order (or a seller's part of it) travels: Rapido, Porter, the shop's own rider… */
const VIA = { rapido: 'Rapido', porter: 'Porter', uber: 'Uber', own: 'Delivery rider', other: 'Delivery partner' };

/** A delivery person typed by a seller or the shop: name optional, mobile, how, and a live tracking link. */
function validHandoff(body = {}, { phoneRequired = true } = {}) {
  const name = String(body.name || '').replace(/\s+/g, ' ').trim();
  const phone = String(body.phone || '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
  const via = VIA[body.via] ? body.via : 'other';
  const raw = String(body.link || '').trim();
  if (name.length > 60) throw new HttpError(400, "Keep the delivery person's name under 60 characters");
  if ((phone || phoneRequired) && !/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, "Enter the delivery person's 10-digit mobile number");
  let link = '';
  if (raw) {
    let u;
    try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { u = null; }
    if (!u || u.protocol !== 'https:' || u.username || u.password || raw.length > 500 || !u.hostname.includes('.')) {
      throw new HttpError(400, 'Paste the full tracking link from the app (it starts with https://)');
    }
    link = u.toString();
  }
  return { name, phone, via, link };
}

/** What the customer sees about who is bringing the order. */
function handoffsView(o) {
  const list = Object.values(o.handoffs || {});
  return list.map(h => ({ from: list.length > 1 ? h.fromName || '' : '', name: h.name || '', phone: h.phone || '', via: VIA[h.via] || VIA.other,
    link: h.link || '' }));
}

/** The rider's last shared position, while the order is on the way and only if recent. */
function liveView(o) {
  const l = o.live;
  if (!l || !OUT_FOR_DELIVERY.includes(o.status) || Date.now() - Date.parse(l.at) > 15 * 60000) return null;
  return { lat: l.lat, lon: l.lon, at: l.at };
}

/** Rider details typed by the staff: both optional. */
function validRider(body = {}) {
  const name = String(body.riderName || '').replace(/\s+/g, ' ').trim();
  const phone = String(body.riderPhone || '').replace(/\D/g, '').slice(-10);
  if (name.length > 60) throw new HttpError(400, "Keep the rider's name under 60 characters");
  if (phone && !/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, "Enter the rider's 10-digit mobile number, or leave it blank");
  return { name, phone };
}

function newToken() {
  return crypto.randomBytes(24).toString('base64url');
}

const CASH_NOTES = [100, 200, 500, 2000]; // notes a customer can ask the rider to bring change for
const DROP_OFF = ['call', 'door', 'security', 'no_bell'];
const DROP_LABELS = { call: 'Call when you arrive', door: 'Leave at the door', security: 'Leave with security', no_bell: "Don't ring the bell" };

/**
 * Delivery preferences: how to hand over the order, a short note for the rider, and (cash on delivery only) the note
 * the customer will pay with so the rider carries change. Everything is optional.
 */
function validPrefs(body = {}, method, total) {
  const prefs = {};
  if (body.dropOff !== undefined && body.dropOff !== '') {
    if (!DROP_OFF.includes(body.dropOff)) throw new HttpError(400, 'Choose a valid delivery option');
    prefs.dropOff = body.dropOff;
  }
  if (body.riderNote !== undefined) {
    if (typeof body.riderNote !== 'string') throw new HttpError(400, 'The note for the rider must be text');
    const note = body.riderNote.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (note.length > 140) throw new HttpError(400, 'Keep the note for the rider under 140 characters');
    if (note) prefs.riderNote = note;
  }
  if (body.cashFor !== undefined && body.cashFor !== null && body.cashFor !== 0) {
    if (method !== 'cod') throw new HttpError(400, 'Change is only for cash on delivery');
    if (!CASH_NOTES.includes(body.cashFor)) throw new HttpError(400, 'Choose a valid note');
    if (body.cashFor < total) throw new HttpError(400, `A ₹${body.cashFor} note does not cover the ₹${total} total`);
    prefs.cashFor = body.cashFor;
    prefs.change = P.round2(body.cashFor - total);
  }
  if (body.ifMissing !== undefined && body.ifMissing !== '') {
    if (!IF_MISSING[body.ifMissing]) throw new HttpError(400, 'Choose what to do if an item is not available');
    prefs.ifMissing = body.ifMissing;
  }
  return prefs;
}

/** Order number n → "KR000042". */
function orderIdFor(n) {
  return `KR${String(n).padStart(6, '0')}`;
}

module.exports = { PROBLEMS, problemView,
  LABELS, IF_MISSING, slotLabel, STAGE_RANK, OUT_FOR_DELIVERY, CASH_NOTES, DROP_LABELS, defaultSettings, validCustomer, validAddress, validPrefs, pricedItems, setItemQty, customerView, staffView,
  setStatus, validRider, riderOf, newToken, orderIdFor, fmtKg, VIA, validHandoff, handoffsView, liveView,
};
