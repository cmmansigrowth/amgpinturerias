/**
 * AMG Pinturerías — Backend del catálogo + CRM (Google Apps Script)
 * ------------------------------------------------------------------
 * Va pegado en la planilla del catálogo: Extensiones > Apps Script.
 *
 * Qué hace:
 *  - POST (formulario de cada ficha) → crea una oportunidad en la hoja "CRM",
 *    avisa por mail y (opcional) envía el evento Lead por Conversions API.
 *  - Al cambiar la Etapa en el CRM → registra el cambio en "Historial",
 *    propone fecha de seguimiento y, si pasa a "Ganado", envía Purchase por CAPI.
 *  - Hoja "Embudo": tablero del embudo B2B con fórmulas (se actualiza solo).
 *  - GET ?accion=productos → productos en JSON · GET ?accion=feed → feed para catálogo de Meta.
 *
 * Puesta en marcha (una sola vez):
 *  1. Pegar este código y guardar.
 *  2. Ejecutar la función "instalar" (arriba: elegir "instalar" > Ejecutar) y autorizar.
 *     Crea las hojas CRM, Historial y Embudo, y el disparador de cambios de etapa.
 *  3. Implementar > Nueva implementación > Aplicación web
 *     (Ejecutar como: Yo · Acceso: Cualquier usuario) y copiar la URL /exec.
 *
 * Propiedades del script (Configuración del proyecto > Propiedades del script):
 *   NOTIFY_EMAIL       mail(s) que reciben cada consulta, separados por coma
 *   SITE_URL           https://dominio-del-catalogo (para el feed de Meta)
 *   META_PIXEL_ID      (opcional) ID del Pixel / dataset
 *   META_ACCESS_TOKEN  (opcional) token de la Conversions API
 *   META_TEST_CODE     (opcional) código de eventos de prueba (borrar en producción)
 *   META_API_VERSION   (opcional) por defecto v21.0
 */

/* ======================= CONFIGURACIÓN ======================= */

const HOJA_PRODUCTOS = "Productos";   // si no existe, se usa la primera hoja
const HOJA_CRM = "CRM";
const HOJA_HISTORIAL = "Historial";
const HOJA_EMBUDO = "Embudo";
const HOJA_DETALLE = "Detalle";       // una línea por producto de cada consulta
const CACHE_SEGUNDOS = 300;

/** Etapas del embudo B2B, en orden. */
const ETAPAS = [
  "Nuevo",               // entró la consulta, nadie la tomó
  "Contactado",          // primer contacto hecho (WhatsApp / llamada)
  "Calificado",          // se confirmó necesidad, presupuesto y quién decide
  "Cotización enviada",  // presupuesto formal enviado
  "Negociación",         // ajustes de precio, forma de pago, plazos
  "Ganado",              // compró
  "Perdido"              // no compró (completar "Motivo de pérdida")
];
const ETAPAS_CERRADAS = ["Ganado", "Perdido"];
const COLORES_ETAPA = {
  "Nuevo": "#dbeafe", "Contactado": "#e0e7ff", "Calificado": "#ede9fe",
  "Cotización enviada": "#fef3c7", "Negociación": "#ffedd5", "Ganado": "#dcfce7", "Perdido": "#f3f4f6"
};
const TIPOS_CLIENTE = ["Particular", "Pintor / profesional", "Empresa / constructora", "Arquitecto / diseñador", "Comercio / revendedor", "Institución"];
const MOTIVOS_PERDIDA = ["Precio", "Sin stock", "Compró en otro lado", "Sin respuesta", "Plazo de entrega", "Financiación", "Otro"];
const DIAS_SEGUIMIENTO = 2;
const HORA_RESUMEN = 8;          // hora del resumen diario por mail
const NEGOCIO = "AMG Pinturerías";
const COLOR_MARCA = "#121214", COLOR_ACENTO = "#d4006f";

/** Columnas del CRM (el orden define la hoja). */
const COL = [
  "ID", "Fecha", "Etapa", "Próximo contacto", "Responsable", "Tipo de cliente", "Empresa",
  "Nombre", "Apellido", "Teléfono", "Email", "Sucursal", "SKU", "Producto", "Categoría",
  "Precio lista", "Cantidad", "Valor estimado", "Monto cotizado", "Mensaje del cliente",
  "Próximo paso", "Motivo de pérdida", "Notas", "Consultas previas", "WhatsApp",
  "Última actualización", "Origen", "Event ID", "Ítems"
];
/** Columnas de la hoja Detalle. */
const COL_DET = ["ID", "Fecha", "SKU", "Producto", "Categoría", "Cantidad", "Precio unitario", "Subtotal", "Cliente", "Etapa"];
const D = {}; COL_DET.forEach(function (n, i) { D[n] = i + 1; });
const C = {}; COL.forEach(function (n, i) { C[n] = i + 1; }); // nombre → número de columna

/* ======================= MENÚ ======================= */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("Catálogo / CRM")
    .addItem("Instalar o reparar CRM", "instalar")
    .addSeparator()
    .addItem("Actualizar sitio ahora (limpiar caché)", "limpiarCache")
    .addItem("Hacer públicas las imágenes de Drive", "hacerPublicasLasImagenes")
    .addItem("Revisar productos con errores", "revisarProductos")
    .addSeparator()
    .addItem("Conectar con Growth Polaris", "conectarGrowthPolaris")
    .addToUi();
}

function limpiarCache() {
  CacheService.getScriptCache().remove("productos");
  SpreadsheetApp.getActive().toast("Listo. El sitio va a mostrar los cambios en la próxima carga.", "Catálogo");
}

/* ======================= GROWTH POLARIS ======================= */

/** Clave secreta para que el panel lea la planilla sin hacerla pública. Se crea la primera vez. */
function clavePanel_() {
  const props = PropertiesService.getScriptProperties();
  let k = props.getProperty("PANEL_CLAVE");
  if (!k) {
    k = Utilities.getUuid().replace(/-/g, "");
    props.setProperty("PANEL_CLAVE", k);
  }
  return k;
}

/** GET ?accion=panel&clave=… → todas las hojas como valores (solo lectura). */
function panelPolaris_(clave) {
  const k = prop_("PANEL_CLAVE");
  if (!k || String(clave || "") !== k) return json_({ ok: false, error: "clave" });
  const hojas = SpreadsheetApp.getActive().getSheets().map(function (h) {
    return { nombre: h.getName(), valores: h.getDataRange().getDisplayValues() };
  });
  return json_({ ok: true, hojas: hojas });
}

/** Menú: muestra la URL del script y la clave para pegar en Growth Polaris. */
function conectarGrowthPolaris() {
  const clave = clavePanel_();
  const url = ScriptApp.getService().getUrl() || "(primero implementá la aplicación web)";
  const html = HtmlService.createHtmlOutput(
    '<div style="font-family:Arial,sans-serif;font-size:13px;line-height:1.5">' +
    '<p>En Growth Polaris, en Configuración, pegá estos dos datos:</p>' +
    '<p><b>URL del script</b><br><input style="width:100%" readonly value="' + url + '" onclick="this.select()"></p>' +
    '<p><b>Clave</b><br><input style="width:100%" readonly value="' + clave + '" onclick="this.select()"></p>' +
    '<p style="color:#666">La planilla puede quedar en Restringido. No compartas la clave.</p></div>'
  ).setWidth(460).setHeight(260);
  SpreadsheetApp.getUi().showModalDialog(html, "Conectar con Growth Polaris");
}

