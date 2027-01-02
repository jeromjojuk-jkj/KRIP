'use strict';
// Kripfresh service worker: lets the website be installed as an app. Everything still comes fresh from the
// server (prices, stock and orders must never be stale); only when the phone is offline does a page get a
// short "You're offline" screen instead of the browser's error.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0a7f3f">
<title>You're offline · Kripfresh</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f3f6f5;color:#15191d;text-align:center;padding:24px;box-sizing:border-box}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 18px;color:#4b555e}
button{font:inherit;font-weight:700;border:0;border-radius:12px;padding:12px 22px;background:#0a7f3f;color:#fff}</style></head>
<body><main><h1>You're offline</h1><p>Check your internet connection, then try again.</p>
<button onclick="location.reload()">Try again</button></main></body></html>`;

self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return; // files and the API go straight to the network
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

// New-order notifications for stores (web push): shown even when the seller portal is closed.
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data && e.data.text() }; }
  const tag = m.tag || 'krip-order';
  const show = () => self.registration.showNotification(m.title || 'New Kripfresh order', {
    body: m.body || 'Open the seller portal to accept it.',
    tag, renotify: true, requireInteraction: true,
    vibrate: [800, 250, 800, 250, 800, 250, 800],
    icon: 'assets/brand/app-192.png', badge: 'assets/brand/mark-192.png',
  });
  // Ring like a phone call: sound and vibrate again every 7 seconds, 4 times in all, until it's tapped or swiped away.
  const wait = ms => new Promise(r => setTimeout(r, ms));
  e.waitUntil((async () => {
    await show();
    for (let i = 0; i < 3; i += 1) {
      await wait(7000);
      const still = await self.registration.getNotifications({ tag });
      if (!still.length) return;
      await show();
    }
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = wins.find(w => w.url.startsWith(self.registration.scope));
    if (open) { await open.focus(); open.postMessage({ type: 'krip-refresh' }); return; }
    await self.clients.openWindow(self.registration.scope);
  })());
});
