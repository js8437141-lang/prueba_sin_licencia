// CHRONOS — sistema único: sin licencias. Muestra el Apps Script dentro de un iframe con link fijo.
//   /admin              -> ?admin=true
//   /escaner            -> ?escaner=true
//   /pase/{token}       -> ?pase={token}      (con ?ver=1 solo se mira, sin registrar ingreso)
//   /grupo/{token}      -> ?grupo={token}
//   /egresados/{evento} -> ?egresados={evento}   (el curso se elige en la pantalla)
//   /monitor/{clave}    -> ?monitor=true      (la clave debe coincidir con la celda B12 de la hoja Link)
// Los links viejos con un segmento de más (/admin/{lic}, /pase/{token}/{lic}) siguen funcionando.
// Diagnóstico: agregá ?debug=1 a cualquier link (ej. /admin?debug=1) para ver qué URL se está usando.
//
// NUEVO: las llamadas POST (las que hace la app de la puerta con {fn, args}) se reenvían al Apps Script
// y se devuelve su respuesta JSON. Así se puede pegar https://TU-APP.vercel.app/escaner en la app de la puerta.

// Hoja "Link":  B1 = URL del Apps Script (termina en /exec)  ·  B2 = favicon (opcional)
// Títulos de pestaña (opcionales):  B3 = pase  ·  B4 = pase grupal  ·  B5 = administración  ·  B6 = puerta  ·  B10 = egresados
// Clave del monitor:  B12  (el título de su pestaña es fijo: "Chronos · Monitor")
// La variable de entorno APPS_SCRIPT_URL, si está cargada, tiene prioridad sobre B1.
const SHEET_ID = "13_8cDCsEH9KxYBGxD-xry_ejXEt1Ez6-iqRxlCJYn80";
const HOJA = "Link";
const FAVICON_DEFECTO = "https://cdn-icons-png.flaticon.com/128/7436/7436980.png";

// Se usan si la celda está vacía
const TITULOS = { pase: "Pase", grupo: "Pase grupal", admin: "Chronos · Administración", escaner: "Chronos · Puerta", egresados: "Chronos · Egresados", monitor: "Chronos · Monitor" };
const CELDAS_TITULOS = { pase: "B3", grupo: "B4", admin: "B5", escaner: "B6", egresados: "B10" };

let cache = { url: "", icono: "", clave: "", titulos: {}, fuente: "", t: 0 };

// Lee una sola celda de la hoja como texto
async function leerCelda(celda) {
  const u = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(HOJA)}&range=${celda}:${celda}&headers=0`;
  const r = await fetch(u, { redirect: "follow" });
  if (!r.ok) throw new Error("Google respondió " + r.status + " al leer la hoja. Revisá que la planilla esté compartida como 'Cualquier persona con el enlace' (Lector) y que el SHEET_ID sea correcto");
  const crudo = (await r.text()).trim();
  if (/^<(!doctype|html)/i.test(crudo)) {
    throw new Error("Google devolvió una página en vez de datos: la planilla no está compartida públicamente, la pestaña no se llama '" + HOJA + "' o el SHEET_ID no es de una planilla de Google Sheets");
  }
  return crudo.replace(/^"|"$/g, "").replace(/""/g, '"').trim();
}

// Acepta un link https a una imagen o un link para compartir de Drive; si no, usa el ícono por defecto
function normalizarIcono(v) {
  const drive = v.match(/^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{20,})/);
  if (drive) return `https://drive.google.com/thumbnail?id=${drive[1]}&sz=w128`;
  return /^https:\/\/[^\s"<>]+$/i.test(v) ? v : FAVICON_DEFECTO;
}

