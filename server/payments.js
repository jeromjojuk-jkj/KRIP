'use strict';
// Online payments: Cashfree (live), Razorpay (live) and a simulated gateway for development and tests.
// Every provider offers the same four things, so the order, seller-fee and webhook code is shared:
//   createOrder({ amountPaise, receipt, notes, customer, returnUrl, notifyUrl })
//       → { id, amountPaise, currency, sessionId? }   (id is the gateway's order id; Cashfree adds a session id)
//   confirm(gatewayOrderId, body)  → { paid, paymentId?, error? }   after the customer's payment page closes
//   parseWebhook(rawBody, headers) → null when the signature is wrong, else
//       { orderId, paymentId, status: 'paid' | 'failed' | 'other', error? }
//   client(order)                  → what the browser needs to open the payment page
//
// Razorpay:  checkout signature = HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, key secret)  (hex)
//            webhook signature  = HMAC-SHA256(raw body, webhook secret)                 (hex, X-Razorpay-Signature)
// Cashfree:  the browser gets no signature, so the server asks Cashfree for the order's status;
//            webhook signature  = HMAC-SHA256(x-webhook-timestamp + raw body, secret key) (base64, x-webhook-signature)
const crypto = require('node:crypto');
const { ProviderError } = require('./errors');

const hmac = (secret, text, enc = 'hex') => crypto.createHmac('sha256', secret).update(text).digest(enc);
function safeEqual(expected, given) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}
const json = raw => { try { return JSON.parse(raw); } catch { return {}; } };

// ---------- Razorpay-style signatures (Razorpay itself and the simulated gateway) ----------
function razorpayRules(keySecret, webhookSecret) {
  return {
    async confirm(gatewayOrderId, body = {}) {
      const ok = Boolean(gatewayOrderId) && body.razorpay_order_id === gatewayOrderId &&
        safeEqual(hmac(keySecret, `${body.razorpay_order_id}|${body.razorpay_payment_id}`), body.razorpay_signature);
      return ok ? { paid: true, paymentId: String(body.razorpay_payment_id) } : { paid: false };
    },
    parseWebhook(raw, headers) {
      if (!webhookSecret || !safeEqual(hmac(webhookSecret, raw), headers['x-razorpay-signature'])) return null;
      const body = json(raw);
      const entity = body.payload?.payment?.entity || {};
      const orderId = body.payload?.order?.entity?.id || entity.order_id;
      const status = ['payment.captured', 'order.paid'].includes(body.event) ? 'paid' : body.event === 'payment.failed' ? 'failed' : 'other';
      return { orderId: orderId ? String(orderId) : null, paymentId: entity.id ? String(entity.id) : null, status,
        error: entity.error_description || undefined };
    },
  };
}

function createRazorpay({ razorpayKeyId: keyId, razorpayKeySecret: keySecret, razorpayWebhookSecret: webhookSecret,
  razorpayBaseUrl: baseUrl }, fetchImpl = fetch) {
  const auth = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  return {
    name: 'razorpay',
    keyId,
    ...razorpayRules(keySecret, webhookSecret),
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
    client: o => ({ provider: 'razorpay', keyId, orderId: o.id, amountPaise: o.amountPaise, currency: o.currency }),
  };
}

// ---------- Cashfree Payment Gateway ----------
const CASHFREE_VERSION = '2026-01-01';
const CASHFREE_URLS = { sandbox: 'https://sandbox.cashfree.com/pg', production: 'https://api.cashfree.com/pg' };

/** A Cashfree order id: letters, digits, _ and - only, at most 45 long, and new for every payment attempt. */
function cashfreeOrderId(receipt) {
  const base = String(receipt || 'order').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 34);
  return `${base}_${crypto.randomBytes(5).toString('hex')}`;
}

