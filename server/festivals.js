'use strict';
const { HttpError } = require('./errors');
// Festival looks for the shop. On a festival (and the few days around it) the shop dresses up for it: a greeting
// on the home banner and a few light decorations. On other days there is no theme. Days are in India time.
//
// Festivals on a fixed date work for any year. The others move with the moon or the Tamil calendar, so their dates
// are listed below for each year (checked against the Tamil Nadu government holiday list and the almanacs).
// Ramzan and Bakrid can move a day with the moon sighting, so the owner can change any festival's date in the
// admin portal (Festival offers > Festival look), and add the dates of later years the same way.

const pad = n => String(n).padStart(2, '0');
const DAY = 864e5;
const toMs = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const addDays = (s, n) => new Date(toMs(s) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
const todayIST = (now = Date.now()) => new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;

/** Easter Sunday (Gregorian calendar). */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}

// The main day of the festivals that move. Navaratri's main day is Ayudha Pooja (Vijayadasami is the day after).
const MOVING = {
  pongal: { 2027: '2027-01-15', 2028: '2028-01-15' },
  ramzan: { 2027: '2027-03-10', 2028: '2028-02-27' },
  holi: { 2027: '2027-03-22', 2028: '2028-03-11' },
  'tamil-new-year': { 2027: '2027-04-14', 2028: '2028-04-14' },
  bakrid: { 2027: '2027-05-17', 2028: '2028-05-05' },
  vinayagar: { 2027: '2027-09-04', 2028: '2028-08-23' },
  onam: { 2027: '2027-09-12', 2028: '2028-09-01' },
  navaratri: { 2027: '2027-10-08', 2028: '2028-09-26' },
  deepavali: { 2027: '2027-10-28', 2028: '2028-10-17' },
  karthigai: { 2026: '2026-11-24', 2027: '2027-12-11', 2028: '2028-11-30' },
};

// before / after: how many days the look shows ahead of and after the main day.
// days: a different greeting on some days, by how many days they are from the main day.
// local: the greeting in Tamil or Malayalam, shown under the English one.
const FESTIVALS = [
  { id: 'new-year', name: 'New Year', on: '01-01', before: 2, after: 1, title: 'Happy New Year' },
  { id: 'pongal', name: 'Pongal', before: 3, after: 2, title: 'Happy Pongal', local: 'இனிய பொங்கல் நல்வாழ்த்துகள்', lang: 'ta',
    days: { '-1': 'Happy Bhogi', 1: 'Happy Mattu Pongal', 2: 'Happy Kaanum Pongal' } },
  { id: 'republic-day', name: 'Republic Day', on: '01-26', before: 2, after: 0, title: 'Happy Republic Day' },
  { id: 'ramzan', name: 'Ramzan (Eid al-Fitr)', before: 2, after: 2, title: 'Eid Mubarak' },
  { id: 'holi', name: 'Holi', before: 1, after: 0, title: 'Happy Holi' },
  { id: 'easter', name: 'Easter', easter: true, before: 1, after: 0, title: 'Happy Easter' },
  { id: 'tamil-new-year', name: 'Tamil New Year & Vishu', before: 2, after: 1, title: 'Happy Tamil New Year',
    local: 'இனிய தமிழ்ப் புத்தாண்டு நல்வாழ்த்துகள்', lang: 'ta' },
  { id: 'bakrid', name: 'Bakrid', before: 2, after: 1, title: 'Bakrid Mubarak' },
  { id: 'independence-day', name: 'Independence Day', on: '08-15', before: 2, after: 0, title: 'Happy Independence Day' },
  { id: 'vinayagar', name: 'Vinayagar Chathurthi', before: 2, after: 1, title: 'Happy Vinayagar Chathurthi',
    local: 'விநாயகர் சதுர்த்தி நல்வாழ்த்துகள்', lang: 'ta' },
  { id: 'onam', name: 'Onam', before: 4, after: 1, title: 'Happy Onam', local: 'ഓണാശംസകൾ', lang: 'ml' },
  { id: 'navaratri', name: 'Navaratri & Ayudha Pooja', before: 8, after: 1, title: 'Happy Navaratri', local: 'நவராத்திரி நல்வாழ்த்துகள்', lang: 'ta',
    days: { 0: ['Happy Ayudha Pooja', 'ஆயுத பூஜை நல்வாழ்த்துகள்'], 1: ['Happy Vijayadasami', 'விஜயதசமி நல்வாழ்த்துகள்'] } },
  { id: 'deepavali', name: 'Deepavali', before: 4, after: 1, title: 'Happy Deepavali', local: 'இனிய தீபாவளி நல்வாழ்த்துகள்', lang: 'ta' },
  { id: 'karthigai', name: 'Karthigai Deepam', before: 2, after: 1, title: 'Happy Karthigai Deepam', local: 'கார்த்திகை தீப நல்வாழ்த்துகள்', lang: 'ta' },
  { id: 'christmas', name: 'Christmas', on: '12-25', before: 24, after: 4, title: 'Merry Christmas',
    days: { 2: "Season's greetings", 3: "Season's greetings", 4: "Season's greetings" } },
];
const byId = new Map(FESTIVALS.map(f => [f.id, f]));

