'use strict';
// The admin's numbers and tools that work on orders: the dashboard figures for a period (compared with the period
// before), the notifications, CSV files, and two-step sign-in codes (authenticator apps, RFC 6238).
const crypto = require('node:crypto');

const round2 = n => Math.round(n * 100) / 100;
const IST = 5.5 * 3600e3;
const dayOf = iso => new Date(Date.parse(iso) + IST).toISOString().slice(0, 10);

/** Orders that count as sales: not cancelled and not waiting for an online payment. */
const counted = o => o.status !== 'cancelled' && o.status !== 'awaiting_payment';

/**
 * The figures for orders created in [from, to). `before` is every order created before `from` (to tell new
 * customers from returning ones).
 */
function kpis(orders, from, to, seenBefore = new Set()) {
  const inRange = orders.filter(o => o.createdAt >= from && o.createdAt < to);
  const live = inRange.filter(counted);
  const sum = (list, f) => round2(list.reduce((s, o) => s + (f(o) || 0), 0));
  const gross = sum(live, o => o.merchandise);
  const discounts = sum(live, o => o.discount?.total);
  const phones = new Set(live.map(o => o.customer.phone));
  const fresh = [...phones].filter(p => !seenBefore.has(p)).length;
  return {
    orders: live.length,
    grossSales: gross,
    discounts,
    netSales: round2(gross - discounts),
    deliveryCharges: sum(live, o => o.delivery?.charge),
    totalRevenue: sum(live, o => o.total),
    aov: live.length ? round2((gross - discounts) / live.length) : 0,
    customers: phones.size,
    newCustomers: fresh,
    returningCustomers: phones.size - fresh,
    cancelled: inRange.filter(o => o.status === 'cancelled').length,
    // money owed back: cancelled after paying online, or items taken off a paid order
    refunds: sum(inRange, o => (o.payment?.status === 'refund_due' ? o.payment.refundDue || o.total : o.payment?.refundDue)),
  };
}

/** % change from prev to cur (null when there is nothing to compare with). */
const change = (cur, prev) => (prev ? Math.round((cur - prev) / prev * 100) : null);

/** Sales per day, by category, by payment method, by area, order status and the best-selling products. */
function breakdowns(orders, from, to, deptOf, days) {
  const inRange = orders.filter(o => o.createdAt >= from && o.createdAt < to);
  const live = inRange.filter(counted);
  const add = (m, k, v) => m.set(k, round2((m.get(k) || 0) + v));
  const byDay = new Map();
  for (let i = days - 1; i >= 0; i--) byDay.set(dayOf(new Date(Date.parse(to) - 1 - i * 864e5).toISOString()), { sales: 0, orders: 0 });
  const cat = new Map();
  const pay = new Map();
  const area = new Map();
  const status = new Map();
  const products = new Map();
  for (const o of inRange) status.set(o.status, (status.get(o.status) || 0) + 1);
  for (const o of live) {
    const d = byDay.get(dayOf(o.createdAt));
    if (d) { d.orders += 1; d.sales = round2(d.sales + o.merchandise); }
    add(pay, o.payment?.method === 'online' ? 'Online' : 'Cash on delivery', o.total);
    add(area, o.address?.areaName || 'Other', o.merchandise);
    for (const i of o.items) {
      if (!i.qty) continue;
      add(cat, deptOf(i.id) || 'Other', i.total);
      const p = products.get(i.id) || { id: i.id, name: i.name, units: 0, sales: 0 };
      p.units = round2(p.units + (i.kg ? 1 : i.qty));
      p.sales = round2(p.sales + i.total);
      products.set(i.id, p);
    }
  }
  const top = (m, n = 8) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    series: [...byDay].map(([day, v]) => ({ day, ...v })),
    byCategory: top(cat),
    byPayment: top(pay),
    byArea: top(area),
    byStatus: top(status, 12),
    topProducts: [...products.values()].sort((a, b) => b.sales - a.sales).slice(0, 8),
  };
}

// ---------- CSV ----------
const csvCell = v => {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // a spreadsheet must not run a cell as a formula
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function ordersCsv(orders, labels) {
  return csv([
    ['order', 'date', 'status', 'customer', 'phone', 'area', 'pin', 'items', 'item_total', 'discount', 'coupon', 'delivery', 'tip', 'total', 'payment', 'payment_status'],
    ...orders.map(o => [o.id, new Date(Date.parse(o.createdAt) + IST).toISOString().slice(0, 16).replace('T', ' '), labels[o.status] || o.status,
      o.customer.name, o.customer.phone, o.address?.areaName, o.address?.pin, o.items.filter(i => i.qty > 0).map(i => `${i.name} x ${i.qtyText || i.qty}`).join('; '),
      o.merchandise, o.discount?.total || 0, o.discount?.coupon?.code || '', o.delivery?.charge || 0, o.tip || 0, o.total,
      o.payment?.method === 'online' ? 'Online' : 'Cash on delivery', o.payment?.status]),
  ]);
}

// ---------- two-step sign-in: time-based codes (RFC 6238, as in Google Authenticator) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
const newSecret = () => base32(crypto.randomBytes(20));
function totp(secret, at = Date.now(), step = 30) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / step)));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
/** Accepts the code for now and the 30 seconds either side (phone clocks drift). */
function checkTotp(secret, code, at = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return false;
  return [-1, 0, 1].some(w => crypto.timingSafeEqual(Buffer.from(totp(secret, at + w * 30e3)), Buffer.from(c)));
}
const otpauthUrl = (secret, account, issuer = 'Kripfresh Admin') =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

module.exports = { kpis, change, breakdowns, counted, dayOf, csv, csvCell, ordersCsv, newSecret, totp, checkTotp, otpauthUrl, base32 };
