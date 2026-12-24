// Cache only the static application. User media and projects remain in IndexedDB.
const PREFIX = "indicamind-studio-";
const scope = new URL(self.registration.scope);
const cacheName = PREFIX + "__BUILD_ID__";
async function currentCache() {
  return caches.open(cacheName);
}
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch(new URL("offline-manifest.json", scope), {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Offline manifest unavailable");
      const manifest = await response.json();
      if (cacheName !== PREFIX + manifest.version)
        throw new Error("Application update is incomplete.");
      const cache = await caches.open(cacheName);
      try {
        await cache.addAll(
          manifest.assets.map((file) => new URL(file, scope).href),
        );
      } catch (error) {
        await caches.delete(cacheName);
        throw error;
      }
      // Updates wait for existing editor tabs to close, so an active edit is never reloaded.
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await currentCache();
      if (!cache) return;
      for (const key of await caches.keys())
        if (key.startsWith(PREFIX) && key !== cacheName)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== scope.origin ||
    !url.pathname.startsWith(scope.pathname)
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await currentCache();
      if (event.request.mode === "navigate") {
        try {
          const response = await fetch(event.request);
          if (response.ok) return response;
        } catch {}
        const shell = await cache?.match(new URL("index.html", scope).href);
        return shell ?? Response.error();
      }
      const cached = await cache?.match(event.request);
      if (cached) return cached;
      return fetch(event.request);
    })(),
  );
});
