'use strict';
// Marketing the admin sets up: coupon codes, festival offers (an automatic discount for some days), offer tiles on
// the shop's home page, the shop's contact details and footer, and the admin's own roadmap. All of it is kept in
// the settings; this file checks what the admin typed and works out the discount on an order.

const { HttpError } = require('./errors');
const SHOP_TEXT = require('../data/shop-text');

const round2 = n => Math.round(n * 100) / 100;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const id = () => Math.random().toString(36).slice(2, 10);

/** Today in India (YYYY-MM-DD): offers start and end on Indian dates. */
const todayIST = (now = Date.now()) => new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
const inDates = (x, day) => (!x.startsOn || day >= x.startsOn) && (!x.endsOn || day <= x.endsOn);

function money(v, what, { min = 0, max = 100000, blank = null } = {}) {
  if (v === undefined || v === null || v === '') return blank;
  const n = Number(v);
  if (!(Number.isFinite(n) && n >= min && n <= max)) throw new HttpError(400, `${what} must be a number from ${min} to ${max}`);
  return round2(n);
}
function dates(x, what) {
  const startsOn = x.startsOn ? String(x.startsOn) : '';
  const endsOn = x.endsOn ? String(x.endsOn) : '';
  if ((startsOn && !DAY.test(startsOn)) || (endsOn && !DAY.test(endsOn))) throw new HttpError(400, `${what}: dates look like 2026-10-20`);
  if (startsOn && endsOn && endsOn < startsOn) throw new HttpError(400, `${what}: the end date is before the start date`);
  return { startsOn, endsOn };
}
function list(v, max, what) {
  if (!Array.isArray(v)) throw new HttpError(400, `Send the ${what} as a list`);
  if (v.length > max) throw new HttpError(400, `Up to ${max} ${what}`);
  return v;
}

// ---------- coupons ----------
function validCoupons(raw) {
  const seen = new Set();
  return list(raw, 200, 'coupons').map(c => {
    const code = String(c.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{3,20}$/.test(code)) throw new HttpError(400, 'Coupon codes are 3 to 20 letters or numbers');
    if (seen.has(code)) throw new HttpError(400, `The code ${code} is used twice`);
    seen.add(code);
    const type = c.type === 'flat' ? 'flat' : 'percent';
    const value = money(c.value, `${code}: the discount`, { min: 1, max: type === 'percent' ? 90 : 10000 });
    if (value === null) throw new HttpError(400, `${code}: enter the discount`);
    return {
      id: String(c.id || id()), code, type, value, active: c.active !== false,
      description: text(c.description, 120),
      minOrder: money(c.minOrder, `${code}: the minimum order`, { blank: 0 }),
      maxDiscount: type === 'percent' ? money(c.maxDiscount, `${code}: the most it takes off`, { min: 1 }) : null,
      usageLimit: c.usageLimit === '' || c.usageLimit == null ? null : Math.max(1, Math.floor(Number(c.usageLimit)) || 1),
      oncePerCustomer: Boolean(c.oncePerCustomer),
      ...dates(c, code),
    };
  });
}

/** The rupees a rule takes off this much shopping (0 below its minimum order). */
function amountOf(rule, merchandise) {
  if (!rule || merchandise < (rule.minOrder || 0)) return 0;
  const raw = rule.type === 'flat' ? rule.value : merchandise * rule.value / 100;
  return round2(Math.min(raw, rule.maxDiscount || Infinity, merchandise));
}

/**
 * Finds a coupon code and checks it can be used on this order. Throws a message the customer can read.
 * `uses` is how many orders have used it; `usedBefore` whether this customer used it.
 */
function checkCoupon(coupons, code, merchandise, { uses = 0, usedBefore = false, now = Date.now() } = {}) {
  const want = String(code || '').trim().toUpperCase();
  const c = (coupons || []).find(x => x.code === want);
  const day = todayIST(now);
  if (!c || !c.active || (c.startsOn && day < c.startsOn)) throw new HttpError(400, `${want || 'That code'} is not a valid coupon`);
  if (c.endsOn && day > c.endsOn) throw new HttpError(400, `${want} has expired`);
  if (c.usageLimit && uses >= c.usageLimit) throw new HttpError(400, `${want} has been fully used`);
  if (c.oncePerCustomer && usedBefore) throw new HttpError(400, `You have already used ${want}`);
  if (merchandise < (c.minOrder || 0)) throw new HttpError(400, `Add items worth ₹${c.minOrder} or more to use ${want}`);
  return c;
}