/* ======================= INSTALACIÓN ======================= */

/** Crea/repara las hojas del CRM y el disparador. Se puede correr más de una vez. */
function instalar() {
  const ss = SpreadsheetApp.getActive();
  const crm = hojaCrm_();
  formatearCrm_(crm);
  hojaHistorial_();
  formatearDetalle_(hojaDetalle_());
  repararFormulas_(crm);
  armarEmbudo_();

  // disparador instalable (el simple onEdit no puede llamar a la API de Meta)
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === "alEditar"; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("alEditar").forSpreadsheet(ss).onEdit().create();

  // resumen diario por mail (usa la zona horaria del proyecto)
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === "resumenDiario"; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("resumenDiario").timeBased().everyDays(1).atHour(HORA_RESUMEN).nearMinute(0).create();

  ss.toast("CRM instalado: hojas CRM, Historial y Embudo, y resumen diario a las " + HORA_RESUMEN + " h.", "Catálogo / CRM", 8);
}

function hojaCrm_() {
  const ss = SpreadsheetApp.getActive();
  let h = ss.getSheetByName(HOJA_CRM);
  if (!h) {
    h = ss.insertSheet(HOJA_CRM, ss.getSheets().length); // al final: la 1ª hoja sigue siendo el catálogo
    h.getRange(1, 1, 1, COL.length).setValues([COL]);
  }
  return h;
}

function hojaDetalle_() {
  const ss = SpreadsheetApp.getActive();
  let h = ss.getSheetByName(HOJA_DETALLE);
  if (!h) {
    const pos = ss.getSheetByName(HOJA_CRM) ? ss.getSheetByName(HOJA_CRM).getIndex() : ss.getSheets().length;
    h = ss.insertSheet(HOJA_DETALLE, pos);
    h.getRange(1, 1, 1, COL_DET.length).setValues([COL_DET]);
  }
  return h;
}

function formatearDetalle_(h) {
  h.getRange(1, 1, 1, COL_DET.length).setValues([COL_DET])
    .setFontWeight("bold").setBackground("#121214").setFontColor("#ffffff");
  h.setFrozenRows(1);
  const n = Math.max(h.getMaxRows() - 1, 1);
  h.getRange(2, D["Fecha"], n).setNumberFormat("dd/mm/yyyy hh:mm");
  h.getRange(2, D["Precio unitario"], n).setNumberFormat('"$"#,##0');
  h.getRange(2, D["Subtotal"], n).setNumberFormat('"$"#,##0');
  h.setColumnWidth(D["Producto"], 260); h.setColumnWidth(D["Cliente"], 200); h.setColumnWidth(D["Categoría"], 160);
  if (!h.getFilter() && h.getMaxRows() > 1) h.getRange(1, 1, h.getMaxRows(), COL_DET.length).createFilter();
}

/** Escribe las líneas de detalle de una consulta. items: [{sku, producto, categoria, precio, cantidad}] */
function escribirDetalle_(id, fecha, cliente, items) {
  if (!items.length) return;
  const h = hojaDetalle_();
  const desde = h.getLastRow() + 1;
  h.getRange(desde, 1, items.length, COL_DET.length).setValues(items.map(function (it) {
    return [id, fecha, seguro_(it.sku), seguro_(it.producto), seguro_(it.categoria || ""), it.cantidad, it.precio || "", "", seguro_(cliente), ""];
  }));
  const G = colLetra_(D["Precio unitario"]), F = colLetra_(D["Cantidad"]);
  const crmEt = colLetra_(C["Etapa"]);
  for (let r = desde; r < desde + items.length; r++) {
    h.getRange(r, D["Subtotal"]).setFormula(f_('=IF(' + G + r + '="","",' + F + r + '*' + G + r + ')'));
    h.getRange(r, D["Etapa"]).setFormula(f_('=IFERROR(INDEX(CRM!' + crmEt + ':' + crmEt + ',MATCH(A' + r + ',CRM!A:A,0)),"")'));
  }
}

/** Normaliza los productos de una consulta (nuevo formato items[] o el anterior de un solo producto). Precio: el del catálogo. */
function itemsDeConsulta_(d) {
  let items = Array.isArray(d.items) && d.items.length ? d.items.slice(0, 60) : [{
    sku: d.sku, producto: d.producto, categoria: d.categoria, precio: d.precio, cantidad: d.cantidad
  }];
  let cat = {};
  try { productos_().forEach(function (p) { cat[p.sku] = p; }); } catch (e) { cat = {}; }
  return items.filter(function (it) { return it && (it.sku || it.producto); }).map(function (it) {
    const p = cat[it.sku] || {};
    const precio = Number(String(p.precio || it.precio || "").replace(/[^\d,]/g, "").replace(",", ".")) || "";
    return {
      sku: String(it.sku || "").trim(), producto: String(p.nombre || it.producto || "").trim(),
      categoria: String(p.categoria || it.categoria || "").trim(), precio: precio,
      cantidad: Math.max(1, Math.min(999, parseInt(it.cantidad, 10) || 1)),
      foto: p.imagenes && p.imagenes.length ? imagenDirecta_(p.imagenes[0]) : ""
    };
  });
}

/**
 * Reconstruye los productos de una fila del CRM que no tiene Detalle.
 * Soporta filas de varios productos ("EMT-1, GDX-2" + "2× Taladro · 1× Motoguadaña"); toma precio y categoría del catálogo.
 */
function itemsDesdeFila_(skus, producto, categoria, precio, cantidad) {
  const listaSku = String(skus || "").split(/\s*,\s*/).filter(String);
  const partes = String(producto || "").split(/\s+·\s+/);
  let cat = {};
  try { productos_().forEach(function (p) { cat[p.sku] = p; }); } catch (e) { cat = {}; }
  const num = function (x) { return Number(String(x || "").replace(/[^\d,]/g, "").replace(",", ".")) || ""; };
  if (listaSku.length > 1) {
    return listaSku.map(function (sku, i) {
      const m = String(partes[i] || "").match(/^(\d+)\s*×\s*(.*)$/);
      const p = cat[sku] || {};
      return { sku: sku, producto: p.nombre || (m ? m[2] : partes[i] || sku), categoria: p.categoria || "",
        precio: num(p.precio), cantidad: m ? parseInt(m[1], 10) : 1 };
    });
  }
  const p = cat[listaSku[0]] || {};
  return [{ sku: listaSku[0] || "", producto: p.nombre || producto, categoria: p.categoria || categoria || "",
    precio: num(precio) || num(p.precio), cantidad: Number(cantidad) || 1 }];
}

function hojaHistorial_() {
  const ss = SpreadsheetApp.getActive();
  let h = ss.getSheetByName(HOJA_HISTORIAL);
  if (!h) {
    h = ss.insertSheet(HOJA_HISTORIAL, ss.getSheets().length);
    h.getRange(1, 1, 1, 7).setValues([["Fecha", "ID", "Cliente", "Producto", "Etapa anterior", "Etapa nueva", "Usuario"]])
      .setFontWeight("bold").setBackground("#121214").setFontColor("#ffffff");
    h.setFrozenRows(1);
    h.setColumnWidths(1, 7, 150);
  }
  return h;
}

