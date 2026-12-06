'use strict';
// All settings come from environment variables (see .env.example). Secrets never live in the repository.
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const hostname = v => String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');

/**
 * Port of the admin or vendor site. Each site gets its own port unless it has its own web address (host), in
 * which case it shares the shop's port and requests are told apart by address. "0" or "off" means no own port.
 */
function sitePort(given, host, fallback) {
  if (given === '0' || given === 'off') return null;
  if (given) return Number(given);
  return host ? null : fallback;
}

/**
 * Finds the Upstash Redis REST address and token. Vercel names them KV_REST_API_URL / KV_REST_API_TOKEN (or adds a
 * prefix when those names are taken); Upstash's own names are UPSTASH_REDIS_REST_URL / _TOKEN.
 */
function findRedis(env) {
  const pairs = [['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'], ['KV_REST_API_URL', 'KV_REST_API_TOKEN']];
  for (const key of Object.keys(env).sort()) {
    const m = /^(.+)_(REST_API|REDIS_REST)_URL$/.exec(key);
    if (m) pairs.push([key, `${m[1]}_${m[2]}_TOKEN`]);
  }
  for (const [urlKey, tokenKey] of pairs) {
    const url = String(env[urlKey] || '').trim();
    const token = String(env[tokenKey] || '').trim();
    if (/^https?:\/\/\S+$/.test(url) && token) return { url, token, from: urlKey };
  }
  return null;
}

