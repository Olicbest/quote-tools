/* Tiny service worker: instant repeat visits and offline use. */
const V = 'q2v-v3';
const CORE = ['./', 'index.html', 'assets/css/styles.min.css?v=3', 'assets/js/app.min.js?v=3', 'assets/fonts/PlayfairDisplay-var.woff2', 'assets/fonts/Inter-var.woff2', 'assets/img/bg-1.webp', 'assets/icon.svg'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.open(V).then((c) => c.match(r).then((hit) => {
    const net = fetch(r).then((res) => { if (res && res.ok) c.put(r, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  })));
});
