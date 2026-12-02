'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./errors');

const MAX_BODY = 64 * 1024;

function send(res, status, body, headers = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(json),
    ...headers,
  });
  res.end(json);
}

/** Reads the request body; returns { raw, json }. JSON is required for every write request. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 16 * MAX_BODY) req.destroy(); // far too big: stop reading at all
      else if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new HttpError(413, 'Request too large'));
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({ raw, json: {} });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
        return reject(new HttpError(415, 'Send JSON (Content-Type: application/json)'));
      }
      try {
        resolve({ raw, json: JSON.parse(raw) });
      } catch {
        reject(new HttpError(400, 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, { maxAge, secure }) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}` +
    (maxAge !== undefined ? `; Max-Age=${maxAge}` : '');
}

// Only these files are served. Everything else in the folder (server code, tests, spreadsheets, the full
// delivery data with the store fee, private/) stays private even though it sits next to the site.
const PUBLIC_FILES = new Set([
  'index.html', 'admin.html', 'styles.css', 'admin.css', 'app.js', 'admin.js', 'icons.js', 'motion.js',
  'data/products.js', 'data/chennai-areas.js',
]);
// Category pictures and the typeface (with its licence).
const PUBLIC_DIRS = [/^assets\/categories\/[a-z]+\.webp$/, /^assets\/fonts\/[a-z0-9-]+\.woff2$/, /^assets\/fonts\/OFL\.txt$/];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(root, urlPath, res, method) {
  let rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  if (rel === '' || rel === 'admin') rel = rel === 'admin' ? 'admin.html' : 'index.html';
  if (!(PUBLIC_FILES.has(rel) || PUBLIC_DIRS.some(rx => rx.test(rel)))) return false;
  const file = path.join(root, rel);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return false;
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': rel.endsWith('.html') ? 'no-cache' : rel.startsWith('assets/') ? 'public, max-age=86400' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(rel.endsWith('.html') ? { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" } : {}),
  });
  res.end(method === 'HEAD' ? undefined : body);
  return true;
}

/** Tiny fixed-window rate limiter, per key (usually the client IP). */
function rateLimiter(limit, windowMs) {
  const hits = new Map();
  return key => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      if (hits.size > 10000) hits.clear();
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

module.exports = { send, readBody, parseCookies, cookie, serveStatic, rateLimiter, PUBLIC_FILES };
