/* =====================================================================
   RED LOCAL ENTRE CELULARES · el celular del ADMINISTRADOR es el puente
   ---------------------------------------------------------------------
   Sin PC y sin servidor: los celulares de la puerta se enlazan por WebRTC (canal de datos directo, por la Wi-Fi local,
   aunque esa Wi-Fi no tenga internet). El administrador empareja cada celular una sola vez, desde la ventana de escáner:
   él muestra un QR, el celular lo lee y le muestra otro QR de respuesta, que el administrador lee con su cámara.
   No hace falta ningún servidor para ese intercambio (por eso funciona sin internet).

   Con el enlace armado, el celular del administrador hace lo mismo que hacía el nodo de la PC: guarda quién ya ingresó y
   decide cuando dos puertas escanean el mismo pase. La lógica de decisión (hubApi) es la misma de nodo-local/server.js.

   Qué NO puede hacer una página web (y por qué hay pasos manuales):
   · Conectarse sola a una Wi-Fi ni crear un hotspot: eso lo hace el sistema del celular (Wi-Fi guardada, hotspot del administrador).
   · Escuchar conexiones como un servidor: por eso el puente usa WebRTC y no una dirección fija.
   · Reconectarse sola sin internet si el enlace se corta del todo: hace falta repetir el QR (es rápido: botón «Reconectar»).
   ===================================================================== */

/* ---------- Utilidades ---------- */
function rB64(o) { return btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function rUnB64(t) { t = String(t).replace(/-/g, "+").replace(/_/g, "/"); while (t.length % 4) t += "="; return JSON.parse(decodeURIComponent(escape(atob(t)))); }
function rHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); }
function rClon(o) { return o === undefined ? o : JSON.parse(JSON.stringify(o)); }
const rEsHash = function (h) { return /^[0-9a-f]{64}$/.test(String(h || "")); };
const rIdOk = function (s, n) { return String(s || "").replace(/[^A-Za-z0-9]/g, "").slice(0, n || 40); };
const rHoraOk = function (t) { return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(t || "")) ? String(t) : emgAhora(); };
function rQr(texto) { const q = qrcode(0, "M"); q.addData(texto); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }

/* =====================================================================
   1) MOTOR DEL PUENTE (portado de nodo-local/server.js)
   ===================================================================== */
