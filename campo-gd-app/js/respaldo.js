// Copia de seguridad: baja TODOS los datos de la app, de todos los campos (no solo lo que se ve en una pestaña).
//  - "Copia de seguridad": un archivo .json con todo. Sirve para guardarlo o para pasárselo a quien ajusta el software.
//  - "Todos los datos en Excel": una hoja por tabla, para mirarlo, filtrarlo y sumarlo.
// Lee la base una sola vez y no modifica nada. Si algún día se agrega una colección nueva a la app,
// hay que sumarla a COLECCIONES para que entre en la copia.
import { el, toast, todayISO } from "./utils.js";
import { leerColeccionCruda, leerAjustesCrudos } from "./db.js";
import { armarXlsx } from "./exportar.js";
import { getCampoActual } from "./campo.js";

const COLECCIONES = [
  ["lotes", "Lotes"], ["existencias", "Existencias"], ["animales", "Animales"], ["potreros", "Potreros"],
  ["pesadas", "Pesadas"], ["ingresos", "Ingresos"], ["egresos", "Egresos"], ["agricultura", "Agricultura"],
  ["labores", "Labores"], ["lluvias", "Lluvias"], ["apuntes", "Apuntes"],
];
const AJUSTES_GLOBALES = ["campos", "cotizacion_usd", "titulares"]; // lo que es de todos los campos (sin prefijo)
const LS_CACHE_CAMPOS = "campogd_campos_cache";

const listaValida = (v) => Array.isArray(v) && v.length > 0 && v.every((c) => c && typeof c.nombre === "string" && typeof c.id === "string");

// Junta todo en un solo objeto (es lo que se baja como .json)
export async function juntarTodo() {
  const aj = await leerAjustesCrudos();
  let completa = aj.origen === "nube";

  let campos = listaValida(aj.valores.campos) ? aj.valores.campos : null;
  if (!campos) {
    try { const c = JSON.parse(localStorage.getItem(LS_CACHE_CAMPOS)); if (listaValida(c)) campos = c; } catch { /* sin cache */ }
  }
  if (!campos) campos = [{ id: "", nombre: "Campo GD" }];
  const actual = getCampoActual();
  if (actual && typeof actual.id === "string" && !campos.some((c) => c.id === actual.id)) campos = [...campos, actual];

  const resumen = [];
  const usadas = new Set(AJUSTES_GLOBALES);
  const camposOut = await Promise.all(campos.map(async (c) => {
    const pref = c.id ? "c-" + c.id + "-" : "";
    const lecturas = await Promise.all(COLECCIONES.map(([col]) => leerColeccionCruda(pref + col)));
    const colecciones = {};
    COLECCIONES.forEach(([col], i) => {
      if (lecturas[i].origen !== "nube") completa = false;
      colecciones[col] = lecturas[i].items;
    });
    const ajustes = {};
    Object.keys(aj.valores).forEach((k) => {
      if (AJUSTES_GLOBALES.includes(k)) return;
      if (c.id ? k.startsWith(pref) : !k.startsWith("c-")) {
        ajustes[c.id ? k.slice(pref.length) : k] = aj.valores[k];
        usadas.add(k);
      }
    });
    return { id: c.id, nombre: c.nombre, ajustes, colecciones };
  }));
  camposOut.forEach((c) => COLECCIONES.forEach(([col]) => resumen.push({ campo: c.nombre, coleccion: col, registros: c.colecciones[col].length })));

  const ajustesGlobales = {};
  AJUSTES_GLOBALES.forEach((k) => { if (aj.valores[k] !== undefined) ajustesGlobales[k] = aj.valores[k]; });
  const ajustesSinCampo = {};
  Object.keys(aj.valores).forEach((k) => { if (!usadas.has(k)) ajustesSinCampo[k] = aj.valores[k]; });

  return {
    app: "Campo GD — Gestión del campo",
    formato: 1,
    fecha: new Date().toISOString(),
    origen: completa ? "nube" : "este aparato (sin conexión: puede estar incompleta)",
    completa,
    ajustesGlobales,
    campos: camposOut,
    ajustesSinCampo,
    resumen,
  };
}

/* ------------------------------ EXCEL ------------------------------ */

const corto = (s) => (s.length > 32000 ? s.slice(0, 32000) + "…" : s);
function celda(v) {
  if (v === null || v === undefined) return { t: "b" };
  if (typeof v === "number") return Number.isFinite(v) ? { t: "n", v } : { t: "b" };
  if (typeof v === "boolean") return { t: "s", v: v ? "Sí" : "No" };
  if (typeof v === "object") return { t: "s", v: corto(JSON.stringify(v)) };
  return { t: "s", v: corto(String(v)) };
}

