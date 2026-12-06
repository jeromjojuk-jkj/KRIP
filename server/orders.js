'use strict';
// Orders: validation, server-side pricing, status changes and the different views of an order.
const crypto = require('node:crypto');
const P = require('../pricing.js');
const { HttpError } = require('./errors');
const { stageFor } = require('./couriers');

const TIPS = [0, 10, 20, 30, 50];
const STAGE_RANK = { awaiting_payment: 0, placed: 1, packed: 2, dispatched: 3, rider_assigned: 4, picked_up: 5, delivered: 6 };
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
    liveQuotes: false,
    sellerFee: 1000, // one-time seller registration fee in rupees (0 = free); no commission on sales
    pickup: {
      name: s.name, address: s.address, pin: s.pin, lat: s.lat, lon: s.lon, phone: '', email: '',
      shiprocketLocation: 'Primary', parcel: { length: 30, breadth: 25, height: 20 },
    },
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

/** Everything a customer may see about their order (no store fee, courier cost or staff notes). */
function customerView(o) {
  return {
    id: o.id, createdAt: o.createdAt, status: o.status, statusLabel: LABELS[o.status],
    items: o.items.filter(i => i.qty > 0).map(i => ({ id: i.id, name: i.name, qty: i.qty, qtyText: i.qtyText, total: i.total })),
    ...(o.originalTotal !== undefined && o.originalTotal !== o.total ? { originalTotal: o.originalTotal } : {}),
    merchandise: o.merchandise, deliveryCharge: o.delivery.charge, deliveryFree: o.delivery.free, tip: o.tip, total: o.total,
    payment: { method: o.payment.method, status: o.payment.status, ...(o.payment.refundDue ? { refundDue: o.payment.refundDue } : {}) },
    address: { line: o.address.line, area: o.address.areaName, pin: o.address.pin },
    courier: o.courier ? {
      name: o.courier.courierName, awb: o.courier.awb, trackUrl: o.courier.trackUrl || '', rider: o.courier.rider || null,
    } : null,
    timeline: o.timeline.map(t => ({ status: t.status, label: LABELS[t.status], at: t.at })),
    prefs: prefsView(o.prefs),
  };
}

function prefsView(p = {}) {
  const v = {};
  if (p.dropOff) v.dropOff = DROP_LABELS[p.dropOff];
  if (p.riderNote) v.riderNote = p.riderNote;
  if (p.cashFor) Object.assign(v, { cashFor: p.cashFor, change: p.change });
  return v;
}

/** Staff view; only the owner sees the delivery economics. */
function staffView(o, role) {
  const v = {
    ...customerView(o),
    customer: o.customer,
    address: { ...o.address },
    items: o.items.map(i => ({ id: i.id, name: i.name, qty: i.qty, qtyText: i.qtyText, total: i.total, kg: i.kg,
      ordered: i.ordered ?? i.qty, max: i.kg ? 20 : 10, sellerName: i.sellerName || '', ready: Boolean(i.seller && o.ready?.[i.seller]) })),
    edits: o.edits || [],
    weightKg: o.weightKg,
    courier: o.courier ? { ...o.courier } : null,
    payment: { ...o.payment },
    notes: o.notes || [],
  };
  if (role === 'owner') {
    const actual = o.courier?.fare ?? null;
    v.economics = {
      deliveryCharge: o.delivery.charge, storeFee: o.delivery.storeFee, courierEstimate: o.delivery.courierCost,
      courierActual: actual, quoteSource: o.delivery.source,
      contribution: P.round2(o.delivery.charge - (actual ?? o.delivery.courierCost)),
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

/** Applies a courier's status text (tracking poll or webhook). Never moves an order backwards. */
function applyCourierStatus(o, raw) {
  if (!o.courier || ['cancelled', 'delivered'].includes(o.status)) return false;
  o.courier.rawStatus = raw || o.courier.rawStatus;
  const stage = stageFor(raw);
  if (!stage) return false;
  if (stage === 'cancelled' || stage === 'issue') return setStatus(o, stage, raw);
  const next = stage === 'booked' ? 'dispatched' : stage;
  if (STAGE_RANK[next] > (STAGE_RANK[o.status] ?? -1)) return setStatus(o, next, raw);
  return false;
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
  return prefs;
}

/** Order number n → "KR000042". */
function orderIdFor(n) {
  return `KR${String(n).padStart(6, '0')}`;
}

module.exports = {
  TIPS, LABELS, STAGE_RANK, CASH_NOTES, DROP_LABELS, defaultSettings, validCustomer, validAddress, validPrefs, pricedItems, setItemQty, customerView, staffView,
  setStatus, applyCourierStatus, newToken, orderIdFor, fmtKg,
};
