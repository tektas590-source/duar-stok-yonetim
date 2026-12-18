// Duar Stok Yönetim — service worker.
// Görevi: telefona gelen bildirimi (Firebase Cloud Messaging, web push) göstermek
// ve bildirime dokununca ilgili iş kartını açmak. Önbellek tutmaz; uygulama hep
// son sürümden yüklenir.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function readPayload(event) {
  try {
    const raw = event.data ? event.data.json() : {};
    // FCM: { data: {...}, notification?: {...} } — biz yalnız data gönderiyoruz.
    const d = raw.data || raw;
    return { title: d.title || raw.notification?.title || "Duar Stok", body: d.body || raw.notification?.body || "", url: d.url || "/#/atolye", tag: d.tag || "duar" };
  } catch {
    return { title: "Duar Stok", body: event.data ? event.data.text() : "", url: "/#/atolye", tag: "duar" };
  }
}

self.addEventListener("push", (event) => {
  const p = readPayload(event);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const focused = wins.find((w) => w.focused && w.visibilityState === "visible");
    // Uygulama açık ve önündeyse uygulama içinde uyarı göster (ses + titreşim).
    if (focused) { focused.postMessage({ type: "duar-push", ...p }); return; }
    await self.registration.showNotification(p.title, {
      body: p.body,
      tag: p.tag,
      renotify: true,
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      vibrate: [200, 100, 200, 100, 300],
      data: { url: p.url },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/#/atolye", self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const same = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (same) { await same.focus(); same.postMessage({ type: "duar-open", url }); return; }
    await self.clients.openWindow(url);
  })());
});
