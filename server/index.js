'use strict';
// Start the KRIP server:  npm start   (settings come from environment variables; see .env.example)
const http = require('node:http');
const { loadConfig } = require('./config');
const { createApp } = require('./app');

function start(env = process.env) {
  const config = loadConfig(env);
  const app = createApp(config);
  const server = http.createServer((req, res) => app.handle(req, res));
  return new Promise(resolve => {
    server.listen(config.port, config.host, () => {
      const { port } = server.address();
      console.log(`[krip] Storefront on http://localhost:${port}  ·  staff dashboard on http://localhost:${port}/admin`);
      console.log(`[krip] payments: ${config.payments.provider} · courier: ${config.courier.provider} · address lookup: ${config.geocoder.provider}`);
      resolve({ server, app, port });
    });
  });
}

if (require.main === module) {
  start().catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { start };
