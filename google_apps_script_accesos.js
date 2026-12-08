/**
 * SISTEMA INTEGRAL EBANO & HISTORIAL DE ACCESOS - V6.2 (seguro)
 * - "DATOS": columnas A-M sin cambios (telemetría, Looker, resúmenes); N-AE con el generador.
 * - Registro de eventos de pozos y uso de GmailApp.
 * - Autenticación del lado del servidor: contraseñas con hash + sal, tokens firmados (HMAC),
 *   control de roles en cada acción y bloqueo por intentos fallidos.
 *
 * CAMBIOS V6.2 (2026-12-08):
 *  1. SUFIJOS_POR_POZO: excepción de D/H por pozo. CORCOVADO 1006: ID 2 = D, ID 5 = H
 *     (verificado en campo). corregirHistorialCorcovado ya se aplicó (48 720 filas).
 *  2. Columnas N-AA: generador completo (arreglo "g2" de la V28.4): corrientes, kW, FP,
 *     batería, aceite, combustible, horas, arranques, modo, Gen Normal, carga.
 *  3. Columnas AB-AE: V, Hz, temperatura y RPM del generador en TODA fila, también ALARMA
 *     (H-K siguen vacías en ALARMA). 32767 = sensor no instalado -> celda vacía.
 *  4. Los títulos de N-AE se ponen solos en la fila 1.
 *
 * ACTUALIZAR: pegue este archivo en Código.gs, guarde y vaya a Implementar > Administrar
 * implementaciones > Editar (lápiz) > Nueva versión (conserva la misma URL del Mega).
 * Los pasos de "DESPLIEGUE" de abajo fueron de la primera instalación de la V6.0 y ya están hechos.
 *
 * CAMBIOS V6.1 CONTRA V6.0 (traídos de la V5.2 del editor):
 *  1. Nombre de pozo normalizado: en pozos dobles, si el Mega ya manda el nombre con D o H
 *     (programas V28.0), se le quita antes de agregar el sufijo. Ya no salen "1006DD" / "1006DH".
 *  2. Filtro de paros falsos: un paro o falla solo se registra como ALARMA y manda correo
 *     cuando se repite en CONFIRMACIONES_ALARMA reportes seguidos.
 *  3. Sufijo de cada variador configurable (SUFIJO_V1 / SUFIJO_V2).
 *  4. El correo de falla de generador incluye la descripción del código.
 *  5. Fecha del correo en hora local (GMT-6).
 *
 * DESPLIEGUE (una sola vez, ya hecho):
 *  1. Pegue este archivo en el editor de Apps Script y guarde.
 *  2. Ejecute manualmente `migrarPasswords` para convertir las contraseñas en texto plano a hash.
 *  3. Implementar > Administrar implementaciones > Editar > Nueva versión (conserva la misma URL).
 *  4. En la hoja de cálculo: Archivo > Compartir > Publicar en la web → deje de publicar la
 *     pestaña "Usuarios" (y "HistorialAccesos" si estuviera publicada).
 *  5. Opcional: defina la propiedad de script DEVICE_KEY y configure los equipos de campo para
 *     enviar {"k": "<DEVICE_KEY>"} en su JSON. Mientras no exista, la telemetría se acepta sin clave.
 */

var destinatariosGlobal =
  "alfredo.netro@deppg.com"; //, alba.garcia@deppg.com, gilberto.martell@deppg.com";

// --- CONFIGURACIÓN DE FILTRO ---
var POZOS_IGNORADOS = [];

// --- CONFIGURACIÓN DE POZOS DOBLES ---
// v1 = variador Modbus ID 2, v2 = variador Modbus ID 5.
// V5.1 usaba v1 -> "H" y v2 -> "D"; se conserva igual para no mezclar el historial de la hoja.
// Si en campo el ID 2 es el pozo "D", intercambie estas dos letras.
var SUFIJO_V1 = "H";
var SUFIJO_V2 = "D";
// Excepciones por pozo: [sufijo de v1 (ID 2), sufijo de v2 (ID 5)].
// CORCOVADO 1006: verificado en campo el 2026-12-08, ID 2 = D (~19.5 Hz), ID 5 = H (~13.2 Hz).
var SUFIJOS_POR_POZO = {
  "CORCOVADO 1006": ["D", "H"],
};

function sufijosPozo(base) {
  return SUFIJOS_POR_POZO[base] || [SUFIJO_V1, SUFIJO_V2];
}

/* Guarda la hora de la primera fila escrita con los sufijos de excepción. Las filas
   anteriores tienen D y H cruzados; corregirHistorialSufijos usa esta hora como corte. */
function marcarInicioSufijos(base, timestampStr) {
  if (!SUFIJOS_POR_POZO[base]) return;
  var props = PropertiesService.getScriptProperties();
  var clave = "sufijos_desde_" + base;
  if (!props.getProperty(clave)) props.setProperty(clave, timestampStr);
}

/* Intercambia D <-> H en la columna de nombre de DATOS para las filas del pozo anteriores
   al corte. Primero se corre en modo prueba (no escribe); para aplicar, cambie
   APLICAR a true, corra una vez y regréselo a false. Sólo se puede aplicar una vez. */
function corregirHistorialCorcovado() {
  var APLICAR = false;
  corregirHistorialSufijos("CORCOVADO 1006", APLICAR);
}

