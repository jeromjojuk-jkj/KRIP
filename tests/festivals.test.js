// The festival calendar: which festival look the shop shows on a day, and the owner's settings for it.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../server/festivals');

const at = day => Date.parse(`${day}T06:30:00Z`); // noon in Chennai
const on = (day, cfg = {}) => F.seasonFor(cfg, { now: at(day) });

test('each festival shows for a few days around its main day, and the usual look in between', () => {
  assert.equal(on('2026-12-17').id, 'christmas');
  assert.equal(on('2026-11-30'), null);
  assert.equal(on('2026-12-30').id, 'new-year');
  assert.equal(on('2027-01-05'), null);
  assert.equal(on('2027-01-15').id, 'pongal');
  assert.equal(on('2027-03-27').id, 'easter', 'Easter is worked out for each year');
  assert.equal(on('2027-10-28').id, 'deepavali');
  assert.equal(on('2027-12-11').id, 'karthigai', 'Karthigai Deepam wins over the Christmas weeks on its days');
});

test('the greeting follows the day', () => {
  assert.equal(on('2026-12-25').title, 'Merry Christmas');
  assert.equal(on('2026-12-28').title, "Season's greetings");
  assert.equal(on('2027-01-14').title, 'Happy Bhogi');
  assert.equal(on('2027-01-16').title, 'Happy Mattu Pongal');
  assert.equal(on('2027-10-08').title, 'Happy Ayudha Pooja');
  assert.equal(on('2027-10-09').title, 'Happy Vijayadasami');
  assert.equal(on('2027-01-15').local, 'இனிய பொங்கல் நல்வாழ்த்துகள்');
});

test("the owner's settings: off, always one festival, skip a festival, move a date", () => {
  assert.equal(on('2026-12-17', { mode: 'off' }), null);
  assert.equal(on('2026-06-01', { mode: 'pongal' }).title, 'Happy Pongal');
  assert.equal(on('2026-12-17', { off: ['christmas'] }), null);
  const moved = { dates: { 'pongal:2027': '2027-01-20' } };
  assert.equal(on('2027-01-12', moved), null);
  assert.equal(on('2027-01-18', moved).id, 'pongal');
});

test('a preview shows any festival, even when the look is off', () => {
  const s = F.seasonFor({ mode: 'off' }, { now: at('2026-12-17'), preview: 'onam' });
  assert.equal(s.id, 'onam');
  assert.equal(s.preview, true);
  assert.equal(F.seasonFor({}, { now: at('2026-12-17'), preview: 'none' }), null);
});

test('settings are checked: real dates in the right year, known festivals only', () => {
  assert.throws(() => F.validSeasons({ dates: { 'onam:2027': '2028-09-01' } }), /pick a date in 2027/);
  assert.throws(() => F.validSeasons({ dates: { 'onam:2027': 'soon' } }), /Pick a date for Onam 2027/);
  assert.deepEqual(F.validSeasons({ mode: 'party', off: ['christmas', 'nope'], dates: { 'nope:2027': '2027-01-01', 'onam:2027': '' } }),
    { mode: 'auto', off: ['christmas'], dates: {} });
});

test('the calendar lists every festival with its next dates', () => {
  const c = F.calendar({}, at('2026-12-17'));
  assert.equal(c.festivals.length, 15);
  assert.equal(c.current.id, 'christmas');
  assert.deepEqual(c.festivals.filter(f => f.now).map(f => f.id), ['christmas']);
  assert.deepEqual(c.festivals.slice(0, 3).map(f => `${f.id}:${f.day}`), ['christmas:2026-12-25', 'new-year:2027-01-01', 'pongal:2027-01-15']);
  assert.equal(F.easter(2028), '2028-04-16');
});