function formatearCrm_(h) {
  const maxRows = Math.max(h.getMaxRows(), 1000);
  if (h.getMaxRows() < maxRows) h.insertRowsAfter(h.getMaxRows(), maxRows - h.getMaxRows());
  if (h.getMaxColumns() < COL.length) h.insertColumnsAfter(h.getMaxColumns(), COL.length - h.getMaxColumns());

  h.getRange(1, 1, 1, COL.length).setValues([COL])
    .setFontWeight("bold").setBackground("#121214").setFontColor("#ffffff").setWrap(true).setVerticalAlignment("middle");
  h.setFrozenRows(1);
  h.setFrozenColumns(3);
  h.setRowHeight(1, 36);

  const n = maxRows - 1;
  const lista = function (vals) { return SpreadsheetApp.newDataValidation().requireValueInList(vals, true).setAllowInvalid(false).build(); };
  h.getRange(2, C["Etapa"], n).setDataValidation(lista(ETAPAS));
  h.getRange(2, C["Tipo de cliente"], n).setDataValidation(lista(TIPOS_CLIENTE));
  h.getRange(2, C["Motivo de pérdida"], n).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(MOTIVOS_PERDIDA, true).setAllowInvalid(true).build());
  h.getRange(2, C["Próximo contacto"], n).setDataValidation(
    SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build()).setNumberFormat("dd/mm/yyyy");

  h.getRange(2, C["Fecha"], n).setNumberFormat("dd/mm/yyyy hh:mm");
  h.getRange(2, C["Última actualización"], n).setNumberFormat("dd/mm/yyyy hh:mm");
  ["Precio lista", "Valor estimado", "Monto cotizado"].forEach(function (k) {
    h.getRange(2, C[k], n).setNumberFormat('"$"#,##0');
  });
  h.getRange(2, C["Teléfono"], n).setNumberFormat("@");

  // colores por etapa (columna Etapa) + seguimiento vencido en rojo
  const etapaRango = h.getRange(2, C["Etapa"], n);
  const reglas = ETAPAS.map(function (et) {
    return SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(et)
      .setBackground(COLORES_ETAPA[et]).setBold(true).setRanges([etapaRango]).build();
  });
  const L = function (k) { return colLetra_(C[k]); };
  reglas.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied(f_('=AND($' + L("Próximo contacto") + '2<>"",$' + L("Próximo contacto") + '2<TODAY(),$' + L("Etapa") + '2<>"Ganado",$' + L("Etapa") + '2<>"Perdido")'))
    .setBackground("#fee2e2").setFontColor("#b91c1c").setRanges([h.getRange(2, C["Próximo contacto"], n)]).build());
  h.setConditionalFormatRules(reglas);

  const anchos = { "ID": 70, "Fecha": 120, "Etapa": 140, "Próximo contacto": 110, "Responsable": 110, "Tipo de cliente": 150,
    "Empresa": 150, "Producto": 230, "Mensaje del cliente": 240, "Próximo paso": 200, "Notas": 240, "WhatsApp": 90, "Origen": 160 };
  Object.keys(anchos).forEach(function (k) { h.setColumnWidth(C[k], anchos[k]); });
  if (!h.getFilter()) h.getRange(1, 1, maxRows, COL.length).createFilter();
}

/** Fórmulas calculadas de una fila del CRM (valor estimado, consultas previas, link a WhatsApp). */
function formulasFila_(h, fila, telefono) {
  const T = colLetra_(C["Teléfono"]);
  const suma = 'SUMIF(Detalle!A:A,A' + fila + ',Detalle!' + colLetra_(D["Subtotal"]) + ':' + colLetra_(D["Subtotal"]) + ')';
  h.getRange(fila, C["Valor estimado"]).setFormula(f_('=IF(' + suma + '=0,"",' + suma + ')'));
  h.getRange(fila, C["Consultas previas"]).setFormula(f_('=COUNTIF(' + T + ':' + T + ',' + T + fila + ')-1'));
  h.getRange(fila, C["WhatsApp"]).setFormula(f_('=HYPERLINK("' + waLink_(telefono) + '","Abrir chat")'));
}

/** Vuelve a escribir las fórmulas de todas las filas (corrige #ERROR! por separador de la configuración regional). */
function repararFormulas_(h) {
  const ultima = h.getLastRow();
  if (ultima < 2) return;
  const datos = h.getRange(2, 1, ultima - 1, COL.length).getValues();
  // consultas cargadas antes de existir la hoja Detalle: se les crea su línea
  const det = hojaDetalle_();
  const conDetalle = {};
  if (det.getLastRow() > 1) det.getRange(2, 1, det.getLastRow() - 1, 1).getValues().forEach(function (r) { conDetalle[r[0]] = true; });
  datos.forEach(function (r, i) {
    const v = function (k) { return r[C[k] - 1]; };
    if (!v("ID")) return;
    if (!conDetalle[v("ID")]) {
      const its = itemsDesdeFila_(v("SKU"), v("Producto"), v("Categoría"), v("Precio lista"), v("Cantidad"));
      escribirDetalle_(v("ID"), v("Fecha"), ((v("Nombre") || "") + " " + (v("Apellido") || "")).trim() + (v("Empresa") ? " (" + v("Empresa") + ")" : ""), its);
      if (!v("Ítems")) h.getRange(i + 2, C["Ítems"]).setValue(its.length);
    }
    formulasFila_(h, i + 2, v("Teléfono"));
  });
}

/**
 * Separador de argumentos de la planilla: "," o ";" según la configuración regional
 * (Argentina y otros países con coma decimal usan ";"). Se detecta probando una fórmula.
 */
function separador_() {
  if (separador_.v) return separador_.v;
  const props = PropertiesService.getScriptProperties();
  const loc = SpreadsheetApp.getActive().getSpreadsheetLocale();
  const guardado = props.getProperty("FORMULA_SEP");
  if (guardado && guardado.indexOf(loc + "|") === 0) return (separador_.v = guardado.split("|")[1]);
  let sep = ";";
  try {
    const h = SpreadsheetApp.getActive().getSheets()[0];
    const celda = h.getRange(h.getMaxRows(), h.getMaxColumns());
    const antes = celda.getFormula() || celda.getValue();
    if (!antes) {
      celda.setFormula("=SUM(1,2)");
      SpreadsheetApp.flush();
      sep = celda.getValue() === 3 ? "," : ";";
      celda.clearContent();
    } else {
      sep = /^(es|pt|de|fr|it|nl|ru|tr|pl|id|da|sv|nb|fi|cs|ro|hu|el|uk)/.test(loc) && !/^es_(MX|US)/.test(loc) ? ";" : ",";
    }
  } catch (e) { /* queda ";" */ }
  props.setProperty("FORMULA_SEP", loc + "|" + sep);
  return (separador_.v = sep);
}

/** Adapta una fórmula escrita con "," al separador de la planilla (no toca lo que está entre comillas). */
function f_(formula) {
  if (separador_() === ",") return formula;
  let out = "", dentro = false;
  for (let i = 0; i < formula.length; i++) {
    const ch = formula[i];
    if (ch === '"') dentro = !dentro;
    out += (ch === "," && !dentro) ? ";" : ch;
  }
  return out;
}
function fFila_(fila) { return fila.map(function (v) { return typeof v === "string" && v.charAt(0) === "=" ? f_(v) : v; }); }

