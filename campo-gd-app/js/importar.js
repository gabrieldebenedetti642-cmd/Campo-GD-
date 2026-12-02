// Utilidad genérica de importación desde Excel/CSV, pensada para reusar en
// Pesadas, Ingresos, Egresos, Existencias, Labores, etc.
import { el } from "./utils.js";

let sheetJsPromise = null;

export function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (sheetJsPromise) return sheetJsPromise;
  sheetJsPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
    script.onload = () => resolve(window.XLSX);
    script.onerror = () => {
      sheetJsPromise = null; // para poder reintentar cuando vuelva la conexión
      reject(new Error("No se pudo cargar la librería para leer Excel (revisá tu conexión a internet)"));
    };
    document.head.appendChild(script);
  });
  return sheetJsPromise;
}

// Lee la primera hoja de un archivo .xlsx/.xls/.csv y devuelve un array de
// objetos { NombreColumna: valor, ... } usando la primera fila como encabezado.
export async function readRowsFromFile(file) {
  const XLSX = await loadSheetJS();
  const buf = await file.arrayBuffer();
  // En un .csv se dejan los valores como texto, así una fecha 03/11/26 no la da vuelta el lector
  // (lo leería como mes/día). Después se interpretan acá, siempre como día/mes/año.
  const esTexto = /\.(csv|txt)$/i.test(file.name || "");
  const wb = XLSX.read(buf, { type: "array", cellDates: true, raw: esTexto });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { defval: "" });
}

const normKey = (k) => String(k).replace(/^\uFEFF/, "").toLowerCase().trim();

// Busca la columna del archivo que corresponde a un campo. Cada candidato es un texto que
// tiene que estar dentro del nombre de la columna ("peso" encuentra "Peso (kg)"); si empieza
// con "=" el nombre tiene que ser justo ese ("=eid" encuentra "EID" pero no "Reid"). Se prueban
// en orden: el primero que aparezca en el archivo gana.
function findColumn(row, candidates) {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const exacto = cand.startsWith("=");
    const c = exacto ? cand.slice(1) : cand;
    const found = keys.find((k) => (exacto ? normKey(k) === c : normKey(k).includes(c)));
    if (found) return found;
  }
  return null;
}