/** A Redis connection string without the REST details (another Redis provider, or only REDIS_URL copied over). */
const hasOtherRedis = env => Object.keys(env).some(k => /(^|_)(REDIS|KV)_URL$/.test(k) && /^rediss?:\/\//.test(String(env[k])));

const FIX = {
  database: 'Connect the database: in Vercel open your project → Storage → Create Database → choose "Upstash for Redis" '
    + '(region Mumbai) → Connect it to this project. Then redeploy.',
  otherRedis: 'A Redis connection string was found, but not the Upstash REST details (KV_REST_API_URL and KV_REST_API_TOKEN). '
    + 'Use "Upstash for Redis" from Vercel → Storage and connect it to this project, then redeploy.',
  courier: 'Choose test mode or live delivery: to try the shop first add KRIP_TEST_MODE = 1; for live deliveries add '
    + 'COURIER_PROVIDER = shiprocket, SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD (a Shiprocket API user).',
  payments: 'Test payments cannot run on a live site: add KRIP_TEST_MODE = 1 to try the shop, or PAYMENT_PROVIDER = razorpay '
    + 'with RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, or PAYMENT_PROVIDER = none for cash on delivery only.',
};

function loadConfig(env = process.env) {
  // Vercel's production deployments count as production too. KRIP_TEST_MODE=1 keeps the test payment gateway and
  // test rider anyway, so a new deployment can be tried before the Razorpay and Shiprocket keys are in.
  const production = (env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production') && env.KRIP_TEST_MODE !== '1';
  const vercel = Boolean(env.VERCEL);
  const redis = findRedis(env);
  const config = {
    root: ROOT,
    production,
    port: Number(env.PORT) || 8080,
    host: env.HOST || '0.0.0.0',
    // Three websites from one server and one database: the shop for customers, the admin portal for the owner
    // and the vendor portal for the shop staff. Locally they are three ports; in production give each its own
    // web address (SHOP_HOST, ADMIN_HOST, VENDOR_HOST) and point all three at the shop port.
    sites: {
      shop: { port: Number(env.PORT) || 8080, host: hostname(env.SHOP_HOST) },
      admin: { port: sitePort(env.ADMIN_PORT, env.ADMIN_HOST, 8081), host: hostname(env.ADMIN_HOST) },
      vendor: { port: sitePort(env.VENDOR_PORT, env.VENDOR_HOST, 8082), host: hostname(env.VENDOR_HOST) },
    },
    dbFile: env.KRIP_DB_FILE === ':memory:' ? null : env.KRIP_DB_FILE || path.join(ROOT, 'var', 'krip-db.json'),
    // Data lives in a JSON file for one long-running server, or in Upstash Redis on serverless hosts (Vercel adds
    // UPSTASH_REDIS_REST_URL / _TOKEN, or KV_REST_API_URL / _TOKEN, when you connect the database).
    store: redis ? { kind: 'redis', url: redis.url, token: redis.token, prefix: env.KRIP_REDIS_PREFIX || 'krip:' } : { kind: 'file' },
    vercel,
    testMode: env.KRIP_TEST_MODE === '1',
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : production || vercel,
    // Behind a reverse proxy or hosting platform every request comes from the proxy's address; set TRUST_PROXY=1
    // there so rate limits use the customer's address from X-Forwarded-For. Never set it when exposed directly.
    trustProxy: env.TRUST_PROXY === '1' || vercel, // Vercel always sits in front of the server
    // Demo products fill the shop on the first start (data/demo-products.json); KRIP_DEMO_PRODUCTS=0 starts empty.
    demoProducts: env.KRIP_DEMO_PRODUCTS !== '0',
    staff: {
      ownerPassword: env.KRIP_OWNER_PASSWORD || '',
      shopPassword: env.KRIP_SHOP_PASSWORD || '',
    },
    payments: {
      // razorpay = live online payments, mock = simulated (development/tests), none = cash on delivery only
      provider: pick(env.PAYMENT_PROVIDER, ['razorpay', 'mock', 'none'], production ? 'none' : 'mock'),
      razorpayKeyId: env.RAZORPAY_KEY_ID || '',
      razorpayKeySecret: env.RAZORPAY_KEY_SECRET || '',
      razorpayWebhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '',
      razorpayBaseUrl: env.RAZORPAY_BASE_URL || 'https://api.razorpay.com',
    },
    courier: {
      // shiprocket = live Shiprocket Quick, mock = simulated rider (development/tests)
      provider: pick(env.COURIER_PROVIDER, ['shiprocket', 'mock'], 'mock'),
      shiprocketEmail: env.SHIPROCKET_EMAIL || '',
      shiprocketPassword: env.SHIPROCKET_PASSWORD || '',
      shiprocketBaseUrl: env.SHIPROCKET_BASE_URL || 'https://apiv2.shiprocket.in',
      webhookToken: env.SHIPROCKET_WEBHOOK_TOKEN || '',
      webhookHeader: (env.SHIPROCKET_WEBHOOK_HEADER || 'x-api-key').toLowerCase(),
    },
    geocoder: {
      provider: pick(env.GEOCODER, ['nominatim', 'mock', 'none'], 'nominatim'),
      nominatimUrl: env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org',
      contactEmail: env.NOMINATIM_EMAIL || '', // Nominatim asks heavy users to identify themselves
    },
    // Test-only endpoints (simulate a payment or a rider's progress). Never on in production.
    mockControls: !production && env.KRIP_MOCK_CONTROLS !== '0',
  };

  const problems = [];
  if (config.payments.provider === 'razorpay' && !(config.payments.razorpayKeyId && config.payments.razorpayKeySecret)) {
    problems.push('PAYMENT_PROVIDER=razorpay needs RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET');
  }
  if (config.courier.provider === 'shiprocket' && !(config.courier.shiprocketEmail && config.courier.shiprocketPassword)) {
    problems.push('COURIER_PROVIDER=shiprocket needs SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD (an API user)');
  }
  if (production && config.payments.provider === 'mock') problems.push(`Simulated payments are switched on. ${FIX.payments}`);
  if (production && config.courier.provider === 'mock') problems.push(`No courier is set up for a live site (the simulated courier only runs in test mode). ${FIX.courier}`);
  if (vercel && config.store.kind !== 'redis') {
    problems.push(`No database is connected, so orders and accounts could not be saved. ${hasOtherRedis(env) ? FIX.otherRedis : FIX.database}`);
  }
  const { shop, admin, vendor } = config.sites;
  if (!admin.port && !admin.host) problems.push('The admin portal needs ADMIN_PORT or ADMIN_HOST');
  if (!vendor.port && !vendor.host) problems.push('The vendor portal needs VENDOR_PORT or VENDOR_HOST');
  const hosts = [shop.host, admin.host, vendor.host].filter(Boolean);
  if (new Set(hosts).size !== hosts.length) problems.push('SHOP_HOST, ADMIN_HOST and VENDOR_HOST must be different addresses');
  const ports = [shop.port, admin.port, vendor.port].filter(Boolean);
  if (new Set(ports).size !== ports.length) problems.push('PORT, ADMIN_PORT and VENDOR_PORT must be different numbers');
  if (problems.length) throw new Error('KRIP configuration problem:\n- ' + problems.join('\n- '));
  return config;
}

module.exports = { loadConfig, findRedis, hasOtherRedis, ROOT };
