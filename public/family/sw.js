const CACHE_NAME = "family-assistant-shell-v18";
const APP_SHELL = [
  "/family/",
  "/family/index.html",
  "/family/styles.css",
  "/family/app.js",
  "/family/manifest.webmanifest",
  "/family/icon.svg",
  "/family/icon-180.png",
  "/family/icon-192.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (APP_SHELL.includes(url.pathname) || url.pathname === "/family/") {
    event.respondWith(
      fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(() => caches.match(request).then(cached => cached || caches.match("/family/index.html")))
    );
  }
});

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    const openClients = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    });
    if (openClients.some(client => client.visibilityState === "visible")) return;

    let payload = {};
    try { payload = event.data ? event.data.json() : {}; } catch {
      payload = { body: event.data?.text() || "Новое сообщение от члена семьи." };
    }

    await self.registration.showNotification(payload.title || "Семейный чат", {
      body: payload.body || "Новое сообщение от члена семьи.",
      icon: payload.icon || "/family/icon-192.png",
      badge: payload.badge || "/family/icon-192.png",
      tag: payload.tag || "family-message",
      data: { url: payload.url || "/family/?view=group-chat" },
      renotify: true
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const targetUrl = new URL(
    event.notification.data?.url || "/family/?view=group-chat",
    self.location.origin
  ).href;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      if ("navigate" in client) await client.navigate(targetUrl);
      return client.focus();
    }
    return self.clients.openWindow(targetUrl);
  })());
});
