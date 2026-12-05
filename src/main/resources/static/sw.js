/* MiTu's app shell on the device (5 Dec 2026): the page opens at once, even offline, and updates in the
   background (stale-while-revalidate). Questions, uploads and files (/api/…) always go to the server. */
const CACHE = 'mitu-shell-v1';
const SHELL = ['/', '/styles.css', '/app.js', '/md.js', '/extras.js', '/manifest.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (/^\/(api|actuator|swagger-ui|v3)\b/.test(url.pathname) || url.pathname === '/sw.js') return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const key = url.pathname === '/index.html' ? '/' : e.request;
    const cached = await cache.match(key, { ignoreSearch: url.pathname === '/' || url.pathname.endsWith('.html') });
    const fresh = fetch(e.request).then((res) => {
      if (res.ok && res.type === 'basic') cache.put(key, res.clone());
      return res;
    }).catch(() => cached);
    return cached || fresh;
  }));
});
