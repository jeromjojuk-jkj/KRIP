// Runs the API tests again with the shop's data in Redis (a local stand-in for Upstash), the way it is on Vercel.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, 'api');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).map(f => path.join(dir, f));
const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: { ...process.env, KRIP_TEST_STORE: 'redis' } });
process.exit(run.status ?? 1);
