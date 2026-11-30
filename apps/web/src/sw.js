// Service worker Evercoin: запуск приложения без сети и уведомления.
// Версию и список файлов сборки подставляет vite.config.ts. Данные учета
// здесь не кэшируются: их копию хранит само приложение (src/offline.ts).
const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__;
const CACHE = `evercoin-${VERSION}`;
// Сеть думает дольше — открываем сохраненную страницу
const NETWORK_WAIT = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith("evercoin-") && key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

function fromNetwork(request) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), NETWORK_WAIT);
    fetch(request).then(
      (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Чужие адреса (шрифты) и API идут мимо
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    // Страница — сначала из сети: после выкладки сразу новая версия
    event.respondWith(
      fromNetwork(request).catch(() =>
        caches.match("/").then((cached) => cached || fetch(request)),
      ),
    );
    return;
  }
  // Файлы сборки с хешем в имени не меняются — из кэша, если есть
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  // Safari отключает подписку, если на push не показать уведомление: показываем всегда
  event.waitUntil(
    self.registration.showNotification(data.title || "Evercoin", {
      body: data.body || "",
      tag: data.tag || undefined,
      lang: "ru",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (new URL(client.url).origin === target.origin && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(target.href);
    }),
  );
});

// Браузер сменил подписку сам: сообщаем серверу новую, пока сессия жива
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription && event.oldSubscription.options;
      const next = event.newSubscription || (options ? await self.registration.pushManager.subscribe(options) : null);
      if (!next) return;
      const { endpoint, keys } = next.toJSON();
      await fetch("/api/v1/me/push/subscription", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint, keys }),
      });
    })().catch(() => undefined),
  );
});