/** Tablero del embudo con fórmulas sobre la hoja CRM. */
function armarEmbudo_() {
  const ss = SpreadsheetApp.getActive();
  let h = ss.getSheetByName(HOJA_EMBUDO);
  if (h) h.clear(); else h = ss.insertSheet(HOJA_EMBUDO, ss.getSheets().length);

  const L = function (k) { return "CRM!" + colLetra_(C[k]) + ":" + colLetra_(C[k]); };
  const etapa = L("Etapa"), valor = L("Valor estimado"), cotiz = L("Monto cotizado");

  h.getRange("A1").setValue("Embudo comercial B2B — AMG Pinturerías").setFontSize(16).setFontWeight("bold");
  h.getRange("A2").setValue("Se calcula solo a partir de la hoja CRM. No editar las fórmulas.").setFontColor("#6b7280");

  // tabla del embudo
  const cab = [["Etapa", "Oportunidades", "% del total", "Valor estimado", "Monto cotizado"]];
  h.getRange(4, 1, 1, 5).setValues(cab);
  const filas = ETAPAS.map(function (et, i) {
    const r = 5 + i;
    return [et,
      '=COUNTIF(' + etapa + ',A' + r + ')',
      '=IF($B$' + (5 + ETAPAS.length) + '=0,0,B' + r + '/$B$' + (5 + ETAPAS.length) + ')',
      '=SUMIF(' + etapa + ',A' + r + ',' + valor + ')',
      '=SUMIF(' + etapa + ',A' + r + ',' + cotiz + ')'];
  });
  h.getRange(5, 1, filas.length, 5).setValues(filas.map(fFila_));
  const rt = 5 + ETAPAS.length;
  h.getRange(rt, 1, 1, 5).setValues([fFila_(["Total", "=SUM(B5:B" + (rt - 1) + ")", "=IF(B" + rt + "=0,0,1)", "=SUM(D5:D" + (rt - 1) + ")", "=SUM(E5:E" + (rt - 1) + ")"])])
    .setFontWeight("bold");
  ETAPAS.forEach(function (et, i) { h.getRange(5 + i, 1).setBackground(COLORES_ETAPA[et]); });

  // indicadores
  const iGan = 5 + ETAPAS.indexOf("Ganado"), iPer = 5 + ETAPAS.indexOf("Perdido");
  const abiertas = "B5:B" + (iGan - 1), abiertasValor = "D5:D" + (iGan - 1);
  const crmEtapa = colLetra_(C["Etapa"]), crmFecha = colLetra_(C["Fecha"]), crmProx = colLetra_(C["Próximo contacto"]);
  const ind = [
    ["Indicador", "Valor"],
    ["Oportunidades abiertas", "=SUM(" + abiertas + ")"],
    ["Valor del pipeline abierto", "=SUM(" + abiertasValor + ")"],
    ["Tasa de cierre (ganadas / cerradas)", "=IF((B" + iGan + "+B" + iPer + ")=0,0,B" + iGan + "/(B" + iGan + "+B" + iPer + "))"],
    ["Ticket promedio ganado (cotizado)", "=IF(B" + iGan + "=0,0,E" + iGan + "/B" + iGan + ")"],
    ["Consultas nuevas sin tomar hace +24 h", '=COUNTIFS(CRM!' + crmEtapa + ':' + crmEtapa + ',"Nuevo",CRM!' + crmFecha + ':' + crmFecha + ',"<"&(NOW()-1))'],
    ["Seguimientos vencidos", '=COUNTIFS(CRM!' + crmProx + ':' + crmProx + ',"<"&TODAY(),CRM!' + crmEtapa + ':' + crmEtapa + ',"<>Ganado",CRM!' + crmEtapa + ':' + crmEtapa + ',"<>Perdido")'],
    ["Consultas de los últimos 30 días", '=COUNTIFS(CRM!' + crmFecha + ':' + crmFecha + ',">="&(TODAY()-30))']
  ];
  h.getRange(4, 7, ind.length, 2).setValues(ind.map(fFila_));

  // rankings con QUERY sobre el CRM
  const q = function (colNombre, titulo) {
    const c = "Col" + C[colNombre];
    return '=IFERROR(QUERY({CRM!A2:' + colLetra_(COL.length) + '},"select ' + c + ', count(Col1) where Col1 <> \'\' and ' + c + ' <> \'\' group by ' + c +
      ' order by count(Col1) desc limit 10 label ' + c + ' \'' + titulo + '\', count(Col1) \'Consultas\'",0),"Sin datos todavía")';
  };
  h.getRange("A15").setValue("Productos más pedidos (unidades)").setFontWeight("bold");
  h.getRange("A16").setFormula(f_('=IFERROR(QUERY({Detalle!A2:' + colLetra_(COL_DET.length) + '},"select Col4, sum(Col6), count(Col1) where Col1 <> \'\' and Col4 <> \'\' group by Col4 order by sum(Col6) desc limit 10 label Col4 \'Producto\', sum(Col6) \'Unidades\', count(Col1) \'Consultas\'",0),"Sin datos todavía")'));
  h.getRange("D15").setValue("Por tipo de cliente").setFontWeight("bold");
  h.getRange("D16").setFormula(f_(q("Tipo de cliente", "Tipo de cliente")));
  h.getRange("G15").setValue("Por sucursal").setFontWeight("bold");
  h.getRange("G16").setFormula(f_(q("Sucursal", "Sucursal")));
  h.getRange("J15").setValue("Motivos de pérdida").setFontWeight("bold");
  h.getRange("J16").setFormula(f_(q("Motivo de pérdida", "Motivo")));

  // formato
  [h.getRange(4, 1, 1, 5), h.getRange(4, 7, 1, 2)].forEach(function (r) {
    r.setFontWeight("bold").setBackground("#121214").setFontColor("#ffffff");
  });
  h.getRange(5, 3, ETAPAS.length + 1, 1).setNumberFormat("0%");
  h.getRange(5, 4, ETAPAS.length + 1, 2).setNumberFormat('"$"#,##0');
  h.getRange("H6").setNumberFormat('"$"#,##0');
  h.getRange("H7").setNumberFormat("0%");
  h.getRange("H8").setNumberFormat('"$"#,##0');
  h.setColumnWidth(1, 220); h.setColumnWidths(2, 4, 120); h.setColumnWidth(7, 280); h.setColumnWidth(8, 120);
  h.setColumnWidth(4, 160); h.setColumnWidth(10, 160);

  // gráfico del embudo
  h.getCharts().forEach(function (ch) { h.removeChart(ch); });
  h.insertChart(h.newChart().asBarChart()
    .addRange(h.getRange(4, 1, ETAPAS.length + 1, 2))
    .setPosition(4, 10, 0, 0)
    .setOption("width", 460).setOption("height", 220)
    .setOption("title", "Oportunidades por etapa")
    .setOption("legend", { position: "none" })
    .setOption("colors", ["#d4006f"])
    .build());
}

/* ======================= GET ======================= */

function doGet(e) {
  const accion = (e && e.parameter && e.parameter.accion) || "productos";
  if (accion === "feed") {
    return ContentService.createTextOutput(feedMeta_()).setMimeType(ContentService.MimeType.CSV);
  }
  if (accion === "panel") return panelPolaris_(e.parameter.clave);
  return json_({ ok: true, actualizado: new Date().toISOString(), productos: productos_() });
}

function hojaProductos_() {
  const ss = SpreadsheetApp.getActive();
  return ss.getSheetByName(HOJA_PRODUCTOS) || ss.getSheets()[0];
}