function corregirHistorialSufijos(base, aplicar) {
  var t0 = Date.now();
  var props = PropertiesService.getScriptProperties();
  var corte = props.getProperty("sufijos_desde_" + base);
  if (!corte) {
    console.log("Aún no llega ninguna fila con los sufijos nuevos de " + base + ". Espere el primer reporte del Mega.");
    return;
  }
  var claveHecho = "historial_corregido_" + base;
  var claveEnCurso = "historial_corrigiendo_" + base;
  if (props.getProperty(claveHecho)) {
    console.log("El historial de " + base + " ya se corrigió el " + props.getProperty(claveHecho) + ". No se vuelve a aplicar.");
    return;
  }
  if (props.getProperty(claveEnCurso)) {
    // Una ejecución anterior empezó a escribir y no terminó: no se sabe si la columna quedó
    // cambiada, así que NO se vuelve a intercambiar (lo regresaría). Revisar a mano.
    console.log("ALTO: una corrección empezó el " + props.getProperty(claveEnCurso) +
      " y no confirmó que terminó. Revise en DATOS si las filas viejas de " + base +
      "D ya muestran ~19.5 Hz antes de hacer algo más.");
    return;
  }

  // Hora de corte en milisegundos (las fechas se escriben en ZONA = GMT-6).
  var corteMs = fechaTextoMs(corte);
  var ss = getActiveSpreadsheet();
  var sheet = ss.getSheetByName("DATOS") || ss.getSheets()[0];
  var ultima = sheet.getLastRow();
  if (ultima < 2) return;

  var nombreD = base + "D";
  var nombreH = base + "H";
  var datos = sheet.getRange(2, 1, ultima - 1, 2).getValues(); // A = fecha, B = pozo
  console.log("Leídas " + datos.length + " filas en " + Math.round((Date.now() - t0) / 1000) + " s");

  var cambiosD = 0, cambiosH = 0, otros = {};
  var primerIdx = -1, ultimoIdx = -1, primeraMs = 0, ultimaMs = 0;

  for (var i = 0; i < datos.length; i++) {
    var n = datos[i][1];
    // Primero el nombre (barato); la fecha sólo se revisa en las filas de este pozo.
    if (typeof n !== "string" || n.indexOf(base) !== 0) continue;
    var f = datos[i][0];
    var ms = f instanceof Date ? f.getTime() : fechaTextoMs(String(f));
    if (!(ms < corteMs)) continue;
    if (n === nombreD) { datos[i][1] = nombreH; cambiosD++; }
    else if (n === nombreH) { datos[i][1] = nombreD; cambiosH++; }
    else { otros[n] = (otros[n] || 0) + 1; continue; }
    if (primerIdx < 0) { primerIdx = i; primeraMs = ms; }
    ultimoIdx = i; ultimaMs = ms;
  }

  var fmt = function (ms) { return ms ? Utilities.formatDate(new Date(ms), ZONA, "yyyy-MM-dd HH:mm:ss") : "-"; };
  console.log("Corte: filas anteriores a " + corte);
  console.log(nombreD + " -> " + nombreH + ": " + cambiosD + " filas");
  console.log(nombreH + " -> " + nombreD + ": " + cambiosH + " filas");
  console.log("Rango corregido: " + fmt(primeraMs) + " a " + fmt(ultimaMs));
  if (Object.keys(otros).length) console.log("Otros nombres de " + base + " (no se tocan): " + JSON.stringify(otros));
  console.log("Revisión terminada en " + Math.round((Date.now() - t0) / 1000) + " s");

  if (!aplicar) {
    console.log("MODO PRUEBA: no se escribió nada. Para aplicar, ponga APLICAR = true.");
    return;
  }
  if (primerIdx < 0) {
    console.log("No hay filas que corregir.");
    return;
  }

  // Sólo se reescribe la columna B entre la primera y la última fila cambiada;
  // las filas que lleguen mientras tanto quedan después y no se tocan.
  var nombres = [];
  for (var k = primerIdx; k <= ultimoIdx; k++) nombres.push([datos[k][1]]);

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    props.setProperty(claveEnCurso, Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd HH:mm:ss"));
    sheet.getRange(primerIdx + 2, 2, nombres.length, 1).setValues(nombres);
    SpreadsheetApp.flush();
    props.setProperty(claveHecho, Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd HH:mm:ss"));
    props.deleteProperty(claveEnCurso);
    console.log("APLICADO: " + (cambiosD + cambiosH) + " filas corregidas en " +
      Math.round((Date.now() - t0) / 1000) + " s.");
  } finally {
    lock.releaseLock();
  }
}

/* EBANO 3000EXP: entre fines de sept. 2026 y el 2026-12-08 el Mega (V28.0 / V28.3, copiados
   del Corcovado) calculó Par = I x 24.2 y RPM = F x 1.5. Las de este pozo son siempre
   Par = I x 8.6 y RPM = F x 5.8. Esta función recalcula PAR (D) y RPM (E) de esas filas.
   Cada fila se clasifica por su propio dato: PAR / I ~ 24.2 -> fórmula equivocada;
   ~ 8.6 -> correcta. Las filas que no se pueden medir (I < 0.5 A) toman la clase de la fila
   anterior del pozo. Primero en modo prueba; para aplicar, APLICAR = true una vez.
   Correrla DESPUÉS de que el Mega ya mande la fórmula nueva (V28.4 del 2026-12-08). */
function corregirFormulasEbano3000() {
  var APLICAR = false;
  corregirFormulaPozo("EBANO 3000EXP", 24.2, 8.6, 1.5, 5.8, APLICAR);
}

function corregirFormulaPozo(pozo, parMal, parBien, rpmMal, rpmBien, aplicar) {
  var t0 = Date.now();
  var props = PropertiesService.getScriptProperties();
  var claveHecho = "formula_corregida_" + pozo;
  var claveEnCurso = "formula_corrigiendo_" + pozo;
  if (props.getProperty(claveHecho)) {
    console.log("Las fórmulas de " + pozo + " ya se corrigieron el " + props.getProperty(claveHecho) + ". No se vuelve a aplicar.");
    return;
  }
  if (props.getProperty(claveEnCurso)) {
    console.log("ALTO: una corrección empezó el " + props.getProperty(claveEnCurso) +
      " y no confirmó que terminó. No se vuelve a aplicar: revise a mano el PAR / corriente de " + pozo + ".");
    return;
  }

  var ss = getActiveSpreadsheet();
  var sheet = ss.getSheetByName("DATOS") || ss.getSheets()[0];
  var ultima = sheet.getLastRow();
  if (ultima < 2) return;
  var datos = sheet.getRange(2, 1, ultima - 1, 6).getValues(); // A fecha, B pozo, C tipo, D PAR, E RPM, F I
  console.log("Leídas " + datos.length + " filas en " + Math.round((Date.now() - t0) / 1000) + " s");

  var cerca = function (x, objetivo) { return Math.abs(x - objetivo) <= objetivo * 0.04; };
  var r1 = function (x) { return Math.round(x * 10) / 10; };
  var clase = null; // "mal" | "bien" | null (aún no se sabe)
  var cambios = 0, bien = 0, raras = 0, sinClase = 0;
  var primerIdx = -1, ultimoIdx = -1, primeraF = null, ultimaF = null;
  var ejemplos = [];

  for (var i = 0; i < datos.length; i++) {
    if (String(datos[i][1]).trim() !== pozo) continue;
    var par = datos[i][3], rpm = datos[i][4], I = datos[i][5];
    if (typeof par !== "number" || typeof I !== "number") continue; // filas de ALARMA vacías
    if (I >= 0.5) {
      var k = par / I;
      if (cerca(k, parMal)) clase = "mal";
      else if (cerca(k, parBien)) clase = "bien";
      else { raras++; continue; } // no se toca lo que no cuadra con ninguna fórmula
    }
    if (clase === null) { sinClase++; continue; }
    if (clase === "bien") { bien++; continue; }
    var nuevoPar = r1(I * parBien);
    var nuevoRpm = typeof rpm === "number" ? r1(rpm * rpmBien / rpmMal) : rpm;
    if (ejemplos.length < 3 && I >= 0.5) ejemplos.push(datos[i][0] + ": I " + I + " PAR " + par + "->" + nuevoPar + ", RPM " + rpm + "->" + nuevoRpm);
    datos[i][3] = nuevoPar;
    datos[i][4] = nuevoRpm;
    cambios++;
    if (primerIdx < 0) { primerIdx = i; primeraF = datos[i][0]; }
    ultimoIdx = i; ultimaF = datos[i][0];
  }

  console.log(pozo + ": " + cambios + " filas con la fórmula equivocada (PAR = I x " + parMal + ")");
  console.log("Filas ya correctas (I x " + parBien + "): " + bien + " | no cuadran con ninguna: " + raras + " | sin clasificar al inicio: " + sinClase);
  console.log("Rango a corregir: " + (primeraF || "-") + " a " + (ultimaF || "-"));
  ejemplos.forEach(function (e) { console.log("Ejemplo " + e); });
  console.log("Revisión terminada en " + Math.round((Date.now() - t0) / 1000) + " s");

  if (!aplicar) {
    console.log("MODO PRUEBA: no se escribió nada. Para aplicar, ponga APLICAR = true.");
    return;
  }
  if (primerIdx < 0) {
    console.log("No hay filas que corregir.");
    return;
  }

  // Columnas D:E entre la primera y la última fila cambiada (las demás se reescriben igual).
  var bloque = [];
  for (var j = primerIdx; j <= ultimoIdx; j++) bloque.push([datos[j][3], datos[j][4]]);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    props.setProperty(claveEnCurso, Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd HH:mm:ss"));
    sheet.getRange(primerIdx + 2, 4, bloque.length, 2).setValues(bloque);
    SpreadsheetApp.flush();
    props.setProperty(claveHecho, Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd HH:mm:ss"));
    props.deleteProperty(claveEnCurso);
    console.log("APLICADO: " + cambios + " filas corregidas en " + Math.round((Date.now() - t0) / 1000) + " s.");
  } finally {
    lock.releaseLock();
  }
}

/* "yyyy-MM-dd HH:mm:ss" (hora GMT-6) -> milisegundos; NaN si no tiene ese formato. */
function fechaTextoMs(t) {
  var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(t).trim());
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 6, +m[5], +m[6]);
}

