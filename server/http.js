'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./errors');

const DEFAULT_MAX_BODY = 64 * 1024;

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
/** A reply that is not JSON (a product photo). */
class RawReply {
  constructor(type, body, headers = {}) { Object.assign(this, { type, body, headers }); }
  write(res, method) {
    res.writeHead(200, { 'Content-Type': this.type, 'Content-Length': this.body.length, 'X-Content-Type-Options': 'nosniff', ...this.headers });
    res.end(method === 'HEAD' ? undefined : this.body);
  }
}

function readBody(req, MAX_BODY = DEFAULT_MAX_BODY) {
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

// What each website may serve. Everything else in the folder (server code, tests, spreadsheets, the full
// delivery data with the store fee, private/) stays private even though it sits next to the sites.
const ASSETS = [/^assets\/brand\/[a-z0-9-]+\.png$/, /^assets\/categories\/[a-z]+\.webp$/, /^assets\/products\/[0-9A-Za-z_-]+\.webp$/, /^assets\/fonts\/[a-z0-9-]+\.woff2$/, /^assets\/fonts\/OFL\.txt$/, /^assets\/leaflet\/leaflet\.(js|css)$/];
const SITES = {
  shop: { home: 'index.html', files: ['manifest.webmanifest', 'sw.js', 'index.html', 'seller.html', 'styles.css', 'shop.css', 'app.js', 'icons.js', 'motion.js', 'festive.js', 'festive.css', 'data/products.js', 'data/chennai-areas.js', 'data/shop-text.js'] },
  admin: { home: 'admin.html', files: ['admin.webmanifest', 'sw.js', 'admin.html', 'styles.css', 'portal.css', 'portal.js', 'admin.js', 'icons.js', 'data/products.js'] },
  vendor: { home: 'vendor.html', files: ['vendor.webmanifest', 'sw.js', 'vendor.html', 'styles.css', 'portal.css', 'portal.js', 'icons.js', 'data/products.js'] },
  rider: { home: 'rider.html', files: ['rider.webmanifest', 'sw.js', 'rider.html', 'styles.css', 'rider.css', 'rider.js'] },
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function serveStatic(root, urlPath, res, method, site = 'shop') {
  const allowed = SITES[site];
  let rel;
  try {
    rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  } catch {
    return false; // malformed address
  }
  if (rel === '') rel = allowed.home;
  if (!(allowed.files.includes(rel) || ASSETS.some(rx => rx.test(rel)))) return false;
  const file = path.join(root, rel);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return false;
  const body = fs.readFileSync(file);
  const html = rel.endsWith('.html') || rel === 'sw.js'; // the service worker is always checked for updates
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': html ? 'no-cache' : rel.startsWith('assets/') ? 'public, max-age=86400' : 'public, max-age=300',
    // Hosting CDNs (Vercel) may keep files for a day; a new deployment clears them. Pages are never kept.
    ...(html ? {} : { 'CDN-Cache-Control': 'public, max-age=86400' }),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(html ? { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" } : {}),
    ...(site !== 'shop' ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}), // keep the portals out of search engines
  });
  res.end(method === 'HEAD' ? undefined : body);
  return true;
}

module.exports = { send, RawReply, readBody, parseCookies, cookie, serveStatic, SITES };
