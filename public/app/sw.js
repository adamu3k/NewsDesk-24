// NewsDesk 24 phone app: keeps the app shell available, always asks the server for live data.
const SHELL = 'nd24-app-v1';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(['/static/app/icon-192.png'])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname === '/admin/app') {
    // Network first; if the phone is offline, show the last copy of the app.
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); if (r.ok && !r.redirected) caches.open(SHELL).then(x => x.put(e.request, c)); return r; })
      .catch(() => caches.match(e.request)));
  }
});
