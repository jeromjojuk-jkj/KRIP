'use strict';
// Staff sign-in: the owner (settings + everything) and the shopkeeper (orders and dispatch).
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
 * Makes sure both staff accounts exist. Passwords come from KRIP_OWNER_PASSWORD / KRIP_SHOP_PASSWORD the first
 * time; if those are not set, random ones are created and printed once so the owner can sign in and change them.
 */
function ensureStaff(db, { ownerPassword, shopPassword }, log = console.log) {
  for (const [user, given] of [['owner', ownerPassword], ['shop', shopPassword]]) {
    if (db.data.staff[user]) continue;
    const password = given || crypto.randomBytes(9).toString('base64url');
    db.data.staff[user] = { role: ROLES[user], ...hashPassword(password) };
    if (!given) log(`[krip] Created the "${user}" sign-in with password: ${password}  (change it in Settings)`);
  }
  db.save();
}

function createSessions() {
  const sessions = new Map(); // token → { user, role, expires }
  return {
    start(user, role) {
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, { user, role, expires: Date.now() + SESSION_HOURS * 3600e3 });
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
