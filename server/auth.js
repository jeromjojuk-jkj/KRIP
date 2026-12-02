'use strict';
// Staff sign-in. The owner signs in to the admin portal (everything); vendor accounts (the shop staff) sign in to
// the vendor portal (orders, dispatch and stock). The owner can add and remove vendor accounts.
const crypto = require('node:crypto');

const ROLES = { owner: 'owner', shop: 'shopkeeper' };
const SESSION_HOURS = 12;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 32).toString('hex') };
}

function checkPassword(password, record) {
  if (!record || typeof password !== 'string') return false;
  const actual = crypto.scryptSync(password, record.salt, 32);
  const expected = Buffer.from(record.hash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * First start: creates the admin account "owner" and the first vendor account "shop". Passwords come from
 * KRIP_OWNER_PASSWORD / KRIP_SHOP_PASSWORD; if those are not set, random ones are created and printed once so the
 * owner can sign in and change them. A vendor account the owner removed later is not created again.
 */
function ensureStaff(db, { ownerPassword, shopPassword }, log = console.log) {
  const staff = db.data.staff;
  const has = role => Object.values(staff).some(r => r.role === role);
  if (has(ROLES.shop)) db.data.vendorCreated = true;
  const create = (user, given, portal) => {
    const password = given || crypto.randomBytes(9).toString('base64url');
    staff[user] = { role: ROLES[user], ...hashPassword(password), createdAt: new Date().toISOString() };
    if (!given) log(`[krip] Created the ${portal} sign-in "${user}" with password: ${password}  (change it in the admin portal)`);
  };
  if (!has(ROLES.owner)) create('owner', ownerPassword, 'admin portal');
  if (!db.data.vendorCreated && !staff.shop) create('shop', shopPassword, 'vendor portal');
  db.data.vendorCreated = true;
  db.save();
}

function createSessions() {
  const sessions = new Map(); // token → { user, role, expires }
  return {
    start(user, role, site) {
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, { user, role, site, expires: Date.now() + SESSION_HOURS * 3600e3 });
      return token;
    },
    get(token) {
      const s = token && sessions.get(token);
      if (!s) return null;
      if (s.expires < Date.now()) { sessions.delete(token); return null; }
      return s;
    },
    end(token) { sessions.delete(token); },
    endAllFor(user) { for (const [t, s] of sessions) if (s.user === user) sessions.delete(t); },
    maxAgeSeconds: SESSION_HOURS * 3600,
  };
}

module.exports = { hashPassword, checkPassword, ensureStaff, createSessions, ROLES };