// Reportes seguidos en alarma necesarios para registrar ALARMA y mandar correo.
// Con el Mega reportando cada 2 min, 2 = el correo de paro llega ~2 min después.
var CONFIRMACIONES_ALARMA = 2;

var ZONA = "GMT-6";

var MAPA_FALLAS_GEN = {
  8: "PARO EMERGENCIA (EM STOP)",
  9: "SOBRE VELOCIDAD (OVER SPEED)",
  10: "BAJA VELOCIDAD (UNDER SPEED)",
  11: "PÉRDIDA DE SEÑAL VELOCIDAD",
  12: "SOBRE FRECUENCIA (SHUTDOWN)",
  13: "BAJA FRECUENCIA (SHUTDOWN)",
  14: "SOBRE VOLTAJE GEN (SHUTDOWN)",
  15: "BAJO VOLTAJE GEN (SHUTDOWN)",
  16: "SOBRE CORRIENTE (SHUTDOWN)",
  17: "FALLA EN ARRANQUE (FAILED TO START)",
  18: "ALTA TEMP MOTOR (SHUTDOWN)",
  19: "BAJA PRESIÓN ACEITE (SHUTDOWN)",
  20: "PÉRDIDA DE FRECUENCIA",
  21: "ENTRADA DE PARO EXTERNA (INPUT)",
  24: "ALTA TEMP MOTOR (ADVERTENCIA)",
  25: "BAJA PRESIÓN ACEITE (ADVERTENCIA)",
  26: "SOBRE CORRIENTE (ADVERTENCIA)",
  27: "FALLA EN PARO (FAILED TO STOP)",
  28: "BAJO NIVEL COMBUSTIBLE (ALERTA)",
  29: "FALLA DE CARGA (CHARGE FAIL)",
  30: "BAJO VOLTAJE BATERÍA",
  31: "SOBRE VOLTAJE BATERÍA",
  99: "RPM BAJAS (SISTEMA DETENIDO)",
};

