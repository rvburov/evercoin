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
  // Чужие адреса и API идут мимо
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
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url: data.url || "/" },
    }),
  );
});

// Нажали на уведомление: открытое приложение показываем и говорим, какой экран
// нужен, закрытое открываем по адресу. Экран еще и запоминаем: iPhone может
// открыть приложение с начального адреса или не донести сообщение до спящего
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  const open = target.searchParams.get("open");
  event.waitUntil(
    (async () => {
      if (open) {
        await caches
          .open("open-from")
          .then((cache) => cache.put("/open-from", new Response(JSON.stringify({ open, at: Date.now() }))))
          .catch(() => undefined);
      }
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const client = list.find((one) => new URL(one.url).origin === target.origin && "focus" in one);
      if (!client) return self.clients.openWindow(target.href);
      if (open) client.postMessage({ type: "open", open });
      return client.focus();
    })(),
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
