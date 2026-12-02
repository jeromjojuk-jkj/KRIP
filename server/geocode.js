'use strict';
// Reverse geocoding for "detect my address": turns the customer's coordinates into a street and PIN code.
// Uses OpenStreetMap's Nominatim through the server, which caches answers and keeps to Nominatim's usage
// policy (max 1 request per second, identifying User-Agent). For heavy traffic, switch to a paid geocoder.
const { ProviderError } = require('./errors');

function fromNominatim(json) {
  const a = json.address || {};
  const street = [a.house_number, a.road || a.pedestrian || a.footway].filter(Boolean).join(', ');
  const locality = a.neighbourhood || a.suburb || a.quarter || a.residential || a.city_district || '';
  return {
    line: [street, locality].filter(Boolean).join(', '),
    locality,
    pin: /^\d{6}$/.test(a.postcode || '') ? a.postcode : '',
    display: json.display_name || '',
  };
}

function createNominatim({ nominatimUrl, contactEmail }, fetchImpl = fetch) {
  const cache = new Map();
  let last = 0;
  let queue = Promise.resolve();
  async function reverse(lat, lon) {
    const key = `${lat.toFixed(5)},${lon.toFixed(5)}`;
    if (cache.has(key)) return cache.get(key);
    const run = queue.then(async () => {
      const wait = 1100 - (Date.now() - last);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      last = Date.now();
      const url = new URL('/reverse', nominatimUrl);
      url.search = new URLSearchParams({
        format: 'jsonv2', lat: String(lat), lon: String(lon), zoom: '18', addressdetails: '1',
        ...(contactEmail ? { email: contactEmail } : {}),
      }).toString();
      let res;
      try {
        res = await fetchImpl(url, { headers: { 'User-Agent': 'KRIP-storefront/1.0', 'Accept-Language': 'en' } });
      } catch (e) {
        throw new ProviderError(`Address lookup unavailable: ${e.message}`);
      }
      if (!res.ok) throw new ProviderError(`Address lookup failed (${res.status})`);
      return fromNominatim(await res.json());
    });
    queue = run.catch(() => {});
    const result = await run;
    cache.set(key, result);
    if (cache.size > 5000) cache.clear();
    return result;
  }
  return { name: 'nominatim', reverse };
}

function createMockGeocoder() {
  return {
    name: 'mock',
    async reverse() {
      return { line: '12, Test Street, Mugalivakkam', locality: 'Mugalivakkam', pin: '600125', display: 'Test address' };
    },
  };
}

function createGeocoder(config, fetchImpl) {
  if (config.provider === 'nominatim') return createNominatim(config, fetchImpl);
  if (config.provider === 'mock') return createMockGeocoder();
  return null;
}

module.exports = { createGeocoder, createNominatim, fromNominatim };
