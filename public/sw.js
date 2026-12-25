// Change this cache name for every service worker release; never reuse an active cache.
const CACHE = 'local-transcriber-v11';
const BASE = self.registration.scope;
const url = path => new URL(path, BASE).href;
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const response = await fetch(url('index.html'));
    if (!response.ok) throw new Error('Cannot cache app shell');
    const html = await response.clone().text();
    const assets = [...html.matchAll(/(?:src|href)="([^"]*\/assets\/[^"?#]+)"/g)].map(match => new URL(match[1], BASE).href);
    await cache.put(url('index.html'), response);
    await cache.addAll([BASE, url('manifest.webmanifest'), url('icon.svg'), ...assets]);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  // Keep prior release caches: already-open tabs can still request their hashed assets.
  // CacheStorage is browser-managed and may be evicted under storage pressure.
  event.waitUntil(self.clients.claim());
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(BASE)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    if (new URL(event.request.url).pathname.includes('/assets/')) {
      for (const name of await caches.keys()) {
        if (name === CACHE || !name.startsWith('local-transcriber-')) continue;
        const previous = await caches.open(name);
        const oldAsset = await previous.match(event.request);
        if (oldAsset) return oldAsset;
      }
    }
    try {
      const response = await fetch(event.request);
      if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
      return response;
    } catch (error) {
      if (event.request.mode === 'navigate') return (await cache.match(url('index.html'))) || Response.error();
      throw error;
    }
  })());
});