const SHEET_NAME_LOG = "HistorialAccesos";

// --- SEGURIDAD ---
var ROLES_VALIDOS = ["administrador", "supervisor", "operador", "visitante"];
var TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 h
var HASH_ITER = 1000;
var MAX_FALLOS = 5; // intentos antes de bloquear
var BLOQUEO_SEG = 15 * 60; // 15 min
var PWD_MIN = 8;

// --- HELPERS PARA HISTORIAL DE ACCESOS Y USUARIOS ---
function getActiveSpreadsheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    try {
      ss = SpreadsheetApp.openById("1dvq2uDcnzf2g6yPECKMgb-Ij-bw4OV_mAfLBCHkJeJg");
    } catch(e) {
      try {
        ss = SpreadsheetApp.openById("1vT_8dadg9C3qMvGt9nHj29zA4gpewQt_5J1DToV9jtunqdS-qDY9WaBZ89YBhhGvZIx9AQSAdQBDov1");
      } catch(ex) {}
    }
  }
  return ss;
}

function getOrCreateUsersSheet() {
  var ss = getActiveSpreadsheet();
  var sheet = ss.getSheetByName("Usuarios") || ss.getSheetByName("USUARIOS");
  if (!sheet) {
    var sheets = ss.getSheets();
    for (var i = 0; i < sheets.length; i++) {
      if (sheets[i].getSheetId().toString() === "230819089") {
        return sheets[i];
      }
    }
    for (var i = 0; i < sheets.length; i++) {
      var firstRow = sheets[i].getRange(1, 1, 1, 4).getValues()[0];
      if (firstRow && firstRow.some(function(cell) { return cell && cell.toString().toLowerCase().indexOf("correo") !== -1; })) {
        return sheets[i];
      }
    }
    sheet = ss.insertSheet("Usuarios");
    sheet.appendRow(["nombre", "correo", "rol", "password"]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 4).setFontWeight("bold").setBackground("#1a1a2e").setFontColor("#ffffff");
  }
  return sheet;
}

function getOrCreateAccessSheet() {
  var ss = getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME_LOG);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME_LOG);
    sheet.appendRow([
      "timestamp",
      "fecha",
      "usuario",
      "correo",
      "rol",
      "dispositivo",
      "os",
      "ip",
      "ubicacion",
    ]);
    sheet.setFrozenRows(1);
    sheet
      .getRange(1, 1, 1, 9)
      .setFontWeight("bold")
      .setBackground("#1a1a2e")
      .setFontColor("#ffffff");
  }
  return sheet;
}

/* Texto seguro para una celda: recorta, limita longitud y neutraliza fórmulas (=, +, -, @). */
function celda(v, max) {
  var s = v == null ? "" : String(v).trim();
  s = s.slice(0, max || 120);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return s;
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function err(msg) {
  return json({ ok: false, error: msg });
}

function normCorreo(c) {
  return String(c || "").trim().toLowerCase();
}

function correoValido(c) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c) && c.length <= 120;
}

/* ── Hash de contraseñas ── */
function toHex(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] + 256) % 256;
    out += (b < 16 ? "0" : "") + b.toString(16);
  }
  return out;
}

function hashPassword(pwd, salt) {
  var h = salt + "|" + pwd;
  for (var i = 0; i < HASH_ITER; i++) {
    h = toHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + salt));
  }
  return h;
}

function makeStoredPassword(pwd) {
  var salt = Utilities.getUuid().replace(/-/g, "");
  return "s1$" + salt + "$" + hashPassword(pwd, salt);
}

/* Compara en tiempo constante para no filtrar información por tiempos de respuesta. */
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function checkPassword(pwd, stored) {
  stored = String(stored || "");
  if (stored.indexOf("s1$") === 0) {
    var parts = stored.split("$");
    return safeEqual(hashPassword(pwd, parts[1]), parts[2] || "");
  }
  // Contraseña heredada en texto plano (se migra al iniciar sesión correctamente)
  return stored !== "" && safeEqual(pwd, stored);
}

/* ── Tokens firmados ── */
function getSecret() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty("TOKEN_SECRET");
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty("TOKEN_SECRET", s);
  }
  return s;
}

function sign(data) {
  return Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(data, getSecret()),
  );
}

/* pv = huella de la contraseña: si cambia la contraseña, los tokens anteriores dejan de valer. */
function issueToken(user, stored) {
  var payload = Utilities.base64EncodeWebSafe(
    JSON.stringify({
      c: user.correo,
      pv: String(stored).slice(-12),
      exp: Date.now() + TOKEN_TTL_MS,
    }),
  );
  return payload + "." + sign(payload);
}