/** The owner's choices, cleaned up: auto (the default) / off / always show one festival; festivals switched off; changed dates. */
function validSeasons(input = {}) {
  const mode = input.mode === 'off' ? 'off' : byId.has(input.mode) ? input.mode : 'auto';
  const off = [...new Set((Array.isArray(input.off) ? input.off : []).filter(id => byId.has(id)))];
  const dates = {};
  for (const [key, value] of Object.entries(input.dates && typeof input.dates === 'object' ? input.dates : {})) {
    const [id, year] = key.split(':');
    const f = byId.get(id);
    if (!f || !/^\d{4}$/.test(year || '')) continue;
    if (value === null || value === '') continue; // cleared: back to the listed date
    if (!isDate(value)) throw new HttpError(400, `Pick a date for ${f.name} ${year}`);
    if (value.slice(0, 4) !== year) throw new HttpError(400, `${f.name} ${year}: pick a date in ${year}`);
    dates[`${id}:${year}`] = value;
  }
  return { mode, off, dates };
}

/** The festival's main day in a year, or null when the date for that year is not known yet. */
function mainDay(f, year, cfg = {}) {
  const custom = cfg.dates?.[`${f.id}:${year}`];
  if (custom) return custom;
  if (f.on) return `${year}-${f.on}`;
  if (f.easter) return easter(year);
  return MOVING[f.id]?.[year] || null;
}

function greeting(f, offset) {
  const g = f.days?.[offset];
  const [title, local] = Array.isArray(g) ? g : [g || f.title, null];
  return { title, local: local || f.local || null };
}

function look(f, day, today, extra = {}) {
  const offset = daysBetween(day, today);
  const { title, local } = greeting(f, offset);
  return { id: f.id, name: f.name, title, local, lang: local ? f.lang : null, year: Number(day.slice(0, 4)), day,
    start: addDays(day, -f.before), end: addDays(day, f.after), ...extra };
}

/** All the festival windows that include a day (for this year and the years either side). */
function windowsOn(today, cfg = {}) {
  const y = Number(today.slice(0, 4));
  const found = [];
  for (const f of FESTIVALS) {
    for (const year of [y - 1, y, y + 1]) {
      const day = mainDay(f, year, cfg);
      if (!day) continue;
      if (today >= addDays(day, -f.before) && today <= addDays(day, f.after)) found.push({ f, day });
    }
  }
  return found;
}

/**
 * The look the shop shows today: the festival whose window includes today (the one nearest its main day if two
 * overlap), or null. `preview` (a festival id, or 'none') shows that festival instead, for the owner to check.
 */
function seasonFor(cfg = {}, { now = Date.now(), preview = null } = {}) {
  const today = todayIST(now);
  if (preview === 'none') return null;
  if (preview && byId.has(preview)) return previewOf(byId.get(preview), today, cfg);
  if (cfg.mode === 'off') return null;
  if (cfg.mode && byId.has(cfg.mode)) return { ...previewOf(byId.get(cfg.mode), today, cfg), pinned: true };
  const off = new Set(cfg.off || []);
  const on = windowsOn(today, cfg).filter(w => !off.has(w.f.id));
  if (!on.length) return null;
  on.sort((a, b) => Math.abs(daysBetween(a.day, today)) - Math.abs(daysBetween(b.day, today)));
  return look(on[0].f, on[0].day, today);
}

/** A festival shown outside its own days: its next main day (or this year's), with the main day's greeting. */
function previewOf(f, today, cfg) {
  const y = Number(today.slice(0, 4));
  const day = [y, y + 1, y - 1].map(year => mainDay(f, year, cfg)).find(d => d && d >= addDays(today, -f.after))
    || mainDay(f, y, cfg) || `${y}-${f.on || '01-01'}`;
  const inWindow = today >= addDays(day, -f.before) && today <= addDays(day, f.after);
  return look(f, day, inWindow ? today : day, { preview: true });
}

/** For the admin portal: every festival with its next dates, and whether the shop will dress up for it. */
function calendar(cfg = {}, now = Date.now()) {
  const today = todayIST(now);
  const y = Number(today.slice(0, 4));
  const off = new Set(cfg.off || []);
  const rows = FESTIVALS.map(f => {
    // the next time it is on (or on now); if the date is not known yet, say which year needs one
    const years = [y, y + 1, y + 2];
    let next = null;
    for (const year of years) {
      const day = mainDay(f, year, cfg);
      if (!day) { if (year > y) { next = { year, day: null }; break; } continue; } // this year's date not listed: look at next year
      if (addDays(day, f.after) >= today) { next = { year, day }; break; }
    }
    next = next || { year: y + 2, day: null };
    const listed = f.on || f.easter ? null : MOVING[f.id]?.[next.year] || null;
    return {
      id: f.id, name: f.name, title: f.title, on: !off.has(f.id), year: next.year, day: next.day,
      start: next.day ? addDays(next.day, -f.before) : null, end: next.day ? addDays(next.day, f.after) : null,
      fixed: Boolean(f.on || f.easter), changed: Boolean(cfg.dates?.[`${f.id}:${next.year}`]), listed,
      now: Boolean(next.day && today >= addDays(next.day, -f.before) && today <= addDays(next.day, f.after)),
    };
  });
  rows.sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999'));
  return { today, mode: cfg.mode || 'auto', current: seasonFor(cfg, { now }), festivals: rows };
}

module.exports = { FESTIVALS, MOVING, validSeasons, seasonFor, calendar, mainDay, easter, todayIST, addDays };
