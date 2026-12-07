const CACHE = 'local-transcriber-v3';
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
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('local-transcriber-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(BASE)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request);
    if (cached) return cached;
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