function productos_() {
  const cache = CacheService.getScriptCache();
  const enCache = cache.get("productos");
  if (enCache) return JSON.parse(enCache);

  const valores = hojaProductos_().getDataRange().getDisplayValues();
  const cab = valores.shift().map(clave_);

  const lista = [];
  valores.forEach(function (fila) {
    const r = {};
    cab.forEach(function (k, i) { r[k] = String(fila[i] || "").trim(); });
    if (!r.sku || !(r.nombre || r.nombredelproducto)) return;
    if (r.activo && !esSi_(r.activo)) return;

    const imagenes = [];
    Object.keys(r)
      .filter(function (k) { return /^(imagen|foto|linkdegoogledrive|linkdrive|drive)\d*$/.test(k) || k === "imagenes"; })
      .sort()
      .forEach(function (k) {
        r[k].split(/[\s,;]+/).forEach(function (u) {
          if (!u) return;
          if (/\/folders\//.test(u)) imagenesDeCarpeta_(u).forEach(function (x) { imagenes.push(x); });
          else imagenes.push(u);
        });
      });

    lista.push({
      categoria: r.categoria || "Otros", sku: r.sku, nombre: r.nombre || r.nombredelproducto,
      marca: r.marca || "", precio: r.precio || "", descripcion: r.descripcion || "",
      imagenes: imagenes, activo: "sí", destacado: esSi_(r.destacado) ? "sí" : ""
    });
  });

  try { cache.put("productos", JSON.stringify(lista), CACHE_SEGUNDOS); } catch (err) { /* >100KB: sin caché */ }
  return lista;
}

function imagenesDeCarpeta_(url) {
  const m = url.match(/folders\/([\w-]+)/);
  if (!m) return [];
  try {
    const files = DriveApp.getFolderById(m[1]).getFiles();
    const out = [];
    while (files.hasNext()) {
      const f = files.next();
      if (f.getMimeType().indexOf("image/") === 0) out.push({ n: f.getName(), u: "https://drive.google.com/file/d/" + f.getId() + "/view" });
    }
    return out.sort(function (a, b) { return a.n.localeCompare(b.n); }).map(function (x) { return x.u; });
  } catch (err) {
    return [];
  }
}

/* ======================= POST: nueva oportunidad ======================= */

function doPost(e) {
  let d = {};
  try {
    d = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return json_({ ok: false, error: "json" });
  }
  if (d.website) return json_({ ok: true }); // honeypot

  let id, fila, previas = [], items = [];
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const h = hojaCrm_();
    fila = h.getLastRow() + 1;
    previas = buscarPrevias_(h, fila, d.telefono, d.email);
    id = "C-" + ("000" + (fila - 1)).slice(-4);
    items = itemsDeConsulta_(d);
    const multi = items.length > 1;
    const precio = multi ? "" : (items[0] ? items[0].precio : "");
    const cant = items.reduce(function (a, it) { return a + it.cantidad; }, 0) || 1;
    const ahora = new Date();
    d.sku = items.map(function (it) { return it.sku; }).join(", ");
    d.producto = multi ? items.map(function (it) { return it.cantidad + "× " + it.producto; }).join(" · ") : (items[0] ? items[0].producto : d.producto);
    d.categoria = items.map(function (it) { return it.categoria; }).filter(function (c, i, a) { return c && a.indexOf(c) === i; }).join(", ");

    const valores = {};
    valores["ID"] = id;
    valores["Fecha"] = ahora;
    valores["Etapa"] = "Nuevo";
    valores["Tipo de cliente"] = TIPOS_CLIENTE.indexOf(d.tipo) >= 0 ? d.tipo : (d.tipo || "");
    valores["Empresa"] = d.empresa;
    valores["Nombre"] = d.nombre;
    valores["Apellido"] = d.apellido;
    valores["Teléfono"] = d.telefono;
    valores["Email"] = d.email;
    valores["Sucursal"] = d.sucursal;
    valores["SKU"] = d.sku;
    valores["Producto"] = d.producto;
    valores["Categoría"] = d.categoria;
    valores["Precio lista"] = precio;
    valores["Cantidad"] = cant;
    valores["Mensaje del cliente"] = d.mensaje;
    valores["Última actualización"] = ahora;
    valores["Origen"] = d.url;
    valores["Event ID"] = d.event_id;
    valores["Ítems"] = items.length;

    const row = COL.map(function (k) { return seguro_(valores[k] == null ? "" : valores[k]); });
    h.getRange(fila, 1, 1, COL.length).setValues([row]);

    escribirDetalle_(id, ahora, ((d.nombre || "") + " " + (d.apellido || "")).trim() + (d.empresa ? " (" + d.empresa + ")" : ""), items);
    formulasFila_(h, fila, d.telefono);
  } finally {
    lock.releaseLock();
  }

  d.id = id;
  d.items = items;
  try { avisarPorMail_(d, { fila: fila, previas: previas }); } catch (err) { console.error(err); }
  try { enviarCapi_("Lead", d, d.event_id, { value: totalItems_(items), skus: items.map(function (it) { return it.sku; }), unidades: items.reduce(function (a, it) { return a + it.cantidad; }, 0) }, "website"); } catch (err) { console.error(err); }
  return json_({ ok: true, id: id });
}

/* ======================= Cambios en el CRM ======================= */

/** Disparador instalable (lo crea "instalar"). */
function alEditar(e) {
  if (!e || !e.range) return;
  const h = e.range.getSheet();
  if (h.getName() !== HOJA_CRM) return;
  const fila = e.range.getRow();
  if (fila < 2) return;

  const ahora = new Date();
  h.getRange(fila, C["Última actualización"]).setValue(ahora);

  // solo nos interesa el cambio de etapa (edición de una celda en la columna Etapa)
  if (e.range.getColumn() !== C["Etapa"] || e.range.getNumColumns() > 1 || e.range.getNumRows() > 1) return;
  const nueva = String(e.value || "");
  const anterior = String(e.oldValue || "");
  if (!nueva || nueva === anterior) return;

  const datos = h.getRange(fila, 1, 1, COL.length).getValues()[0];
  const v = function (k) { return datos[C[k] - 1]; };

  hojaHistorial_().appendRow([ahora, v("ID"), (v("Nombre") + " " + v("Apellido")).trim(), v("Producto"), anterior, nueva,
    Session.getActiveUser().getEmail() || ""]);

  // seguimiento sugerido si la oportunidad sigue abierta y no tiene fecha
  if (ETAPAS_CERRADAS.indexOf(nueva) < 0 && !v("Próximo contacto")) {
    const f = new Date(); f.setDate(f.getDate() + DIAS_SEGUIMIENTO); f.setHours(0, 0, 0, 0);
    h.getRange(fila, C["Próximo contacto"]).setValue(f);
  }
  if (ETAPAS_CERRADAS.indexOf(nueva) >= 0) h.getRange(fila, C["Próximo contacto"]).clearContent();

  // venta ganada → Purchase por Conversions API (valor: monto cotizado o valor estimado)
  if (nueva === "Ganado") {
    const valor = Number(v("Monto cotizado")) || Number(v("Valor estimado")) || 0;
    try {
      enviarCapi_("Purchase", {
        email: v("Email"), telefono: v("Teléfono"), nombre: v("Nombre"), apellido: v("Apellido"),
        sku: v("SKU"), producto: v("Producto"), categoria: v("Categoría"), url: v("Origen")
      }, "won-" + v("ID"), { value: valor }, "system_generated");
    } catch (err) { console.error(err); }
  }
}

