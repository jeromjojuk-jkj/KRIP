'use strict';
// Online payments. Razorpay (live) and a simulated gateway that follows Razorpay's exact signature rules, so the
// same checkout and verification code runs in development, in tests and in production.
//   checkout signature = HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, key secret)
//   webhook signature  = HMAC-SHA256(raw request body, webhook secret)   (header X-Razorpay-Signature)
const crypto = require('node:crypto');
const { ProviderError } = require('./errors');

const hmac = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('hex');
function safeEqualHex(expected, given) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

function createRazorpay({ razorpayKeyId: keyId, razorpayKeySecret: keySecret, razorpayWebhookSecret: webhookSecret,
  razorpayBaseUrl: baseUrl }, fetchImpl = fetch) {
  const auth = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  return {
    name: 'razorpay',
    keyId,
    async createOrder({ amountPaise, receipt, notes }) {
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/v1/orders`, {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt, notes }),
        });
      } catch (e) {
        throw new ProviderError(`Could not reach Razorpay: ${e.message}`);
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.id) throw new ProviderError(`Razorpay refused the order: ${body.error?.description || res.status}`);
      return { id: body.id, amountPaise: body.amount, currency: body.currency };
    },
    verifyPayment({ orderId, paymentId, signature }) {
      return safeEqualHex(hmac(keySecret, `${orderId}|${paymentId}`), signature);
    },
    verifyWebhook(rawBody, signature) {
      return Boolean(webhookSecret) && safeEqualHex(hmac(webhookSecret, rawBody), signature);
    },
  };
}

/** Simulated gateway for development and tests. Never allowed in production (see config.js). */
function createMockPayments() {
  const keySecret = 'mock_key_secret';
  const webhookSecret = 'mock_webhook_secret';
  return {
    name: 'mock',
    keyId: 'rzp_test_mock',
    webhookSecret,
    async createOrder({ amountPaise }) {
      return { id: 'order_mock_' + crypto.randomBytes(7).toString('hex'), amountPaise, currency: 'INR' };
    },
    verifyPayment({ orderId, paymentId, signature }) {
      return safeEqualHex(hmac(keySecret, `${orderId}|${paymentId}`), signature);
    },
    verifyWebhook(rawBody, signature) {
      return safeEqualHex(hmac(webhookSecret, rawBody), signature);
    },
    /** What the payment page would return to the browser after the customer pays. */
    simulate(orderId) {
      const paymentId = 'pay_mock_' + crypto.randomBytes(7).toString('hex');
      return { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: hmac(keySecret, `${orderId}|${paymentId}`) };
    },
    sign: text => hmac(webhookSecret, text),
  };
}

function createPayments(config, fetchImpl) {
  if (config.provider === 'razorpay') return createRazorpay(config, fetchImpl);
  if (config.provider === 'mock') return createMockPayments();
  return null; // cash on delivery only
}

module.exports = { createPayments, createRazorpay, createMockPayments, hmac };
