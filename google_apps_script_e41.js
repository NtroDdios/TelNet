// ============================================
// ERB E41 – RECEPCIÓN DE DATOS DEL ESP32 (Código.gs) – V2 (validación)
// Va en el proyecto de Apps Script de la hoja de E41, junto con Resumen.gs e index.html.
//
// Escribe las MISMAS 20 columnas (A–T) que la versión anterior, en la primera pestaña.
// Lo nuevo es que rechaza lo que no venga del ESP32:
//  1. Estructura: debe traer el objeto HG1 con los 19 campos y todos numéricos.
//  2. Rangos: niveles 0–1000 m (999.999 = falla del radar, se guarda igual), presiones
//     -1–100, porcentajes 0–100, alarmas 0/1, alturas 1–20 m, umbrales 0–100 %.
//  3. Frecuencia: el ESP32 manda cada 60 s; se rechaza un envío a menos de 20 s del anterior.
//  4. Clave (opcional): si existe la propiedad del script E41_KEY, el JSON debe traer
//     "k" igual a ella. Defínala SOLO cuando el ESP32 ya mande esa clave (programa V4 o
//     posterior); antes de eso, dejarla vacía.
// Cada rechazo queda en el registro de ejecución con su motivo.
// ============================================

var E41_CAMPOS = [
  // [campo, mínimo, máximo] en el orden de las columnas B–T
  ["nivelTV601", 0, 1000],
  ["nivelTV602", 0, 1000],
  ["nivelTV741", 0, 1000],
  ["presionlinea", -1, 100],
  ["presionlinea2", -1, 100],
  ["porcentajeTV601", 0, 100],
  ["porcentajeTV602", 0, 100],
  ["porcentajeTV741", 0, 100],
  ["alarmaTV601alto", 0, 1],
  ["alarmaTV601bajo", 0, 1],
  ["alarmaTV602alto", 0, 1],
  ["alarmaTV602bajo", 0, 1],
  ["alarmaTV741alto", 0, 1],
  ["alarmaTV741bajo", 0, 1],
  ["configAlturaTV601", 1, 20],
  ["configAlturaTV602", 1, 20],
  ["configAlturaTV741", 1, 20],
  ["configUmbralAlto", 0, 100],
  ["configUmbralBajo", 0, 100],
];
var E41_MIN_SEG_ENTRE_ENVIOS = 20;

function e41Respuesta(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function e41Rechazo(motivo) {
  console.log("Rechazado: " + motivo);
  return e41Respuesta({ result: "error", error: "rechazado" });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents || e.postData.contents.length > 4000) {
      return e41Rechazo("cuerpo vacío o demasiado grande");
    }
    var data = JSON.parse(e.postData.contents);

    var clave = PropertiesService.getScriptProperties().getProperty("E41_KEY");
    if (clave && String(data.k || "") !== clave) return e41Rechazo("clave incorrecta");

    var hg1 = data.HG1;
    if (!hg1 || typeof hg1 !== "object") return e41Rechazo("sin objeto HG1");

    var valores = [];
    for (var i = 0; i < E41_CAMPOS.length; i++) {
      var c = E41_CAMPOS[i];
      var v = hg1[c[0]];
      if (typeof v !== "number" || !isFinite(v)) return e41Rechazo(c[0] + " no es número");
      if (v < c[1] || v > c[2]) return e41Rechazo(c[0] + " fuera de rango: " + v);
      valores.push(v);
    }

    // Frecuencia: un envío aceptado cada E41_MIN_SEG_ENTRE_ENVIOS segundos como máximo
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return e41Rechazo("hoja ocupada");
    try {
      var cache = CacheService.getScriptCache();
      if (cache.get("E41_ULTIMO_ENVIO")) return e41Rechazo("envío demasiado seguido");
      cache.put("E41_ULTIMO_ENVIO", "1", E41_MIN_SEG_ENTRE_ENVIOS);

      // Primera pestaña del libro (la que también lee Resumen.gs)
      var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
      var timestamp = new Date();
      sheet.appendRow([timestamp].concat(valores));

      return e41Respuesta({
        result: "success",
        timestamp: timestamp.toISOString(),
        row: sheet.getLastRow(),
      });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.log("Error: " + error.toString());
    return e41Respuesta({ result: "error", error: "datos no válidos" });
  }
}

// Página para incrustar en Looker (usa index.html del proyecto)
function doGet() {
  return HtmlService.createHtmlOutputFromFile("index")
    .setTitle("Monitoreo Real Time")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

// Función para crear encabezados (ejecutar una sola vez)
function crearEncabezados() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var headers = [
    "Fecha/Hora",
    "Nivel TV601 (m)",
    "Nivel TV602 (m)",
    "Nivel TV741 (m)",
    "Presión L1 (Kg/cm2)",
    "Presión L2 (Kg/cm2)",
    "% TV601",
    "% TV602",
    "% TV741",
    "Alarma TV601 Alto",
    "Alarma TV601 Bajo",
    "Alarma TV602 Alto",
    "Alarma TV602 Bajo",
    "Alarma TV741 Alto",
    "Alarma TV741 Bajo",
    "Config Altura TV601",
    "Config Altura TV602",
    "Config Altura TV741",
    "Config Umbral Alto %",
    "Config Umbral Bajo %",
  ];
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
  sheet.setFrozenRows(1);
}

// Prueba desde el editor: simula un envío válido y uno inválido (no escribe el inválido).
// OJO: el válido SÍ agrega una fila a la hoja; bórrela después si no la quiere.
function probarDoPost() {
  var hg1 = {};
  E41_CAMPOS.forEach(function (c) {
    hg1[c[0]] = c[1];
  });
  hg1.nivelTV601 = 7.6;
  hg1.configAlturaTV601 = 9.4;
  hg1.configAlturaTV602 = 9.4;
  hg1.configAlturaTV741 = 6;
  console.log(doPost({ postData: { contents: JSON.stringify({ HG1: { nivelTV601: "hola" } }) } }).getContent());
  console.log(doPost({ postData: { contents: JSON.stringify({ HG1: hg1 }) } }).getContent());
}