/* Lee todos los usuarios de la hoja. */
function readUsers() {
  var sheet = getOrCreateUsersSheet();
  var rows = sheet.getDataRange().getValues();
  var out = [];
  for (var i = 1; i < rows.length; i++) {
    var correo = normCorreo(rows[i][1]);
    if (!correo) continue;
    out.push({
      row: i + 1,
      nombre: String(rows[i][0] || "").trim(),
      correo: correo,
      rol: String(rows[i][2] || "visitante").trim().toLowerCase(),
      stored: String(rows[i][3] || ""),
    });
  }
  return { sheet: sheet, users: out };
}

function findUser(correo) {
  var data = readUsers();
  for (var i = 0; i < data.users.length; i++) {
    if (data.users[i].correo === correo) {
      data.users[i].sheet = data.sheet;
      return data.users[i];
    }
  }
  return null;
}

function publicUser(u) {
  return { nombre: u.nombre, correo: u.correo, rol: u.rol };
}

/* Valida el token y devuelve el usuario ACTUAL de la hoja (rol vigente), o null. */
function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  var parts = token.split(".");
  if (parts.length !== 2) return null;
  if (!safeEqual(sign(parts[0]), parts[1])) return null;
  var payload;
  try {
    payload = JSON.parse(
      Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(),
    );
  } catch (e) {
    return null;
  }
  if (!payload || !payload.exp || payload.exp < Date.now()) return null;
  var u = findUser(normCorreo(payload.c));
  if (!u || String(u.stored).slice(-12) !== payload.pv) return null;
  return u;
}

function withLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/* ── Acciones de autenticación ── */
function actionLogin(data) {
  var correo = normCorreo(data.correo);
  var pwd = String(data.password || "");
  if (!correo || !pwd) return err("Datos incompletos");

  var cache = CacheService.getScriptCache();
  var failKey = "fail_" + correo;
  var fails = parseInt(cache.get(failKey) || "0", 10);
  if (fails >= MAX_FALLOS) {
    return err("Demasiados intentos. Intente de nuevo en 15 minutos.");
  }

  var u = findUser(correo);
  if (!u || !checkPassword(pwd, u.stored)) {
    cache.put(failKey, String(fails + 1), BLOQUEO_SEG);
    return err("Correo o contraseña incorrectos");
  }
  cache.remove(failKey);

  // Migración transparente de contraseñas en texto plano
  if (String(u.stored).indexOf("s1$") !== 0) {
    u.stored = makeStoredPassword(pwd);
    u.sheet.getRange(u.row, 4).setValue(u.stored);
  }

  return json({ ok: true, token: issueToken(u, u.stored), user: publicUser(u) });
}

function actionChangePassword(me, data) {
  var actual = String(data.actual || "");
  var nueva = String(data.nueva || "");
  if (!checkPassword(actual, me.stored)) return err("La contraseña actual no es correcta");
  if (nueva.length < PWD_MIN) return err("La nueva contraseña debe tener al menos " + PWD_MIN + " caracteres");
  var stored = makeStoredPassword(nueva);
  withLock(function () {
    me.sheet.getRange(me.row, 4).setValue(stored);
  });
  return json({ ok: true, token: issueToken(me, stored), user: publicUser(me) });
}

/* ── Acciones de administración de usuarios (solo administrador) ── */
function validarNuevoUsuario(u) {
  var nombre = celda(u.nombre, 80);
  var correo = normCorreo(u.correo);
  var rol = String(u.rol || "supervisor").trim().toLowerCase();
  var pwd = String(u.password || "");
  if (!nombre) return { error: "Nombre requerido" };
  if (!correoValido(correo)) return { error: "Correo inválido" };
  if (ROLES_VALIDOS.indexOf(rol) === -1) return { error: "Rol inválido" };
  if (pwd.length < PWD_MIN) return { error: "La contraseña debe tener al menos " + PWD_MIN + " caracteres" };
  return { nombre: nombre, correo: correo, rol: rol, pwd: pwd };
}

function actionAddUsuarios(lista) {
  return withLock(function () {
    var data = readUsers();
    var existentes = {};
    data.users.forEach(function (u) { existentes[u.correo] = true; });
    var added = [];
    var errors = [];
    lista.slice(0, 200).forEach(function (raw, idx) {
      var v = validarNuevoUsuario(raw || {});
      var etiqueta = (raw && raw.nombre ? String(raw.nombre).slice(0, 80) : "#" + (idx + 1));
      if (v.error) return errors.push(etiqueta + ": " + v.error);
      if (existentes[v.correo]) return errors.push(etiqueta + ": el correo ya existe");
      data.sheet.appendRow([v.nombre, v.correo, v.rol, makeStoredPassword(v.pwd)]);
      existentes[v.correo] = true;
      added.push({ nombre: v.nombre, correo: v.correo, rol: v.rol });
    });
    return json({ ok: true, added: added, errors: errors });
  });
}

function actionDeleteUsuario(me, data) {
  var correo = normCorreo(data.correo);
  if (correo === me.correo) return err("No puede eliminar su propio usuario");
  return withLock(function () {
    var u = findUser(correo);
    if (!u) return err("Usuario no encontrado");
    u.sheet.deleteRow(u.row);
    return json({ ok: true });
  });
}

function actionUpdateRole(me, data) {
  var correo = normCorreo(data.correo);
  var rol = String(data.rol || "").trim().toLowerCase();
  if (ROLES_VALIDOS.indexOf(rol) === -1) return err("Rol inválido");
  if (correo === me.correo && rol !== "administrador") {
    return err("No puede quitarse a sí mismo el rol de administrador");
  }
  return withLock(function () {
    var u = findUser(correo);
    if (!u) return err("Usuario no encontrado");
    u.sheet.getRange(u.row, 3).setValue(rol);
    return json({ ok: true });
  });
}

