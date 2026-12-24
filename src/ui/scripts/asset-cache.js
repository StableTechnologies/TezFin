/* global assets, self, caches, fetch */
// The build provides content hashes for this release. Never precache or cache HTML.
const store = 'tezfin-static-v1';
self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(store);
        const old = (await cache.keys()).filter((key) => !assets[new URL(key.url).pathname]);
        await Promise.all(old.map((key) => cache.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin || url.search
        || !['script', 'style', 'image', 'font'].includes(request.destination)
        || !assets[url.pathname] || request.headers.has('range') || request.headers.has('authorization')
        || ['no-store', 'reload', 'no-cache'].includes(request.cache)) return;

    event.respondWith((async () => {
        const cache = await caches.open(store).catch(() => null);
        if (!cache) return fetch(request);
        const cached = await cache.match(request.url).catch(() => null);
        if (cached) return cached;
        const response = await fetch(request, { integrity: assets[url.pathname] });
        if (response.status === 200 && !response.redirected) {
            await cache.put(request.url, response.clone()).catch(() => {});
        }
        return response;
    })());
});

