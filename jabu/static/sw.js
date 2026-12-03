// Jabu service worker: app shell offline. Network first (fresh on every deploy), cache as fallback.
// The API is never cached here; the page keeps its own copy of the data and a write queue.
const CACHE = "jabu-v4";
const SHELL = ["/", "/static/app.css", "/static/app.js", "/static/vendor/uPlot.iife.min.js",
  "/static/vendor/uPlot.min.css", "/static/vendor/inter-var-latin.woff2", "/static/icons/icon.svg", "/static/icons/berries.svg", "/manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { credentials: "same-origin" })))).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  const key = e.request.mode === "navigate" ? "/" : e.request;
  e.respondWith((async () => {
    try {
      const r = await fetch(e.request);
      // only cache real answers from the app, never a login redirect
      if (r.ok && r.type === "basic" && !r.redirected) (await caches.open(CACHE)).put(key, r.clone());
      return r;
    } catch {
      const hit = await caches.match(key);
      return hit || Response.error();
    }
  })());
});
