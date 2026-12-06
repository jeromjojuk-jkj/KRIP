'use strict';
// A small stand-in for Upstash Redis's REST API, with only the commands KRIP uses, so the Redis store can be
// tested without a network. POST / runs one command; POST /pipeline runs several.
const http = require('node:http');

async function startFakeUpstash(token = 'test-token') {
  const strings = new Map(); // key → { value, expires }
  const hashes = new Map();  // key → Map(field → value)
  const sets = new Map();    // key → Set(member)
  const zsets = new Map();   // key → Map(member → score)
  const lists = new Map();   // key → array
  const ttl = new Map();     // key → expiry time (ms)
  const stats = { commands: 0 };

  const expired = key => ttl.has(key) && ttl.get(key) <= Date.now();
  function purge(key) {
    if (!expired(key)) return;
    for (const m of [strings, hashes, sets, zsets, lists]) m.delete(key);
    ttl.delete(key);
  }
  const exists = key => strings.has(key) || hashes.has(key) || sets.has(key) || zsets.has(key) || lists.has(key);
  const score = v => (v === '+inf' ? Infinity : v === '-inf' ? -Infinity : Number(v));

  function run([name, ...args]) {
    stats.commands += 1;
    const cmd = String(name).toUpperCase();
    args.forEach(a => { if (typeof a !== 'string') throw new Error(`argument ${a} is not a string`); });
    const key = args[0];
    if (key !== undefined && cmd !== 'MGET') purge(key);
    switch (cmd) {
      case 'PING': return 'PONG';
      case 'GET': return strings.has(key) ? strings.get(key) : null;
      case 'MGET': return args.map(k => { purge(k); return strings.has(k) ? strings.get(k) : null; });
      case 'SET': {
        const opts = args.slice(2).map(a => a.toUpperCase());
        if (opts.includes('NX') && exists(key)) return null;
        strings.set(key, args[1]);
        const ex = opts.indexOf('EX');
        if (ex >= 0) ttl.set(key, Date.now() + Number(args[2 + ex + 1]) * 1000); else ttl.delete(key);
        return 'OK';
      }
      case 'DEL': {
        let n = 0;
        for (const k of args) {
          purge(k);
          if (exists(k)) n += 1;
          for (const m of [strings, hashes, sets, zsets]) m.delete(k);
          ttl.delete(k);
        }
        return n;
      }
      case 'INCR': {
        const n = Number(strings.get(key) || 0) + 1;
        strings.set(key, String(n));
        return n;
      }
      case 'EXPIRE': {
        if (!exists(key)) return 0;
        ttl.set(key, Date.now() + Number(args[1]) * 1000);
        return 1;
      }
      case 'HGET': return hashes.get(key)?.get(args[1]) ?? null;
      case 'HSET': {
        const h = hashes.get(key) || new Map();
        let added = 0;
        for (let i = 1; i < args.length; i += 2) { if (!h.has(args[i])) added += 1; h.set(args[i], args[i + 1]); }
        hashes.set(key, h);
        return added;
      }
      case 'HSETNX': {
        const h = hashes.get(key) || new Map();
        if (h.has(args[1])) return 0;
        h.set(args[1], args[2]);
        hashes.set(key, h);
        return 1;
      }
      case 'HDEL': {
        const h = hashes.get(key);
        let n = 0;
        for (const f of args.slice(1)) if (h?.delete(f)) n += 1;
        return n;
      }
      case 'HGETALL': return [...(hashes.get(key) || new Map())].flat();
      case 'SADD': {
        const s = sets.get(key) || new Set();
        let n = 0;
        for (const m of args.slice(1)) if (!s.has(m)) { s.add(m); n += 1; }
        sets.set(key, s);
        return n;
      }
      case 'SREM': {
        const s = sets.get(key);
        let n = 0;
        for (const m of args.slice(1)) if (s?.delete(m)) n += 1;
        return n;
      }
      case 'SMEMBERS': return [...(sets.get(key) || [])];
      case 'INCRBY': {
        const n = (Number(strings.get(key)) || 0) + Number(args[1]);
        strings.set(key, String(n));
        return n;
      }
      case 'LPUSH': {
        const l = lists.get(key) || [];
        for (const v of args.slice(1)) l.unshift(v);
        lists.set(key, l);
        return l.length;
      }
      case 'LTRIM': {
        const l = lists.get(key) || [];
        const stop = Number(args[2]);
        lists.set(key, l.slice(Number(args[1]), stop < 0 ? l.length + stop + 1 : stop + 1));
        return 'OK';
      }
      case 'LRANGE': {
        const l = lists.get(key) || [];
        const stop = Number(args[2]);
        return l.slice(Number(args[1]), stop < 0 ? l.length + stop + 1 : stop + 1);
      }
      case 'ZADD': {
        const z = zsets.get(key) || new Map();
        let n = 0;
        for (let i = 1; i < args.length; i += 2) { if (!z.has(args[i + 1])) n += 1; z.set(args[i + 1], Number(args[i])); }
        zsets.set(key, z);
        return n;
      }
      case 'ZREVRANGE': {
        const sorted = [...(zsets.get(key) || new Map())].sort((a, b) => b[1] - a[1]).map(([m]) => m);
        const stop = Number(args[2]);
        return sorted.slice(Number(args[1]), stop < 0 ? sorted.length + stop + 1 : stop + 1);
      }
      case 'ZRANGEBYSCORE': {
        const [min, max] = [score(args[1]), score(args[2])];
        return [...(zsets.get(key) || new Map())].filter(([, s]) => s >= min && s <= max).sort((a, b) => a[1] - b[1]).map(([m]) => m);
      }
      default: throw new Error(`ERR unknown command '${name}'`);
    }
  }

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'Unauthorized' });
    try {
      const body = JSON.parse(raw);
      if (req.url === '/pipeline') {
        return reply(200, body.map(c => { try { return { result: run(c) }; } catch (e) { return { error: e.message }; } }));
      }
      return reply(200, { result: run(body) });
    } catch (e) {
      return reply(400, { error: e.message });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`, token, stats, strings, hashes,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

module.exports = { startFakeUpstash };
