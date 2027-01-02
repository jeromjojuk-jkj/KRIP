'use strict';
// Web push: phone notifications for stores even when the seller portal is closed.
// Standard Web Push (RFC 8030) with VAPID sign-in (RFC 8292) and encrypted messages (RFC 8291, aes128gcm),
// using only Node's crypto. The key pair is made once and kept in the database, so nothing needs setting up.
const crypto = require('node:crypto');

const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => Buffer.from(String(s), 'base64url');

function newKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { publicJwk: publicKey.export({ format: 'jwk' }), privateJwk: privateKey.export({ format: 'jwk' }) };
}
/** The public key as the browser wants it: 65 bytes (0x04 | x | y), base64url. */
function publicKeyOf(keys) {
  return b64u(Buffer.concat([Buffer.from([4]), unb64u(keys.publicJwk.x), unb64u(keys.publicJwk.y)]));
}

/** The VAPID token for one push service (its origin), valid for 12 hours. */
function vapidAuth(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKeyOf(keys)}`;
}

/** Encrypts a message for one subscription (RFC 8291). Returns the request body. */
function encrypt(payload, sub, { salt = crypto.randomBytes(16), serverEcdh } = {}) {
  const clientPublic = unb64u(sub.keys.p256dh);
  const auth = unb64u(sub.keys.auth);
  if (clientPublic.length !== 65 || auth.length !== 16) throw new Error('Bad subscription keys');
  const ecdh = serverEcdh || crypto.createECDH('prime256v1');
  if (!serverEcdh) ecdh.generateKeys();
  const serverPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(clientPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), clientPublic, serverPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const text = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = 65;
  return Buffer.concat([head, serverPublic, text]);
}

/** A subscription the browser sent: an https push endpoint (http only for local tests) and its two keys. */
function validSubscription(s) {
  if (!s || typeof s !== 'object' || typeof s.endpoint !== 'string' || s.endpoint.length > 1000) return null;
  let url;
  try { url = new URL(s.endpoint); } catch { return null; }
  const localTest = process.env.KRIP_PUSH_ALLOW_HTTP === '1' && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localTest) return null;
  const p256dh = s.keys?.p256dh, auth = s.keys?.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) return null;
  if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) return null;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

function createWebPush({ store, subject = 'https://kripfresh.com', timeoutMs = 4000 }) {
  let keys = null;
  async function getKeys() {
    if (keys) return keys;
    keys = await store.kvGet('webpush:vapid');
    if (!keys) {
      const made = newKeys();
      await store.kvSet('webpush:vapid', made);
      keys = (await store.kvGet('webpush:vapid')) || made; // another copy of the server may have saved first
    }
    return keys;
  }
  const subKey = user => `webpush:subs:${user}`;
  async function subscribe(user, sub) {
    const list = ((await store.kvGet(subKey(user))) || []).filter(s => s.endpoint !== sub.endpoint);
    list.unshift({ ...sub, at: new Date().toISOString() });
    await store.kvSet(subKey(user), list.slice(0, 5)); // a few phones per store
  }
  async function unsubscribe(user, endpoint) {
    const list = (await store.kvGet(subKey(user))) || [];
    await store.kvSet(subKey(user), list.filter(s => s.endpoint !== endpoint));
  }
  async function subscriptions(user) { return (await store.kvGet(subKey(user))) || []; }

  /** Sends a message to every phone of these users. Dead subscriptions (404/410) are dropped. */
  async function notify(users, message) {
    const k = await getKeys();
    const body = JSON.stringify(message);
    let sent = 0;
    await Promise.all([...new Set(users)].map(async user => {
      const list = await subscriptions(user);
      const dead = [];
      await Promise.all(list.map(async sub => {
        try {
          const res = await fetch(sub.endpoint, {
            method: 'POST',
            headers: {
              Authorization: vapidAuth(sub.endpoint, k, subject), TTL: '600', Urgency: 'high',
              'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
            },
            body: encrypt(body, sub),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (res.status === 404 || res.status === 410) dead.push(sub.endpoint);
          else if (res.ok) sent++;
        } catch { /* the phone's push service is unreachable now; the portal still shows the order */ }
      }));
      if (dead.length) await store.kvSet(subKey(user), list.filter(s => !dead.includes(s.endpoint)));
    }));
    return sent;
  }

  return { publicKey: async () => publicKeyOf(await getKeys()), subscribe, unsubscribe, subscriptions, notify };
}

module.exports = { createWebPush, encrypt, vapidAuth, publicKeyOf, newKeys, validSubscription };