// URL del sistema, favicon, clave del monitor y títulos (cacheados 60 segundos)
async function obtenerConfig() {
  if (cache.url && Date.now() - cache.t < 60000) return cache;
  const fija = String(process.env.APPS_SCRIPT_URL || "").trim();
  const opcional = (celda) => leerCelda(celda).catch(() => ""); // si falla, la página abre igual
  const modos = Object.keys(CELDAS_TITULOS);
  const [b1, b2, claveMonitor, ...textos] = await Promise.all([
    fija ? fija : leerCelda("B1"),
    opcional("B2"),
    opcional("B12"),
    ...modos.map((m) => opcional(CELDAS_TITULOS[m])),
  ]);
  const titulos = {};
  modos.forEach((m, i) => { titulos[m] = textos[i].slice(0, 80) || TITULOS[m]; });
  titulos.monitor = TITULOS.monitor; // el monitor no lee título de la hoja
  const m = b1.match(/https:\/\/script\.google\.com\/[^",\s]+/);
  if (!m) throw new Error("La celda B1 no tiene una URL de Apps Script (tiene: '" + b1.slice(0, 80) + "')");
  cache = {
    url: m[0],
    icono: normalizarIcono(b2),
    clave: claveMonitor,
    titulos,
    fuente: fija ? "variable de entorno APPS_SCRIPT_URL" : "celda B1 de la hoja Link",
    t: Date.now(),
  };
  return cache;
}

function paginaDebug(res, config, destino) {
  const edad = Math.round((Date.now() - config.t) / 1000);
  const texto = [
    "CHRONOS · diagnóstico",
    "",
    "Fuente de la URL : " + config.fuente,
    "URL base         : " + config.url,
    "Destino final    : " + destino,
    "Ícono            : " + config.icono,
    "Antigüedad caché : " + edad + " s (se renueva a los 60 s)",
    "Títulos          : " + JSON.stringify(config.titulos),
  ].join("\n");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(texto);
}

function paginaIframe(res, destino, titulo, icono) {
  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${titulo.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</title>
  <link rel="icon" id="ico" href="${icono.replace(/&/g, "&amp;")}">
  <style>
    html, body { margin:0; height:100%; overflow:hidden; }
    iframe { width:100%; height:100%; border:0; display:block; }
  </style>
</head>
<body>
  <iframe src="${destino.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" allow="camera *; microphone *; clipboard-write; clipboard-read; fullscreen"></iframe>
  <script>
    // Solo se aceptan mensajes de Google (donde corre el Apps Script).
    window.addEventListener("message", function (e) {
      if (!/^https:[/][/]([a-z0-9-]+[.])*(googleusercontent|google)[.]com$/i.test(e.origin)) return;
      var d = e.data;
      if (!d || d.chronos !== "pestana") return;
      if (typeof d.titulo === "string" && d.titulo.trim()) document.title = d.titulo.trim().slice(0, 80);
      if (typeof d.icono === "string" && /^(https:[/][/]|data:image[/](png|jpeg|webp|gif);base64,)/i.test(d.icono) && d.icono.length < 300000)
        document.getElementById("ico").setAttribute("href", d.icono);
    });
  </script>
</body>
</html>`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(html);
}

// Cabeceras CORS para que la app de la puerta (otro origen) pueda llamar a esta URL
function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

// Reenvía el POST {fn, args} de la app de la puerta al Apps Script y devuelve su JSON
async function reenviarAlAppsScript(req, res) {
  cors(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  try {
    const config = await obtenerConfig();
    let cuerpo = req.body;
    if (Buffer.isBuffer(cuerpo)) cuerpo = cuerpo.toString("utf8");
    else if (typeof cuerpo !== "string") cuerpo = JSON.stringify(cuerpo || {});
    const r = await fetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: cuerpo,
      redirect: "follow",
    });
    const texto = await r.text();
    // Si Apps Script devolvió HTML (error de publicación, permisos, etc.), lo informamos como JSON
    if (/^\s*<(!doctype|html)/i.test(texto)) {
      return res.status(200).send(JSON.stringify({
        ok: false,
        error: "El Apps Script devolvió una página en vez de JSON. Revisá que esté publicado como aplicación web (acceso: Cualquier persona) y que tenga doPost.",
      }));
    }
    return res.status(200).send(texto);
  } catch (err) {
    return res.status(200).send(JSON.stringify({ ok: false, error: err.message }));
  }
}

module.exports = async (req, res) => {
  // Preflight CORS
  if (req.method === "OPTIONS") {
    cors(res);
    return res.status(204).end();
  }
  // Llamadas de la app de la puerta
  if (req.method === "POST") return reenviarAlAppsScript(req, res);

  const modo = String(req.query.modo || "").toLowerCase();
  const token = String(req.query.token || "").trim();

  if (!Object.prototype.hasOwnProperty.call(TITULOS, modo)) return res.status(404).send("No encontrado");

  const esPase = modo === "pase" || modo === "grupo";
  if (esPase && !token) return res.status(400).send("Falta el código del pase");
  if (modo === "egresados" && !token) return res.status(400).send("Falta el código del evento (/egresados/CODIGO)");
  if (modo === "monitor" && !token) return res.status(400).send("Falta la clave (/monitor/CLAVE)");

  let config;
  try {
    config = await obtenerConfig();
  } catch (err) {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(500).send("No se pudo obtener el enlace del sistema.\n\nMotivo: " + err.message);
  }
  const base = config.url;

  // Monitor: la clave de la URL debe coincidir con la celda B12 (corre antes de ?debug=1)
  if (modo === "monitor" && (!config.clave || token !== config.clave)) {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(403).send("Clave incorrecta");
  }

  let destino = esPase ? `${base}?${modo}=${encodeURIComponent(token)}` : `${base}?${modo}=true`;
  if (modo === "pase" && req.query.ver) destino += "&ver=1";
  if (modo === "egresados") destino = `${base}?egresados=${encodeURIComponent(token)}`;   // acá "token" es el código del evento

  if (modo === "monitor") destino = `${base}?monitor=${encodeURIComponent(token)}`;   // el Apps Script recibe la clave y la valida también

  if (req.query.debug) return paginaDebug(res, config, destino);

  return paginaIframe(res, destino, config.titulos[modo], config.icono);
};
