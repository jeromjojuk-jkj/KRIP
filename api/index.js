'use strict';
// Vercel entry point. vercel.json sends every request for all three websites to this one function; the website is
// chosen by the address the request came to (SHOP_HOST, ADMIN_HOST, VENDOR_HOST). Data lives in Upstash Redis.
// Until the settings are complete, it shows a checklist of what is still needed instead of the shop.
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');
const { setupPage } = require('../server/setup-page');

let app = null;
let setupError = null;
try {
  app = createApp(loadConfig(process.env));
} catch (e) {
  setupError = e;
  console.error(e.message);
}

module.exports = (req, res) => {
  if (app) return app.handle(req, res, 'shop');
  res.statusCode = 503;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (String(req.url || '').startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'This shop is not set up yet' }));
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.end(setupPage(process.env, setupError.message));
};
