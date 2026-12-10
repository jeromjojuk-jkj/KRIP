'use strict';
// Where the shop keeps its data: settings, staff accounts, orders, stock, sign-in sessions and rate limits.
//
//   file   One JSON file (var/krip-db.json), or memory for tests. For one long-running server: npm start, Docker.
//          Writes are atomic, so a crash never leaves a half-written file.
//   redis  Upstash Redis over its REST API (no extra packages). For serverless hosts such as Vercel, where many
//          short-lived copies of the server run at once and nothing written to disk survives.
//
// Both offer the same async methods and hand out copies, so changing a returned object changes nothing until it
// is saved again.
const fs = require('node:fs');
const path = require('node:path');

const FINAL = ['delivered', 'cancelled'];
const copy = v => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));
const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);

const LOG_MAX = 1000;

function createFileStore(file) {
  let data = { version: 1, settings: null, staff: {}, orders: {}, counters: { order: 0 }, stock: { out: {} }, photos: { index: {}, files: {} }, products: {}, flags: {}, log: [], lists: {} };
  if (file && fs.existsSync(file)) data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  data.stock ||= { out: {} };
  data.photos ||= { index: {}, files: {} };
  data.products ||= {};
  data.flags ||= {};
  data.log ||= [];
  data.lists ||= {};
  if (data.vendorCreated) { // older databases kept this flag at the top level
    data.flags.vendorCreated = true;
    delete data.vendorCreated;
  }
  const sessions = new Map(); // token → session; they end when the server restarts
  const hits = new Map();     // rate-limit key → { start, count }
  const kv = new Map();       // small provider values (e.g. simulated payment state)

  function save() {
    if (!file) return; // memory only (tests)
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const live = (entry, now = Date.now()) => entry && (!entry.expires || entry.expires > now);

  return {
    kind: 'file',
    async getSettings() { return copy(data.settings); },
    async setSettings(s) { data.settings = copy(s); save(); },
    async setSettingsIfMissing(s) { if (!data.settings) { data.settings = copy(s); save(); } },

    async getStaff(user) { return copy(data.staff[user]); },
    async listStaff() { return copy(data.staff); },
    async putStaff(user, record) { data.staff[user] = copy(record); save(); },
    async addStaff(user, record) {
      if (data.staff[user]) return false;
      data.staff[user] = copy(record);
      save();
      return true;
    },
    async deleteStaff(user) {
      const had = Boolean(data.staff[user]);
      delete data.staff[user];
      save();
      return had;
    },
    async getFlag(name) { return data.flags[name] ?? null; },
    async setFlag(name, value) { data.flags[name] = value; save(); },

    async nextOrderNumber() { data.counters.order += 1; save(); return data.counters.order; },
    async getOrder(id) { return copy(data.orders[id]); },
    async putOrder(o) { data.orders[o.id] = copy(o); save(); },
    async openOrders() { return Object.values(data.orders).filter(o => !FINAL.includes(o.status)).sort(newestFirst).map(copy); },
    async recentOrders(limit) { return Object.values(data.orders).sort(newestFirst).slice(0, limit).map(copy); },
    async ordersSince(iso) { return Object.values(data.orders).filter(o => o.createdAt >= iso).map(copy); },
    async findOrder(kind, key) {
      const o = Object.values(data.orders).find(x => (x.payment?.gatewayOrderId || x.payment?.razorpayOrderId) === key);
      return copy(o);
    },

    async outOfStock() { return copy(data.stock.out); },
    async setStock(id, info) {
      if (info) data.stock.out[id] = copy(info); else delete data.stock.out[id];
      save();
    },

    // Products listed by sellers: { id: { id, seller, name, dept, price, mrp, size, kg, photo, createdAt, ... } }.
    async listProducts() { return Object.values(data.products).map(copy); },
    async getProduct(id) { return copy(data.products[id]); },
    async putProduct(p) { data.products[p.id] = copy(p); save(); },
    async putProducts(list) { for (const p of list) data.products[p.id] = copy(p); save(); },
    async deleteProduct(id) { delete data.products[id]; delete data.photos.index[id]; delete data.photos.files[id]; delete data.stock.out[id]; save(); },

    // Product photos the shop uploaded or hid: index { id: { v, type, hidden, at, by } }, files { id: base64 }.
    async photoIndex() { return copy(data.photos.index); },
    async getPhoto(id) { return data.photos.files[id] ?? null; },
    async setPhoto(id, info, base64) {
      if (info) data.photos.index[id] = copy(info); else delete data.photos.index[id];
      if (base64) data.photos.files[id] = base64; else delete data.photos.files[id];
      save();
    },

    async putSession(token, s, ttlSec) { sessions.set(token, { ...s, expires: Date.now() + ttlSec * 1000 }); },
    async getSession(token) {
      const s = sessions.get(token);
      if (!live(s)) { sessions.delete(token); return null; }
      const { expires, ...rest } = s;
      return rest;
    },
    async deleteSession(token) { sessions.delete(token); },
    async deleteSessionsFor(user) { for (const [t, s] of sessions) if (s.user === user) sessions.delete(t); },

    async hit(key, windowSec) {
      const now = Date.now();
      const e = hits.get(key);
      if (!e || now - e.start > windowSec * 1000) {
        if (hits.size > 10000) hits.clear();
        hits.set(key, { start: now, count: 1 });
        return 1;
      }
      e.count += 1;
      return e.count;
    },
    async count(key, windowSec) {
      const e = hits.get(key);
      return e && Date.now() - e.start <= windowSec * 1000 ? e.count : 0;
    },

    // Audit log: newest first, the last LOG_MAX entries kept.
    async addLog(entry) { data.log.unshift(copy(entry)); data.log.length = Math.min(data.log.length, LOG_MAX); save(); },
    async listLog(limit) { return copy(data.log.slice(0, limit)); },
    // Other newest-first lists (the stock ledger, sign-in history), each keeping its last `max` entries.
    async addEntry(name, entry, max = LOG_MAX) {
      const l = (data.lists[name] ||= []);
      l.unshift(copy(entry));
      l.length = Math.min(l.length, max);
      save();
    },
    async listEntries(name, limit) { return copy((data.lists[name] || []).slice(0, limit)); },
    // Named counters (e.g. how many orders used a coupon).
    async incr(name, by = 1) { data.counters[name] = (data.counters[name] || 0) + by; save(); return data.counters[name]; },
    async getCount(name) { return data.counters[name] || 0; },

    async kvGet(key) { const e = kv.get(key); return live(e) ? copy(e.value) : null; },
    async kvSet(key, value, ttlSec) { kv.set(key, { value: copy(value), expires: ttlSec ? Date.now() + ttlSec * 1000 : 0 }); },
  };
}

function createRedisStore({ url, token, prefix = 'krip:' }, fetchImpl = fetch) {
  const base = url.replace(/\/+$/, '');
  const k = name => prefix + name;
  const parse = v => (v === null || v === undefined ? null : JSON.parse(v));

  async function send(pathname, body) {
    let res;
    try {
      res = await fetchImpl(base + pathname, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(`Could not reach the database (Upstash Redis): ${e.message}`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(`Database error: ${data.error || res.status}`);
    return data;
  }
  const cmd = async (...args) => (await send('', args.map(String))).result;
  async function pipe(commands) {
    const out = await send('/pipeline', commands.map(c => c.map(String)));
    const failed = out.find(r => r.error);
    if (failed) throw new Error(`Database error: ${failed.error}`);
    return out.map(r => r.result);
  }
  const hash = flat => {
    const o = {};
    for (let i = 0; i < (flat || []).length; i += 2) o[flat[i]] = JSON.parse(flat[i + 1]);
    return o;
  };
  async function ordersById(ids) {
    const list = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const values = await cmd('MGET', ...chunk.map(id => k(`order:${id}`)));
      for (const v of values) if (v) list.push(JSON.parse(v));
    }
    return list;
  }

  const store = {
    kind: 'redis',
    async getSettings() { return parse(await cmd('GET', k('settings'))); },
    async setSettings(s) { await cmd('SET', k('settings'), JSON.stringify(s)); },
    async setSettingsIfMissing(s) { await cmd('SET', k('settings'), JSON.stringify(s), 'NX'); },

    async getStaff(user) { return parse(await cmd('HGET', k('staff'), user)); },
    async listStaff() { return hash(await cmd('HGETALL', k('staff'))); },
    async putStaff(user, record) { await cmd('HSET', k('staff'), user, JSON.stringify(record)); },
    async addStaff(user, record) { return (await cmd('HSETNX', k('staff'), user, JSON.stringify(record))) === 1; },
    async deleteStaff(user) { return (await cmd('HDEL', k('staff'), user)) === 1; },
    async getFlag(name) { return parse(await cmd('HGET', k('flags'), name)); },
    async setFlag(name, value) { await cmd('HSET', k('flags'), name, JSON.stringify(value)); },

    async nextOrderNumber() { return Number(await cmd('INCR', k('counter:order'))); },
    async getOrder(id) { return parse(await cmd('GET', k(`order:${id}`))); },
    async putOrder(o) {
      const commands = [
        ['SET', k(`order:${o.id}`), JSON.stringify(o)],
        ['ZADD', k('orders'), Date.parse(o.createdAt), o.id],
        FINAL.includes(o.status) ? ['SREM', k('orders:open'), o.id] : ['SADD', k('orders:open'), o.id],
      ];
      if (o.payment?.gatewayOrderId) commands.push(['SET', k(`idx:pay:${o.payment.gatewayOrderId}`), o.id]);
      if (o.payment?.razorpayOrderId) commands.push(['SET', k(`idx:razorpay:${o.payment.razorpayOrderId}`), o.id]);
      await pipe(commands);
    },
    async openOrders() { return (await ordersById(await cmd('SMEMBERS', k('orders:open')))).sort(newestFirst); },
    async recentOrders(limit) { return ordersById(await cmd('ZREVRANGE', k('orders'), 0, limit - 1)); },
    async ordersSince(iso) { return ordersById(await cmd('ZRANGEBYSCORE', k('orders'), Date.parse(iso), '+inf')); },
    async findOrder(kind, key) {
      const id = await cmd('GET', k(`idx:${kind}:${key}`));
      return id ? store.getOrder(id) : null;
    },

    async outOfStock() { return hash(await cmd('HGETALL', k('stock:out'))); },
    async setStock(id, info) {
      if (info) await cmd('HSET', k('stock:out'), id, JSON.stringify(info)); else await cmd('HDEL', k('stock:out'), id);
    },

    async listProducts() { return Object.values(hash(await cmd('HGETALL', k('products')))); },
    async getProduct(id) { return parse(await cmd('HGET', k('products'), id)); },
    async putProduct(p) { await cmd('HSET', k('products'), p.id, JSON.stringify(p)); },
    async putProducts(list) {
      for (let i = 0; i < list.length; i += 100) {
        await cmd('HSET', k('products'), ...list.slice(i, i + 100).flatMap(p => [p.id, JSON.stringify(p)]));
      }
    },
    async deleteProduct(id) {
      await pipe([['HDEL', k('products'), id], ['HDEL', k('photos'), id], ['DEL', k(`photo:${id}`)], ['HDEL', k('stock:out'), id]]);
    },

    async photoIndex() { return hash(await cmd('HGETALL', k('photos'))); },
    async getPhoto(id) { return cmd('GET', k(`photo:${id}`)); },
    async setPhoto(id, info, base64) {
      await pipe([
        base64 ? ['SET', k(`photo:${id}`), base64] : ['DEL', k(`photo:${id}`)],
        info ? ['HSET', k('photos'), id, JSON.stringify(info)] : ['HDEL', k('photos'), id],
      ]);
    },

    async putSession(t, s, ttlSec) {
      await pipe([
        ['SET', k(`session:${t}`), JSON.stringify(s), 'EX', ttlSec],
        ['SADD', k(`sessions:${s.user}`), t],
        ['EXPIRE', k(`sessions:${s.user}`), ttlSec],
      ]);
    },
    async getSession(t) { return parse(await cmd('GET', k(`session:${t}`))); },
    async deleteSession(t) { await cmd('DEL', k(`session:${t}`)); },
    async deleteSessionsFor(user) {
      const tokens = await cmd('SMEMBERS', k(`sessions:${user}`));
      await cmd('DEL', k(`sessions:${user}`), ...tokens.map(t => k(`session:${t}`)));
    },

    // Fixed-window counters shared by every copy of the server.
    async hit(key, windowSec) {
      const [, n] = await pipe([['SET', k(`rl:${key}`), 0, 'EX', windowSec, 'NX'], ['INCR', k(`rl:${key}`)]]);
      return Number(n);
    },
    async count(key) { return Number(await cmd('GET', k(`rl:${key}`))) || 0; },

    async addLog(entry) { await pipe([['LPUSH', k('log'), JSON.stringify(entry)], ['LTRIM', k('log'), 0, LOG_MAX - 1]]); },
    async listLog(limit) { return (await cmd('LRANGE', k('log'), 0, limit - 1)).map(v => JSON.parse(v)); },
    async addEntry(name, entry, max = LOG_MAX) { await pipe([['LPUSH', k(`list:${name}`), JSON.stringify(entry)], ['LTRIM', k(`list:${name}`), 0, max - 1]]); },
    async listEntries(name, limit) { return (await cmd('LRANGE', k(`list:${name}`), 0, limit - 1)).map(v => JSON.parse(v)); },
    async incr(name, by = 1) { return Number(await cmd('INCRBY', k(`count:${name}`), by)); },
    async getCount(name) { return Number(await cmd('GET', k(`count:${name}`))) || 0; },

    async kvGet(key) { return parse(await cmd('GET', k(`kv:${key}`))); },
    async kvSet(key, value, ttlSec) {
      if (ttlSec) await cmd('SET', k(`kv:${key}`), JSON.stringify(value), 'EX', ttlSec);
      else await cmd('SET', k(`kv:${key}`), JSON.stringify(value));
    },
  };
  return store;
}

function createStore(config, fetchImpl) {
  return config.store.kind === 'redis' ? createRedisStore(config.store, fetchImpl) : createFileStore(config.dbFile);
}

module.exports = { createStore, createFileStore, createRedisStore };