function isoFromDateVal(val) {
  if (val instanceof Date && !isNaN(val)) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, "0");
    const d = String(val.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  // número de serie de Excel (cuando la fecha viene como número suelto)
  if (typeof val === "number" && val > 20000 && val < 80000) {
    return isoFromDateVal(new Date(Math.round((val - 25569) * 86400000)));
  }
  const s = String(val || "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  // día/mes/año con año de 4 o de 2 cifras (27/11/2026, 27/11/26) y separador / - o .
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})(?!\d)/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31 && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    const anio = m[3].length === 2 ? (Number(m[3]) < 70 ? "20" : "19") + m[3] : m[3];
    return `${anio}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  return "";
}

// columnDefs: [{ key: "fecha", label: "Fecha", type: "date", candidates: ["fecha"], required: true }, ...]
// requiredAny: [["caravana", "vid"]] = en cada fila tiene que venir al menos una de esas dos.
// Devuelve { validas: [...objetos convertidos], invalidas: cantidad,
//            faltantes: columnas obligatorias que no están en el archivo, columnas: las que sí tiene }
export function mapRows(rawRows, columnDefs, requiredAny = []) {
  if (!rawRows.length) return { validas: [], invalidas: 0, faltantes: [], columnas: [] };
  const colMap = {};
  columnDefs.forEach((def) => {
    colMap[def.key] = findColumn(rawRows[0], def.candidates);
  });
  const etiqueta = (k) => (columnDefs.find((d) => d.key === k) || {}).label || k;
  const faltantes = columnDefs.filter((d) => d.required && !colMap[d.key]).map((d) => d.label);
  requiredAny.forEach((grupo) => {
    if (grupo.every((k) => !colMap[k])) faltantes.push(grupo.map(etiqueta).join(" o "));
  });
  const columnas = Object.keys(rawRows[0]).map((k) => k.replace(/^\uFEFF/, "")).filter((k) => !/^__empty/i.test(k));

  const validas = [];
  let invalidas = 0;
  rawRows.forEach((raw) => {
    const out = {};
    let ok = true;
    columnDefs.forEach((def) => {
      const rawKey = colMap[def.key];
      let val = rawKey ? raw[rawKey] : undefined;
      if (def.type === "date") val = isoFromDateVal(val);
      else if (def.type === "number") val = parseFloat(val) || 0;
      else val = String(val ?? "").trim();
      if (def.required && !val) ok = false;
      out[def.key] = val;
    });
    if (requiredAny.some((grupo) => grupo.every((k) => !out[k]))) ok = false;
    if (ok) validas.push(out);
    else invalidas++;
  });
  return { validas, invalidas, faltantes, columnas };
}

// Arma el bloque de UI: input de archivo + previsualización + confirmar.
// columnDefs define qué columnas mapear; onConfirm(filas) hace el guardado real.
export function buildImportPanel({ columnDefs, previewColumns, onConfirm, ejemploTexto, requiredAny = [] }) {
  let pendientes = [];

  const wrap = el("div", { class: "import-panel" });
  const fileInput = el("input", { type: "file", accept: ".xlsx,.xls,.csv", id: "import-file-input" });
  const status = el("div", { class: "sub", style: "margin-top:8px" }, ejemploTexto || "");
  const previewWrap = el("div", { id: "import-preview-wrap" });
  const actions = el("div", { style: "display:none; gap:8px; margin-top:10px" }, [
    el("button", { class: "btn btn-primary", type: "button", id: "import-confirm-btn" }, "Confirmar importación"),
    el("button", { class: "btn btn-ghost", type: "button", id: "import-cancel-btn" }, "Cancelar"),
  ]);

  wrap.appendChild(el("div", { class: "field" }, [
    el("label", {}, "Subir archivo (.xlsx, .xls o .csv)"),
    fileInput,
  ]));
  wrap.appendChild(status);
  wrap.appendChild(previewWrap);
  wrap.appendChild(actions);

  function reset() {
    pendientes = [];
    previewWrap.innerHTML = "";
    actions.style.display = "none";
    fileInput.value = "";
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    status.textContent = "Leyendo archivo…";
    previewWrap.innerHTML = "";
    actions.style.display = "none";
    try {
      const raw = await readRowsFromFile(file);
      const { validas, invalidas, faltantes, columnas } = mapRows(raw, columnDefs, requiredAny);
      pendientes = validas;
      if (validas.length === 0) {
        const obligatorias = [...columnDefs.filter((c) => c.required).map((c) => c.label),
          ...requiredAny.map((g) => g.map((k) => (columnDefs.find((d) => d.key === k) || {}).label || k).join(" o "))];
        status.textContent = "No encontré filas válidas. " +
          (faltantes.length
            ? "Falta la columna de " + faltantes.join(", ") + ". "
            : "Las filas tienen que traer datos en " + obligatorias.join(", ") + ". ") +
          (columnas.length ? "Las columnas que leí en tu archivo son: " + columnas.join(", ") + "." : "El archivo no tiene filas.");
        return;
      }
      status.textContent = `Encontré ${validas.length} fila(s) para importar` +
        (invalidas ? ` (${invalidas} se salteó por datos incompletos)` : "") + ". Revisá el preview:";
      const table = el("table", { class: "data-table" });
      table.appendChild(el("thead", {}, el("tr", {}, previewColumns.map((c) => el("th", {}, c.label)))));
      const tbody = el("tbody");
      validas.slice(0, 8).forEach((row) => {
        tbody.appendChild(el("tr", {}, previewColumns.map((c) => el("td", {}, String(row[c.key] ?? "")))));
      });
      table.appendChild(tbody);
      previewWrap.appendChild(table);
      if (validas.length > 8) {
        previewWrap.appendChild(el("p", { class: "sub" }, `...y ${validas.length - 8} fila(s) más.`));
      }
      actions.style.display = "flex";
    } catch (err) {
      status.textContent = "No se pudo leer el archivo: " + err.message;
    }
  });

  actions.querySelector("#import-confirm-btn").addEventListener("click", async () => {
    const btn = actions.querySelector("#import-confirm-btn");
    btn.disabled = true;
    btn.textContent = "Importando…";
    try {
      const resultado = await onConfirm(pendientes);
      // si onConfirm devuelve un texto, ese es el mensaje (por ejemplo "se salteó 1 repetida")
      status.textContent = typeof resultado === "string" ? resultado : `Listo, se importaron ${pendientes.length} fila(s).`;
    } catch (err) {
      status.textContent = "Error al importar: " + err.message;
    }
    btn.disabled = false;
    btn.textContent = "Confirmar importación";
    reset();
  });
  actions.querySelector("#import-cancel-btn").addEventListener("click", reset);

  return wrap;
}