let HUB = null, HUB_P = null, hubT = null;
const HUB_MOTIVOS = { dis: "Pase deshabilitado", aut: "Falta autorización", ina: "Evento no activo", "in": "Ya ingresó", sal: "", ok: "" };
function hubNuevo() { return { quien: Auth.email, seq: 0, eventos: {}, cids: {}, disp: {}, log: [], conflictos: [] }; }
function hubCargar() {
  if (HUB_P) return HUB_P;
  HUB_P = idbAbrir().then(function (db) {
    return new Promise(function (ok) { const q = db.transaction(IDB_S).objectStore(IDB_S).get("hub"); q.onsuccess = function () { ok(q.result || null); }; q.onerror = function () { ok(null); }; });
  }).catch(function () { return null; }).then(function (r) {
    HUB = r && r.quien === Auth.email ? r : hubNuevo();
    hubYo(); return HUB;
  });
  return HUB_P;
}
function hubYo() {
  if (!HUB.disp.yo) HUB.disp.yo = { id: "yo", key: "", nombre: nodoNombre(), alta: Date.now(), ult: Date.now(), ingresos: 0, pend: 0, activo: false, revocado: false };
  return HUB.disp.yo;
}
function hubGuardar() {
  if (hubT || !HUB) return;
  hubT = setTimeout(function () {
    hubT = null; if (!HUB) return;
    const cids = Object.keys(HUB.cids);
    if (cids.length > 30000) cids.slice(0, cids.length - 20000).forEach(function (k) { delete HUB.cids[k]; });
    idbAbrir().then(function (db) { db.transaction(IDB_S, "readwrite").objectStore(IDB_S).put(HUB, "hub"); }).catch(function () {});
  }, 700);
}
function hubLog(o) { HUB.log.push(o); if (HUB.log.length > 1500) HUB.log.splice(0, HUB.log.length - 1000); }
function hubBuscar(evId, k, h) {
  const E = HUB.eventos[evId]; if (!E) return null;
  const hq = k === "dni" ? E.dni[h] : h, it = hq ? E.items[hq] : null;
  return it ? { E: E, hq: hq, it: it } : null;
}
function hubTransicion(it) {   // mismo criterio que emgMarcarLocal()
  const c0 = it.c; it.c = it.m ? (c0 === "sal" ? "ok" : "sal") : "in"; return c0 === "sal" ? "salida" : "ingreso";
}
/* modo: "normal" (decide el puente) | "tarde" (el celular ya lo dejó pasar sin poder consultar) | "srv" (ya quedó registrado en el servidor) */
function hubReservar(dev, x, modo) {
  const cid = rIdOk(x.cid, 40), ev = String(x.ev || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  if (!cid || !ev || !rEsHash(x.h)) return { estado: "err", motivo: "Dato inválido" };
  const previo = HUB.cids[cid]; if (previo) return previo;   // reintento del mismo escaneo: misma respuesta
  const f = hubBuscar(ev, x.k === "dni" ? "dni" : "qr", String(x.h).toLowerCase());
  if (!f) return { estado: "nf", motivo: "El puente no tiene ese código" };   // no se memoriza: se reintenta cuando suba el paquete
  const it = f.it, t = rHoraOk(x.t), c0 = it.c; let res;
  if (modo === "srv") {
    if (it.c === "ok" || it.c === "sal") hubTransicion(it); else if (!it.m) it.c = "in";
    it.s = ++HUB.seq; it.t = t; it.p = dev.nombre; res = { estado: "ok", c: it.c, s: it.s };
  } else if (c0 === "ok" || c0 === "sal") {
    const tipo = hubTransicion(it); it.s = ++HUB.seq; it.t = t; it.p = dev.nombre; res = { estado: "ok", c: it.c, tipo: tipo, s: it.s };
  } else {
    const ya = { c: c0, hora: it.t || "", por: it.p || "", motivo: HUB_MOTIVOS[c0] || "No habilitado" };
    if (modo === "tarde" && c0 === "in") {
      res = Object.assign({ estado: "conflicto" }, ya);
      HUB.conflictos.push({ ts: Date.now(), dev: dev.nombre, ev: ev, h: f.hq.slice(0, 10), hora: t, ya: ya.hora, por: ya.por });
      if (HUB.conflictos.length > 300) HUB.conflictos.shift();
    } else res = Object.assign({ estado: "no" }, ya);
  }
  HUB.cids[cid] = res;
  if (res.estado === "ok") dev.ingresos = (dev.ingresos || 0) + 1;
  hubLog({ s: HUB.seq, ts: Date.now(), dev: dev.nombre, ev: ev, h: f.hq, k: x.k === "dni" ? "dni" : "qr", t: t, modo: modo, res: res.estado, c: res.c || c0 });
  hubGuardar();
  return res;
}
/* El celular sube el paquete de "Preparar Puerta". Los códigos que el puente ya movió conservan SU estado. */
function hubCargarPaquete(pk) {
  if (!pk || !Array.isArray(pk.eventos)) throw new Error("Paquete inválido");
  let nuevos = 0, adoptados = 0;
  pk.eventos.forEach(function (ev) {
    const id = String(ev.id || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    if (!id || !Array.isArray(ev.it) || !/^[0-9a-f]{16,64}$/.test(String(ev.salt || ""))) return;
    let E = HUB.eventos[id];
    if (!E || E.salt !== ev.salt) E = HUB.eventos[id] = { nombre: "", salt: ev.salt, gen: 0, items: {}, dni: {} };
    E.nombre = String(ev.nombre || E.nombre || "").slice(0, 80);
    const masNuevo = Number(pk.gen || 0) > (E.gen || 0);
    ev.it.forEach(function (r) {
      const hq = String(r[0] || ""), hd = String(r[1] || ""), c = String(r[2] || "ok");
      if (!rEsHash(hq) || !/^(ok|in|sal|dis|aut|ina)$/.test(c)) return;
      let it = E.items[hq];
      if (!it) { it = E.items[hq] = { d: rEsHash(hd) ? hd : "", c: c, m: r[3] ? 1 : 0, mesa: String(r[4] || "").slice(0, 20), s: 0 }; nuevos++; }
      else if (!it.s && masNuevo) { it.c = c; it.m = r[3] ? 1 : 0; it.mesa = String(r[4] || "").slice(0, 20); adoptados++; }
      else if (it.s && masNuevo && c === "in" && !it.m && it.c === "ok") it.c = "in";
      if (rEsHash(hd)) { it.d = hd; E.dni[hd] = hq; }
    });
    if (masNuevo) E.gen = Number(pk.gen);
  });
  hubGuardar();
  return { nuevos: nuevos, actualizados: adoptados };
}
function hubCambiosDesde(desde) {
  const out = [];
  Object.keys(HUB.eventos).forEach(function (ev) {
    const its = HUB.eventos[ev].items;
    Object.keys(its).forEach(function (h) { const it = its[h]; if (it.s > desde) out.push([ev, h, it.c, it.t || "", it.p || "", it.s]); });
  });
  out.sort(function (a, b) { return a[5] - b[5]; });
  return out;
}
function hubInfoEventos() {
  return Object.keys(HUB.eventos).map(function (id) {
    const its = HUB.eventos[id].items, ks = Object.keys(its);
    return { id: id, gen: HUB.eventos[id].gen, n: ks.length, ing: ks.filter(function (h) { return its[h].s && (its[h].c === "in" || its[h].c === "sal"); }).length };
  });
}
function hubApi(dev, fn, a) {
  a = a || {};
  try {
    dev.ult = Date.now();
    if (fn === "sync") {
      dev.pend = Math.max(0, Math.min(99999, Number(a.pend) || 0)); dev.activo = !!a.activo;
      if (a.nombre) dev.nombre = String(a.nombre).replace(/[<>&"']/g, "").slice(0, 30);
      return { ok: true, d: { seq: HUB.seq, cambios: hubCambiosDesde(Math.max(0, Number(a.desde) || 0)), srv: Date.now(), nodo: hubYo().nombre, eventos: hubInfoEventos() } };
    }
    if (fn === "cargar") return { ok: true, d: hubCargarPaquete(a.pk && Object.assign({ gen: a.gen }, a.pk)) };
    if (fn === "reservar") return { ok: true, d: hubReservar(dev, a, a.srv ? "srv" : (a.tarde ? "tarde" : "normal")) };
    if (fn === "informar") {
      const its = Array.isArray(a.items) ? a.items.slice(0, 400) : [];
      return { ok: true, d: { resultados: its.map(function (x) { const r = hubReservar(dev, x, x.srv ? "srv" : "tarde"); return Object.assign({ id: rIdOk(x.cid, 40) }, r); }) } };
    }
    throw new Error("Función no permitida");
  } catch (e) { return { ok: false, error: e.message }; }
}
/* El propio celular del administrador consulta al puente sin red: es una llamada local. */
function redHubLocal(fn, args) {
  return (HUB_P || hubCargar()).then(function () {
    const r = hubApi(hubYo(), fn, rClon(args));
    if (!r.ok) throw new Error(r.error);
    return rClon(r.d);
  });
}
function hubTotales() {
  let ing = 0; if (!HUB) return 0;
  Object.keys(HUB.eventos).forEach(function (id) { const its = HUB.eventos[id].items; Object.keys(its).forEach(function (h) { const it = its[h]; if (it.s && (it.c === "in" || it.c === "sal")) ing++; }); });
  return ing;
}

/* =====================================================================
   2) ENLACE WebRTC (canal de datos) con emparejamiento por QR
   ===================================================================== */
const RED = { conns: {}, pend: null, cli: null, ultTxt: "", ultT: 0, temp: null };
const RTC_CFG = { iceServers: [] };   // sin STUN/TURN: solo la red local, no necesita internet

function sdpResumir(sdp) {
  const g = function (re) { const m = re.exec(sdp); return m ? m[1].trim() : ""; };
  const f = g(/a=fingerprint:sha-256 ([0-9A-Fa-f:]+)/), bytes = f.split(":").map(function (h) { return parseInt(h, 16); });
  const c = [];
  sdp.split(/\r?\n/).forEach(function (l) {
    const m = /^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/.exec(l);
    if (m && !/^fe80/i.test(m[1])) c.push([m[1], Number(m[2])]);
  });
  const peso = function (x) { return /^\d+\.\d+\.\d+\.\d+$/.test(x[0]) ? 0 : (/\.local$/i.test(x[0]) ? 1 : 2); };
  c.sort(function (a, b) { return peso(a) - peso(b); });
  return { u: g(/a=ice-ufrag:(\S+)/), p: g(/a=ice-pwd:(\S+)/), f: btoa(String.fromCharCode.apply(null, bytes)), s: g(/a=setup:(\S+)/), c: c.slice(0, 4) };
}
function sdpArmar(r) {
  const hex = atob(r.f).split("").map(function (ch) { return ("0" + ch.charCodeAt(0).toString(16)).slice(-2).toUpperCase(); }).join(":");
  const L = ["v=0", "o=- " + Date.now() + " 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0", "a=msid-semantic: WMS",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0", "a=ice-ufrag:" + r.u, "a=ice-pwd:" + r.p,
    "a=fingerprint:sha-256 " + hex, "a=setup:" + r.s, "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144"];
  r.c.forEach(function (c, i) { L.push("a=candidate:" + (i + 1) + " 1 udp " + (2122260223 - i * 256) + " " + c[0] + " " + c[1] + " typ host generation 0"); });
  return L.join("\r\n") + "\r\n";
}
function esperarIce(pc, ms) {
  return new Promise(function (ok) {
    if (pc.iceGatheringState === "complete") { ok(); return; }
    const fin = function () { clearTimeout(t); pc.removeEventListener("icegatheringstatechange", ch); ok(); };
    const ch = function () { if (pc.iceGatheringState === "complete") fin(); };
    const t = setTimeout(fin, ms || 2500);
    pc.addEventListener("icegatheringstatechange", ch);
  });
}

/* Envío por el canal de datos con trozos (los paquetes grandes superan el tamaño máximo de un mensaje). */
function rEnviar(dc, obj) {
  const s = JSON.stringify(obj), TAM = 16000;
  if (dc.readyState !== "open") return Promise.reject(new Error("sin enlace con el puente"));
  if (s.length <= TAM) { dc.send(s); return Promise.resolve(); }
  const id = rHex(3), n = Math.ceil(s.length / TAM);
  let i = 0;
  return new Promise(function (ok, ko) {
    const paso = function () {
      try {
        while (i < n) {
          if (dc.readyState !== "open") { ko(new Error("sin enlace con el puente")); return; }
          if (dc.bufferedAmount > 1000000) { dc.bufferedAmountLowThreshold = 250000; dc.onbufferedamountlow = function () { dc.onbufferedamountlow = null; paso(); }; return; }
          dc.send(JSON.stringify({ _c: id, i: i, n: n, p: s.slice(i * TAM, (i + 1) * TAM) })); i++;
        }
        ok();
      } catch (e) { ko(e); }
    };
    paso();
  });
}
function rRecibir(conn, data, cb) {
  let m; try { m = JSON.parse(data); } catch (e) { return; }
  if (m && m._c) {
    const q = conn.partes[m._c] || (conn.partes[m._c] = { n: m.n, a: [], k: 0 });
    if (q.a[m.i] === undefined) { q.a[m.i] = m.p; q.k++; }
    if (q.k < q.n) return;
    delete conn.partes[m._c];
    try { m = JSON.parse(q.a.join("")); } catch (e) { return; }
  }
  cb(m);
}

/* ---------- Lado del ADMINISTRADOR: ofrece el enlace y recibe la respuesta ---------- */
function redOfrecer(reconectarId) {
  if (!HUB) { toast("Primero activá este celular como puente."); return Promise.resolve(); }
  if (typeof RTCPeerConnection !== "function") { toast("Este navegador no permite el enlace entre celulares."); return Promise.resolve(); }
  redCancelar(true);
  const pc = new RTCPeerConnection(RTC_CFG), dc = pc.createDataChannel("chronos", { ordered: true });
  const conn = { pc: pc, dc: dc, partes: {}, dev: null, nuevo: !reconectarId, d: reconectarId || "" };
  RED.pend = conn; redHubDC(conn);
  return pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () { return esperarIce(pc, 2500); }).then(function () {
    const r = sdpResumir(pc.localDescription.sdp);
    if (!r.c.length) { redCancelar(); toast("Este celular no ve ninguna red. Conectalo a la Wi-Fi (o activá su hotspot) y probá de nuevo."); return; }
    const txt = "CHRONOSP2P|O|" + (reconectarId || "") + "|" + rB64(r);
    redMostrarQr(txt, reconectarId
      ? "Mostrale este QR al celular «" + ((HUB.disp[reconectarId] || {}).nombre || "") + "». Cuando lo lea, te muestra otro QR: cerrá este menú (✕) y escanealo con la cámara."
      : "Paso 1 de 2 · Mostrale este QR al celular que querés emparejar (con la cámara de ESE celular). Cuando lo lea, te muestra otro QR: cerrá este menú (✕) y escanealo con la cámara de este celular.");
    conn.exp = setTimeout(function () { if (RED.pend === conn && !conn.dev) { redCancelar(); toast("El QR venció. Tocá de nuevo para generar otro."); } }, 180000);
  }).catch(function (x) { redCancelar(); toast("No se pudo preparar el enlace: " + (x && x.message)); });
}
function redRecibirRespuesta(txt) {
  const p = String(txt).split("|"), conn = RED.pend;
  if (!conn || conn.dev) { toast("No hay un emparejamiento en curso. Tocá «Emparejar un celular» primero."); return; }
  let r; try { r = rUnB64(p[2]); } catch (e) { toast("El QR de respuesta no es válido."); return; }
  toast("Conectando con el celular…");
  conn.pc.setRemoteDescription({ type: "answer", sdp: sdpArmar(r) }).then(function () {
    conn.lim = setTimeout(function () {
      if (RED.pend === conn && !conn.dev) { redCancelar(); toast("No se pudo conectar. Revisá que los dos celulares estén en la misma Wi-Fi (y que la red no aísle a los dispositivos)."); }
    }, 15000);
  }).catch(function () { redCancelar(); toast("No se pudo usar ese QR. Generá uno nuevo."); });
}
function redHubDC(conn) {
  conn.dc.onmessage = function (e) {
    rRecibir(conn, e.data, function (m) {
      if (m.t === "hola") return redHola(conn, m);
      if (m.t === "rpc" && conn.dev && conn.dev.revocado) {
        rEnviar(conn.dc, { t: "res", i: m.i, ok: false, error: "Dispositivo no emparejado" }).catch(function () {});
      } else if (m.t === "rpc" && conn.dev) {
        const r = hubApi(conn.dev, String(m.fn || ""), m.args);
        rEnviar(conn.dc, Object.assign({ t: "res", i: m.i }, r.ok ? { ok: true, d: r.d } : { ok: false, error: r.error })).catch(function () {});
        if (m.fn === "informar" || m.fn === "reservar") redPintar();
      } else if (m.t === "rpc") rEnviar(conn.dc, { t: "res", i: m.i, ok: false, error: "Dispositivo no emparejado" }).catch(function () {});
    });
  };
  conn.dc.onclose = function () { redConexionCaida(conn); };
  conn.pc.onconnectionstatechange = function () { if (/failed|closed/.test(conn.pc.connectionState)) redConexionCaida(conn); };
}
function redHola(conn, m) {
  const no = function (t) { rEnviar(conn.dc, { t: "no", error: t }).catch(function () {}); setTimeout(function () { try { conn.pc.close(); } catch (e) {} }, 300); };
  let dev = null;
  if (m.d && m.k) {
    dev = HUB.disp[rIdOk(m.d, 24)];
    if (!dev || dev.revocado || dev.key !== String(m.k) || (conn.d && conn.d !== dev.id)) return no("Dispositivo no emparejado");
  } else if (conn.nuevo && conn.d === "") {
    const id = rHex(9), nombre = String(m.nombre || "Celular").replace(/[<>&"']/g, "").trim().slice(0, 30) || "Celular";
    dev = HUB.disp[id] = { id: id, key: rHex(24), nombre: nombre, alta: Date.now(), ult: Date.now(), ingresos: 0, pend: 0, activo: false, revocado: false };
  } else return no("Dispositivo no emparejado");
  const viejo = RED.conns[dev.id]; if (viejo && viejo !== conn) { try { viejo.pc.close(); } catch (e) {} }
  conn.dev = dev; RED.conns[dev.id] = conn; dev.ult = Date.now();
  clearTimeout(conn.exp); clearTimeout(conn.lim);
  if (RED.pend === conn) { RED.pend = null; redOcultarQr(); }
  hubGuardar();
  rEnviar(conn.dc, { t: "ok", d: dev.id, k: dev.key, nodo: hubYo().nombre }).catch(function () {});
  toast("✔ " + dev.nombre + " conectado a la red de la puerta.");
  redPintar(); nodoPintar();
}
function redConexionCaida(conn) {
  clearTimeout(conn.exp); clearTimeout(conn.lim);
  if (conn.dev && RED.conns[conn.dev.id] === conn) { delete RED.conns[conn.dev.id]; toast("⚠ " + conn.dev.nombre + " perdió el enlace. Podés tocar «Reconectar» en la lista."); redPintar(); nodoPintar(); }
  if (RED.pend === conn && !conn.dev) { RED.pend = null; redOcultarQr(); }
}
function redConectado(id) { const c = RED.conns[id]; return !!(c && c.dc && c.dc.readyState === "open"); }
function redCancelar(silencio) {
  if (RED.pend) { clearTimeout(RED.pend.exp); clearTimeout(RED.pend.lim); const c = RED.pend; RED.pend = null; try { c.pc.close(); } catch (e) {} }
  if (RED.temp) { try { RED.temp.pc.close(); } catch (e) {} RED.temp = null; }
  redOcultarQr();
}

/* ---------- Lado del CELULAR DE PUERTA: lee la oferta y muestra su respuesta ---------- */
function redResponder(txt) {
  const p = String(txt).split("|");
  if (typeof RTCPeerConnection !== "function") { toast("Este navegador no permite el enlace entre celulares."); return; }
  if (NODO && NODO.tipo === "hub") { toast("Este celular es el puente: el QR de emparejar se lee desde el celular de la puerta."); return; }
  if (NODO && !NODO.tipo) { toast("Este celular está emparejado con un nodo de PC. Desemparejalo primero."); return; }
  const d = p[2] || ""; let r; try { r = rUnB64(p[3]); } catch (e) { toast("El QR de emparejamiento no es válido."); return; }
  if (txt === RED.ultTxt && Date.now() - RED.ultT < 20000) return;   // la cámara lee el mismo QR varias veces seguidas
  if (d) {
    if (!NODO) { toast("Ese QR es para reconectar un celular ya emparejado. Pedile al administrador «Emparejar un celular»."); return; }
    if (NODO.d !== d) { toast("Ese QR es para otro celular."); return; }
  } else if (NODO && !confirm("Este celular ya está emparejado. ¿Emparejarlo de nuevo con este administrador?")) return;
  RED.ultTxt = txt; RED.ultT = Date.now();
  redCancelar(true);
  if (RED.cli) { try { RED.cli.pc.close(); } catch (e) {} RED.cli = null; }
  const pc = new RTCPeerConnection(RTC_CFG), conn = { pc: pc, dc: null, partes: {}, rpc: {}, nuevo: !d, listo: false };
  RED.temp = conn;
  pc.ondatachannel = function (e) { conn.dc = e.channel; redClienteDC(conn, d); };
  pc.setRemoteDescription({ type: "offer", sdp: sdpArmar(r) }).then(function () { return pc.createAnswer(); })
    .then(function (a) { return pc.setLocalDescription(a); }).then(function () { return esperarIce(pc, 2500); }).then(function () {
      const ra = sdpResumir(pc.localDescription.sdp);
      if (!ra.c.length) { redCancelar(); toast("Este celular no ve ninguna red. Conectalo a la Wi-Fi del administrador y probá de nuevo."); return; }
      redMostrarQr("CHRONOSP2P|A|" + rB64(ra), "Paso 2 de 2 · Mostrale este QR al administrador (lo lee con su cámara). No cierres esta pantalla.");
      conn.lim = setTimeout(function () { if (RED.temp === conn && !conn.listo) { redCancelar(); toast("No se pudo conectar. Revisá que los dos celulares estén en la misma Wi-Fi."); } }, 90000);
    }).catch(function (x) { RED.ultTxt = ""; redCancelar(); toast("No se pudo preparar la respuesta: " + (x && x.message)); });
  pc.onconnectionstatechange = function () { if (/failed|closed/.test(pc.connectionState)) redClienteCaido(conn); };
}
function redClienteDC(conn, d) {
  const hola = function () {
    if (conn.hola) return; conn.hola = true;
    rEnviar(conn.dc, { t: "hola", nuevo: conn.nuevo ? 1 : 0, nombre: nodoNombre(), d: !conn.nuevo && NODO ? NODO.d : "", k: !conn.nuevo && NODO ? NODO.k : "" }).catch(function () {});
  };
  conn.dc.onopen = hola;
  if (conn.dc.readyState === "open") hola();   // el canal puede llegar ya abierto
  conn.dc.onclose = function () { redClienteCaido(conn); };
  conn.dc.onmessage = function (e) {
    rRecibir(conn, e.data, function (m) {
      if (m.t === "ok") {
        clearTimeout(conn.lim); conn.listo = true; RED.cli = conn; RED.temp = null; redOcultarQr();
        ls(NODO_NOM_KEY, nodoNombre());
        if (conn.nuevo || !NODO || NODO.d !== m.d) NODO = { tipo: "p2p", d: m.d, k: m.k, nodo: m.nodo || "Administrador", seq: 0, gen: 0, pi: [] };
        else NODO.nodo = m.nodo || NODO.nodo;
        nodoGuardar(); nodoFallos = 0; nodoEstado = "ok"; nodoIniciar(); nodoPintar(); menuCerrar(); setTimeout(nodoSync, 100);
        toast("✔ Enlazado con " + NODO.nodo + ".");
      } else if (m.t === "no") {
        redCancelar();
        if (/no emparejado/i.test(m.error || "")) nodoOlvidar("El administrador no reconoce este celular. Hay que emparejarlo de nuevo."); else toast(m.error || "El administrador rechazó el enlace.");
      } else if (m.t === "res" && conn.rpc[m.i]) {
        const q = conn.rpc[m.i]; delete conn.rpc[m.i]; clearTimeout(q.t);
        if (m.ok) q.ok(m.d); else q.ko(new Error(m.error || "Error del puente"));
      }
    });
  };
}
function redClienteCaido(conn) {
  Object.keys(conn.rpc || {}).forEach(function (i) { const q = conn.rpc[i]; delete conn.rpc[i]; clearTimeout(q.t); q.ko(new Error("sin enlace con el puente")); });
  if (RED.cli === conn) { RED.cli = null; nodoEstado = "perdido"; toast("⚠ Se perdió el enlace con el administrador. Este celular sigue validando solo; pedile que toque «Reconectar»."); nodoPintar(); }
}
/* Llamada al puente desde un celular de puerta (misma forma que la llamada HTTPS del nodo de PC). */
function redLlamar(fn, args, ms) {
  const c = RED.cli;
  if (!c || !c.dc || c.dc.readyState !== "open") return Promise.reject(new Error("sin enlace con el puente"));
  const i = rHex(4);
  return new Promise(function (ok, ko) {
    c.rpc[i] = { ok: ok, ko: ko, t: setTimeout(function () { delete c.rpc[i]; ko(new Error("__tiempo__")); }, ms || 2500) };
    rEnviar(c.dc, { t: "rpc", i: i, fn: fn, args: args || {} }).catch(function (e) { const q = c.rpc[i]; if (q) { delete c.rpc[i]; clearTimeout(q.t); q.ko(e); } });
  });
}

/* =====================================================================
   3) Pantalla (bloque «Red local de la puerta» de la ventana de escáner)
   ===================================================================== */
function menuAbrir() { $("#menu").classList.remove("hide"); redPintar(); nodoPintar(); }
function menuCerrar() { $("#menu").classList.add("hide"); }
function redMostrarQr(txt, ayuda) {
  menuAbrir();
  $("#red-qr").innerHTML = rQr(txt); $("#red-qr-t").textContent = ayuda; $("#red-qr-b").classList.remove("hide");
}
function redOcultarQr() { const b = $("#red-qr-b"); if (b) { b.classList.add("hide"); $("#red-qr").innerHTML = ""; } }

function redPintar() {
  const lista = $("#red-lista"); if (!lista) return;
  if (!HUB || !NODO || NODO.tipo !== "hub") { lista.innerHTML = ""; return; }
  const ids = Object.keys(HUB.disp).filter(function (id) { return id !== "yo" && !HUB.disp[id].revocado; });
  lista.innerHTML = ids.map(function (id) {
    const d = HUB.disp[id], on = redConectado(id);
    return '<div class="dev"><div><b>' + esc(d.nombre) + '</b> <span class="chip ' + (on ? "on" : "off") + '">' + (on ? "Conectado" : "Sin enlace") + '</span>' + (d.activo ? ' <span class="chip mid">Emergencia</span>' : "") +
      '<div class="nota" style="margin:2px 0 0">' + d.ingresos + " ingresos" + (d.pend ? " · " + d.pend + " pendientes" : "") + "</div></div>" +
      '<div class="acc">' + (on ? "" : '<button class="sec mini" data-rec="' + id + '" type="button">Reconectar</button>') + '<button class="sec mini" data-del="' + id + '" type="button">Quitar</button></div></div>';
  }).join("") || '<p class="nota">Todavía no hay celulares emparejados.</p>';
  const cf = HUB.conflictos.length;
  $("#red-conf").classList.toggle("hide", !cf);
  $("#red-conf").textContent = cf ? "⚠ " + cf + " ingreso(s) repetido(s) por puertas que no se veían entre sí. El detalle se ve en la planilla al sincronizar." : "";
}
function redActivarPuente() {
  if (Auth.rol !== "admin") { toast("Solo el administrador puede ser el puente."); return; }
  if (NODO) { toast("Este celular ya está emparejado con otro nodo."); return; }
  hubCargar().then(function () {
    hubYo().nombre = nodoNombre(); hubGuardar();
    NODO = { tipo: "hub", d: "yo", k: "", nodo: nodoNombre(), seq: 0, gen: 0, pi: [] };
    nodoGuardar(); nodoEstado = "ok"; nodoIniciar(); nodoPintar();
    toast("Este celular es ahora el puente de la puerta.");
  });
}
function redDejarPuente() {
  if (!confirm("Los celulares emparejados dejan de ver el puente y deciden cada uno solo con sus datos. ¿Dejar de ser el puente?")) return;
  redCerrarTodo(); nodoOlvidar("Este celular ya no es el puente."); redPintar();
}
function redCerrarTodo() {
  redCancelar();
  Object.keys(RED.conns).forEach(function (id) { try { RED.conns[id].pc.close(); } catch (e) {} }); RED.conns = {};
  if (RED.cli) { try { RED.cli.pc.close(); } catch (e) {} RED.cli = null; }
}
/* Cierre de turno / salir: se vacía lo que sabe el puente (se conservan los celulares emparejados al cerrar turno). */
function redTurnoNuevo(todo) {
  if (!HUB) { if (todo) idbAbrir().then(function (db) { db.transaction(IDB_S, "readwrite").objectStore(IDB_S).delete("hub"); }).catch(function () {}); return; }
  if (todo) { redCerrarTodo(); HUB = null; HUB_P = null; clearTimeout(hubT); hubT = null; idbAbrir().then(function (db) { db.transaction(IDB_S, "readwrite").objectStore(IDB_S).delete("hub"); }).catch(function () {}); return; }
  HUB.seq = 0; HUB.eventos = {}; HUB.cids = {}; HUB.log = []; HUB.conflictos = [];
  Object.keys(HUB.disp).forEach(function (id) { HUB.disp[id].ingresos = 0; });
  hubGuardar(); redPintar();
}

/* Se llama una vez al entrar a la pantalla de Puerta. */
let redListo = false;
function redIniciarUI() {
  if (redListo) return; redListo = true;
  $("#menu-btn").addEventListener("click", menuAbrir);
  $("#menu-cerrar").addEventListener("click", menuCerrar);
  $("#menu-x").addEventListener("click", menuCerrar);
  $("#red-puente").addEventListener("click", redActivarPuente);
  $("#red-emp").addEventListener("click", function () { redOfrecer(""); });
  $("#red-dejar").addEventListener("click", redDejarPuente);
  $("#red-qr-x").addEventListener("click", function () { redCancelar(); });
  $("#red-lista").addEventListener("click", function (e) {
    const r = e.target.closest("[data-rec]"), q = e.target.closest("[data-del]");
    if (r) redOfrecer(r.dataset.rec);
    if (q && HUB && HUB.disp[q.dataset.del] && confirm("¿Quitar «" + HUB.disp[q.dataset.del].nombre + "» de la red de la puerta? Va a necesitar emparejarse de nuevo.")) {
      HUB.disp[q.dataset.del].revocado = true; const c = RED.conns[q.dataset.del]; if (c) { rEnviar(c.dc, { t: "no", error: "Dispositivo no emparejado" }).catch(function () {}); setTimeout(function () { try { c.pc.close(); } catch (e) {} }, 300); }
      hubGuardar(); redPintar(); nodoPintar();
    }
  });
  setInterval(function () { if (NODO && NODO.tipo === "hub") { redPintar(); nodoPintar(); } }, 3000);
}
/* QR leído por la cámara (o pegado en el campo de código). */
function redTexto(txt) {
  txt = String(txt || "").trim();
  if (/^CHRONOSP2P\|O\|/.test(txt)) return redResponder(txt);
  if (/^CHRONOSP2P\|A\|/.test(txt)) { if (txt === RED.ultTxt && Date.now() - RED.ultT < 20000) return; RED.ultTxt = txt; RED.ultT = Date.now(); return redRecibirRespuesta(txt); }
  toast("Ese código de red local no es válido.");
}
