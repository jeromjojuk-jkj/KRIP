'use strict';
// Shiprocket Quick (hyperlocal bike delivery) and a simulated courier with the same interface.
//
// Shiprocket's local delivery runs on its standard API (base https://apiv2.shiprocket.in, Bearer token from
// POST /v1/external/auth/login): serviceability with is_new_hyperlocal=1 and pickup/drop coordinates gives the
// riders and fares; an adhoc order + AWB assignment + pickup request books the rider; tracking is by AWB.
// Field names follow Shiprocket's external API as mirrored by the open-source shiprocket-gosdk. Check them with
// `npm run check:shiprocket` (your API user) before going live — all Shiprocket-specific fields are in this file.
const { ProviderError } = require('./errors');
const crypto = require('node:crypto');

/** Maps a courier's status text to our delivery stage. Returns null for statuses that change nothing. */
function stageFor(raw = '') {
  const s = String(raw).toUpperCase();
  if (!s) return null;
  if (/UN ?DELIVERED|NOT DELIVERED|\bRTO\b|LOST|DAMAGED|DESTROYED|FAILED|DISPUTED/.test(s)) return 'issue';
  if (/CANCEL/.test(s)) return 'cancelled';
  if (/DELIVERED/.test(s)) return 'delivered';
  if (/PICKED|IN TRANSIT|SHIPPED|OUT FOR DELIVERY|REACHED (?:AT )?(?:DROP|DESTINATION)|ON THE WAY/.test(s)) return 'picked_up';
  if (/RIDER|AGENT|OUT FOR PICKUP|REACHED (?:AT )?PICKUP|ARRIVED/.test(s)) return 'rider_assigned';
  if (/AWB|PICKUP|MANIFEST|SEARCHING|BOOKED|NEW/.test(s)) return 'booked';
  return null;
}

