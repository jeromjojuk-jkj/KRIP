'use strict';
// All settings come from environment variables (see .env.example). Secrets never live in the repository.
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const config = {
    root: ROOT,
    production,
    port: Number(env.PORT) || 8080,
    host: env.HOST || '0.0.0.0',
    dbFile: env.KRIP_DB_FILE === ':memory:' ? null : env.KRIP_DB_FILE || path.join(ROOT, 'var', 'krip-db.json'),
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : production,
    // Behind a reverse proxy or hosting platform every request comes from the proxy's address; set TRUST_PROXY=1
    // there so rate limits use the customer's address from X-Forwarded-For. Never set it when exposed directly.
    trustProxy: env.TRUST_PROXY === '1',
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
  if (production && config.payments.provider === 'mock') problems.push('Simulated payments cannot run in production');
  if (production && config.courier.provider === 'mock') problems.push('A simulated courier cannot run in production');
  if (problems.length) throw new Error('KRIP configuration problem:\n- ' + problems.join('\n- '));
  return config;
}

module.exports = { loadConfig, ROOT };
