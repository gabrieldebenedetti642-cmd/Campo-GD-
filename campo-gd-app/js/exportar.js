import { el, toast, todayISO } from "./utils.js";

// "Descargar Excel" de cada pestaña. Baja las tablas que se ven en pantalla (con el filtro que
// tengas puesto), una hoja por tabla, más una hoja "Resumen" con los cuadros de totales.
//
// El .xlsx se arma acá mismo, sin librerías ni internet: un .xlsx es un zip con unos pocos
// archivos de texto (XML). Los números y las fechas salen como números y fechas de verdad
// (se pueden sumar y ordenar en Excel) y se muestran igual que en la pantalla ("USD 1.234", "7 %").

const MIME_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/* ------------------------------ ZIP (sin comprimir) ------------------------------ */

const TABLA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLA_CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function armarZip(archivos) {
  const enc = new TextEncoder();
  const ahora = new Date();
  const dosHora = (ahora.getHours() << 11) | (ahora.getMinutes() << 5) | (ahora.getSeconds() >> 1);
  const dosFecha = ((ahora.getFullYear() - 1980) << 9) | ((ahora.getMonth() + 1) << 5) | ahora.getDate();
  const locales = [];
  const centrales = [];
  let offset = 0;
  archivos.forEach((a) => {
    const nombre = enc.encode(a.nombre);
    const datos = enc.encode(a.texto);
    const crc = crc32(datos);
    const n = datos.length;
    const loc = new DataView(new ArrayBuffer(30));
    loc.setUint32(0, 0x04034b50, true);
    loc.setUint16(4, 20, true);
    loc.setUint16(6, 0x0800, true); // nombres en UTF-8
    loc.setUint16(8, 0, true); // sin compresión
    loc.setUint16(10, dosHora, true);
    loc.setUint16(12, dosFecha, true);
    loc.setUint32(14, crc, true);
    loc.setUint32(18, n, true);
    loc.setUint32(22, n, true);
    loc.setUint16(26, nombre.length, true);
    locales.push(new Uint8Array(loc.buffer), nombre, datos);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(12, dosHora, true);
    cd.setUint16(14, dosFecha, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, n, true);
    cd.setUint32(24, n, true);
    cd.setUint16(28, nombre.length, true);
    cd.setUint32(42, offset, true);
    centrales.push(new Uint8Array(cd.buffer), nombre);
    offset += 30 + nombre.length + n;
  });
  const tamCentral = centrales.reduce((s, b) => s + b.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true);
  fin.setUint16(8, archivos.length, true);
  fin.setUint16(10, archivos.length, true);
  fin.setUint32(12, tamCentral, true);
  fin.setUint32(16, offset, true);
  return new Blob([...locales, ...centrales, new Uint8Array(fin.buffer)], { type: MIME_XLSX });
}

/* ------------------------------ ARMADO DEL .XLSX ------------------------------ */

