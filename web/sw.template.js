/**
 * sw.js — Service worker of the sobelpdf web app (generated from
 * web/sw.template.js by vite.web.config.ts, which fills in the version and the
 * list of hashed files).
 *
 * - Install: precache the app shell (HTML, JS, CSS, pdf.js worker, icons), so
 *   the reader opens offline.
 * - Pages (navigations): network first, falling back to the cached shell, so a
 *   new release is picked up on the next visit while offline still works.
 * - Other same-origin files (pdf.js cmaps and fonts, the AI voice's WASM and
 *   bundles): cache first, stored the first time they are fetched.
 * - Cross-origin requests (PDF links, the voice model download) are left alone:
 *   the browser and transformers.js handle their own caching.
 *
 * No analytics, no background sync, nothing leaves the device.
 */
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const SHELL = `sobelpdf-shell-${VERSION}`;
const RUNTIME = 'sobelpdf-runtime';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('sobelpdf-shell-') && key !== SHELL) await caches.delete(key);
    }
    // Hashed bundles of old releases are no longer referenced: drop them.
    const runtime = await caches.open(RUNTIME);
    const keep = new Set(PRECACHE.map((p) => new URL(p, self.registration.scope).href));
    for (const req of await runtime.keys()) {
      const path = new URL(req.url).pathname;
      if (/\/assets\//.test(path) && !keep.has(req.url) && !/(ort-wasm|kokoro|transformers|onnx)/i.test(path)) {
        await runtime.delete(req);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(req);
      } catch {
        const shell = await caches.open(SHELL);
        return (await shell.match('./')) ?? Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: false });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      void caches.open(RUNTIME).then((c) => c.put(req, copy));
    }
    return res;
  })());
});
