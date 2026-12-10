'use strict';
// Start the KRIP server:  npm start   (settings come from environment variables; see .env.example)
// One process serves three websites: the shop, the admin portal and the vendor portal. Each listens on its own
// port unless it has its own web address (then it shares the shop's port; see config.js).
const http = require('node:http');
const { loadConfig } = require('./config');
const { createApp } = require('./app');

const LABELS = { shop: 'Shop', admin: 'Admin portal', vendor: 'Vendor portal', rider: 'Rider portal' };

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server.address().port));
  });
}

async function start(env = process.env, { log = console.log } = {}) {
  const config = loadConfig(env);
  const app = createApp(config, { log });
  const servers = {};
  const ports = {};
  for (const [site, { port }] of Object.entries(config.sites)) {
    if (!port && port !== 0) continue; // this site is reached through its web address on the shop's port
    servers[site] = http.createServer((req, res) => app.handle(req, res, site));
    ports[site] = await listen(servers[site], port, config.host);
    app.listening(site, ports[site]);
  }
  for (const [site, { host }] of Object.entries(config.sites)) {
    const where = [host && `https://${host}`, ports[site] && `http://localhost:${ports[site]}`].filter(Boolean).join('  ·  ');
    log(`[krip] ${LABELS[site].padEnd(13)} ${where}`);
  }
  log(`[krip] payments: ${config.payments.provider} · delivery: own riders · address lookup: ${config.geocoder.provider}`);
  const close = () => Promise.all(Object.values(servers).map(s => new Promise(r => s.close(r))));
  return { app, servers, ports, close };
}

if (require.main === module) {
  start().catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { start };