/* ======================= Aviso por mail ======================= */

/** IDs de consultas anteriores del mismo teléfono o email. */
function buscarPrevias_(h, filaNueva, tel, email) {
  if (filaNueva <= 2) return [];
  const n = filaNueva - 2;
  const ids = h.getRange(2, C["ID"], n).getValues();
  const tels = h.getRange(2, C["Teléfono"], n).getValues();
  const mails = h.getRange(2, C["Email"], n).getValues();
  const t = soloDigitos_(tel).slice(-8), m = String(email || "").trim().toLowerCase();
  const out = [];
  for (let i = 0; i < n; i++) {
    const ti = soloDigitos_(tels[i][0]).slice(-8), mi = String(mails[i][0] || "").trim().toLowerCase();
    if ((t && ti === t) || (m && mi === m)) out.push(ids[i][0]);
  }
  return out;
}

/** Link directo a una fila del CRM. */
function linkFilaCrm_(fila) {
  const ss = SpreadsheetApp.getActive();
  const h = ss.getSheetByName(HOJA_CRM);
  return ss.getUrl() + "#gid=" + h.getSheetId() + (fila ? "&range=A" + fila : "");
}

function avisarPorMail_(d, ctx) {
  const to = destinatarios_(d.sucursal);
  if (!to) return;
  ctx = ctx || {};
  const items = (d.items && d.items.length) ? d.items : itemsDeConsulta_(d);
  const multi = items.length > 1;
  const unidades = items.reduce(function (a, it) { return a + it.cantidad; }, 0);
  const valor = totalItems_(items);
  const sinPrecio = items.filter(function (it) { return !it.precio; }).length;
  const esB2B = d.tipo && d.tipo !== "Particular";
  const previas = ctx.previas || [];

  const queCosa = multi ? "tu pedido de cotización (" + items.map(function (it) { return it.cantidad + "× " + it.producto; }).join(", ") + ")"
    : (items[0] ? items[0].producto : "el producto") + (unidades > 1 ? " (" + unidades + " unidades)" : "");
  const saludo = "Hola " + (d.nombre || "") + "! 👋 Te escribo de " + NEGOCIO + " por " + (multi ? "" : "tu consulta sobre ") + queCosa + ".";
  const waCliente = waLink_(d.telefono, saludo.slice(0, 1200));
  const telLink = "tel:+" + waLink_(d.telefono).replace(/\D/g, "");

  // asunto: prioridad visible en la bandeja
  const etiqueta = (esB2B ? "🔵 " + d.tipo : "Particular") +
    (multi ? " · " + items.length + " productos" : "") +
    (unidades > 1 ? " · " + unidades + " u" : "") + (valor ? " · " + fmt_(valor) + (sinPrecio ? " +" : "") : "") +
    (previas.length ? " · Recurrente" : "");
  const titulo = multi ? "Cotización de " + items.length + " productos" : (items[0] ? items[0].producto : d.sku);
  const asunto = etiqueta + " — " + titulo + " — " + ((d.nombre || "") + " " + (d.apellido || "")).trim() + " (" + d.id + ")";

  const fila = function (k, v) {
    return v ? '<tr><td style="padding:6px 0;color:#6b7280;width:110px;vertical-align:top;font-size:14px">' + k +
      '</td><td style="padding:6px 0;font-size:14px;color:#111827">' + v + '</td></tr>' : "";
  };
  const boton = function (txt, url, color) {
    return '<a href="' + esc_(url) + '" style="display:inline-block;margin:0 8px 8px 0;padding:12px 18px;border-radius:8px;' +
      'background:' + color + ';color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px">' + txt + '</a>';
  };
  const lineaItem = function (it) {
    return '<tr style="border-bottom:1px solid #eef0f4">' +
      '<td style="width:64px;padding:10px 12px 10px 0;vertical-align:middle">' +
      (it.foto ? '<img src="' + esc_(it.foto) + '" width="56" height="56" style="display:block;width:56px;height:56px;object-fit:contain;border:1px solid #e2e6ef;border-radius:6px" alt="">' : '') + '</td>' +
      '<td style="padding:10px 8px 10px 0;vertical-align:middle;font-size:14px;color:#111827"><b>' + esc_(it.producto) + '</b>' +
      '<div style="font-size:12px;color:#6b7280">SKU ' + esc_(it.sku) + (it.precio ? ' · ' + fmt_(it.precio) + ' c/u' : '') + '</div></td>' +
      '<td style="padding:10px 8px;vertical-align:middle;font-size:14px;text-align:center;white-space:nowrap">× <b>' + it.cantidad + '</b></td>' +
      '<td style="padding:10px 0;vertical-align:middle;font-size:14px;text-align:right;white-space:nowrap;color:' + (it.precio ? '#d61f2c;font-weight:bold' : '#6b7280') + '">' +
      (it.precio ? fmt_(it.precio * it.cantidad) : 'a consultar') + '</td></tr>';
  };

  const html =
    '<div style="background:#f4f6fb;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">' +
    '<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e6ef">' +
    '<div style="background:' + COLOR_MARCA + ';padding:16px 22px;color:#ffffff">' +
    '<div style="font-size:12px;letter-spacing:1px;opacity:.8;text-transform:uppercase">' + NEGOCIO + ' · ' + (multi ? 'Nueva cotización web' : 'Nueva consulta web') + '</div>' +
    '<div style="font-size:20px;font-weight:bold;margin-top:4px">' + esc_(d.id) + (esB2B ? ' · <span style="color:#93c5fd">' + esc_(d.tipo) + '</span>' : '') + '</div></div>' +
    // productos
    '<div style="padding:12px 22px 4px"><table role="presentation" style="width:100%;border-collapse:collapse">' +
    items.map(lineaItem).join("") + '</table>' +
    '<div style="text-align:right;padding:10px 0 4px;font-size:14px;color:#374151">' +
    items.length + (items.length === 1 ? ' producto' : ' productos') + ' · ' + unidades + (unidades === 1 ? ' unidad' : ' unidades') +
    (valor ? '<br>Valor estimado: <b style="font-size:18px;color:#d61f2c">' + fmt_(valor) + '</b>' : '') +
    (sinPrecio ? '<br><span style="color:#6b7280;font-size:12px">' + (valor ? '+ ' : '') + sinPrecio + (sinPrecio === 1 ? ' producto' : ' productos') + ' a consultar precio</span>' : '') +
    '</div></div>' +
    (previas.length ? '<div style="margin:8px 22px 0;padding:10px 12px;background:#fef3c7;border-radius:8px;font-size:13px;color:#92400e">' +
      '🔁 <b>Cliente recurrente:</b> ya consultó ' + previas.length + (previas.length === 1 ? ' vez' : ' veces') + ' antes (' + esc_(previas.join(", ")) + ').</div>' : '') +
    '<div style="padding:14px 22px 4px"><table role="presentation" style="width:100%;border-collapse:collapse">' +
    fila("Cliente", "<b>" + esc_(((d.nombre || "") + " " + (d.apellido || "")).trim()) + "</b>") +
    fila("Empresa", d.empresa ? esc_(d.empresa) : "") +
    fila("Tipo", esc_(d.tipo || "")) +
    fila("Teléfono", esc_(d.telefono)) +
    fila("Email", esc_(d.email)) +
    fila("Sucursal", esc_(d.sucursal || "")) +
    fila("Mensaje", d.mensaje ? '<i>"' + esc_(d.mensaje) + '"</i>' : "") +
    '</table></div>' +
    '<div style="padding:12px 22px 6px">' +
    boton("Responder por WhatsApp", waCliente, "#1fa855") +
    boton("Llamar", telLink, COLOR_ACENTO) +
    boton("Ver en el CRM", linkFilaCrm_(ctx.fila), "#374151") + '</div>' +
    (multi ? '' : '<div style="padding:0 22px 14px;font-size:13px"><a href="' + esc_(d.url) + '" style="color:' + COLOR_ACENTO + '">Ver el producto en la web</a></div>') +
    '<div style="background:#eef2ff;padding:12px 22px;font-size:12px;color:#3730a3">⏱️ Respondé en menos de 15 minutos: las consultas que se atienden rápido cierran mucho más. ' +
    'Después, pasá la etapa a <b>Contactado</b> en el CRM.</div>' +
    '</div></div>';

  MailApp.sendEmail({ to: to, subject: asunto, htmlBody: html, replyTo: d.email || undefined, name: NEGOCIO + " · Catálogo web" });
}

