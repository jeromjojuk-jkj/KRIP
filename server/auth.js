'use strict';
// Staff sign-in. The owner signs in to the admin portal (everything); vendor accounts (the shop staff) sign in to
// the vendor portal (orders, dispatch and stock). The owner can add and remove vendor accounts.
// Sessions and rate limits live in the store, so they work the same when many copies of the server run at once.
const crypto = require('node:crypto');

const ROLES = { owner: 'owner', shop: 'shopkeeper', seller: 'seller', manager: 'manager', rider: 'rider' }; // manager: an admin team member with chosen areas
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
async function ensureStaff(store, { ownerPassword, shopPassword, ownerReset }, log = console.log) {
  const staff = await store.listStaff();
  const has = role => Object.values(staff).some(r => r.role === role);
  let vendorCreated = Boolean(await store.getFlag('vendorCreated'));
  const create = async (user, given, portal) => {
    const password = given || crypto.randomBytes(9).toString('base64url');
    const made = await store.addStaff(user, { role: ROLES[user], ...hashPassword(password), createdAt: new Date().toISOString() });
    if (made && !given) log(`[krip] Created the ${portal} sign-in "${user}" with password: ${password}  (change it in the admin portal)`);
  };
  if (!has(ROLES.owner)) await create('owner', ownerPassword, 'admin portal');
  if (!vendorCreated && !has(ROLES.shop)) await create('shop', shopPassword, 'vendor portal');
  if (!vendorCreated) await store.setFlag('vendorCreated', true);
  if (ownerReset) await resetOwner(store, ownerReset, log);
}

/**
 * KRIP_RESET_OWNER_PASSWORD: sets the admin password to this value and signs the owner out everywhere. Each value is
 * applied once only (a fingerprint is kept), so a password changed later in the admin portal is not overwritten
 * when the server restarts with the setting still there.
 */
async function resetOwner(store, password, log) {
  const mark = crypto.createHash('sha256').update(`krip-owner-reset:${password}`).digest('hex');
  if ((await store.getFlag('ownerResetApplied')) === mark) return false;
  const record = await store.getStaff('owner');
  const next = { role: ROLES.owner, createdAt: new Date().toISOString(), ...record, ...hashPassword(password) };
  await store.putStaff('owner', next);
  await store.deleteSessionsFor('owner');
  await store.setFlag('ownerResetApplied', mark);
  log('[krip] The admin password was reset from KRIP_RESET_OWNER_PASSWORD. Sign in, then remove that setting.');
  return true;
}

function createSessions(store) {
  return {
    async start(user, role, site) {
      const token = crypto.randomBytes(32).toString('base64url');
      await store.putSession(token, { user, role, site }, SESSION_HOURS * 3600);
      return token;
    },
    async get(token) { return token ? store.getSession(token) : null; },
    async end(token) { if (token) await store.deleteSession(token); },
    async endAllFor(user) { await store.deleteSessionsFor(user); },
    maxAgeSeconds: SESSION_HOURS * 3600,
  };
}

/** Per-IP limits: [requests, seconds]. Only failed sign-ins count towards the sign-in limit. */
const LIMITS = { login: [10, 60], order: [20, 60], geo: [30, 60], quote: [300, 60], signup: [5, 600], demand: [5, 600], rate: [10, 600], wants: [20, 600], problem: [10, 600], wallet: [60, 600] };

function createLimits(store) {
  return {
    async hit(name, ip) {
      const [max, windowSec] = LIMITS[name];
      return (await store.hit(`${name}:${ip}`, windowSec)) <= max;
    },
    async blocked(name, ip) {
      const [max, windowSec] = LIMITS[name];
      return (await store.count(`${name}:${ip}`, windowSec)) >= max;
    },
  };
}

module.exports = { hashPassword, checkPassword, ensureStaff, createSessions, createLimits, ROLES };