function createCashfree({ cashfreeAppId: appId, cashfreeSecretKey: secretKey, cashfreeEnv: env, cashfreeBaseUrl }, fetchImpl = fetch) {
  const baseUrl = cashfreeBaseUrl || CASHFREE_URLS[env];
  const headers = { 'x-client-id': appId, 'x-client-secret': secretKey, 'x-api-version': CASHFREE_VERSION };
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new ProviderError(`Could not reach Cashfree: ${e.message}`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ProviderError(`Cashfree refused the request: ${data.message || res.status}`);
    return data;
  }
  return {
    name: 'cashfree',
    mode: env,
    keyId: appId,
    async createOrder({ amountPaise, receipt, notes = {}, customer = {}, returnUrl, notifyUrl }) {
      const phone = String(customer.phone || '').replace(/\D/g, '').slice(-10);
      const order = await call('POST', '/orders', {
        order_id: cashfreeOrderId(receipt),
        order_amount: amountPaise / 100,
        order_currency: 'INR',
        customer_details: {
          customer_id: String(customer.id || `c${phone}`).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 50),
          customer_phone: phone,
          ...(customer.name ? { customer_name: String(customer.name).slice(0, 100) } : {}),
          ...(customer.email ? { customer_email: String(customer.email).slice(0, 100) } : {}),
        },
        order_meta: { ...(returnUrl ? { return_url: returnUrl } : {}), ...(notifyUrl ? { notify_url: notifyUrl } : {}) },
        order_note: String(notes.type || notes.order || receipt).slice(0, 200),
        order_tags: Object.fromEntries(Object.entries(notes).map(([k, v]) => [k, String(v).slice(0, 255)])),
      });
      if (!order.order_id || !order.payment_session_id) throw new ProviderError('Cashfree did not return a payment session');
      return { id: order.order_id, amountPaise: Math.round(Number(order.order_amount) * 100), currency: order.order_currency || 'INR',
        sessionId: order.payment_session_id };
    },
    // The browser's word is not enough: ask Cashfree whether the order is paid.
    async confirm(gatewayOrderId, _body, expectedPaise) {
      if (!gatewayOrderId) return { paid: false };
      const id = encodeURIComponent(gatewayOrderId);
      const order = await call('GET', `/orders/${id}`);
      const payments = await call('GET', `/orders/${id}/payments`).catch(() => []);
      const list = Array.isArray(payments) ? payments : [];
      const amountOk = expectedPaise == null || Math.round(Number(order.order_amount) * 100) === expectedPaise;
      if (order.order_status === 'PAID' && amountOk) {
        const ok = list.find(p => p.payment_status === 'SUCCESS');
        return { paid: true, paymentId: String(ok?.cf_payment_id || order.cf_order_id || gatewayOrderId) };
      }
      const last = list.find(p => ['FAILED', 'USER_DROPPED', 'CANCELLED'].includes(p.payment_status));
      return { paid: false, error: last?.payment_message || undefined };
    },
    parseWebhook(raw, h) {
      const ts = String(h['x-webhook-timestamp'] || '');
      // (a repeated notification is harmless: an order is only marked paid once)
      if (!ts || !safeEqual(hmac(secretKey, ts + raw, 'base64'), h['x-webhook-signature'])) return null;
      const body = json(raw);
      const p = body.data?.payment || {};
      const status = p.payment_status === 'SUCCESS' ? 'paid' : ['FAILED', 'USER_DROPPED'].includes(p.payment_status) ? 'failed' : 'other';
      return { orderId: body.data?.order?.order_id ? String(body.data.order.order_id) : null,
        paymentId: p.cf_payment_id ? String(p.cf_payment_id) : null, status,
        amountPaise: body.data?.order?.order_amount != null ? Math.round(Number(body.data.order.order_amount) * 100) : undefined,
        error: p.payment_message || body.data?.error_details?.error_description || undefined };
    },
    client: o => ({ provider: 'cashfree', mode: env, orderId: o.id, sessionId: o.sessionId, amountPaise: o.amountPaise, currency: o.currency }),
    /** For tests: sign a webhook the way Cashfree does. */
    signWebhook: (raw, ts) => hmac(secretKey, ts + raw, 'base64'),
  };
}

// ---------- Simulated gateway (development and tests; never allowed in production, see config.js) ----------
function createMockPayments() {
  const keySecret = 'mock_key_secret';
  const webhookSecret = 'mock_webhook_secret';
  return {
    name: 'mock',
    keyId: 'rzp_test_mock',
    webhookSecret,
    ...razorpayRules(keySecret, webhookSecret),
    async createOrder({ amountPaise }) {
      return { id: 'order_mock_' + crypto.randomBytes(7).toString('hex'), amountPaise, currency: 'INR' };
    },
    client: o => ({ provider: 'mock', keyId: 'rzp_test_mock', orderId: o.id, amountPaise: o.amountPaise, currency: o.currency }),
    /** What the payment page would return to the browser after the customer pays. */
    simulate(orderId) {
      const paymentId = 'pay_mock_' + crypto.randomBytes(7).toString('hex');
      return { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: hmac(keySecret, `${orderId}|${paymentId}`) };
    },
    sign: text => hmac(webhookSecret, text),
  };
}

function createPayments(config, fetchImpl) {
  if (config.provider === 'cashfree') return createCashfree(config, fetchImpl);
  if (config.provider === 'razorpay') return createRazorpay(config, fetchImpl);
  if (config.provider === 'mock') return createMockPayments();
  return null; // cash on delivery only
}

module.exports = { createPayments, createRazorpay, createCashfree, createMockPayments, cashfreeOrderId, hmac, CASHFREE_VERSION };