function istStamp(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

function createShiprocket({ shiprocketEmail: email, shiprocketPassword: password, shiprocketBaseUrl: baseUrl },
  fetchImpl = fetch, now = Date.now, kv = null) {
  let token = null;
  let tokenAt = 0;
  const TOKEN_TTL = 9 * 24 * 3600e3; // tokens last 10 days; renew a day early

  async function request(method, path, { query, body, auth = true } = {}) {
    const url = new URL(path, baseUrl);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new ProviderError(`Could not reach Shiprocket: ${e.message}`);
    }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  }

  async function login() {
    const r = await request('POST', '/v1/external/auth/login', { body: { email, password }, auth: false });
    if (!r.ok || !r.data.token) throw new ProviderError(`Shiprocket sign-in failed: ${r.data.message || r.status}`);
    token = r.data.token;
    tokenAt = now();
    // Shared with the other copies of the server, so they don't each sign in again.
    if (kv) await kv.kvSet('shiprocket-token', { token, at: tokenAt }, Math.floor(TOKEN_TTL / 1000)).catch(() => {});
  }

  async function call(method, path, opts = {}) {
    if ((!token || now() - tokenAt > TOKEN_TTL) && kv) {
      const saved = await kv.kvGet('shiprocket-token').catch(() => null);
      if (saved && now() - saved.at <= TOKEN_TTL) ({ token, at: tokenAt } = saved);
    }
    if (!token || now() - tokenAt > TOKEN_TTL) await login();
    let r = await request(method, path, opts);
    if (r.status === 401) { // token revoked or expired early: sign in again once
      await login();
      r = await request(method, path, opts);
    }
    if (!r.ok) {
      const msg = r.data.message || (r.data.errors && JSON.stringify(r.data.errors)) || r.status;
      throw new ProviderError(`Shiprocket ${path} failed: ${msg}`, { details: r.data });
    }
    return r.data;
  }

  function couriersFrom(data) {
    const d = data?.data;
    const list = Array.isArray(d) ? d : d?.available_courier_companies || [];
    return list
      .map(c => ({
        id: c.courier_company_id ?? c.id ?? null,
        name: c.courier_name || 'Courier',
        rate: Number(c.rate ?? c.rates ?? c.freight_charge),
        etd: c.etd || (c.etd_hours ? `${c.etd_hours} h` : ''),
        hyperlocal: c.is_hyperlocal !== false,
      }))
      .filter(c => Number.isFinite(c.rate) && c.hyperlocal);
  }

  async function quote({ pickup, drop, weightKg = 1, cod = false, value = 0 }) {
    const data = await call('GET', '/v1/external/courier/serviceability/', {
      query: {
        pickup_postcode: pickup.pin, delivery_postcode: drop.pin, weight: weightKg, cod: cod ? 1 : 0, declared_value: value,
        is_new_hyperlocal: 1, lat_from: pickup.lat, long_from: pickup.lon, lat_to: drop.lat, long_to: drop.lon,
      },
    });
    const couriers = couriersFrom(data).sort((a, b) => a.rate - b.rate);
    if (!couriers.length) throw new ProviderError('No Shiprocket Quick rider serves this address right now', { status: 409 });
    return { couriers, best: couriers[0] };
  }

  async function book(order, { pickup, courierId }) {
    const cod = order.payment.method === 'cod';
    const created = await call('POST', '/v1/external/orders/create/adhoc', {
      body: {
        order_id: order.id,
        order_date: istStamp(new Date(order.createdAt)),
        pickup_location: pickup.shiprocketLocation,
        billing_customer_name: order.customer.name,
        billing_last_name: '',
        billing_address: order.address.line,
        billing_address_2: order.address.areaName,
        billing_city: 'Chennai',
        billing_pincode: order.address.pin,
        billing_state: 'Tamil Nadu',
        billing_country: 'India',
        billing_email: order.customer.email || pickup.email,
        billing_phone: order.customer.phone,
        shipping_is_billing: true,
        order_items: order.items.map(i => ({
          name: i.kg ? `${i.name} (${i.qtyText})` : i.name,
          sku: i.id,
          units: i.kg ? 1 : i.qty,
          selling_price: i.kg ? i.total : i.price,
        })),
        payment_method: cod ? 'COD' : 'Prepaid',
        sub_total: order.merchandise,
        shipping_charges: order.delivery.charge + order.tip, // so a COD rider collects the full order total
        length: pickup.parcel.length, breadth: pickup.parcel.breadth, height: pickup.parcel.height,
        weight: order.weightKg,
      },
    });
    const shipmentId = created.shipment_id;
    if (!shipmentId) throw new ProviderError('Shiprocket did not return a shipment id', { details: created });

    const q = await quote({
      pickup, drop: { lat: order.address.lat, lon: order.address.lon, pin: order.address.pin },
      weightKg: order.weightKg, cod, value: order.merchandise,
    });
    const chosen = q.couriers.find(c => String(c.id) === String(courierId)) || q.best;
    const awb = await call('POST', '/v1/external/courier/assign/awb', { body: { shipment_id: shipmentId, courier_id: chosen.id } });
    const assigned = awb.response?.data || {};
    if (!assigned.awb_code) throw new ProviderError(`Shiprocket did not assign a rider: ${awb.message || 'no AWB'}`, { details: awb });
    const pick = await call('POST', '/v1/external/courier/generate/pickup', { body: { shipment_id: [shipmentId] } });

    return {
      provider: 'shiprocket',
      srOrderId: created.order_id,
      shipmentId,
      awb: assigned.awb_code,
      courierId: chosen.id,
      courierName: assigned.courier_name || chosen.name,
      fare: chosen.rate,
      pickupScheduled: pick.response?.pickup_scheduled_date || null,
      rawStatus: 'AWB ASSIGNED',
      trackUrl: '',
    };
  }

  async function track(booking) {
    const data = await call('GET', `/v1/external/courier/track/awb/${encodeURIComponent(booking.awb)}`);
    const t = data.tracking_data || {};
    const s = (t.shipment_track || [])[0] || {};
    const activities = (t.shipment_track_activities || []).map(a => ({
      at: a.date, status: a['sr-status-label'] || a.status || '', text: a.activity || '', location: a.location || '',
    }));
    return {
      rawStatus: s.current_status || activities[0]?.status || '',
      trackUrl: t.track_url || '',
      activities,
      rider: s.courier_agent_details || null,
    };
  }

  async function cancel(booking) {
    await call('POST', '/v1/external/orders/cancel', { body: { ids: [booking.srOrderId] } });
  }

  return { name: 'shiprocket', quote, book, track, cancel };
}