function actionResetPassword(data) {
  var correo = normCorreo(data.correo);
  var pwd = String(data.password || "");
  if (pwd.length < PWD_MIN) return err("La contraseña debe tener al menos " + PWD_MIN + " caracteres");
  return withLock(function () {
    var u = findUser(correo);
    if (!u) return err("Usuario no encontrado");
    u.sheet.getRange(u.row, 4).setValue(makeStoredPassword(pwd));
    return json({ ok: true });
  });
}

/* ── Historial de accesos ── */
function registrarAcceso(me, data) {
  var sheet = getOrCreateAccessSheet();
  var ts = Date.now();
  var fecha = Utilities.formatDate(
    new Date(ts),
    "GMT-6",
    "yyyy-MM-dd HH:mm:ss",
  );

  // Identidad tomada del token, no del cuerpo de la petición
  sheet.appendRow([
    ts,
    fecha,
    celda(me.nombre, 80),
    celda(me.correo, 120),
    celda(me.rol, 20),
    celda(data.dispositivo, 60),
    celda(data.os, 40),
    celda(data.ip, 45),
    celda(data.ubicacion, 120),
  ]);
}

function leerAccesos() {
  var sheet = getOrCreateAccessSheet();
  var rows = sheet.getDataRange().getValues();
  var logs = rows.slice(1).map(function (row) {
    return {
      ts: row[0],
      fecha: row[1],
      usuario: row[2],
      correo: row[3],
      rol: row[4],
      dispositivo: row[5],
      os: row[6],
      ip: row[7],
      ubicacion: row[8],
    };
  });
  logs.sort(function (a, b) {
    return (b.ts || 0) - (a.ts || 0);
  });
  return logs.slice(0, 500);
}

/* ── Enrutador de acciones de la aplicación web ── */
function handleAction(data) {
  if (data.action === "login") return actionLogin(data);

  var me = verifyToken(data.token);
  if (!me) return json({ ok: false, error: "Sesión inválida o expirada", auth: false });

  switch (data.action) {
    case "me":
      return json({ ok: true, user: publicUser(me) });
    case "changePassword":
      return actionChangePassword(me, data);
    case "logAcceso":
      registrarAcceso(me, data);
      return json({ ok: true });
  }

  if (me.rol !== "administrador") return err("Permiso denegado");

  switch (data.action) {
    case "listUsuarios":
      return json({ ok: true, usuarios: readUsers().users.map(publicUser) });
    case "addUsuario":
      return actionAddUsuarios([data]);
    case "addUsuariosBulk":
      return actionAddUsuarios(Array.isArray(data.usuarios) ? data.usuarios : []);
    case "deleteUsuario":
      return actionDeleteUsuario(me, data);
    case "updateUsuarioRole":
      return actionUpdateRole(me, data);
    case "resetPassword":
      return actionResetPassword(data);
    case "getAccesos":
      return json({ ok: true, accesos: leerAccesos() });
  }
  return err("Acción desconocida");
}

// --- GET: ya no expone datos; solo indica que el servicio está activo ---
function doGet(e) {
  return json({ ok: true, service: "TelNet" });
}

// --- POST: Acciones de la app (con token) y telemetría de equipos de campo ---
function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);

    if (data.action) {
      return handleAction(data);
    }

    // Registro de acceso de una versión vieja de la app (sin token): se descarta,
    // para que no termine escrito como fila de telemetría en DATOS.
    if (data.dispositivo !== undefined) {
      return json({ ok: false, error: "Actualice la aplicación", auth: false });
    }

    // --- TELEMETRÍA DE EQUIPOS ---
    var deviceKey = PropertiesService.getScriptProperties().getProperty("DEVICE_KEY");
    if (deviceKey && !safeEqual(String(data.k || ""), deviceKey)) {
      return ContentService.createTextOutput("DENEGADO").setMimeType(
        ContentService.MimeType.TEXT,
      );
    }

    var ss = getActiveSpreadsheet();
    var sheet = ss.getSheetByName("DATOS") || ss.getSheets()[0];
    var timestampStr = Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd HH:mm:ss");

    var cantPozos = Number(data.cant) === 2 ? 2 : 1;
    var nombreEnviado = data.p ? celda(data.p, 40) : "DESCONOCIDO";
    var base = nombreBasePozo(nombreEnviado, cantPozos) || "DESCONOCIDO";

    // --- FILTRO DE SEGURIDAD ---
    if (POZOS_IGNORADOS.indexOf(nombreEnviado) !== -1 || POZOS_IGNORADOS.indexOf(base) !== -1) {
      return ContentService.createTextOutput("IGNORADO").setMimeType(
        ContentService.MimeType.TEXT,
      );
    }
    if (base !== nombreEnviado) console.log("Nombre corregido: '" + nombreEnviado + "' -> '" + base + "'");

    var v1 = data.v1 || [0, 0, 0, 0, 0];
    var v2 = data.v2 || [0, 0, 0, 0, 0];
    var g = data.g || [0, 0, 0, 0, 0];
    var g2 = Array.isArray(data.g2) ? data.g2 : null; // datos extra del generador (V28.4)
    var pr = data.pr || [0, 0];

    if (cantPozos === 1) {
      registrarEvento(sheet, timestampStr, base, v1, g, pr[0], g2);
    } else {
      // Primero v1, luego v2 (con la presión que corresponde a cada uno)
      var suf = sufijosPozo(base);
      marcarInicioSufijos(base, timestampStr);
      registrarEvento(sheet, timestampStr, base + suf[0], v1, g, pr[0], g2);
      registrarEvento(sheet, timestampStr, base + suf[1], v2, g, pr[1], g2);
    }

    return ContentService.createTextOutput("OK").setMimeType(
      ContentService.MimeType.TEXT,
    );
  } catch (err) {
    console.log("Error critico en doPost: " + err.toString());
    return ContentService.createTextOutput("Error").setMimeType(
      ContentService.MimeType.TEXT,
    );
  }
}

