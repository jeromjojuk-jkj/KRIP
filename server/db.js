'use strict';
// A small JSON-file database: enough for one shop's orders, with atomic writes so a crash never leaves a
// half-written file. The whole store lives in memory; every change is written straight back to disk.
const fs = require('node:fs');
const path = require('node:path');

function createDb(file) {
  let data = { version: 1, settings: null, staff: {}, orders: {}, counters: { order: 0 } };
  if (file && fs.existsSync(file)) data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };

  function save() {
    if (!file) return; // in-memory (tests)
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  return { data, save };
}

module.exports = { createDb };