/** NOTIFY_EMAIL + (opcional) mail de la sucursal: propiedad NOTIFY_EMAIL_CAPITAL, NOTIFY_EMAIL_RAWSON, etc. */
function destinatarios_(sucursal) {
  const lista = String(prop_("NOTIFY_EMAIL") || "").split(",");
  const ultima = String(sucursal || "").trim().split(/\s+/).pop();
  if (ultima) lista.push.apply(lista, String(prop_("NOTIFY_EMAIL_" + clave_(ultima).toUpperCase()) || "").split(","));
  const vistos = {};
  return lista.map(function (x) { return x.trim(); }).filter(function (x) {
    if (!x || vistos[x.toLowerCase()]) return false; vistos[x.toLowerCase()] = true; return true;
  }).join(",");
}

/* ======================= Resumen diario ======================= */

/** Mail diario con lo que hay que atender hoy. Lo dispara "instalar" todos los días a HORA_RESUMEN. */
function resumenDiario() {
  const to = prop_("NOTIFY_EMAIL");
  if (!to) return;
  const h = SpreadsheetApp.getActive().getSheetByName(HOJA_CRM);
  if (!h || h.getLastRow() < 2) return;
  const datos = h.getRange(2, 1, h.getLastRow() - 1, COL.length).getValues();
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const manana = new Date(hoy); manana.setDate(manana.getDate() + 1);
  const tz = Session.getScriptTimeZone();

  const nuevos = [], vencidos = [], paraHoy = [];
  let abiertas = 0, valorAbierto = 0;
  datos.forEach(function (r, i) {
    const v = function (k) { return r[C[k] - 1]; };
    if (!v("ID")) return;
    const etapa = String(v("Etapa"));
    if (ETAPAS_CERRADAS.indexOf(etapa) >= 0) return;
    abiertas++;
    valorAbierto += Number(v("Monto cotizado")) || Number(v("Valor estimado")) || 0;
    const item = { fila: i + 2, id: v("ID"), cliente: ((v("Nombre") || "") + " " + (v("Apellido") || "")).trim() + (v("Empresa") ? " (" + v("Empresa") + ")" : ""),
      producto: v("Producto"), etapa: etapa, fecha: v("Fecha"), prox: v("Próximo contacto"), paso: v("Próximo paso") };
    if (etapa === "Nuevo") nuevos.push(item);
    const prox = v("Próximo contacto");
    if (prox instanceof Date) {
      if (prox < hoy) vencidos.push(item);
      else if (prox < manana) paraHoy.push(item);
    }
  });
  if (!nuevos.length && !vencidos.length && !paraHoy.length) return; // nada que atender: no molestar

  const fmtF = function (f) { return f instanceof Date ? Utilities.formatDate(f, tz, "dd/MM HH:mm") : ""; };
  const fmtD = function (f) { return f instanceof Date ? Utilities.formatDate(f, tz, "dd/MM") : ""; };
  const tabla = function (titulo, color, items, extra) {
    if (!items.length) return "";
    return '<h3 style="margin:22px 0 8px;font-size:15px;color:' + color + '">' + titulo + ' (' + items.length + ')</h3>' +
      '<table role="presentation" style="width:100%;border-collapse:collapse;font-size:13px">' +
      items.map(function (it) {
        return '<tr style="border-bottom:1px solid #e5e7eb"><td style="padding:8px 6px 8px 0;white-space:nowrap"><a href="' + linkFilaCrm_(it.fila) +
          '" style="color:' + COLOR_ACENTO + ';font-weight:bold">' + esc_(it.id) + '</a></td>' +
          '<td style="padding:8px 6px">' + esc_(it.cliente) + '<br><span style="color:#6b7280">' + esc_(it.producto) + '</span></td>' +
          '<td style="padding:8px 0;color:#6b7280;text-align:right;white-space:nowrap">' + extra(it) + '</td></tr>';
      }).join("") + '</table>';
  };

  const html =
    '<div style="background:#f4f6fb;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">' +
    '<div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e6ef">' +
    '<div style="background:' + COLOR_MARCA + ';padding:16px 22px;color:#fff"><div style="font-size:12px;letter-spacing:1px;opacity:.8;text-transform:uppercase">' +
    NEGOCIO + ' · CRM</div><div style="font-size:20px;font-weight:bold;margin-top:4px">Resumen del ' + Utilities.formatDate(new Date(), tz, "dd/MM/yyyy") + '</div></div>' +
    '<div style="padding:16px 22px">' +
    '<table role="presentation" style="width:100%;border-collapse:collapse;text-align:center"><tr>' +
    [["Sin tomar", nuevos.length, "#d4006f"], ["Vencidos", vencidos.length, "#b91c1c"], ["Para hoy", paraHoy.length, "#92400e"], ["Abiertas", abiertas, "#111827"]]
      .map(function (k) { return '<td style="padding:8px"><div style="font-size:26px;font-weight:bold;color:' + k[2] + '">' + k[1] +
        '</div><div style="font-size:12px;color:#6b7280">' + k[0] + '</div></td>'; }).join("") +
    '</tr></table>' +
    (valorAbierto ? '<p style="font-size:13px;color:#374151;text-align:center;margin:4px 0 0">Valor del pipeline abierto: <b>' + fmt_(valorAbierto) + '</b></p>' : '') +
    tabla("🔵 Consultas nuevas sin tomar", "#d4006f", nuevos, function (it) { return "entró " + fmtF(it.fecha); }) +
    tabla("🔴 Seguimientos vencidos", "#b91c1c", vencidos, function (it) { return it.etapa + "<br>venció " + fmtD(it.prox); }) +
    tabla("🟡 Seguimientos para hoy", "#92400e", paraHoy, function (it) { return it.etapa + (it.paso ? "<br>" + esc_(it.paso) : ""); }) +
    '<p style="margin:22px 0 4px"><a href="' + linkFilaCrm_() + '" style="display:inline-block;padding:12px 18px;border-radius:8px;background:' + COLOR_ACENTO +
    ';color:#fff;text-decoration:none;font-weight:bold;font-size:14px">Abrir el CRM</a></p>' +
    '</div></div></div>';

  MailApp.sendEmail({
    to: to,
    subject: "Resumen CRM: " + nuevos.length + " sin tomar · " + vencidos.length + " vencidos · " + paraHoy.length + " para hoy",
    htmlBody: html,
    name: NEGOCIO + " · CRM"
  });
}

