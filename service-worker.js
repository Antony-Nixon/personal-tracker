const CACHE_NAME = "daymark-shell-v5";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./dashboard.css",
  "./brand.css",
  "./config.js",
  "./recurrence.js",
  "./app.js",
  "./manifest.json",
  "./icons/daymark.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put("./index.html", copy));
          return res;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener("push", event => {
  let data = { title: "Daymark", body: "You have an update.", url: "./" };
  try { data = event.data.json(); } catch {}
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      tag: data.tag || "daymark",
      renotify: true,
      data: { url: data.url || "./" }
    })
  );
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    const target = new URL(event.notification.data?.url || "./", scope);
    if (target.origin !== scope.origin || !target.pathname.startsWith(scope.pathname)) {
      target.href = scope.href;
    }

    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    const appWindow = windows.find(client => {
      try {
        const url = new URL(client.url);
        return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
      } catch {
        return false;
      }
    });

    if (appWindow) {
      if (appWindow.url !== target.href && "navigate" in appWindow) {
        await appWindow.navigate(target.href);
      }
      if ("focus" in appWindow) return appWindow.focus();
    }
    if (clients.openWindow) return clients.openWindow(target.href);
  })());
});
