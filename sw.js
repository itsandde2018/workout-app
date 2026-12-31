// Service worker: offline cache for app shell + images.
const VERSION = "wk-v7";
const NO_GIF = new Set(["lateral-raise", "incline-curl", "goblet-squat"]);
const IMAGES = [
  "bench-press", "incline-press", "shoulder-press", "lateral-raise", "triceps-pushdown",
  "lat-pulldown", "close-grip-pulldown", "high-row", "bicep-curl", "hammer-curl",
  "goblet-squat", "sumo-squat", "deadlift", "cable-crunch", "dumbbell-crunch", "incline-curl",
].map((n) => `images/${n}.${NO_GIF.has(n) ? "jpg" : "gif"}`);
const SHELL = [
  "./", "index.html", "styles.css", "app.js", "data.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(VERSION).then(async (c) => {
      await c.addAll(SHELL);
      // images are optional: don't fail install if one is missing
      await Promise.all(IMAGES.map((u) => c.add(u).catch(() => {})));
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const isFont = url.hostname.includes("fonts.googleapis.com") || url.hostname.includes("fonts.gstatic.com");
  if (url.origin !== location.origin && !isFont) return;

  // app code: network-first so updates show up; fall back to cache offline
  const isCode = url.origin === location.origin && /\.(html|js|css|webmanifest)$|\/$/.test(url.pathname);
  if (isCode) {
    e.respondWith(
      fetch(req, { cache: "no-cache" }).then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); return res; })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match("index.html")))
    );
    return;
  }
  // images + fonts: cache-first
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok || res.type === "opaque") { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }))
  );
});