// Saca los pedazos de emoji incompletos (UTF-16 suelto), que Excel no acepta (sin usar regex nuevas que algunos navegadores viejos no entienden).
const sinSueltos = (t) => {
  let r = "";
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = t.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { r += t[i] + t[i + 1]; i++; }
    } else if (c < 0xdc00 || c > 0xdfff) r += t[i];
  }
  return r;
};
const esc = (s) =>
  sinSueltos(String(s))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colLetra(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// hojas: [{ nombre, filas: [[celda, ...], ...] }]. La primera fila es el encabezado.
// celda: { t: "s", v: texto } | { t: "n", v: número, fmt?: código } | { t: "d", v: número de serie } | { t: "b" } (vacía)
export function armarXlsx(hojas) {
  const formatos = []; // códigos de formato de número propios (los ids empiezan en 164)
  const estilos = [{ numFmt: 0 }, { numFmt: 0, encabezado: true }]; // 0 normal, 1 encabezado
  const estiloDe = (fmt) => {
    let i = formatos.indexOf(fmt);
    if (i < 0) { formatos.push(fmt); i = formatos.length - 1; }
    const id = 164 + i;
    let e = estilos.findIndex((x) => x.numFmt === id);
    if (e < 0) { estilos.push({ numFmt: id }); e = estilos.length - 1; }
    return e;
  };

  const nombres = new Set();
  const nombreHoja = (n) => {
    let base = String(n || "Hoja").replace(/[\[\]:*?\/\\]/g, " ").replace(/\s+/g, " ").trim().replace(/^'+|'+$/g, "").slice(0, 31) || "Hoja";
    let nom = base, k = 2;
    while (nombres.has(nom.toLowerCase())) { const suf = " (" + k++ + ")"; nom = base.slice(0, 31 - suf.length) + suf; }
    nombres.add(nom.toLowerCase());
    return nom;
  };

  const xmlHojas = hojas.map((h) => {
    const nCols = Math.max(1, ...h.filas.map((f) => f.length));
    const anchos = new Array(nCols).fill(8);
    const filasXml = h.filas.map((fila, r) => {
      const celdas = fila.map((c, j) => {
        const ref = colLetra(j) + (r + 1);
        if (!c || c.t === "b") return "";
        let largo = 0;
        let xml;
        if (c.t === "n" || c.t === "d") {
          const s = c.t === "d" ? estiloDe("dd/mm/yyyy") : c.fmt ? estiloDe(c.fmt) : 0;
          xml = `<c r="${ref}" s="${s}"><v>${c.v}</v></c>`;
          largo = c.t === "d" ? 10 : String(c.v).length + (c.fmt ? 4 : 0);
        } else {
          const txt = String(c.v);
          const s = r === 0 ? 1 : 0;
          xml = `<c r="${ref}" t="inlineStr"${s ? ` s="${s}"` : ""}><is><t xml:space="preserve">${esc(txt)}</t></is></c>`;
          largo = txt.length * (r === 0 ? 1.15 : 1);
        }
        anchos[j] = Math.max(anchos[j], Math.min(60, largo + 2));
        return xml;
      }).join("");
      return `<row r="${r + 1}">${celdas}</row>`;
    }).join("");
    const cols = anchos.map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w.toFixed(1)}" customWidth="1"/>`).join("");
    const filtro = h.filas.length > 1 ? `<autoFilter ref="A1:${colLetra(nCols - 1)}${h.filas.length}"/>` : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<dimension ref="A1:${colLetra(nCols - 1)}${Math.max(1, h.filas.length)}"/>` +
      `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="15"/>` +
      `<cols>${cols}</cols><sheetData>${filasXml}</sheetData>${filtro}</worksheet>`;
  });

  const numFmts = formatos.length
    ? `<numFmts count="${formatos.length}">${formatos.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join("")}</numFmts>`
    : "";
  const xfs = estilos.map((e) =>
    `<xf numFmtId="${e.numFmt}" fontId="${e.encabezado ? 1 : 0}" fillId="${e.encabezado ? 2 : 0}" borderId="0" xfId="0"` +
    `${e.numFmt ? ' applyNumberFormat="1"' : ""}${e.encabezado ? ' applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' : "/>"}`).join("");
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    numFmts +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF2D5A3D"/><bgColor indexed="64"/></patternFill></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${estilos.length}">${xfs}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const nombresXml = hojas.map((h) => nombreHoja(h.nombre));
  const archivos = [
    { nombre: "[Content_Types].xml", texto: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { nombre: "_rels/.rels", texto: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { nombre: "xl/workbook.xml", texto: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
      nombresXml.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + `</sheets></workbook>` },
    { nombre: "xl/_rels/workbook.xml.rels", texto: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
      `<Relationship Id="rId${hojas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { nombre: "xl/styles.xml", texto: styles },
    ...xmlHojas.map((x, i) => ({ nombre: `xl/worksheets/sheet${i + 1}.xml`, texto: x })),
  ];
  return armarZip(archivos);
}

/* ------------------------- LECTURA DE LO QUE SE VE EN PANTALLA ------------------------- */

const UNIDADES = ["%", "kg", "kg/ha", "kg/día", "tn", "ha", "mm", "días", "cab.", "cab", "UG", "UG/ha", "USD/ha"];
const RE_NUM = /^(-)?\s*(USD|U\$S|US\$|\$)?\s*(-)?\s*(\d[\d.,]*)(?:\s*([A-Za-zÁÉÍÓÚáéíóúñ%/.]{1,6}))?$/;

// Qué formato de número usa un texto: "es" (1.234,5 o 1.234.567), "punto" (0.770, 12.5) o null si no se sabe (1.234).
function evidencia(t) {
  const m = RE_NUM.exec(t);
  if (!m || (m[5] && !UNIDADES.includes(m[5]))) return null;
  const cuerpo = m[4];
  if (cuerpo.includes(",") || /^\d{1,3}(\.\d{3}){2,}$/.test(cuerpo)) return "es";
  if (/^\d+\.\d{1,2}$/.test(cuerpo) || /^\d+\.\d{4,}$/.test(cuerpo) || /^0\.\d{3}$/.test(cuerpo)) return "punto";
  return null;
}

const serieFecha = (d, m, a) => Date.UTC(a, m - 1, d) / 86400000 + 25569;

// Las columnas de GDP (kg por día) son las únicas que muestran decimales con punto y 3 decimales (0.770);
// el resto de la app escribe los miles con punto (1.234) y los decimales con coma (1.234,5).
const COLUMNA_CON_PUNTO = /GDP|ganancia diaria/i;

// Pasa el texto de una celda a número, fecha o texto. Si la celda trae el valor exacto (data-valor) se usa ese,
// porque en pantalla los montos se ven redondeados.
function leerCelda(texto, modoCol, exacto) {
  const r = leerCeldaVista(texto, modoCol);
  if (r.t === "n" && exacto !== undefined && exacto !== null && exacto !== "" && isFinite(Number(exacto))) r.v = Number(exacto);
  return r;
}

function leerCeldaVista(texto, modoCol) {
  const t = String(texto).replace(/\s+/g, " ").trim();
  if (!t || /^[-–—]$/.test(t)) return { t: "b" };
  let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  if (m) {
    const [d, mes, a] = [+m[1], +m[2], +m[3]];
    const f = new Date(Date.UTC(a, mes - 1, d));
    if (f.getUTCFullYear() === a && f.getUTCMonth() === mes - 1 && f.getUTCDate() === d) return { t: "d", v: serieFecha(d, mes, a) };
    return { t: "s", v: t };
  }
  m = RE_NUM.exec(t);
  if (!m || (m[5] && !UNIDADES.includes(m[5]))) return { t: "s", v: t };
  const neg = !!(m[1] || m[3]);
  const prefijo = m[2] || "";
  const cuerpo = m[4];
  const unidad = m[5] || "";
  let valor, decimales = 0, miles = false;
  if (cuerpo.includes(",")) {
    if (!/^(\d{1,3}(\.\d{3})*|\d+),\d+$/.test(cuerpo)) return { t: "s", v: t };
    const [ent, dec] = cuerpo.split(",");
    valor = parseFloat(ent.replace(/\./g, "") + "." + dec);
    decimales = dec.length;
    miles = ent.includes(".");
  } else if (cuerpo.includes(".")) {
    const ev = evidencia(t);
    let modo = ev || modoCol;
    // con USD o $ adelante, un 1.234 sin otra pista es de miles (así escribe los montos la app)
    if (!modo && /^[1-9]\d{0,2}\.\d{3}$/.test(cuerpo)) modo = "es";
    if (modo === "es" && /^\d{1,3}(\.\d{3})+$/.test(cuerpo)) {
      valor = parseFloat(cuerpo.replace(/\./g, ""));
      miles = true;
    } else if (modo === "punto" && /^\d+\.\d+$/.test(cuerpo)) {
      valor = parseFloat(cuerpo);
      decimales = cuerpo.split(".")[1].length;
    } else {
      return { t: "s", v: t };
    }
  } else {
    // enteros: los códigos largos (caravanas, DICOSE) o con ceros adelante son texto, no números
    if ((cuerpo.length > 8 && !prefijo) || (/^0\d/.test(cuerpo))) return { t: "s", v: t };
    valor = parseInt(cuerpo, 10);
  }
  if (!isFinite(valor)) return { t: "s", v: t };
  if (neg) valor = -valor;
  const sufijo = unidad ? (unidad === "%" ? " %" : " " + unidad) : "";
  const pre = prefijo ? prefijo + " " : "";
  let fmt;
  if (pre || sufijo || miles || decimales) {
    fmt = (pre ? `"${pre}"` : "") + (miles ? "#,##0" : "0") + (decimales ? "." + "0".repeat(decimales) : "") + (sufijo ? `"${sufijo}"` : "");
  }
  return fmt ? { t: "n", v: valor, fmt } : { t: "n", v: valor };
}

function textoCelda(td) {
  const campo = td.querySelector("input:not([type=checkbox]):not([type=hidden]), select, textarea");
  if (campo) {
    if (campo.tagName === "SELECT") return campo.selectedOptions[0] ? campo.selectedOptions[0].textContent : "";
    return campo.value;
  }
  const copia = td.cloneNode(true);
  copia.querySelectorAll("button, .row-actions, svg, script, style, input[type=checkbox]").forEach((n) => n.remove());
  return copia.textContent;
}

// Una tabla de la pantalla pasa a una matriz de celdas. Las columnas de botones (sin título) se dejan afuera.
function tablaAFilas(tabla) {
  const trs = [...tabla.querySelectorAll("tr")].filter((tr) => tr.closest("table") === tabla);
  const matriz = trs.map((tr) => {
    const fila = [];
    [...tr.children].forEach((td) => {
      if (td.tagName !== "TD" && td.tagName !== "TH") return;
      fila.push({ th: td.tagName === "TH", exacto: td.getAttribute("data-valor"), texto: textoCelda(td).replace(/\s+/g, " ").trim(), oculta: td.querySelector("input[type=checkbox]") !== null && !td.textContent.trim() });
      for (let k = 1; k < (td.colSpan || 1); k++) fila.push({ th: td.tagName === "TH", texto: "" });
    });
    return fila;
  }).filter((f) => f.length);
  if (!matriz.length) return [];
  const nCols = Math.max(...matriz.map((f) => f.length));
  const nEnc = matriz.findIndex((f) => !f.every((c) => c.th)) < 0 ? matriz.length : Math.max(1, matriz.findIndex((f) => !f.every((c) => c.th)));
  const sirve = [];
  for (let j = 0; j < nCols; j++) {
    const vacia = matriz.every((f) => !f[j] || (!f[j].texto || f[j].oculta));
    const encVacio = matriz.slice(0, nEnc).every((f) => !f[j] || !f[j].texto);
    // se descarta la columna si no tiene título y no tiene nada, o si es solo de casilleros
    sirve.push(!(vacia || (encVacio && matriz.slice(nEnc).every((f) => !f[j] || !f[j].texto))));
  }
  // modo de número por columna (para saber si 0.770 son decimales o 1.234 son miles)
  const modos = [];
  for (let j = 0; j < nCols; j++) {
    const ev = new Set(matriz.slice(nEnc).map((f) => (f[j] ? evidencia(f[j].texto) : null)).filter(Boolean));
    const titulo = matriz.slice(0, nEnc).map((f) => (f[j] ? f[j].texto : "")).join(" ");
    modos.push(ev.size === 1 ? [...ev][0] : COLUMNA_CON_PUNTO.test(titulo) ? "punto" : "es");
  }
  const filas = [];
  matriz.forEach((f, r) => {
    const out = [];
    for (let j = 0; j < nCols; j++) {
      if (!sirve[j]) continue;
      const c = f[j] || { texto: "" };
      out.push(r < nEnc ? (c.texto ? { t: "s", v: c.texto } : { t: "b" }) : leerCelda(c.texto, modos[j], c.exacto));
    }
    filas.push(out);
  });
  // si hay varias filas de título se juntan en una sola (con el texto de arriba hacia abajo)
  if (nEnc > 1) {
    const unidas = filas[0].map((_, j) => ({ t: "s", v: filas.slice(0, nEnc).map((f) => (f[j] && f[j].v) || "").filter(Boolean).join(" ") }));
    return [unidas, ...filas.slice(nEnc)];
  }
  return filas;
}

const visible = (n) => n.offsetParent !== null || n.getClientRects().length > 0;

// Los cuadros de totales (Dashboard, Lotes, Agricultura...) van en una hoja "Resumen"
function hojaResumen(contenedor) {
  const tarjetas = [...contenedor.querySelectorAll(".kpi-card, .stat-card")].filter(visible);
  if (!tarjetas.length) return null;
  const filas = [[{ t: "s", v: "Indicador" }, { t: "s", v: "Valor" }, { t: "s", v: "Detalle" }]];
  const tituloDe = (c) => { const pn = c.closest(".panel"); return pn && pn.querySelector("h2") ? pn.querySelector("h2").textContent.trim() : ""; };
  // el título de la sección se antepone solo si los cuadros vienen de más de una sección (Dashboard)
  const variasSecciones = new Set(tarjetas.map(tituloDe)).size > 1;
  tarjetas.forEach((c) => {
    const eti = c.querySelector(".eyebrow");
    const val = c.querySelector(".value");
    const sub = c.querySelector(".sub");
    if (!eti || !val) return;
    const seccion = variasSecciones ? tituloDe(c) : "";
    const etiqueta = eti.textContent.replace(/\s+/g, " ").trim();
    const ind = seccion && !["totales", "resumen"].includes(seccion.toLowerCase()) && !etiqueta.toLowerCase().includes(seccion.toLowerCase()) ? seccion + " · " + etiqueta : etiqueta;
    filas.push([{ t: "s", v: ind }, leerCelda(val.textContent, COLUMNA_CON_PUNTO.test(etiqueta) ? "punto" : "es"), sub ? { t: "s", v: sub.textContent.replace(/\s+/g, " ").trim() } : { t: "b" }]);
  });
  return filas.length > 1 ? { nombre: "Resumen", filas } : null;
}

export function hojasDeVista(contenedor, nombrePestana) {
  const hojas = [];
  const res = hojaResumen(contenedor);
  if (res) hojas.push(res);
  const tablas = [...contenedor.querySelectorAll("table")].filter(visible);
  const porPanel = new Map();
  tablas.forEach((t) => {
    const filas = tablaAFilas(t);
    if (filas.length < 2) return; // solo el título: no hay datos
    const panel = t.closest(".panel");
    const h2 = panel && panel.querySelector("h2");
    const base = (h2 && h2.textContent.trim()) || nombrePestana;
    const n = (porPanel.get(base) || 0) + 1;
    porPanel.set(base, n);
    hojas.push({ nombre: n > 1 ? base + " " + n : base, filas });
  });
  return hojas;
}

/* ---------------------------------- DESCARGA ---------------------------------- */

function descargarBlob(nombre, blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: nombre });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const nombreArchivo = (pestana) =>
  "Campo-GD_" + pestana.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "") + "_" + todayISO() + ".xlsx";

