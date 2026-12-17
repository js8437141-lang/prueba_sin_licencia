// Service worker de Chronos · Puerta: deja la app guardada en el celular para que abra SIN internet.
// Si cambiás index.html, subí la nueva versión y cambiá este número para que los celulares se actualicen.
const VERSION = "chronos-puerta-v1";
const ARCHIVOS = ["./", "./index.html", "./manifest.json", "./jsQR.js", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(ARCHIVOS); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;   // los pedidos al Apps Script no se tocan
  const esPagina = req.mode === "navigate" || /\/(index\.html)?$/.test(url.pathname);
  if (esPagina) {   // red primero (con 3 s de espera máxima, por si hay señal pero no anda) y si no, la copia guardada
    e.respondWith(new Promise(function (ok) {
      const t = setTimeout(function () { caches.match("./index.html").then(function (r) { if (r) ok(r); }); }, 3000);
      fetch(req).then(function (r) {
        clearTimeout(t);
        const copia = r.clone(); caches.open(VERSION).then(function (c) { c.put("./index.html", copia); });
        ok(r);
      }).catch(function () { clearTimeout(t); caches.match("./index.html").then(function (r) { ok(r || Response.error()); }); });
    }));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (r) { return r || fetch(req); }));
});