// ---------- festival offers ----------
function validFestivals(raw) {
  return list(raw, 50, 'festival offers').map(f => {
    const name = text(f.name, 60);
    if (name.length < 2) throw new HttpError(400, 'Give each festival offer a name, e.g. Diwali Dhamaka');
    const value = money(f.pct, `${name}: the % off`, { min: 1, max: 90 });
    if (value === null) throw new HttpError(400, `${name}: enter the % off`);
    return {
      id: String(f.id || id()), name, pct: value, active: f.active !== false,
      banner: text(f.banner, 140),
      minOrder: money(f.minOrder, `${name}: the minimum order`, { blank: 0 }),
      maxDiscount: money(f.maxDiscount, `${name}: the most it takes off`, { min: 1 }),
      color: COLOR.test(f.color || '') ? f.color : '#e8590c',
      ...dates(f, name),
    };
  });
}
/** The festival offer running today (the biggest, if several overlap). */
function activeFestival(festivals, now = Date.now()) {
  const day = todayIST(now);
  return (festivals || []).filter(f => f.active && inDates(f, day)).sort((a, b) => b.pct - a.pct)[0] || null;
}
const festivalRule = f => f && { type: 'percent', value: f.pct, minOrder: f.minOrder || 0, maxDiscount: f.maxDiscount || null };

/** The discount on an order: the festival offer and a coupon add up, never more than the shopping itself. */
function discountFor(merchandise, { festival, coupon } = {}) {
  const out = { total: 0 };
  if (festival) {
    const amount = amountOf(festivalRule(festival), merchandise);
    if (amount > 0) out.festival = { name: festival.name, pct: festival.pct, minOrder: festival.minOrder || 0, maxDiscount: festival.maxDiscount || null, amount };
  }
  if (coupon) {
    const left = merchandise - (out.festival?.amount || 0);
    const amount = round2(Math.min(amountOf(coupon, merchandise), left));
    out.coupon = { code: coupon.code, type: coupon.type, value: coupon.value, minOrder: coupon.minOrder || 0, maxDiscount: coupon.maxDiscount || null, amount };
  }
  out.total = round2((out.festival?.amount || 0) + (out.coupon?.amount || 0));
  return out;
}
/** Items changed after the order was placed: the same rules on the new amount (a coupon below its minimum gives 0). */
function recomputeDiscount(d, merchandise) {
  if (!d || !d.total) return d;
  return discountFor(merchandise, {
    festival: d.festival && { name: d.festival.name, pct: d.festival.pct, minOrder: d.festival.minOrder, maxDiscount: d.festival.maxDiscount },
    coupon: d.coupon && { code: d.coupon.code, type: d.coupon.type, value: d.coupon.value, minOrder: d.coupon.minOrder, maxDiscount: d.coupon.maxDiscount },
  });
}

// ---------- offer tiles on the shop's home page ----------
function validTiles(raw, isTab) {
  return list(raw, 12, 'offer tiles').map(t => {
    const title = text(t.title, 40);
    if (title.length < 2) throw new HttpError(400, 'Give each offer tile a title');
    const tab = String(t.tab || 'offers');
    if (!isTab(tab)) throw new HttpError(400, `${title}: choose where the tile opens`);
    return {
      id: String(t.id || id()), title, sub: text(t.sub, 60), badge: text(t.badge, 14), tab, active: t.active !== false,
      c1: COLOR.test(t.c1 || '') ? t.c1 : '#0c831f', c2: COLOR.test(t.c2 || '') ? t.c2 : '#14a83b',
    };
  });
}

// ---------- store details and footer ----------
const STOREFRONT = { announcement: 140, tagline: 100, about: 400, phone: 20, whatsapp: 20, email: 80, address: 200, hours: 80,
  instagram: 200, facebook: 200, youtube: 200 };