// --- NOMBRE DE POZO ---
/* Limpia el nombre enviado por el Mega. En pozos dobles quita una D o H final que algunos
   programas (V28.0) ya agregan, para que el sufijo no se duplique ("1006D" + "D" = "1006DD"). */
function nombreBasePozo(p, cant) {
  var s = String(p || "").replace(/\s+/g, " ").trim();
  if (cant == 2) s = s.replace(/[DH]$/i, "").trim();
  return s;
}

// Orden del arreglo g2 que manda la V28.4 (SmartGen HGM6110NC) -> columnas N a AA de DATOS.
var COLUMNAS_G2 = [
  "GEN IA", "GEN IB", "GEN IC", "GEN KW", "GEN FP", "GEN BATERIA", "GEN ACEITE KPA",
  "GEN COMBUSTIBLE %", "GEN HORAS", "GEN MINUTOS", "GEN ARRANQUES", "GEN MODO",
  "GEN NORMAL", "GEN CARGA",
];
var IDX_G2_COMBUSTIBLE = 7;

/* Pone los títulos de N-AA en la fila 1 si faltan (no toca A-M). */
function asegurarEncabezadosG2(sheet) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty("encabezados_g2_v2") === "1") return;
  var titulos = COLUMNAS_G2.concat(COLUMNAS_GEN_SIEMPRE);
  var rango = sheet.getRange(1, 14, 1, titulos.length);
  var actuales = rango.getValues()[0];
  // Sólo llena las celdas de título vacías; no cambia títulos que alguien haya editado.
  rango.setValues([actuales.map(function (v, i) { return v === "" ? titulos[i] : v; })]);
  props.setProperty("encabezados_g2_v2", "1");
}

// Columnas AB-AE: V, Hz, temperatura y RPM del generador (arreglo "g", todos los Mega),
// escritas en TODA fila, también ALARMA. H-K siguen vacías en ALARMA como siempre.
var COLUMNAS_GEN_SIEMPRE = ["GEN VLL", "GEN HZ", "GEN TEMP", "GEN RPM"];

/* Decide el tipo de fila (DATO / ALARMA / RESTABLECIDO), manda correo si cambia el estado
   y escribe la fila de 13 columnas en DATOS. */
function registrarEvento(sheet, timestampStr, nombreFinal, datosVar, g, presion, g2) {
  var props = PropertiesService.getScriptProperties();
  var claveEstado = "status_" + nombreFinal;
  var clavePend = "pend_" + nombreFinal;
  var estadoPrevio = props.getProperty(claveEstado) || "Normal";

  var falla = "";
  if (Number(datosVar[1]) <= 0.5) {
    falla = "PARO VARIADOR (FREQ 0)";
  } else if (Number(g[4]) > 0) {
    var cod = Math.floor(Number(g[4]));
    falla = "FALLA GENERADOR COD:" + cod + (MAPA_FALLAS_GEN[cod] ? " " + MAPA_FALLAS_GEN[cod] : "");
  }

  var esAlarma = false;
  var tipoRegistro = "DATO";

  if (falla) {
    if (estadoPrevio === "Alarma") {
      esAlarma = true; // alarma que sigue
    } else {
      var n = Number(props.getProperty(clavePend) || 0) + 1;
      if (n >= CONFIRMACIONES_ALARMA) {
        esAlarma = true;
        console.log(">>> " + nombreFinal + ": alarma confirmada (" + n + " reportes). Correo de ALARMA.");
        enviarEmail(nombreFinal, falla, true, datosVar, presion);
        props.setProperty(claveEstado, "Alarma");
        props.deleteProperty(clavePend);
      } else {
        console.log(nombreFinal + ": " + falla + " sin confirmar (" + n + "/" + CONFIRMACIONES_ALARMA + "). Sin correo.");
        props.setProperty(clavePend, String(n));
      }
    }
  } else {
    props.deleteProperty(clavePend);
    if (estadoPrevio === "Alarma") {
      tipoRegistro = "RESTABLECIDO";
      console.log(">>> " + nombreFinal + ": correo de RESTABLECIMIENTO.");
      enviarEmail(nombreFinal, "SISTEMA RESTABLECIDO", false, datosVar, presion);
      props.setProperty(claveEstado, "Normal");
    }
  }
  if (esAlarma) tipoRegistro = "ALARMA";

  console.log("Pozo: " + nombreFinal + " | Estado Anterior: " + estadoPrevio + " | Registro: " + tipoRegistro);

  var fila = [
    timestampStr,
    nombreFinal,
    tipoRegistro,
    esAlarma ? "" : datosVar[3], // PAR
    esAlarma ? "" : datosVar[2], // RPM
    esAlarma ? "" : datosVar[0], // Corriente
    esAlarma ? "" : datosVar[4], // Voltaje
    esAlarma ? "" : g[0], // VLL generador
    esAlarma ? "" : g[2], // Frecuencia generador
    esAlarma ? "" : g[1], // Temperatura
    esAlarma ? "" : g[3], // RPM generador
    esAlarma ? "" : presion, // PTP
    esAlarma ? falla : "Normal",
  ];

  // Columnas N-AA: generador completo (arreglo "g2" de la V28.4). Vacías si no llegó.
  // Se escriben también en filas de ALARMA: con el pozo en paro el generador sigue
  // reportando y es cuando más interesa verlo.
  for (var k = 0; k < COLUMNAS_G2.length; k++) {
    var x = g2 ? Number(g2[k]) : NaN;
    // 32767 (0x7FFF) = el controlador no tiene ese sensor (p. ej. combustible)
    if (x === 32767 || (k === IDX_G2_COMBUSTIBLE && x > 100)) x = NaN;
    fila.push(isFinite(x) ? x : "");
  }
  // AB-AE (orden de g: [VLL, temp, Hz, RPM, falla])
  [0, 2, 1, 3].forEach(function (j) {
    var y = Number(g[j]);
    fila.push(isFinite(y) ? y : "");
  });

  asegurarEncabezadosG2(sheet);
  sheet.appendRow(fila);
  if (!esAlarma) sheet.getRange(sheet.getLastRow(), 4, 1, 9).setNumberFormat("0.0");
}