/* ======================= Meta Conversions API (opcional) ======================= */

function enviarCapi_(evento, d, eventId, extra, origen) {
  const pixel = prop_("META_PIXEL_ID");
  const token = prop_("META_ACCESS_TOKEN");
  if (!pixel || !token) return;

  let tel = String(d.telefono || "").replace(/\D/g, "").replace(/^0/, "");
  if (tel && tel.indexOf("54") !== 0) tel = "54" + tel;

  const userData = {};
  const hashed = {
    em: sha256_(String(d.email || "").trim().toLowerCase()),
    ph: sha256_(tel),
    fn: sha256_(normalizarTexto_(d.nombre)),
    ln: sha256_(normalizarTexto_(d.apellido)),
    ct: sha256_("sanjuan"),
    country: sha256_("ar")
  };
  Object.keys(hashed).forEach(function (k) { if (hashed[k]) userData[k] = [hashed[k]]; });
  if (d.user_agent) userData.client_user_agent = d.user_agent;
  if (d.fbp) userData.fbp = d.fbp;
  if (d.fbc) userData.fbc = d.fbc;

  const ev = {
    event_name: evento,
    event_time: Math.floor(Date.now() / 1000),
    event_id: eventId,
    action_source: origen || "website",
    user_data: userData,
    custom_data: {
      content_ids: (extra && extra.skus) || String(d.sku || "").split(/,\s*/).filter(String),
      content_type: "product", content_name: d.producto, content_category: d.categoria,
      num_items: (extra && extra.unidades) || undefined,
      value: (extra && extra.value) || 0, currency: "ARS"
    }
  };
  if (ev.action_source === "website") ev.event_source_url = d.url;

  const body = { data: [ev] };
  const test = prop_("META_TEST_CODE");
  if (test) body.test_event_code = test;

  const version = prop_("META_API_VERSION") || "v21.0";
  const res = UrlFetchApp.fetch("https://graph.facebook.com/" + version + "/" + pixel + "/events?access_token=" + encodeURIComponent(token), {
    method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) console.error("CAPI " + res.getResponseCode() + ": " + res.getContentText());
}

/* ======================= Feed para el catálogo de Meta ======================= */

function feedMeta_() {
  const sitio = (prop_("SITE_URL") || "").replace(/\/$/, "");
  const cols = ["id", "title", "description", "availability", "condition", "price", "link", "image_link", "additional_image_link", "brand", "product_type"];
  const filas = [cols];
  productos_().forEach(function (p) {
    const precio = Number(String(p.precio).replace(/[^\d,]/g, "").replace(",", "."));
    if (!precio || !p.imagenes.length) return; // Meta exige precio e imagen
    const imgs = p.imagenes.map(imagenDirecta_);
    filas.push([p.sku, p.nombre.slice(0, 150), (p.descripcion || p.nombre).slice(0, 5000), "in stock", "new",
      precio.toFixed(2) + " ARS", sitio + "/producto.html?sku=" + encodeURIComponent(p.sku), imgs[0],
      imgs.slice(1, 10).join(","), p.marca || "AMG Pinturerías", p.categoria]);
  });
  return filas.map(function (f) {
    return f.map(function (v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; }).join(",");
  }).join("\n");
}

function imagenDirecta_(url) {
  const m = String(url).match(/(?:\/d\/|[?&]id=)([\w-]{10,})/);
  return m ? "https://lh3.googleusercontent.com/d/" + m[1] + "=w1200" : url;
}

/* ======================= Utilidades del menú ======================= */

function hacerPublicasLasImagenes() {
  CacheService.getScriptCache().remove("productos");
  const ids = {};
  hojaProductos_().getDataRange().getDisplayValues().forEach(function (fila) {
    fila.forEach(function (c) {
      String(c).split(/[\s,;]+/).forEach(function (u) {
        const f = u.match(/folders\/([\w-]+)/);
        const a = u.match(/(?:\/file\/d\/|[?&]id=)([\w-]{10,})/);
        if (f) ids[f[1]] = "carpeta";
        else if (a) ids[a[1]] = "archivo";
      });
    });
  });
  let ok = 0, err = 0;
  Object.keys(ids).forEach(function (id) {
    try {
      const item = ids[id] === "carpeta" ? DriveApp.getFolderById(id) : DriveApp.getFileById(id);
      item.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      if (ids[id] === "carpeta") {
        const files = item.getFiles();
        while (files.hasNext()) files.next().setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      }
      ok++;
    } catch (e) { err++; }
  });
  SpreadsheetApp.getUi().alert("Imágenes públicas: " + ok + (err ? "\nNo se pudieron cambiar: " + err + " (¿son de otra cuenta?)" : ""));
}

function revisarProductos() {
  const hoja = hojaProductos_();
  const v = hoja.getDataRange().getDisplayValues();
  const cab = v[0].map(clave_);
  const iSku = cab.indexOf("sku"), iNom = cab.indexOf("nombre");
  const iImg = cab.findIndex(function (k) { return /^(imagen|foto|linkdegoogledrive|imagenes)/.test(k); });
  const vistos = {};
  const problemas = [];
  for (let r = 1; r < v.length; r++) {
    const f = v[r];
    if (!f.join("").trim()) continue;
    const mal = [];
    if (!f[iSku]) mal.push("sin SKU");
    else if (vistos[f[iSku]]) mal.push("SKU repetido");
    if (iNom >= 0 && !f[iNom]) mal.push("sin nombre");
    if (iImg >= 0 && !f[iImg]) mal.push("sin imagen");
    vistos[f[iSku]] = true;
    hoja.getRange(r + 1, 1, 1, v[0].length).setBackground(mal.length ? "#fde2e2" : null);
    if (mal.length) problemas.push("Fila " + (r + 1) + ": " + mal.join(", "));
  }
  SpreadsheetApp.getUi().alert(problemas.length ? problemas.join("\n") : "Todo en orden ✔");
}

/* ======================= helpers ======================= */

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ""; }
function clave_(s) { return String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, ""); }
function esSi_(v) { return ["si", "sí", "yes", "true", "1", "x"].indexOf(String(v).toLowerCase().trim()) >= 0; }
function normalizarTexto_(s) { return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, ""); }
function esc_(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function seguro_(v) { return typeof v === "string" && /^[=+\-@]/.test(v) ? "'" + v : v; }
function colLetra_(n) { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function waLink_(tel, texto) {
  let t = String(tel || "").replace(/\D/g, "").replace(/^0/, "");
  if (t.indexOf("54") === 0) t = t.slice(2);
  if (t.indexOf("9") !== 0) t = "9" + t;
  return "https://wa.me/54" + t + (texto ? "?text=" + encodeURIComponent(texto) : "");
}
function totalItems_(items) { return (items || []).reduce(function (a, it) { return a + (Number(it.precio) || 0) * (it.cantidad || 1); }, 0); }
function soloDigitos_(v) { return String(v == null ? "" : v).replace(/\D/g, ""); }
function fmt_(n) { return "$" + Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
function sha256_(s) {
  if (!s) return undefined;
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ("0" + (b & 0xff).toString(16)).slice(-2); }).join("");
}
