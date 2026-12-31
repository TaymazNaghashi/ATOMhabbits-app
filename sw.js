/* Offline support: the app shell is cached; GitHub API calls always go to the network. */
const VERSION = "habits-501240027a";              // stamped by web/tools/publish.py (a hash of the build)
const SHELL = ["./", "index.html", "app.css", "app.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "kit.css", "kit.js", "model.js", "docsync.js", "habitsync.js", "hub.js", "widgets.js", "fonts/inter-latin-wght.woff2", "wall.png", "habitio.js", "icons.json"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.hostname === "api.github.com") return;   // never cache data
  if (url.origin === location.origin) {
    // network first, so a new deploy shows up right away; the cache covers offline
    e.respondWith(fetch(e.request, { cache: "no-cache" }).then((res) => {   // ask the server, not the 10-minute HTTP cache
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }   // never cache a 404 or an error page
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"))));
  }
});