function validStorefront(raw = {}) {
  const out = {};
  for (const [k, max] of Object.entries(STOREFRONT)) out[k] = text(raw[k], max);
  for (const k of ['phone', 'whatsapp']) {
    if (out[k] && !/^\+?[0-9 ]{10,16}$/.test(out[k])) throw new HttpError(400, `The ${k === 'phone' ? 'phone number' : 'WhatsApp number'} should be 10 digits`);
  }
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new HttpError(400, 'Check the email address');
  for (const k of ['instagram', 'facebook', 'youtube']) {
    if (out[k] && !/^https:\/\/[^\s"'<>]+$/.test(out[k])) throw new HttpError(400, `The ${k} link must start with https://`);
  }
  return out;
}

// ---------- roadmap (the admin's own to-do board) ----------
const ROADMAP_STATUS = ['planned', 'doing', 'done'];
function validRoadmap(raw) {
  return list(raw, 200, 'roadmap items').map(r => {
    const title = text(r.title, 100);
    if (title.length < 2) throw new HttpError(400, 'Give each roadmap item a title');
    return { id: String(r.id || id()), title, note: text(r.note, 300), status: ROADMAP_STATUS.includes(r.status) ? r.status : 'planned',
      due: DAY.test(r.due || '') ? r.due : '' };
  });
}

// ---------- shop text: home banner, search chip, bottom bar, home sections, Help & Support, policies ----------
/** Like text(), but keeps single line breaks (a headline on two lines). */
const lines = (v, max) => String(v ?? '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n')
  .replace(/\n{2,}/g, '\n').trim().slice(0, max);
const bool = (v, dflt) => (typeof v === 'boolean' ? v : dflt);

/** The admin's shop text over the defaults, so the shop and the admin always see every field. */
function shopText(saved = {}) {
  const D = SHOP_TEXT;
  const s = saved || {};
  return {
    banner: { ...D.banner, ...s.banner },
    chip: { ...D.chip, ...s.chip },
    nav: { ...D.nav, ...s.nav },
    sections: { ...D.sections, ...s.sections },
    help: { ...D.help, ...s.help, faqs: Array.isArray(s.help?.faqs) ? s.help.faqs : D.help.faqs },
    policies: Array.isArray(s.policies) ? s.policies : D.policies,
  };
}

function validShopText(raw) {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Send the shop text');
  const D = SHOP_TEXT;
  const r = shopText(raw);
  const need = (v, what) => { if (!v) throw new HttpError(400, `${what} cannot be blank`); return v; };
  const nav = {};
  for (const k of Object.keys(D.nav)) nav[k] = need(text(r.nav[k], 14), `The bottom bar name for ${D.nav[k]}`);
  const sections = {};
  for (const k of Object.keys(D.sections)) sections[k] = bool(r.sections[k], true);
  const h = r.help;
  const pairs = (v, max, what, a, b, la, lb) => list(v, max, what).map((x, i) => {
    const one = { [a]: text(x?.[a], la), [b]: lines(x?.[b], lb) };
    if (!one[a] || !one[b]) throw new HttpError(400, `${what[0].toUpperCase()}${what.slice(1, -1)} ${i + 1}: fill in both boxes`);
    return one;
  });
  return {
    banner: {
      show: bool(r.banner.show, true), kicker: text(r.banner.kicker, 60),
      headline: need(lines(r.banner.headline, 60), 'The banner headline'), sub: text(r.banner.sub, 120), cta: text(r.banner.cta, 30),
    },
    chip: { show: bool(r.chip.show, true), label: need(lines(r.chip.label, 24), 'The search chip label') },
    nav,
    sections,
    help: {
      title: need(text(h.title, 60), 'The Help page title'), sub: text(h.sub, 100),
      showCall: bool(h.showCall, true), showWhatsapp: bool(h.showWhatsapp, true),
      showAsk: bool(h.showAsk, true), askTitle: need(text(h.askTitle, 30), 'The Ask tile title'), askSub: text(h.askSub, 50), askHint: text(h.askHint, 200),
      showSuggest: bool(h.showSuggest, true), suggestTitle: need(text(h.suggestTitle, 30), 'The Suggest tile title'), suggestSub: text(h.suggestSub, 50), suggestHint: text(h.suggestHint, 200),
      faqs: pairs(h.faqs, 30, 'questions', 'q', 'a', 120, 800),
    },
    policies: pairs(r.policies, 20, 'policies', 'title', 'text', 60, 1500),
  };
}

/** What the shop shows: no internals (coupon codes stay private, the customer types them). */
function publicOffers(s, now = Date.now()) {
  const f = activeFestival(s.festivals, now);
  return {
    festival: f && { name: f.name, pct: f.pct, banner: f.banner, minOrder: f.minOrder, maxDiscount: f.maxDiscount, color: f.color, endsOn: f.endsOn },
    tiles: (s.tiles || []).filter(t => t.active),
    storefront: s.storefront || {},
    content: shopText(s.content),
    coupons: (s.coupons || []).some(c => c.active),
  };
}

module.exports = {
  todayIST, validCoupons, checkCoupon, validFestivals, activeFestival, discountFor, recomputeDiscount, amountOf,
  validTiles, validStorefront, validRoadmap, validShopText, shopText, publicOffers, ROADMAP_STATUS,
};
