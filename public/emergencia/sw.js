// Service worker de Chronos · Puerta: deja la app guardada en el celular para que abra SIN internet.
// Si cambiás index.html, subí la nueva versión y cambiá este número para que los celulares se actualicen.
const VERSION = "chronos-puerta-v7";

/* ====== Sincronización en segundo plano (funciona con la app cerrada) ======
   La app copia la sesión y la cola de ingresos pendientes a IndexedDB. Cuando hay red, el navegador dispara
   el evento "sync" aunque la app no esté abierta, y acá se envían los pendientes al servidor.
   Nota: Background Sync lo soporta Chrome/Edge/Samsung Internet en Android (no Safari/iOS). */
const DB_N = "chronos-puerta", DB_S = "kv";
function idb() {
  return new Promise(function (ok, ko) {
    const r = indexedDB.open(DB_N, 1);
    r.onupgradeneeded = function () { r.result.createObjectStore(DB_S); };
    r.onsuccess = function () { ok(r.result); }; r.onerror = function () { ko(r.error); };
  });
}
function kvGet(k) {
  return idb().then(function (db) {
    return new Promise(function (ok, ko) { const q = db.transaction(DB_S).objectStore(DB_S).get(k); q.onsuccess = function () { ok(q.result); }; q.onerror = function () { ko(q.error); }; });
  });
}
function aplicarHechos(ids, conf) {   // en una sola transacción: saca de la cola lo enviado, lo anota en "hechos" y guarda conflictos
  return idb().then(function (db) {
    return new Promise(function (ok, ko) {
      const tx = db.transaction(DB_S, "readwrite"), s = tx.objectStore(DB_S), m = {};
      ids.forEach(function (i) { m[i] = 1; });
      s.get("cola").onsuccess = function (e) { s.put((e.target.result || []).filter(function (it) { return !m[it.id]; }), "cola"); };
      s.get("hechos").onsuccess = function (e) { s.put((e.target.result || []).concat(ids).slice(-3000), "hechos"); };
      if (conf.length) s.get("conf").onsuccess = function (e) { s.put((e.target.result || []).concat(conf), "conf"); };
      tx.oncomplete = ok; tx.onerror = tx.onabort = function () { ko(tx.error); };
    });
  });
}
function avisar(titulo, cuerpo) {
  return self.registration.showNotification(titulo, { body: cuerpo, tag: "chronos-sync", icon: "icon-192.png" }).catch(function () {});
}
function avisarClientes() {
  return self.clients.matchAll({ includeUncontrolled: true }).then(function (cs) { cs.forEach(function (c) { c.postMessage({ tipo: "chronos-hechos" }); }); });
}
const ERR_NEGOCIO = /sesi[oó]n|permiso|vencid|desactivad|no tiene acceso|funci[oó]n no permitida/i;
function sincronizarFondo() {
  let total = 0, conflictos = 0;
  const vuelta = function (n) {
    return Promise.all([kvGet("cfg"), kvGet("cola")]).then(function (r) {
      const cfg = r[0], cola = r[1] || [];
      if (!cfg || !cfg.api || !cfg.tok || !cola.length) return;
      if (n > 30) throw new Error("reintentar");
      const lote = cola.slice(0, 300);
      return fetch(cfg.api, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ fn: "emergenciaSincronizar", args: [cfg.tok, lote] }), redirect: "follow" })
        .then(function (res) { return res.text(); })
        .then(function (t) { try { return JSON.parse(t); } catch (e) { throw new Error("Respuesta no JSON"); } })
        .then(function (j) {
          if (!j || !j.ok) {
            const msg = (j && j.error) || "Error del servidor";
            if (ERR_NEGOCIO.test(msg)) return avisar("Chronos · Puerta", "Hay ingresos sin sincronizar. Abrí la app e ingresá de nuevo (" + msg + ").");
            throw new Error(msg);   // error transitorio: el navegador reintenta solo
          }
          const hechos = [], conf = [];
          j.d.resultados.forEach(function (x) {
            if (x.estado !== "err") hechos.push(x.id);
            if (x.estado === "conflicto" || x.estado === "nf" || x.estado === "cerrado") conf.push(x);
          });
          if (!hechos.length) throw new Error("sin progreso");
          total += hechos.length; conflictos += conf.length;
          return aplicarHechos(hechos, conf).then(function () { return avisarClientes(); }).then(function () { return vuelta(n + 1); });
        });
    });
  };
  return vuelta(0).then(function () {
    if (conflictos) return avisar("Chronos · Puerta", conflictos + " ingreso(s) con conflicto. Abrí la app para verlos.");
  });
}
self.addEventListener("sync", function (e) {
  if (e.tag === "chronos-sync") e.waitUntil(sincronizarFondo());   // si falla, la promesa rechazada hace que el navegador reintente
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (cs) { return cs.length ? cs[0].focus() : self.clients.openWindow("./index.html"); }));
});
const ARCHIVOS = ["./", "./index.html", "./manifest.json", "./jsQR.js", "./qrgen.js", "./red-local.js", "./icon-192.png", "./icon-512.png"];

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
