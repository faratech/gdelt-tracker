// The build fills in this allowlist. It contains only the offline reader,
// fonts and static interface files. News, API responses and searches stay out.
const prefix = "gdelt-offline-";
const version = prefix + "{{version}}";
const shell = /* assets */ [];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(version).then((cache) => cache.addAll(shell)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== version) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const page = request.mode === "navigate" && /^\/(?:index\.html|story\/.*|reports(?:\/.*)?|day(?:\/.*)?)?$/.test(url.pathname);
  if (page) {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(version);
      return (await cache.match("/offline.html")) || Response.error();
    }));
  } else if (!url.search && shell.includes(url.pathname)) {
    event.respondWith(caches.open(version).then(async (cache) => (await cache.match(request)) || fetch(request)));
  }
});