export function descargarExcelDeVista(contenedor, nombrePestana) {
  try {
    const hojas = hojasDeVista(contenedor, nombrePestana);
    if (!hojas.length) {
      toast("Esta pestaña no tiene datos para descargar todavía", true);
      return;
    }
    const nombre = nombreArchivo(nombrePestana);
    descargarBlob(nombre, armarXlsx(hojas));
    toast("Excel descargado: " + nombre + " (" + hojas.length + (hojas.length === 1 ? " hoja)" : " hojas)"));
  } catch (err) {
    toast("No se pudo armar el Excel: " + err.message, true);
  }
}

// Agrega el botón "Descargar Excel" arriba a la derecha de la pestaña (en la cabecera con el título)
export function agregarBotonExcel(contenedor, nombrePestana) {
  const cab = contenedor.querySelector(".page-head");
  if (!cab || cab.querySelector("#btn-excel")) return;
  const btn = el("button", {
    class: "btn btn-ghost btn-sm", type: "button", id: "btn-excel",
    title: "Baja a Excel las tablas de esta pestaña, tal como las ves (con el filtro que tengas puesto)",
  }, "Descargar Excel");
  btn.addEventListener("click", () => descargarExcelDeVista(contenedor, nombrePestana));
  // lo que ya había a la derecha del título (el filtro de año, por ejemplo) queda junto al botón
  const resto = [...cab.children].filter((n) => n.tagName !== "H1");
  cab.appendChild(el("div", { class: "page-head-right" }, [...resto, btn]));
}
