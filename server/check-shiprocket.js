'use strict';
// Checks your Shiprocket API user before going live: signs in and asks Shiprocket Quick for rider quotes from
// the shop to a test address. It does NOT create or book anything.
//
//   SHIPROCKET_EMAIL=api-user@example.com SHIPROCKET_PASSWORD=... npm run check:shiprocket -- [PIN] [lat] [lon]
//
// Default drop point: Mugalivakkam (PIN 600125), about 1 km from the shop.
const { createShiprocket } = require('./couriers');
const { loadCatalog } = require('./catalog');
const { ROOT } = require('./config');

async function main() {
  const email = process.env.SHIPROCKET_EMAIL;
  const password = process.env.SHIPROCKET_PASSWORD;
  if (!email || !password) {
    console.error('Set SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD (a Shiprocket API user, not your main login).');
    process.exit(2);
  }
  const [pin = '600125', lat = '13.0206', lon = '80.1685'] = process.argv.slice(2);
  const { store } = loadCatalog(ROOT);
  const sr = createShiprocket({
    shiprocketEmail: email, shiprocketPassword: password,
    shiprocketBaseUrl: process.env.SHIPROCKET_BASE_URL || 'https://apiv2.shiprocket.in',
  });
  const pickup = { pin: store.pin, lat: store.lat, lon: store.lon };
  console.log(`Asking Shiprocket Quick for riders: ${store.name} (${store.pin}) → PIN ${pin} at ${lat}, ${lon}`);
  for (const cod of [false, true]) {
    const q = await sr.quote({ pickup, drop: { pin, lat: Number(lat), lon: Number(lon) }, weightKg: 1, cod, value: 500 });
    console.log(`\n${cod ? 'Cash on delivery' : 'Prepaid'}: ${q.couriers.length} rider option(s)`);
    for (const c of q.couriers) console.log(`  ${c.id}\t${c.name}\t₹${c.rate}\t${c.etd}`);
  }
  console.log('\nSign-in and quotes work. Next: set COURIER_PROVIDER=shiprocket and dispatch a real test order from the dashboard.');
}

main().catch(e => {
  console.error(`Shiprocket check failed: ${e.message}`);
  if (e.details) console.error(JSON.stringify(e.details, null, 2));
  process.exit(1);
});