export function hojasDeCopia(copia) {
  const T = (v) => ({ t: "s", v: String(v) });
  const N = (v) => ({ t: "n", v });
  const hojas = [{
    nombre: "Resumen",
    filas: [[T("Campo"), T("Tabla"), T("Registros")], ...copia.resumen.map((r) => [T(r.campo), T(r.coleccion), N(r.registros)])],
  }];
  const varios = copia.campos.length > 1;
  copia.campos.forEach((c) => {
    COLECCIONES.forEach(([col, nombre]) => {
      const items = c.colecciones[col];
      if (!items.length) return;
      const cols = ["id"];
      const vistas = new Set(cols);
      items.forEach((it) => Object.keys(it).forEach((k) => { if (!vistas.has(k)) { vistas.add(k); cols.push(k); } }));
      hojas.push({
        nombre: varios ? c.nombre + " " + nombre : nombre,
        filas: [cols.map(T), ...items.map((it) => cols.map((k) => celda(it[k])))],
      });
    });
  });
  const filasAj = [];
  // los dibujos de las marcas son imágenes enormes para una celda: en el Excel van marcados, la imagen completa está en el JSON
  const paraExcel = (k, v) => (k === "titulares" && Array.isArray(v) ? v.map((t) => ({ ...t, marcaImg: t.marcaImg ? "(imagen: está en la copia JSON)" : "" })) : v);
  Object.keys(copia.ajustesGlobales).forEach((k) => filasAj.push([T("(todos los campos)"), T(k), celda(JSON.stringify(paraExcel(k, copia.ajustesGlobales[k])))]));
  copia.campos.forEach((c) => Object.keys(c.ajustes).forEach((k) => filasAj.push([T(c.nombre), T(k), celda(JSON.stringify(c.ajustes[k]))])));
  if (filasAj.length) hojas.push({ nombre: "Ajustes", filas: [[T("Campo"), T("Ajuste"), T("Valor")], ...filasAj] });
  return hojas;
}

/* ------------------------------ DESCARGA Y BOTONES ------------------------------ */

function descargar(nombre, blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: nombre });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

let ocupado = false;
async function correr(tipo, botones, estado) {
  if (ocupado) return;
  ocupado = true;
  botones.forEach((b) => { b.disabled = true; });
  estado.className = "respaldo-estado";
  estado.textContent = "Leyendo todos los datos…";
  try {
    const copia = await juntarTodo();
    const total = copia.resumen.reduce((s, r) => s + r.registros, 0);
    let nombre;
    if (tipo === "json") {
      nombre = "Campo-GD_copia-de-seguridad_" + todayISO() + ".json";
      descargar(nombre, new Blob([JSON.stringify(copia, null, 1)], { type: "application/json" }));
    } else {
      nombre = "Campo-GD_todos-los-datos_" + todayISO() + ".xlsx";
      descargar(nombre, armarXlsx(hojasDeCopia(copia)));
    }
    estado.textContent = "Listo: " + nombre + " (" + total + " registros, " + copia.campos.length + (copia.campos.length === 1 ? " campo)." : " campos).") +
      (copia.completa ? "" : " Ojo: no hay conexión, así que solo incluye lo guardado en este aparato.");
    if (!copia.completa) estado.className = "respaldo-estado warn";
    toast("Copia descargada");
  } catch (err) {
    estado.className = "respaldo-estado warn";
    estado.textContent = "No se pudo armar la copia: " + err.message;
    toast("No se pudo armar la copia", true);
  } finally {
    ocupado = false;
    botones.forEach((b) => { b.disabled = false; });
  }
}

// Pone los dos botones al pie de la app
export function agregarBotonesRespaldo() {
  const pie = document.querySelector("footer.app-footer");
  if (!pie || pie.querySelector("#btn-respaldo")) return;
  const estado = el("p", { class: "respaldo-estado", id: "respaldo-estado" });
  const btnJson = el("button", {
    class: "btn btn-ghost btn-sm", type: "button", id: "btn-respaldo",
    title: "Baja un archivo con TODOS los datos de todos los campos, para guardarlo",
  }, "Copia de seguridad");
  const btnXlsx = el("button", {
    class: "btn btn-ghost btn-sm", type: "button", id: "btn-respaldo-excel",
    title: "Baja a Excel todas las tablas de todos los campos (una hoja por tabla)",
  }, "Todos los datos en Excel");
  const botones = [btnJson, btnXlsx];
  btnJson.addEventListener("click", () => correr("json", botones, estado));
  btnXlsx.addEventListener("click", () => correr("xlsx", botones, estado));
  pie.appendChild(el("div", { class: "respaldo-bar" }, botones));
  pie.appendChild(estado);
}