/**
 * Simulated rider for development and tests: advances one stage each time advance() is called. Its bookings are
 * kept in the store when one is given, so every copy of the server (serverless) sees the same rider.
 */
function createMockCourier(kv = null) {
  const STEPS = ['AWB ASSIGNED', 'RIDER ASSIGNED', 'PICKED UP', 'OUT FOR DELIVERY', 'DELIVERED'];
  const memory = new Map(); // awb → { step, cancelled } when there is no store
  const state = {
    get: async awb => (kv ? kv.kvGet(`mock-rider:${awb}`) : memory.get(awb) || null),
    set: async (awb, s) => (kv ? kv.kvSet(`mock-rider:${awb}`, s, 14 * 24 * 3600) : memory.set(awb, s)),
  };
  const km = (a, b) => {
    const r = Math.PI / 180;
    const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  };
  async function quote({ pickup, drop }) {
    const fare = Math.max(35, Math.round(km(pickup, drop) * 1.3 * 10)); // ~₹10 per road km, ₹35 minimum
    const couriers = [
      { id: 101, name: 'Test Bike Rider', rate: fare, etd: '30 min', hyperlocal: true },
      { id: 102, name: 'Test Bike Express', rate: fare + 15, etd: '20 min', hyperlocal: true },
    ];
    return { couriers, best: couriers[0] };
  }
  async function book(order, { pickup, courierId }) {
    const q = await quote({ pickup, drop: order.address });
    const chosen = q.couriers.find(c => String(c.id) === String(courierId)) || q.best;
    const n = crypto.randomInt(1e8, 1e9); // unique without a shared counter
    const awb = `MOCK${n}`;
    await state.set(awb, { step: 0, cancelled: false });
    return {
      provider: 'mock', srOrderId: n, shipmentId: n + 1, awb, courierId: chosen.id,
      courierName: chosen.name, fare: chosen.rate, pickupScheduled: null, rawStatus: STEPS[0], trackUrl: '',
    };
  }
  async function track(booking) {
    const s = (await state.get(booking.awb)) || { step: 0 };
    const rawStatus = s.cancelled ? 'CANCELED' : STEPS[s.step];
    return {
      rawStatus,
      trackUrl: '',
      activities: STEPS.slice(0, s.step + 1).map(status => ({ status, at: null, text: status, location: 'Chennai' })).reverse(),
      rider: s.step >= 1 ? { name: 'Test Rider', phone: '9000000000' } : null,
    };
  }
  async function cancel(booking) {
    const s = await state.get(booking.awb);
    if (s) await state.set(booking.awb, { ...s, cancelled: true });
  }
  async function advance(awb) {
    const s = await state.get(awb);
    if (!s) return null;
    s.step = Math.min(s.step + 1, STEPS.length - 1);
    await state.set(awb, s);
    return STEPS[s.step];
  }
  return { name: 'mock', quote, book, track, cancel, advance };
}

function createCourier(config, fetchImpl, kv = null) {
  return config.provider === 'shiprocket' ? createShiprocket(config, fetchImpl, Date.now, kv) : createMockCourier(kv);
}

module.exports = { createCourier, createShiprocket, createMockCourier, stageFor, istStamp };
