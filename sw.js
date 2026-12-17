// Cache-first for clips (named by text hash; bump CLIPS when the voice changes), network-first for the app shell.
const SHELL = 'shell-v5', CLIPS = 'clips-v3';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'audio.js', 'mp3-worker.js', 'lame.min.js', 'session.json', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== CLIPS).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/clips/')) {
    e.respondWith(caches.open(CLIPS).then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })));
  } else {
    e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
  }
});