function enviarEmail(pozo, evento, esAlarma, v, p) {
  var emoji = esAlarma ? "⚠️" : "✅";
  var asunto = emoji + " " + pozo + ": " + evento;
  var cuerpo =
    "TELEMETRÍA ÉBANO - REPORTE\n" +
    "-------------------------------------\n" +
    "Pozo: " +
    pozo +
    "\n" +
    "Evento: " +
    evento +
    "\n" +
    "Presión: " +
    p +
    " psi\n" +
    "Frecuencia: " +
    v[1] +
    " Hz\n" +
    "Fecha: " +
    Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd HH:mm:ss");

  try {
    GmailApp.sendEmail(destinatariosGlobal, asunto, cuerpo);
    console.log("Correo enviado a la lista de destinatarios.");
  } catch (e) {
    console.log("Fallo el envío de GmailApp: " + e.toString());
  }
}

/* Limpia solo los estados de alarma y los contadores de confirmación de pozos;
   conserva TOKEN_SECRET, DEVICE_KEY y el estado de ResumenPozos. */
function resetearEstados() {
  var props = PropertiesService.getScriptProperties();
  Object.keys(props.getProperties()).forEach(function (k) {
    if (k.indexOf("status_") === 0 || k.indexOf("pend_") === 0) props.deleteProperty(k);
  });
  console.log(
    "Memoria de estados limpiada. El siguiente reporte enviará correo sí o sí.",
  );
}

/* Ejecutar UNA VEZ desde el editor: convierte contraseñas en texto plano a hash con sal. */
function migrarPasswords() {
  withLock(function () {
    var data = readUsers();
    var n = 0;
    data.users.forEach(function (u) {
      if (u.stored && u.stored.indexOf("s1$") !== 0) {
        data.sheet.getRange(u.row, 4).setValue(makeStoredPassword(u.stored));
        n++;
      }
    });
    console.log("Contraseñas migradas: " + n);
  });
}

/* Genera una contraseña aleatoria sin caracteres ambiguos (0/O, 1/l/I). */
function generarPassword(largo) {
  var abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + Utilities.getUuid(),
  );
  var out = "";
  for (var i = 0; i < largo; i++) out += abc[((bytes[i] + 256) % 256) % abc.length];
  return out;
}

/* Ejecutar desde el editor: asigna una contraseña nueva a TODOS los usuarios y la muestra
   en el registro para repartirla. Las sesiones abiertas dejan de valer al cambiar la contraseña. */
function rotarPasswords() {
  withLock(function () {
    var data = readUsers();
    var lista = [];
    data.users.forEach(function (u) {
      var pwd = generarPassword(10);
      data.sheet.getRange(u.row, 4).setValue(makeStoredPassword(pwd));
      lista.push(u.nombre + " | " + u.correo + " | " + pwd);
    });
    console.log("Contraseñas nuevas (" + lista.length + "):\n" + lista.join("\n"));
  });
}

/* Ejecutar desde el editor: asigna una contraseña nueva SOLO al usuario de CORREO_RESTABLECER
   y la muestra en el registro. Cambie el correo antes de ejecutar. */
var CORREO_RESTABLECER = "correo@ejemplo.com";
function restablecerPasswordUsuario() {
  withLock(function () {
    var u = findUser(normCorreo(CORREO_RESTABLECER));
    if (!u) {
      console.log("Usuario no encontrado: " + CORREO_RESTABLECER);
      return;
    }
    var pwd = generarPassword(10);
    u.sheet.getRange(u.row, 4).setValue(makeStoredPassword(pwd));
    console.log("Contraseña nueva para " + CORREO_RESTABLECER + ": " + pwd);
  });
}

/* Invalida TODAS las sesiones activas (útil si se sospecha un robo de token). */
function cerrarTodasLasSesiones() {
  PropertiesService.getScriptProperties().deleteProperty("TOKEN_SECRET");
  console.log("Secreto rotado: todos los usuarios deberán iniciar sesión de nuevo.");
}

/* Prueba sin tocar la hoja: muestra cómo quedan los nombres. */
function probarNombres() {
  [
    ["CORCOVADO 1006", 2], ["CORCOVADO 1006D", 2], ["CORCOVADO 1006H", 2],
    ["EBANO 3000EXP", 1], ["EBANO 1060", 2],
  ].forEach(function (c) {
    var b = nombreBasePozo(c[0], c[1]);
    var s = sufijosPozo(b);
    console.log(c[0] + " (cant " + c[1] + ") -> " + (c[1] == 2 ? "ID2=" + b + s[0] + " / ID5=" + b + s[1] : b));
  });
}

function ejecutarPruebaManual() {
  console.log("Iniciando prueba manual V6.1...");
  enviarEmail("TEST-2287", "PRUEBA DE CONEXIÓN", true, [0, 60, 0, 0, 0], 20.0);
}
