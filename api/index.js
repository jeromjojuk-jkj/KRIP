'use strict';
// Vercel entry point. vercel.json sends every request for all three websites to this one function; the website is
// chosen by the address the request came to (SHOP_HOST, ADMIN_HOST, VENDOR_HOST). Data lives in Upstash Redis.
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');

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
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(`This shop is not set up yet.\n\n${setupError.message}\n\nSee "Deploy on Vercel" in README.md.\n`);
};
