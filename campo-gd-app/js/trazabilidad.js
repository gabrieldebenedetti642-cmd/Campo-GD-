import { addDocTo, updateDocIn, deleteDocFrom, listenTo, setSetting, listenSetting } from "./db.js";
import { fmtDate, todayISO, el, toast, confirmar, CATEGORIAS_HACIENDA, daysBetween, normCaravana } from "./utils.js";
import { getUsuarioActual, usuarioBadge } from "./usuario.js";
import { buildImportPanel, loadSheetJS } from "./importar.js";

// Trazabilidad: un registro por animal (por caravana).
//   - Cada animal tiene su ficha: de dónde vino (compra, lote, guía), en qué DICOSE está,
//     por cuáles pasó, y cómo salió (venta o muerte).
//   - Colección "animales": un documento por animal, con su historial adentro (campo "historial").
//   - Lista "Mis DICOSE": se guarda como ajuste ("dicoses") de cada campo.
//   - Las pesadas se leen de la pestaña Pesadas, cruzando por caravana (no se cargan dos veces).
//   - Los precios y márgenes siguen estando en Lotes de Ganado: acá solo va la identificación.

const COL = "animales";
const ESTADOS = ["En campo", "Vendido", "Muerto"];
const ORIGENES = ["Compra", "Nacimiento", "Otro"];
const MAX_FILAS = 500; // filas que se dibujan en la tabla (el resto se ve filtrando)

let animales = [];
let lotes = [];
let existencias = [];
let pesadas = [];
let pesadasIdx = new Map(); // caravana normalizada -> pesadas (ordenadas por fecha)
let dicoses = [];           // [{ numero, nombre }]
let unsubs = [];
let seleccion = new Set();
let filtros = { texto: "", estado: "En campo", dicose: "", lote: "", categoria: "" };
let modoCarga = "pegar";
let dicoseAuto = ""; // último DICOSE que se completó solo al elegir un lote
let modalEl = null;
let modalTipo = null;       // "ficha" | "accion"
let fichaId = null;
let fichaEdit = false;
let renderPendiente = false;
let onKey = null;

/* ------------------------------- utilidades ------------------------------- */

const num = (n, dec = 0) => (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: dec });
const pl = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const val = (id) => { const e = document.getElementById(id); return e ? e.value : ""; };
const limpio = (s) => String(s ?? "").trim().replace(/\s+/g, " ");

// La caravana se compara sin espacios y en mayúsculas ("uy 123 456" = "UY123456").
// La función vive en utils.js (la usan también Pesadas y el Dashboard).
export { normCaravana };

// Texto pegado -> lista de caravanas. Se separan por renglón, coma, punto y coma o tabulación
// (los espacios dentro de una caravana se ignoran).
export function parseCaravanas(texto) {
  const vistos = new Set();
  const unicas = [];
  const repetidas = [];
  String(texto || "").split(/[\n\r,;\t]+/).forEach((t) => {
    const c = normCaravana(t);
    if (!c) return;
    if (vistos.has(c)) { if (!repetidas.includes(c)) repetidas.push(c); return; }
    vistos.add(c);
    unicas.push(c);
  });
  return { unicas, repetidas };
}

// "UY001000" hasta "UY001005" -> las 6 caravanas del medio. Devuelve null si no se puede.
export function expandirRango(desde, hasta) {
  const a = normCaravana(desde).match(/^(.*?)(\d+)$/);
  const b = normCaravana(hasta).match(/^(.*?)(\d+)$/);
  if (!a || !b || a[1] !== b[1]) return null;
  const ini = parseInt(a[2], 10);
  const fin = parseInt(b[2], 10);
  if (!(fin >= ini) || fin - ini + 1 > 2000) return null;
  const ancho = Math.max(a[2].length, b[2].length);
  const out = [];
  for (let n = ini; n <= fin; n++) out.push(a[1] + String(n).padStart(a[2].length === b[2].length ? ancho : 0, "0"));
  return out;
}

const estadoDe = (a) => a.estado || "En campo";
const dicoseDe = (a) => limpio(a.dicoseActual);
const perteneceALote = (a, l) => a.loteRef === l.id || (!a.loteRef && a.lote && String(a.lote) === String(l.idLote));
const loteDeAnimal = (a) => lotes.find((l) => perteneceALote(a, l)) || null;
const etiquetaLote = (a) => (loteDeAnimal(a) ? loteDeAnimal(a).idLote : a.lote) || "";
// A qué lote cuenta un animal: el id del lote de Lotes de Ganado, o "s:nombre" si el lote se escribió a mano
const claveLote = (a) => { const l = loteDeAnimal(a); return l ? l.id : a.lote ? "s:" + a.lote : ""; };
const loteVendido = (l) => !!l.fechaVenta && (l.kgVenta || 0) > 0;
const nombreDicose = (n) => { const d = dicoses.find((x) => x.numero === n); return d && d.nombre ? d.nombre : ""; };

// Todos los DICOSE conocidos: los de la lista + los que aparecen en algún animal
function listaDicoses() {
  const set = new Set(dicoses.map((d) => limpio(d.numero)).filter(Boolean));
  animales.forEach((a) => { if (dicoseDe(a)) set.add(dicoseDe(a)); });
  existencias.forEach((i) => { if (limpio(i.dicose)) set.add(limpio(i.dicose)); });
  return [...set].sort((x, y) => x.localeCompare(y, "es", { numeric: true }));
}

// Puntos de peso de un animal: pesadas de la pestaña Pesadas dentro de su permanencia,
// más el peso de ingreso y de salida si se cargaron en la ficha.
function puntosPeso(a) {
  const c = normCaravana(a.caravana);
  const pts = (pesadasIdx.get(c) || [])
    .filter((p) => (!a.fechaIngreso || p.fecha >= a.fechaIngreso) && (!a.fechaSalida || p.fecha <= a.fechaSalida))
    .map((p) => ({ fecha: p.fecha, peso: p.peso, fuente: "Pesada" }));
  if (a.pesoIngreso > 0 && a.fechaIngreso && !pts.some((p) => p.fecha === a.fechaIngreso))
    pts.push({ fecha: a.fechaIngreso, peso: a.pesoIngreso, fuente: "Ingreso" });
  if (a.pesoSalida > 0 && a.fechaSalida && !pts.some((p) => p.fecha === a.fechaSalida))
    pts.push({ fecha: a.fechaSalida, peso: a.pesoSalida, fuente: "Salida" });
  return pts.sort((x, y) => x.fecha.localeCompare(y.fecha));
}

// Gana kg/día entre dos puntos de peso (null si son el mismo día)
export function gdpEntre(p1, p2) {
  const d = daysBetween(p1.fecha, p2.fecha);
  return d > 0 ? (p2.peso - p1.peso) / d : null;
}

const ultimoPeso = (a) => { const p = puntosPeso(a); return p.length ? p[p.length - 1] : null; };

/* -------------------------------- armado UI -------------------------------- */

function fieldInput(label, type, id, value = "", extra = {}) {
  const wrap = el("div", { class: "field" });
  wrap.appendChild(el("label", { for: id }, label));
  const inp = el("input", { type, id, value });
  Object.entries(extra).forEach(([k, v]) => inp.setAttribute(k, v));
  wrap.appendChild(inp);
  return wrap;
}

function fieldSelect(label, id, opciones) {
  const wrap = el("div", { class: "field" });
  wrap.appendChild(el("label", { for: id }, label));
  const sel = el("select", { id });
  opciones.forEach((o) => {
    const [v, t] = Array.isArray(o) ? o : [o, o];
    sel.appendChild(el("option", { value: v }, t));
  });
  wrap.appendChild(sel);
  return wrap;
}

const fieldDicose = (label, id) => fieldInput(label, "text", id, "", { list: "tz-dl-dicose", autocomplete: "off", placeholder: "Nº de DICOSE" });

const badgeEstado = (est) => el("span", { class: "badge " + (est === "En campo" ? "ars" : est === "Vendido" ? "usd" : "tz-muerto") }, est);

export function renderTrazabilidad(container) {
  cerrarModal();
  seleccion = new Set();
  filtros = { texto: "", estado: "En campo", dicose: "", lote: "", categoria: "" };
  modoCarga = "pegar";
  container.innerHTML = "";
  container.appendChild(el("div", { class: "page-head" }, [el("h1", {}, "Trazabilidad")]));
  container.appendChild(el("datalist", { id: "tz-dl-dicose" }));

  container.appendChild(el("div", { class: "panel" }, [
    el("h2", {}, "Resumen"),
    el("div", { class: "stat-grid", id: "tz-stats" }),
    el("p", { class: "tz-nota", id: "tz-existencias-nota" }),
  ]));
  container.appendChild(buildCargaPanel());
  container.appendChild(el("div", { class: "panel" }, [
    el("h2", {}, "Hacienda por DICOSE"),
    el("p", { class: "tz-nota" }, "Cuántos animales hay hoy en cada DICOSE, por categoría. Tocá un DICOSE para ver sus animales. Si cargás el DICOSE en los movimientos de Existencias, también se compara acá."),
    el("div", { class: "table-wrap", id: "tz-dicose-wrap" }),
    buildDicoseForm(),
  ]));
  container.appendChild(el("div", { class: "panel" }, [
    el("h2", {}, "Lotes comprados e identificados"),
    el("p", { class: "tz-nota" }, "Cada compra de Lotes de Ganado contra las caravanas que ya cargaste de ese lote."),
    el("div", { class: "table-wrap", id: "tz-lotes-wrap" }),
  ]));
  container.appendChild(buildRegistroPanel());

  unsubs.forEach((u) => u());
  unsubs = [
    listenTo(COL, (data) => { animales = data; pedirRender(); }),
    listenTo("lotes", (data) => { lotes = data.sort((a, b) => (b.fechaCompra || "").localeCompare(a.fechaCompra || "")); pedirRender(); }),
    listenTo("existencias", (data) => { existencias = data; pedirRender(); }),
    listenTo("pesadas", (data) => {
      pesadas = data;
      pesadasIdx = new Map();
      data.forEach((p) => {
        const c = normCaravana(p.caravana);
        if (!c || !(p.peso > 0) || !p.fecha) return;
        if (!pesadasIdx.has(c)) pesadasIdx.set(c, []);
        pesadasIdx.get(c).push(p);
      });
      pesadasIdx.forEach((l) => l.sort((a, b) => a.fecha.localeCompare(b.fecha)));
      pedirRender();
    }),
    listenSetting("dicoses", (v) => { dicoses = Array.isArray(v) ? v : []; pedirRender(); }),
  ];

  if (onKey) document.removeEventListener("keydown", onKey);
  onKey = (e) => { if (e.key === "Escape" && modalEl) cerrarModal(); };
  document.addEventListener("keydown", onKey);
}

export function unmountTrazabilidad() {
  unsubs.forEach((u) => u());
  unsubs = [];
  cerrarModal();
  if (onKey) document.removeEventListener("keydown", onKey);
  onKey = null;
}

// Muchos cambios seguidos (una carga de 100 caravanas) se dibujan una sola vez
function pedirRender() {
  if (renderPendiente) return;
  renderPendiente = true;
  setTimeout(() => { renderPendiente = false; renderAll(); }, 0);
}

function renderAll() {
  if (!document.getElementById("tz-stats")) return; // ya se cambió de pestaña
  seleccion.forEach((id) => { if (!animales.some((a) => a.id === id)) seleccion.delete(id); });
  renderStats();
  renderDatalist();
  renderLoteSelects();
  renderDicoses();
  renderLotesTz();
  renderFiltros();
  renderTabla();
  if (modalEl && modalTipo === "ficha" && !fichaEdit) renderFicha();
}

/* ------------------------------- resumen / DICOSE / lotes ------------------------------- */

function stockExistencias() {
  return existencias.reduce((s, i) => s + (i.movimiento === "Entrada" ? 1 : i.movimiento === "Salida" ? -1 : 0) * (i.cantidad || 0), 0);
}

// Stock de un DICOSE según los movimientos de Existencias ("" = movimientos sin DICOSE)
function stockExistenciasDe(dicose) {
  return existencias.filter((i) => limpio(i.dicose) === dicose)
    .reduce((s, i) => s + (i.movimiento === "Entrada" ? 1 : i.movimiento === "Salida" ? -1 : 0) * (i.cantidad || 0), 0);
}

// Solo se compara por DICOSE cuando Existencias ya trae el DICOSE en sus movimientos
const existenciasConDicose = () => existencias.some((i) => limpio(i.dicose));

// Diferencia entre lo que dice Existencias y las caravanas cargadas
const textoDif = (stock, identificados) => {
  const dif = stock - identificados;
  return dif === 0 ? "ok" : dif > 0 ? `faltan identificar ${dif}` : `sobran ${-dif}`;
};

function renderStats() {
  const enCampo = animales.filter((a) => estadoDe(a) === "En campo");
  const vendidos = animales.filter((a) => estadoDe(a) === "Vendido").length;
  const muertos = animales.filter((a) => estadoDe(a) === "Muerto").length;
  const sinDicose = enCampo.filter((a) => !dicoseDe(a)).length;
  const dicosesUsados = new Set(enCampo.map(dicoseDe).filter(Boolean)).size;
  const card = (label, valor, sub, cls) => el("div", { class: "stat-card" }, [
    el("span", { class: "eyebrow" }, label),
    el("div", { class: "value" + (cls ? " " + cls : "") }, String(valor)),
    sub ? el("div", { class: "sub" }, sub) : null,
  ]);
  const w = document.getElementById("tz-stats");
  w.innerHTML = "";
  w.appendChild(card("En campo (con caravana)", enCampo.length));
  w.appendChild(card("DICOSE con hacienda", dicosesUsados));
  w.appendChild(card("En campo sin DICOSE", sinDicose, sinDicose ? "falta asignarles" : "", sinDicose ? "neg" : ""));
  w.appendChild(card("Vendidos", vendidos));
  w.appendChild(card("Muertos", muertos));
  w.appendChild(card("Total registrados", animales.length));

  const stock = stockExistencias();
  const nota = document.getElementById("tz-existencias-nota");
  if (existencias.length === 0) nota.textContent = "";
  else if (stock === enCampo.length) nota.textContent = `Coincide con Existencias: ${stock} cabezas en stock.`;
  else nota.textContent = `Existencias dice ${stock} cabezas en stock y acá hay ${enCampo.length} con caravana en campo ` +
    `(${stock > enCampo.length ? "faltan identificar " + (stock - enCampo.length) : "sobran " + (enCampo.length - stock)}).`;
}

function renderDatalist() {
  const dl = document.getElementById("tz-dl-dicose");
  if (!dl) return;
  dl.innerHTML = "";
  listaDicoses().forEach((n) => {
    const o = el("option", { value: n });
    if (nombreDicose(n)) o.setAttribute("label", nombreDicose(n));
    dl.appendChild(o);
  });
}

function renderDicoses() {
  const wrap = document.getElementById("tz-dicose-wrap");
  const enCampo = animales.filter((a) => estadoDe(a) === "En campo");
  const filas = listaDicoses();
  const cmp = existenciasConDicose();
  const hayHuerfanos = enCampo.some((a) => !dicoseDe(a)) || (cmp && stockExistenciasDe("") !== 0);
  if (filas.length === 0 && !hayHuerfanos) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [el("p", {}, "Todavía no hay animales ni DICOSE cargados. Agregá tus DICOSE abajo o cargá animales con su DICOSE.")]));
    return;
  }
  const cats = CATEGORIAS_HACIENDA.filter((c) => enCampo.some((a) => a.categoria === c));
  const otrasCats = enCampo.some((a) => !CATEGORIAS_HACIENDA.includes(a.categoria));
  const cuenta = (d, c) => enCampo.filter((a) => dicoseDe(a) === d && (c === null || (c === "__otra" ? !CATEGORIAS_HACIENDA.includes(a.categoria) : a.categoria === c))).length;
  const table = el("table", { class: "data-table tz-dicose-table" });
  const head = [el("th", {}, "DICOSE"), el("th", {}, "Nombre")];
  cats.forEach((c) => head.push(el("th", { class: "num" }, c)));
  if (otrasCats) head.push(el("th", { class: "num" }, "Otras"));
  head.push(el("th", { class: "num" }, "Total"));
  if (cmp) head.push(el("th", { class: "num", title: "Cabezas que dicen los movimientos de Existencias" }, "Existencias"), el("th", {}, "Diferencia"));
  head.push(el("th", {}, ""));
  table.appendChild(el("thead", {}, el("tr", {}, head)));
  const tbody = el("tbody");
  const fila = (d, etiqueta, nombre, filtroVal, removible) => {
    const tr = el("tr", { class: "tz-click" + (etiqueta === "Sin DICOSE" ? " tz-sin" : "") });
    tr.appendChild(el("td", {}, el("strong", {}, etiqueta)));
    tr.appendChild(el("td", {}, nombre || ""));
    cats.forEach((c) => tr.appendChild(el("td", { class: "num" }, String(cuenta(d, c) || "·"))));
    if (otrasCats) tr.appendChild(el("td", { class: "num" }, String(cuenta(d, "__otra") || "·")));
    tr.appendChild(el("td", { class: "num" }, String(cuenta(d, null))));
    if (cmp) {
      const ex = stockExistenciasDe(d);
      const txt = textoDif(ex, cuenta(d, null));
      tr.appendChild(el("td", { class: "num" }, String(ex)));
      tr.appendChild(el("td", { class: txt === "ok" ? "" : "tz-aviso" }, txt));
    }
    const tdAcc = el("td", {});
    if (removible) {
      const b = el("button", { class: "btn btn-danger-ghost btn-sm", type: "button", title: "Sacar de la lista (los animales no se tocan)" }, "Sacar");
      b.addEventListener("click", (e) => { e.stopPropagation(); quitarDicose(d); });
      tdAcc.appendChild(b);
    }
    tr.appendChild(tdAcc);
    tr.addEventListener("click", () => verAnimales({ dicose: filtroVal, estado: "En campo", lote: "", categoria: "", texto: "" }));
    tbody.appendChild(tr);
  };
  filas.forEach((d) => fila(d, d, nombreDicose(d), d, dicoses.some((x) => limpio(x.numero) === d)));
  if (hayHuerfanos) fila("", "Sin DICOSE", "", "__sin", false);
  const tot = el("tr", { class: "tz-total" }, [el("td", {}, "TOTAL"), el("td", {})]);
  cats.forEach((c) => tot.appendChild(el("td", { class: "num" }, String(enCampo.filter((a) => a.categoria === c).length))));
  if (otrasCats) tot.appendChild(el("td", { class: "num" }, String(enCampo.filter((a) => !CATEGORIAS_HACIENDA.includes(a.categoria)).length)));
  tot.appendChild(el("td", { class: "num" }, String(enCampo.length)));
  if (cmp) {
    const txt = textoDif(stockExistencias(), enCampo.length);
    tot.appendChild(el("td", { class: "num" }, String(stockExistencias())));
    tot.appendChild(el("td", { class: txt === "ok" ? "" : "tz-aviso" }, txt));
  }
  tot.appendChild(el("td", {}));
  tbody.appendChild(tot);
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

// Salta al registro de animales con ciertos filtros
function verAnimales(f) {
  filtros = { ...filtros, ...f };
  renderFiltros();
  renderTabla();
  const p = document.getElementById("tz-registro-panel");
  if (p) p.scrollIntoView({ behavior: "smooth", block: "start" });
}

function buildDicoseForm() {
  const form = el("form", { class: "entry-form tz-mini-form", id: "tz-dicose-form" });
  const btn = el("div", { class: "field" }, [el("label", {}, " "), el("button", { class: "btn btn-ghost", type: "submit" }, "Agregar a mis DICOSE")]);
  [fieldInput("Número de DICOSE", "text", "tz-d-num", "", { autocomplete: "off" }),
   fieldInput("Nombre (opcional)", "text", "tz-d-nombre", "", { autocomplete: "off", placeholder: "Ej: Establecimiento La Esperanza" }), btn]
    .forEach((f) => form.appendChild(f));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const numero = limpio(val("tz-d-num"));
    const nombre = limpio(val("tz-d-nombre"));
    if (!numero) { toast("Escribí el número de DICOSE", true); return; }
    if (dicoses.some((d) => limpio(d.numero) === numero)) { toast("Ese DICOSE ya está en la lista", true); return; }
    try {
      await setSetting("dicoses", [...dicoses, { numero, nombre }]);
      form.reset();
      toast("DICOSE agregado");
    } catch (err) { toast("No se pudo guardar: " + err.message, true); }
  });
  return form;
}

async function quitarDicose(numero) {
  const usados = animales.filter((a) => estadoDe(a) === "En campo" && dicoseDe(a) === numero).length;
  if (!confirmar(`¿Sacar el DICOSE ${numero} de tu lista?` + (usados ? ` Los ${usados} animales que están ahí no se tocan.` : ""))) return;
  try {
    await setSetting("dicoses", dicoses.filter((d) => limpio(d.numero) !== numero));
    toast("DICOSE sacado de la lista");
  } catch (err) { toast("No se pudo guardar: " + err.message, true); }
}

function renderLotesTz() {
  const wrap = document.getElementById("tz-lotes-wrap");
  const sinLote = animales.filter((a) => !claveLote(a));
  if (lotes.length === 0 && sinLote.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [el("p", {}, "Todavía no hay lotes cargados en Lotes de Ganado.")]));
    return;
  }
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, ["Lote", "Categoría", "Compra", "DICOSE compra", "Comprados", "Identificados", "En campo", "Vendidos", "Muertos", "Aviso"]
    .map((h, i) => el("th", { class: i >= 4 && i <= 8 ? "num" : "" }, h)))));
  const tbody = el("tbody");
  const filaLote = (nombre, cat, compra, comprados, deLote, aviso, clave, dicoseCompra = "") => {
    const cuenta = (est) => deLote.filter((a) => estadoDe(a) === est).length;
    const tr = el("tr", { class: "tz-click" });
    [nombre, cat, compra, dicoseCompra].forEach((t, i) => tr.appendChild(el("td", {}, i === 0 ? el("strong", {}, t) : t)));
    tr.appendChild(el("td", { class: "num" }, comprados === null ? "" : String(comprados)));
    tr.appendChild(el("td", { class: "num" }, String(deLote.length)));
    tr.appendChild(el("td", { class: "num" }, String(cuenta("En campo"))));
    tr.appendChild(el("td", { class: "num" }, String(cuenta("Vendido"))));
    tr.appendChild(el("td", { class: "num" }, String(cuenta("Muerto"))));
    tr.appendChild(el("td", { class: "tz-aviso" }, aviso || ""));
    tr.addEventListener("click", () => verAnimales({ lote: clave, estado: "Todos", dicose: "", categoria: "", texto: "" }));
    tbody.appendChild(tr);
  };
  lotes.forEach((l) => {
    const deLote = animales.filter((a) => perteneceALote(a, l));
    const enCampo = deLote.filter((a) => estadoDe(a) === "En campo").length;
    const avisos = [];
    if (deLote.length === 0) avisos.push("Sin caravanas cargadas");
    else if ((l.cantidad || 0) > deLote.length) avisos.push(`Faltan ${l.cantidad - deLote.length} caravanas`);
    else if ((l.cantidad || 0) > 0 && deLote.length > l.cantidad) avisos.push(`Hay ${deLote.length - l.cantidad} más que lo comprado`);
    if (loteVendido(l) && enCampo > 0) avisos.push(`Vendido el ${fmtDate(l.fechaVenta)}: dar de baja ${enCampo}`);
    filaLote(l.idLote || "(sin ID)", l.categoria || "", fmtDate(l.fechaCompra), l.cantidad || 0, deLote, avisos.join(" · "), l.id, l.dicoseCompra || "");
  });
  // lotes que se escribieron a mano y no existen en Lotes de Ganado
  const sueltos = new Map();
  animales.forEach((a) => {
    if (loteDeAnimal(a) || !a.lote) return;
    if (!sueltos.has(a.lote)) sueltos.set(a.lote, []);
    sueltos.get(a.lote).push(a);
  });
  sueltos.forEach((lista, nombre) => filaLote(nombre, "", "", null, lista, "No está en Lotes de Ganado", "s:" + nombre));
  if (sinLote.length) filaLote("Sin lote", "", "", null, sinLote, "", "__sin");
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

/* ----------------------------------- carga ----------------------------------- */

function buildCargaPanel() {
  const panel = el("div", { class: "panel", id: "tz-carga-panel" });
  panel.appendChild(el("h2", {}, "Cargar animales"));
  panel.appendChild(el("p", { class: "tz-nota" },
    "Elegí el lote (si viene de una compra), el DICOSE donde queda y pegá las caravanas. Los datos de arriba valen para todas las que cargues."));

  const form = el("form", { class: "entry-form", id: "tz-carga-form" });
  const fLote = fieldSelect("Lote (de Lotes de Ganado)", "tz-c-lote", [["", "— sin lote —"]]);
  fLote.classList.add("tz-campo-ancho");
  fLote.appendChild(el("div", { class: "field-hint", id: "tz-c-lote-hint" }));
  fLote.querySelector("select").addEventListener("change", onLoteElegido);
  const fOrigen = fieldSelect("Origen", "tz-c-origen", ORIGENES);
  const campos = [
    fLote,
    fieldInput("Fecha de ingreso", "date", "tz-c-fecha", todayISO()),
    fOrigen,
    fieldSelect("Categoría", "tz-c-categoria", CATEGORIAS_HACIENDA),
    fieldDicose("DICOSE donde queda", "tz-c-dicose"),
    fieldInput("Procedencia / vendedor", "text", "tz-c-proc", "", { autocomplete: "off" }),
    fieldDicose("DICOSE de origen (del vendedor)", "tz-c-dorigen"),
    fieldInput("Guía / documento", "text", "tz-c-guia", "", { autocomplete: "off" }),
  ];
  campos.forEach((c) => form.appendChild(c));
  form.addEventListener("submit", (e) => { e.preventDefault(); guardarCargaPegada(); });

  const chips = el("div", { class: "chip-picker", style: "margin-top:16px" });
  const chipPegar = el("button", { class: "chip-btn active", type: "button", id: "tz-modo-pegar" }, "Escribir o pegar caravanas");
  const chipExcel = el("button", { class: "chip-btn", type: "button", id: "tz-modo-excel" }, "Importar desde Excel");
  chipPegar.addEventListener("click", () => cambiarModo("pegar"));
  chipExcel.addEventListener("click", () => cambiarModo("excel"));
  chips.appendChild(chipPegar);
  chips.appendChild(chipExcel);

  const pegar = el("div", { id: "tz-pegar-box" });
  pegar.appendChild(el("div", { class: "field" }, [
    el("label", { for: "tz-c-lista" }, "Caravanas (una por renglón; también sirven comas o punto y coma)"),
    el("textarea", { id: "tz-c-lista", class: "tz-textarea", rows: "6", placeholder: "UY0010001\nUY0010002\nUY0010003" }),
  ]));
  const rango = el("div", { class: "tz-rango" }, [
    el("span", { class: "tz-rango-lbl" }, "¿Caravanas seguidas? Armá el rango:"),
    el("input", { type: "text", id: "tz-r-desde", placeholder: "Desde (UY001000)", autocomplete: "off" }),
    el("input", { type: "text", id: "tz-r-hasta", placeholder: "Hasta (UY001040)", autocomplete: "off" }),
    el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "tz-r-add" }, "Agregar rango"),
  ]);
  pegar.appendChild(rango);
  pegar.appendChild(el("div", { class: "tz-preview", id: "tz-c-preview" }));
  pegar.appendChild(el("div", { style: "margin-top:12px" }, el("button", { class: "btn btn-primary", type: "button", id: "tz-c-guardar" }, "Guardar animales")));

  const excel = el("div", { id: "tz-excel-box", style: "display:none" });
  excel.appendChild(buildImportPanel({
    // Sirve el archivo que baja el lector (Tru-Test) tal cual: EID, VID, Date, Time, NOTA, SEXO.
    // También un Excel armado a mano con Caravana, Fecha, Categoría, DICOSE, Lote, Peso, Procedencia.
    columnDefs: [
      { key: "caravana", label: "Caravana (EID)", type: "text", candidates: ["=eid", "electr", "caravana", "carav", "=id"], required: false },
      { key: "vid", label: "VID (caravana visual)", type: "text", candidates: ["=vid", "visual"], required: false },
      { key: "fecha", label: "Fecha", type: "date", candidates: ["fecha", "=date"], required: false },
      { key: "sexo", label: "Sexo", type: "text", candidates: ["=sexo", "=sex"], required: false },
      { key: "nota", label: "Nota", type: "text", candidates: ["=nota", "=note", "observ"], required: false },
      { key: "categoria", label: "Categoría", type: "text", candidates: ["categor"], required: false },
      { key: "dicose", label: "DICOSE", type: "text", candidates: ["dicose"], required: false },
      { key: "lote", label: "Lote", type: "text", candidates: ["lote"], required: false },
      { key: "peso", label: "Peso (kg)", type: "number", candidates: ["peso", "kg", "weight"], required: false },
      { key: "procedencia", label: "Procedencia", type: "text", candidates: ["procedencia", "vendedor"], required: false },
    ],
    requiredAny: [["caravana", "vid"]], // cada fila tiene que traer el EID o el VID
    previewColumns: [
      { key: "caravana", label: "Caravana (EID)" }, { key: "vid", label: "VID" }, { key: "fecha", label: "Fecha" },
      { key: "sexo", label: "Sexo" }, { key: "categoria", label: "Categoría" }, { key: "dicose", label: "DICOSE" }, { key: "lote", label: "Lote" },
    ],
    ejemploTexto: "Subí el archivo que baja el lector tal cual (EID, VID, Date, Time, NOTA, SEXO). También sirve un Excel con Caravana y, si querés, " +
      "Fecha, Categoría, DICOSE, Lote, Peso y Procedencia. Lo que el archivo no trae se completa con los datos de arriba.",
    onConfirm: importarDesdeExcel,
  }));

  panel.appendChild(form);
  panel.appendChild(chips);
  panel.appendChild(pegar);
  panel.appendChild(excel);

  pegar.querySelector("#tz-c-lista").addEventListener("input", actualizarPreviewCarga);
  pegar.querySelector("#tz-c-guardar").addEventListener("click", guardarCargaPegada);
  rango.querySelector("#tz-r-add").addEventListener("click", () => {
    const lista = expandirRango(val("tz-r-desde"), val("tz-r-hasta"));
    if (!lista) { toast("El rango no sirve: tienen que empezar igual, terminar en número y tener hasta 2000 caravanas", true); return; }
    const ta = document.getElementById("tz-c-lista");
    ta.value = (ta.value.trim() ? ta.value.trim() + "\n" : "") + lista.join("\n");
    document.getElementById("tz-r-desde").value = "";
    document.getElementById("tz-r-hasta").value = "";
    actualizarPreviewCarga();
  });
  return panel;
}

function cambiarModo(m) {
  modoCarga = m;
  document.getElementById("tz-modo-pegar").classList.toggle("active", m === "pegar");
  document.getElementById("tz-modo-excel").classList.toggle("active", m === "excel");
  document.getElementById("tz-pegar-box").style.display = m === "pegar" ? "" : "none";
  document.getElementById("tz-excel-box").style.display = m === "excel" ? "" : "none";
}

// Mantiene el desplegable de lotes (carga, filtro y edición) al día sin perder lo elegido
function renderLoteSelects() {
  const sel = document.getElementById("tz-c-lote");
  if (sel) {
    const actual = sel.value;
    sel.innerHTML = "";
    sel.appendChild(el("option", { value: "" }, "— sin lote —"));
    lotes.forEach((l) => sel.appendChild(el("option", { value: l.id },
      `${l.idLote || "(sin ID)"} · ${l.cantidad || 0} ${l.categoria || ""} · ${fmtDate(l.fechaCompra)}`)));
    sel.value = lotes.some((l) => l.id === actual) ? actual : "";
    actualizarHintLote();
    actualizarPreviewCarga();
  }
}

// Al elegir un lote se completan fecha, categoría y origen con los de la compra
function onLoteElegido() {
  const l = lotes.find((x) => x.id === val("tz-c-lote"));
  if (l) {
    if (l.fechaCompra) document.getElementById("tz-c-fecha").value = l.fechaCompra;
    if (CATEGORIAS_HACIENDA.includes(l.categoria)) document.getElementById("tz-c-categoria").value = l.categoria;
    document.getElementById("tz-c-origen").value = "Compra";
    // el DICOSE con el que se hizo la compra (cargado en Lotes de Ganado) queda como "DICOSE donde queda",
    // salvo que ya hayas escrito otro a mano
    const dc = limpio(l.dicoseCompra);
    const actual = limpio(val("tz-c-dicose"));
    if (dc && (!actual || actual === dicoseAuto)) {
      document.getElementById("tz-c-dicose").value = dc;
      dicoseAuto = dc;
    }
  }
  actualizarHintLote();
  actualizarPreviewCarga();
}

function actualizarHintLote() {
  const hint = document.getElementById("tz-c-lote-hint");
  if (!hint) return;
  const l = lotes.find((x) => x.id === val("tz-c-lote"));
  if (!l) { hint.textContent = ""; return; }
  const ident = animales.filter((a) => perteneceALote(a, l)).length;
  hint.textContent = `Se compraron ${l.cantidad || 0} cab. · ya identificadas ${ident} · faltan ${Math.max(0, (l.cantidad || 0) - ident)}` +
    (l.dicoseCompra ? ` · compra con DICOSE ${l.dicoseCompra}` : "");
}

function actualizarPreviewCarga() {
  const box = document.getElementById("tz-c-preview");
  const btn = document.getElementById("tz-c-guardar");
  if (!box || !btn) return;
  const { unicas, repetidas } = parseCaravanas(val("tz-c-lista"));
  const enCampo = new Set(animales.filter((a) => estadoDe(a) === "En campo").map((a) => normCaravana(a.caravana)));
  const yaEstan = unicas.filter((c) => enCampo.has(c));
  const nuevas = unicas.length - yaEstan.length;
  const partes = [pl(nuevas, "caravana nueva", "caravanas nuevas")];
  if (repetidas.length) partes.push(`${pl(repetidas.length, "repetida", "repetidas")} en la lista (se cuenta una sola vez)`);
  if (yaEstan.length) partes.push(`${pl(yaEstan.length, "ya está cargada", "ya están cargadas")} en campo (se saltea${yaEstan.length === 1 ? "" : "n"})`);
  box.textContent = unicas.length || repetidas.length ? partes.join(" · ") : "Todavía no escribiste ninguna caravana.";
  box.className = "tz-preview" + (yaEstan.length || repetidas.length ? " tz-warn" : "");
  btn.textContent = nuevas > 0 ? `Guardar ${pl(nuevas, "animal", "animales")}` : "Guardar animales";
  btn.disabled = nuevas === 0;
}

function leerComunes() {
  const loteRef = val("tz-c-lote");
  const l = lotes.find((x) => x.id === loteRef);
  return {
    fecha: val("tz-c-fecha"),
    origen: val("tz-c-origen") || "Compra",
    categoria: val("tz-c-categoria"),
    dicose: limpio(val("tz-c-dicose")),
    procedencia: limpio(val("tz-c-proc")),
    dicoseOrigen: limpio(val("tz-c-dorigen")),
    guia: limpio(val("tz-c-guia")),
    loteRef: l ? l.id : "",
    lote: l ? l.idLote || "" : "",
  };
}

async function guardarCargaPegada() {
  const com = leerComunes();
  if (!com.fecha) { toast("Completá la fecha de ingreso", true); return; }
  const { unicas } = parseCaravanas(val("tz-c-lista"));
  if (!unicas.length) { toast("Escribí o pegá al menos una caravana", true); return; }
  const l = lotes.find((x) => x.id === com.loteRef);
  if (l && (l.cantidad || 0) > 0) {
    const enCampo = new Set(animales.filter((a) => estadoDe(a) === "En campo").map((a) => normCaravana(a.caravana)));
    const nuevas = unicas.filter((c) => !enCampo.has(c)).length;
    const ident = animales.filter((a) => perteneceALote(a, l)).length;
    if (ident + nuevas > l.cantidad &&
        !confirmar(`El lote ${l.idLote} se compró con ${l.cantidad} cabezas y ya hay ${ident} identificadas. Con estas ${nuevas} quedarían ${ident + nuevas}. ¿Cargarlas igual?`)) return;
  }
  const btn = document.getElementById("tz-c-guardar");
  btn.disabled = true;
  btn.textContent = "Guardando…";
  try {
    const res = await crearAnimales(unicas.map((c) => ({ ...com, caravana: c })));
    toast(resumenCarga(res), res.creados === 0);
    if (res.creados > 0) {
      document.getElementById("tz-c-lista").value = "";
    }
  } catch (err) {
    toast("No se pudo guardar: " + err.message, true);
  }
  actualizarPreviewCarga();
}

const resumenCarga = (r) =>
  (r.creados ? `Se guardaron ${pl(r.creados, "animal", "animales")}` : "No se guardó ningún animal") +
  (r.omitidas.length ? `. Se ${r.omitidas.length === 1 ? "salteó" : "saltearon"} ${pl(r.omitidas.length, "caravana que ya estaba", "caravanas que ya estaban")} en campo` : "") +
  (r.repetidas ? `. ${pl(r.repetidas, "caravana venía repetida", "caravanas venían repetidas")} en el archivo (se cargó una sola vez)` : "");

// SEXO del lector -> "Terneros" / "Terneras". Acepta M/H/F, macho/hembra, male/female.
function sexoACategoria(s) {
  const t = String(s || "").trim().toLowerCase();
  if (!t) return "";
  if (/^(m|macho|machos|male|toro|novillo|ternero|terneros)$/.test(t)) return "Terneros";
  if (/^(h|f|hembra|hembras|female|vaca|vaquillona|ternera|terneras)$/.test(t)) return "Terneras";
  return "";
}

async function importarDesdeExcel(filas) {
  const com = leerComunes();
  if (!com.fecha) throw new Error("Completá la fecha de ingreso de arriba (se usa cuando el archivo no la trae)");
  const catDe = (t) => CATEGORIAS_HACIENDA.find((c) => c.toLowerCase() === String(t || "").trim().toLowerCase()) || "";
  const armadas = filas.map((f) => {
    // EID es la caravana; si el archivo no lo trae, la caravana es el VID
    const out = { ...com, caravana: f.caravana || f.vid, caravanaVisual: f.caravana && f.vid ? limpio(f.vid) : "" };
    if (f.fecha) out.fecha = f.fecha; // la fecha del archivo (cuándo se leyó el animal) manda sobre la de arriba
    if (catDe(f.categoria)) out.categoria = catDe(f.categoria);
    else {
      // en los terneros el SEXO decide si son terneros o terneras (solo cuando arriba está una de las dos)
      const porSexo = sexoACategoria(f.sexo);
      if (porSexo && (com.categoria === "Terneros" || com.categoria === "Terneras")) out.categoria = porSexo;
    }
    if (f.nota) out.obs = limpio(f.nota);
    if (f.dicose) out.dicose = limpio(f.dicose);
    if (f.procedencia) out.procedencia = limpio(f.procedencia);
    if (f.peso > 0) out.pesoIngreso = f.peso;
    if (f.lote) {
      const l = lotes.find((x) => String(x.idLote).trim().toLowerCase() === String(f.lote).trim().toLowerCase());
      out.loteRef = l ? l.id : "";
      out.lote = l ? l.idLote : limpio(f.lote);
    }
    return out;
  });
  const res = await crearAnimales(armadas);
  return resumenCarga(res) + ".";
}

function armarAnimal(f, usuario) {
  const detalle = [f.origen, f.procedencia, f.guia ? "guía " + f.guia : ""].filter(Boolean).join(" · ");
  return {
    caravana: f.caravana,
    caravanaVisual: f.caravanaVisual || "",
    categoria: f.categoria || CATEGORIAS_HACIENDA[0],
    loteRef: f.loteRef || "",
    lote: f.lote || "",
    origen: f.origen || "Compra",
    procedencia: f.procedencia || "",
    dicoseOrigen: f.dicoseOrigen || "",
    fechaIngreso: f.fecha,
    pesoIngreso: f.pesoIngreso > 0 ? f.pesoIngreso : 0,
    guiaIngreso: f.guia || "",
    dicoseActual: f.dicose || "",
    estado: "En campo",
    fechaSalida: "", destino: "", dicoseDestino: "", guiaSalida: "", pesoSalida: 0, causaMuerte: "",
    obs: f.obs || "",
    historial: [{ fecha: f.fecha, tipo: "Ingreso", desde: f.dicoseOrigen || "", hacia: f.dicose || "", detalle, usuario }],
    usuario,
  };
}

async function enLotes(arr, fn, tam = 25) {
  for (let i = 0; i < arr.length; i += tam) await Promise.all(arr.slice(i, i + tam).map(fn));
}

async function crearAnimales(filas) {
  const enCampo = new Set(animales.filter((a) => estadoDe(a) === "En campo").map((a) => normCaravana(a.caravana)));
  const usuario = getUsuarioActual();
  const nuevos = [];
  const omitidas = [];
  const vistas = new Set(); // para distinguir "ya estaba en campo" de "venía dos veces en el archivo"
  let repetidas = 0;
  filas.forEach((f) => {
    const c = normCaravana(f.caravana);
    if (!c) return;
    if (vistas.has(c)) { repetidas++; return; }
    vistas.add(c);
    if (enCampo.has(c)) { omitidas.push(c); return; }
    enCampo.add(c);
    nuevos.push(armarAnimal({ ...f, caravana: c }, usuario));
  });
  await enLotes(nuevos, (doc) => addDocTo(COL, doc));
  return { creados: nuevos.length, omitidas, repetidas };
}

/* ------------------------------- registro de animales ------------------------------- */

function buildRegistroPanel() {
  const panel = el("div", { class: "panel", id: "tz-registro-panel" });
  panel.appendChild(el("h2", {}, "Registro de animales"));

  const f = el("div", { class: "entry-form tz-filtros" });
  const fTexto = fieldInput("Buscar caravana", "search", "tz-f-texto", "", { autocomplete: "off", placeholder: "Parte del número" });
  const fEstado = fieldSelect("Estado", "tz-f-estado", [["Todos", "Todos"], ["En campo", "En campo"], ["Vendido", "Vendidos"], ["Muerto", "Muertos"]]);
  const fDicose = fieldSelect("DICOSE", "tz-f-dicose", [["", "Todos"]]);
  const fLote = fieldSelect("Lote", "tz-f-lote", [["", "Todos"]]);
  const fCat = fieldSelect("Categoría", "tz-f-cat", [["", "Todas"], ...CATEGORIAS_HACIENDA]);
  [fTexto, fEstado, fDicose, fLote, fCat].forEach((x) => f.appendChild(x));
  const onFiltro = () => {
    filtros = { texto: val("tz-f-texto"), estado: val("tz-f-estado"), dicose: val("tz-f-dicose"), lote: val("tz-f-lote"), categoria: val("tz-f-cat") };
    renderTabla();
  };
  f.querySelectorAll("input, select").forEach((x) => x.addEventListener(x.tagName === "INPUT" ? "input" : "change", onFiltro));
  panel.appendChild(f);

  const bar = el("div", { class: "tz-actionbar" });
  bar.appendChild(el("span", { class: "tz-sel-info", id: "tz-sel-info" }));
  [["traslado", "Trasladar de DICOSE"], ["venta", "Registrar venta"], ["muerte", "Registrar muerte"]].forEach(([t, txt]) => {
    const b = el("button", { class: "btn btn-ghost btn-sm", type: "button", "data-tz-accion": t, disabled: "" }, txt);
    b.addEventListener("click", () => abrirAccion(t, [...seleccion]));
    bar.appendChild(b);
  });
  const exp = el("button", { class: "btn btn-ghost btn-sm tz-export", type: "button", id: "tz-export-btn" }, "Descargar Excel (lista filtrada)");
  exp.addEventListener("click", exportar);
  bar.appendChild(exp);
  panel.appendChild(bar);

  panel.appendChild(el("div", { class: "table-wrap", id: "tz-tabla-wrap" }));
  return panel;
}

// Repone las opciones de los filtros (DICOSE y lote cambian con los datos) sin perder lo elegido
function renderFiltros() {
  const set = (id, valor) => { const e = document.getElementById(id); if (e) e.value = valor; };
  const sD = document.getElementById("tz-f-dicose");
  if (sD) {
    sD.innerHTML = "";
    sD.appendChild(el("option", { value: "" }, "Todos"));
    listaDicoses().forEach((d) => sD.appendChild(el("option", { value: d }, d + (nombreDicose(d) ? " — " + nombreDicose(d) : ""))));
    if (animales.some((a) => !dicoseDe(a))) sD.appendChild(el("option", { value: "__sin" }, "Sin DICOSE"));
    if (![...sD.options].some((o) => o.value === filtros.dicose)) filtros.dicose = "";
  }
  const sL = document.getElementById("tz-f-lote");
  if (sL) {
    sL.innerHTML = "";
    sL.appendChild(el("option", { value: "" }, "Todos"));
    lotes.forEach((l) => sL.appendChild(el("option", { value: l.id }, l.idLote || "(sin ID)")));
    const sueltos = new Set(animales.filter((a) => a.lote && !loteDeAnimal(a)).map((a) => a.lote));
    sueltos.forEach((n) => sL.appendChild(el("option", { value: "s:" + n }, n)));
    if (animales.some((a) => !claveLote(a))) sL.appendChild(el("option", { value: "__sin" }, "Sin lote"));
    if (![...sL.options].some((o) => o.value === filtros.lote)) filtros.lote = "";
  }
  set("tz-f-texto", filtros.texto);
  set("tz-f-estado", filtros.estado);
  set("tz-f-dicose", filtros.dicose);
  set("tz-f-lote", filtros.lote);
  set("tz-f-cat", filtros.categoria);
}

function coincideLote(a) {
  if (!filtros.lote) return true;
  if (filtros.lote === "__sin") return !claveLote(a);
  return claveLote(a) === filtros.lote;
}

function filtrados() {
  const t = normCaravana(filtros.texto);
  return animales.filter((a) => {
    if (filtros.estado !== "Todos" && estadoDe(a) !== filtros.estado) return false;
    if (filtros.dicose === "__sin") { if (dicoseDe(a)) return false; }
    else if (filtros.dicose && dicoseDe(a) !== filtros.dicose) return false;
    if (!coincideLote(a)) return false;
    if (filtros.categoria && a.categoria !== filtros.categoria) return false;
    if (t && !normCaravana(a.caravana).includes(t) && !normCaravana(a.caravanaVisual).includes(t)) return false;
    return true;
  }).sort((a, b) => (b.fechaIngreso || "").localeCompare(a.fechaIngreso || "") ||
    String(a.caravana).localeCompare(String(b.caravana), "es", { numeric: true }));
}

function renderTabla() {
  const wrap = document.getElementById("tz-tabla-wrap");
  if (!wrap) return;
  const lista = filtrados();
  if (animales.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [
      el("div", { class: "tag-mark" }, el("span", {}, "GD")),
      el("p", {}, "Todavía no cargaste ningún animal. Empezá por \"Cargar animales\" más arriba."),
    ]));
    actualizarSeleccionUI();
    return;
  }
  if (lista.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [el("p", {}, "No hay animales con esos filtros.")]));
    actualizarSeleccionUI();
    return;
  }
  const visibles = lista.slice(0, MAX_FILAS);
  const table = el("table", { class: "data-table", id: "tz-tabla" });
  const chkAll = el("input", { type: "checkbox", id: "tz-sel-all", title: "Elegir todos los que se ven" });
  chkAll.addEventListener("change", () => {
    visibles.forEach((a) => (chkAll.checked ? seleccion.add(a.id) : seleccion.delete(a.id)));
    wrap.querySelectorAll("input[data-id]").forEach((c) => (c.checked = chkAll.checked));
    actualizarSeleccionUI();
  });
  table.appendChild(el("thead", {}, el("tr", {}, [
    el("th", {}, chkAll), el("th", {}, "Caravana"), el("th", {}, "Categoría"), el("th", {}, "Lote"), el("th", {}, "Ingresó"),
    el("th", {}, "Procedencia"), el("th", {}, "DICOSE"), el("th", {}, "Estado"), el("th", {}, "Salida"), el("th", { class: "num" }, "Últ. peso"), el("th", {}, ""),
  ])));
  const tbody = el("tbody");
  visibles.forEach((a) => {
    const chk = el("input", { type: "checkbox", "data-id": a.id });
    chk.checked = seleccion.has(a.id);
    chk.addEventListener("change", () => { chk.checked ? seleccion.add(a.id) : seleccion.delete(a.id); actualizarSeleccionUI(); });
    const est = estadoDe(a);
    const up = ultimoPeso(a);
    const salida = est === "En campo" ? "" : `${fmtDate(a.fechaSalida)}${a.destino ? " · " + a.destino : a.causaMuerte ? " · " + a.causaMuerte : ""}`;
    const btn = el("button", { class: "btn btn-ghost btn-sm", type: "button", "data-ficha": a.id }, "Ficha");
    btn.addEventListener("click", () => abrirFicha(a.id));
    tbody.appendChild(el("tr", {}, [
      el("td", {}, chk),
      el("td", {}, [el("strong", {}, a.caravana || ""), a.caravanaVisual ? el("div", { class: "tz-ficha-sub" }, "VID " + a.caravanaVisual) : null]),
      el("td", {}, a.categoria || ""),
      el("td", {}, etiquetaLote(a)),
      el("td", {}, fmtDate(a.fechaIngreso)),
      el("td", { class: "tz-corto", title: a.procedencia || "" }, a.procedencia || ""),
      el("td", {}, dicoseDe(a) || el("span", { class: "tz-falta" }, "sin DICOSE")),
      el("td", {}, badgeEstado(est)),
      el("td", { class: "tz-corto", title: salida }, salida),
      el("td", { class: "num", title: up ? fmtDate(up.fecha) : "" }, up ? num(up.peso, 1) : ""),
      el("td", {}, btn),
    ]));
  });
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
  if (lista.length > MAX_FILAS)
    wrap.appendChild(el("p", { class: "tz-nota" }, `Mostrando ${MAX_FILAS} de ${lista.length}. Usá los filtros para ver el resto.`));
  actualizarSeleccionUI();
}

function actualizarSeleccionUI() {
  const info = document.getElementById("tz-sel-info");
  if (!info) return;
  const n = seleccion.size;
  const lista = filtrados();
  info.textContent = `${pl(lista.length, "animal", "animales")} en la lista` + (n ? ` · ${pl(n, "elegido", "elegidos")}` : "");
  document.querySelectorAll("[data-tz-accion]").forEach((b) => { b.disabled = n === 0; });
  const all = document.getElementById("tz-sel-all");
  if (all) {
    const vis = lista.slice(0, MAX_FILAS);
    all.checked = vis.length > 0 && vis.every((a) => seleccion.has(a.id));
  }
}

/* ---------------------------------- ventana (modal) ---------------------------------- */

function abrirModal(titulo, cuerpo, tipo) {
  cerrarModal();
  const back = el("div", { class: "tz-modal-back", id: "tz-modal" });
  const card = el("div", { class: "tz-modal" });
  const x = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "tz-modal-x", "aria-label": "Cerrar" }, "Cerrar");
  x.addEventListener("click", cerrarModal);
  card.appendChild(el("div", { class: "tz-modal-head" }, [el("h2", { id: "tz-modal-titulo" }, titulo), x]));
  card.appendChild(el("div", { id: "tz-modal-body" }, cuerpo));
  back.appendChild(card);
  back.addEventListener("mousedown", (e) => { if (e.target === back) cerrarModal(); });
  document.body.appendChild(back);
  document.body.classList.add("tz-modal-open");
  modalEl = back;
  modalTipo = tipo;
}

function cerrarModal() {
  if (modalEl) modalEl.remove();
  modalEl = null;
  modalTipo = null;
  fichaId = null;
  fichaEdit = false;
  document.body.classList.remove("tz-modal-open");
}

function setModalBody(titulo, nodo) {
  const t = document.getElementById("tz-modal-titulo");
  const b = document.getElementById("tz-modal-body");
  if (!t || !b) return;
  t.textContent = titulo;
  b.innerHTML = "";
  b.appendChild(nodo);
}

/* ------------------------------------- ficha ------------------------------------- */

function abrirFicha(id) {
  abrirModal("Ficha", el("div"), "ficha"); // abrirModal limpia fichaId, por eso se asigna después
  fichaId = id;
  fichaEdit = false;
  renderFicha();
}

function renderFicha() {
  const a = animales.find((x) => x.id === fichaId);
  if (!a) { cerrarModal(); return; }
  const est = estadoDe(a);
  const box = el("div", { class: "tz-ficha" });

  const top = el("div", { class: "tz-ficha-top" }, [
    el("div", {}, [el("div", { class: "tz-ficha-car" }, a.caravana || ""), el("div", { class: "tz-ficha-sub" }, a.categoria || "")]),
    badgeEstado(est),
  ]);
  box.appendChild(top);

  const dato = (k, v) => (v === "" || v === null || v === undefined ? null :
    el("div", { class: "tz-dato" }, [el("span", { class: "tz-dato-k" }, k), el("span", { class: "tz-dato-v" }, v instanceof Node ? v : String(v))]));
  const grid = el("div", { class: "tz-datos" }, [
    dato("Caravana visual (VID)", a.caravanaVisual),
    dato("Lote", etiquetaLote(a)),
    dato("Ingresó", `${fmtDate(a.fechaIngreso)}${a.origen ? " · " + a.origen : ""}`),
    dato("Procedencia", a.procedencia),
    dato("DICOSE de origen", a.dicoseOrigen),
    dato("DICOSE actual", dicoseDe(a) ? dicoseDe(a) + (nombreDicose(dicoseDe(a)) ? " — " + nombreDicose(dicoseDe(a)) : "") : el("span", { class: "tz-falta" }, "sin DICOSE")),
    dato("Guía de ingreso", a.guiaIngreso),
    dato("Peso de ingreso", a.pesoIngreso > 0 ? num(a.pesoIngreso, 1) + " kg" : ""),
    est === "Vendido" ? dato("Vendido el", fmtDate(a.fechaSalida)) : null,
    est === "Vendido" ? dato("Comprador / destino", a.destino) : null,
    est === "Vendido" ? dato("DICOSE de destino", a.dicoseDestino) : null,
    est === "Vendido" ? dato("Guía de salida", a.guiaSalida) : null,
    est === "Vendido" ? dato("Peso de venta", a.pesoSalida > 0 ? num(a.pesoSalida, 1) + " kg" : "") : null,
    est === "Muerto" ? dato("Murió el", fmtDate(a.fechaSalida)) : null,
    est === "Muerto" ? dato("Causa", a.causaMuerte) : null,
    dato("Observaciones", a.obs),
    a.usuario ? dato("Cargó", usuarioBadge(a.usuario)) : null,
  ]);
  box.appendChild(grid);

  const acciones = el("div", { class: "tz-ficha-acc" });
  const btn = (txt, cls, fn) => { const b = el("button", { class: "btn " + cls + " btn-sm", type: "button" }, txt); b.addEventListener("click", fn); acciones.appendChild(b); return b; };
  if (est === "En campo") {
    btn("Trasladar de DICOSE", "btn-primary", () => abrirAccion("traslado", [a.id]));
    btn("Registrar venta", "btn-ghost", () => abrirAccion("venta", [a.id]));
    btn("Registrar muerte", "btn-ghost", () => abrirAccion("muerte", [a.id]));
  } else {
    btn("Volver a \"En campo\" (deshacer la baja)", "btn-ghost", () => reactivar(a));
  }
  btn("Editar datos", "btn-ghost", () => { fichaEdit = true; renderFichaEdicion(a); });
  btn("Borrar animal", "btn-danger-ghost", () => borrarAnimal(a));
  box.appendChild(acciones);

  // historial
  box.appendChild(el("h3", { class: "tz-h3" }, "Historial"));
  const hist = (a.historial || []).map((h, i) => ({ ...h, i })).sort((x, y) => (x.fecha || "").localeCompare(y.fecha || "") || x.i - y.i);
  const th = el("table", { class: "data-table" });
  th.appendChild(el("thead", {}, el("tr", {}, ["Fecha", "Evento", "Desde", "Hacia", "Detalle", "Usuario"].map((h) => el("th", {}, h)))));
  const tb = el("tbody");
  hist.forEach((h) => tb.appendChild(el("tr", {}, [
    el("td", {}, fmtDate(h.fecha)), el("td", {}, el("strong", {}, h.tipo || "")), el("td", {}, h.desde || ""), el("td", {}, h.hacia || ""),
    el("td", { class: "tz-corto", title: h.detalle || "" }, h.detalle || ""), el("td", {}, h.usuario ? usuarioBadge(h.usuario) : ""),
  ])));
  th.appendChild(tb);
  box.appendChild(el("div", { class: "table-wrap" }, th));

  // pesadas
  box.appendChild(el("h3", { class: "tz-h3" }, "Pesos"));
  const pts = puntosPeso(a);
  if (pts.length === 0) {
    box.appendChild(el("p", { class: "tz-nota" }, "Todavía no hay pesadas con esta caravana. Se leen de la pestaña Pesadas: cargalas ahí con el mismo número de caravana."));
  } else {
    const tp = el("table", { class: "data-table" });
    tp.appendChild(el("thead", {}, el("tr", {}, [el("th", {}, "Fecha"), el("th", {}, "Origen"), el("th", { class: "num" }, "Peso (kg)"), el("th", { class: "num" }, "Días"), el("th", { class: "num" }, "Ganancia (kg/día)")])));
    const tbp = el("tbody");
    pts.forEach((p, i) => {
      const prev = i > 0 ? pts[i - 1] : null;
      const g = prev ? gdpEntre(prev, p) : null;
      tbp.appendChild(el("tr", {}, [
        el("td", {}, fmtDate(p.fecha)), el("td", {}, p.fuente), el("td", { class: "num" }, num(p.peso, 1)),
        el("td", { class: "num" }, prev ? String(daysBetween(prev.fecha, p.fecha)) : ""),
        el("td", { class: "num" }, g === null ? "" : num(g, 3)),
      ]));
    });
    tp.appendChild(tbp);
    box.appendChild(el("div", { class: "table-wrap" }, tp));
    if (pts.length >= 2) {
      const g = gdpEntre(pts[0], pts[pts.length - 1]);
      if (g !== null) box.appendChild(el("p", { class: "tz-resumen-peso" },
        `Ganó ${num(pts[pts.length - 1].peso - pts[0].peso, 1)} kg en ${daysBetween(pts[0].fecha, pts[pts.length - 1].fecha)} días: ${num(g, 3)} kg por día.`));
    }
  }
  setModalBody("Ficha del animal", box);
}

function renderFichaEdicion(a) {
  const form = el("form", { class: "entry-form", id: "tz-edit-form" });
  const opcLotes = [["", "— sin lote —"], ...lotes.map((l) => [l.id, `${l.idLote || "(sin ID)"} · ${fmtDate(l.fechaCompra)}`])];
  if (claveLote(a).startsWith("s:")) opcLotes.push([claveLote(a), a.lote]);
  const fLote = fieldSelect("Lote", "tz-e-lote", opcLotes);
  const cats = CATEGORIAS_HACIENDA.includes(a.categoria) ? CATEGORIAS_HACIENDA : [a.categoria, ...CATEGORIAS_HACIENDA].filter(Boolean);
  const campos = [
    fieldInput("Caravana", "text", "tz-e-car", a.caravana || "", { autocomplete: "off" }),
    fieldInput("Caravana visual (VID)", "text", "tz-e-vid", a.caravanaVisual || "", { autocomplete: "off" }),
    fieldSelect("Categoría", "tz-e-cat", cats),
    fLote,
    fieldInput("Fecha de ingreso", "date", "tz-e-fecha", a.fechaIngreso || ""),
    fieldSelect("Origen", "tz-e-origen", ORIGENES.includes(a.origen) || !a.origen ? ORIGENES : [a.origen, ...ORIGENES]),
    fieldInput("Procedencia / vendedor", "text", "tz-e-proc", a.procedencia || "", { autocomplete: "off" }),
    fieldDicose("DICOSE de origen", "tz-e-dorigen"),
    fieldDicose("DICOSE actual (corregir)", "tz-e-dactual"),
    fieldInput("Guía de ingreso", "text", "tz-e-guia", a.guiaIngreso || "", { autocomplete: "off" }),
    fieldInput("Peso de ingreso (kg)", "number", "tz-e-peso", a.pesoIngreso > 0 ? a.pesoIngreso : "", { step: "0.1", min: "0" }),
    fieldInput("Observaciones", "text", "tz-e-obs", a.obs || "", { autocomplete: "off" }),
  ];
  campos.forEach((c) => form.appendChild(c));
  const cancel = el("button", { class: "btn btn-ghost", type: "button", id: "tz-e-cancel" }, "Cancelar");
  cancel.addEventListener("click", () => { fichaEdit = false; renderFicha(); });
  form.appendChild(el("div", { class: "field" }, [el("label", {}, " "), el("div", { style: "display:flex;gap:8px" }, [
    el("button", { class: "btn btn-primary", type: "submit", id: "tz-e-guardar" }, "Guardar cambios"), cancel])]));
  setModalBody("Editar datos de " + (a.caravana || ""), el("div", {}, [
    el("p", { class: "tz-nota" }, "Para mover al animal de DICOSE usá \"Trasladar\" así queda en el historial. Acá solo se corrigen errores de carga."),
    form,
  ]));
  document.getElementById("tz-e-cat").value = a.categoria || CATEGORIAS_HACIENDA[0];
  document.getElementById("tz-e-lote").value = claveLote(a);
  document.getElementById("tz-e-origen").value = a.origen || "Compra";
  document.getElementById("tz-e-dorigen").value = a.dicoseOrigen || "";
  document.getElementById("tz-e-dactual").value = dicoseDe(a);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const cur = animales.find((x) => x.id === a.id);
    if (!cur) { cerrarModal(); return; }
    const caravana = normCaravana(val("tz-e-car"));
    const fecha = val("tz-e-fecha");
    if (!caravana || !fecha) { toast("La caravana y la fecha de ingreso no pueden quedar vacías", true); return; }
    if (estadoDe(cur) === "En campo" && animales.some((x) => x.id !== cur.id && estadoDe(x) === "En campo" && normCaravana(x.caravana) === caravana)) {
      toast("Ya hay otro animal en campo con la caravana " + caravana, true); return;
    }
    if (cur.fechaSalida && fecha > cur.fechaSalida) { toast("El ingreso no puede ser posterior a la salida (" + fmtDate(cur.fechaSalida) + ")", true); return; }
    const k = val("tz-e-lote");
    let loteRef = "", lote = "";
    if (k.startsWith("s:")) lote = k.slice(2);
    else { const l = lotes.find((x) => x.id === k); if (l) { loteRef = l.id; lote = l.idLote || ""; } }
    const dactual = limpio(val("tz-e-dactual"));
    const usuario = getUsuarioActual();
    const hist = (cur.historial || []).map((h) => (h.tipo === "Ingreso" ? { ...h, fecha, desde: limpio(val("tz-e-dorigen")) } : h));
    const hoy = todayISO();
    if (caravana !== normCaravana(cur.caravana)) hist.push({ fecha: hoy, tipo: "Corrección", desde: "", hacia: "", detalle: `Caravana corregida: ${cur.caravana} → ${caravana}`, usuario });
    if (dactual !== dicoseDe(cur)) hist.push({ fecha: hoy, tipo: "Corrección", desde: dicoseDe(cur), hacia: dactual, detalle: "DICOSE actual corregido", usuario });
    const patch = {
      caravana, caravanaVisual: limpio(val("tz-e-vid")), categoria: val("tz-e-cat"), loteRef, lote, fechaIngreso: fecha, origen: val("tz-e-origen"),
      procedencia: limpio(val("tz-e-proc")), dicoseOrigen: limpio(val("tz-e-dorigen")), dicoseActual: dactual,
      guiaIngreso: limpio(val("tz-e-guia")), pesoIngreso: parseFloat(val("tz-e-peso")) || 0, obs: limpio(val("tz-e-obs")), historial: hist,
    };
    try {
      await updateDocIn(COL, cur.id, patch);
      toast("Datos actualizados");
      fichaEdit = false;
      renderFicha();
    } catch (err) { toast("No se pudo guardar: " + err.message, true); }
  });
}

async function reactivar(a) {
  if (!confirmar(`¿Volver a poner la caravana ${a.caravana} "En campo"? Se borra la ${estadoDe(a) === "Vendido" ? "venta" : "muerte"} y queda anotado en el historial.`)) return;
  const dup = animales.some((x) => x.id !== a.id && estadoDe(x) === "En campo" && normCaravana(x.caravana) === normCaravana(a.caravana));
  if (dup) { toast("Ya hay otro animal en campo con esa caravana", true); return; }
  const hist = [...(a.historial || []), { fecha: todayISO(), tipo: "Corrección", desde: "", hacia: dicoseDe(a), detalle: `Se deshizo la baja (${estadoDe(a).toLowerCase()})`, usuario: getUsuarioActual() }];
  try {
    await updateDocIn(COL, a.id, { estado: "En campo", fechaSalida: "", destino: "", dicoseDestino: "", guiaSalida: "", pesoSalida: 0, causaMuerte: "", historial: hist });
    toast("Animal de vuelta en campo");
  } catch (err) { toast("No se pudo guardar: " + err.message, true); }
}

async function borrarAnimal(a) {
  if (!confirmar(`¿Borrar la caravana ${a.caravana} y todo su historial? No se puede deshacer.`)) return;
  try {
    await deleteDocFrom(COL, a.id);
    seleccion.delete(a.id);
    toast("Animal borrado");
    cerrarModal();
  } catch (err) { toast("No se pudo borrar: " + err.message, true); }
}

/* ------------------------- traslado / venta / muerte ------------------------- */

const TITULOS = { traslado: "Trasladar de DICOSE", venta: "Registrar venta", muerte: "Registrar muerte" };

function abrirAccion(tipo, ids) {
  const lista = ids.map((id) => animales.find((a) => a.id === id)).filter(Boolean);
  const activos = lista.filter((a) => estadoDe(a) === "En campo");
  if (activos.length === 0) { toast("Elegí animales que estén en campo", true); return; }
  const box = el("div", { class: "tz-accion" });
  const origenes = {};
  activos.forEach((a) => { const d = dicoseDe(a) || "sin DICOSE"; origenes[d] = (origenes[d] || 0) + 1; });
  box.appendChild(el("p", { class: "tz-nota", id: "tz-acc-resumen" },
    `${pl(activos.length, "animal", "animales")}` +
    (lista.length > activos.length ? ` (${lista.length - activos.length} no están en campo y se saltean)` : "") +
    (activos.length === 1 ? ` — caravana ${activos[0].caravana}` : "") +
    `. Hoy están en: ` + Object.entries(origenes).map(([d, n]) => `${d} (${n})`).join(", ") + "."));

  if (tipo === "muerte") {
    box.appendChild(el("p", { class: "tz-nota" },
      "Esto da de baja la caravana en Trazabilidad y nada más. Si querés que también baje del stock de Existencias, cargá la muerte en Existencias poniendo la caravana: ahí se hacen las dos cosas juntas."));
  }
  const form = el("form", { class: "entry-form", id: "tz-acc-form" });
  const campos = [fieldInput("Fecha", "date", "tz-a-fecha", todayISO())];
  if (tipo === "traslado") {
    campos.push(fieldDicose("DICOSE destino", "tz-a-dicose"));
    campos.push(fieldInput("Guía / documento", "text", "tz-a-guia", "", { autocomplete: "off" }));
    campos.push(fieldInput("Motivo / observación", "text", "tz-a-det", "", { autocomplete: "off" }));
  } else if (tipo === "venta") {
    campos.push(fieldInput("Comprador / destino", "text", "tz-a-dest", "", { autocomplete: "off", placeholder: "Frigorífico, productor…" }));
    campos.push(fieldInput("DICOSE de destino (opcional)", "text", "tz-a-dicose", "", { autocomplete: "off" }));
    campos.push(fieldInput("Guía / documento", "text", "tz-a-guia", "", { autocomplete: "off" }));
    if (activos.length === 1) campos.push(fieldInput("Peso de venta (kg)", "number", "tz-a-peso", "", { step: "0.1", min: "0" }));
  } else {
    campos.push(fieldInput("Causa / observación", "text", "tz-a-det", "", { autocomplete: "off", placeholder: "Ej: timpanismo, rayo, desconocida" }));
  }
  campos.forEach((c) => form.appendChild(c));
  const cancel = el("button", { class: "btn btn-ghost", type: "button" }, "Cancelar");
  cancel.addEventListener("click", cerrarModal);
  form.appendChild(el("div", { class: "field" }, [el("label", {}, " "), el("div", { style: "display:flex;gap:8px" }, [
    el("button", { class: "btn btn-primary", type: "submit", id: "tz-a-guardar" }, tipo === "traslado" ? "Trasladar" : tipo === "venta" ? "Guardar venta" : "Guardar muerte"), cancel])]));
  box.appendChild(form);

  // si todos son del mismo lote y ese lote ya se vendió en Lotes de Ganado, se sugiere esa fecha
  let fechaSug = "";
  if (tipo === "venta") {
    const ls = new Set(activos.map((a) => claveLote(a)));
    const l = ls.size === 1 ? loteDeAnimal(activos[0]) : null;
    if (l && loteVendido(l)) {
      box.appendChild(el("p", { class: "tz-nota" }, `El lote ${l.idLote} figura vendido el ${fmtDate(l.fechaVenta)} en Lotes de Ganado: se sugiere esa fecha.`));
    }
    fechaSug = l && loteVendido(l) ? l.fechaVenta : "";
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const datos = {
      fecha: val("tz-a-fecha"), dicose: limpio(val("tz-a-dicose")), guia: limpio(val("tz-a-guia")), detalle: limpio(val("tz-a-det")),
      destino: limpio(val("tz-a-dest")), peso: parseFloat(val("tz-a-peso")) || 0,
    };
    const btn = document.getElementById("tz-a-guardar");
    btn.disabled = true;
    try {
      const msg = await aplicarAccion(tipo, ids, datos);
      if (msg.error) { toast(msg.error, true); btn.disabled = false; return; }
      toast(msg.ok);
      seleccion.clear();
      cerrarModal();
      pedirRender();
    } catch (err) {
      toast("No se pudo guardar: " + err.message, true);
      btn.disabled = false;
    }
  });
  abrirModal(TITULOS[tipo], box, "accion");
  if (fechaSug) document.getElementById("tz-a-fecha").value = fechaSug;
}

// Aplica la acción a cada animal (solo los que siguen en campo) y anota el historial de cada uno
async function aplicarAccion(tipo, ids, d) {
  const activos = ids.map((id) => animales.find((a) => a.id === id)).filter((a) => a && estadoDe(a) === "En campo");
  if (!activos.length) return { error: "Esos animales ya no están en campo" };
  if (!d.fecha) return { error: "Completá la fecha" };
  const anterior = activos.find((a) => a.fechaIngreso && d.fecha < a.fechaIngreso);
  if (anterior) return { error: `La fecha no puede ser anterior al ingreso de ${anterior.caravana} (${fmtDate(anterior.fechaIngreso)})` };
  if (tipo === "traslado" && !d.dicose) return { error: "Escribí el DICOSE de destino" };
  if (tipo === "venta" && !d.destino) return { error: "Escribí a quién se vendió (comprador o destino)" };
  const usuario = getUsuarioActual();
  const g = d.guia ? "guía " + d.guia : "";
  let aTocar = activos;
  let salteados = 0;
  if (tipo === "traslado") {
    aTocar = activos.filter((a) => dicoseDe(a) !== d.dicose);
    salteados = activos.length - aTocar.length;
    if (!aTocar.length) return { error: "Todos esos animales ya están en el DICOSE " + d.dicose };
  }
  const patchDe = (a) => {
    const h = (extra) => [...(a.historial || []), { fecha: d.fecha, usuario, desde: "", hacia: "", detalle: "", ...extra }];
    if (tipo === "traslado") return { dicoseActual: d.dicose, historial: h({ tipo: "Traslado", desde: dicoseDe(a), hacia: d.dicose, detalle: [d.detalle, g].filter(Boolean).join(" · ") }) };
    if (tipo === "venta") return {
      estado: "Vendido", fechaSalida: d.fecha, destino: d.destino, dicoseDestino: d.dicose, guiaSalida: d.guia, pesoSalida: d.peso > 0 ? d.peso : 0,
      historial: h({ tipo: "Venta", desde: dicoseDe(a), hacia: d.dicose, detalle: ["Comprador: " + d.destino, g].filter(Boolean).join(" · ") }),
    };
    return { estado: "Muerto", fechaSalida: d.fecha, causaMuerte: d.detalle, historial: h({ tipo: "Muerte", desde: dicoseDe(a), detalle: d.detalle }) };
  };
  await enLotes(aTocar, (a) => updateDocIn(COL, a.id, patchDe(a)));
  const uno = aTocar.length === 1;
  const que = tipo === "traslado" ? `${uno ? "Se trasladó" : "Se trasladaron"} al DICOSE ${d.dicose}`
    : `${uno ? "Se dio" : "Se dieron"} de baja por ${tipo === "venta" ? "venta" : "muerte"}`;
  return { ok: `${que}: ${pl(aTocar.length, "animal", "animales")}` + (salteados ? ` (${salteados} ya estaban ahí)` : "") };
}

/* ---------------------------------- exportar ---------------------------------- */

function filasExport() {
  const lista = filtrados();
  const animalesRows = lista.map((a) => {
    const up = ultimoPeso(a);
    return {
      "Caravana": a.caravana || "", "Caravana visual": a.caravanaVisual || "", "Categoría": a.categoria || "", "Lote": etiquetaLote(a), "Fecha ingreso": fmtDate(a.fechaIngreso),
      "Origen": a.origen || "", "Procedencia": a.procedencia || "", "DICOSE origen": a.dicoseOrigen || "", "DICOSE actual": dicoseDe(a),
      "Guía ingreso": a.guiaIngreso || "", "Estado": estadoDe(a), "Fecha salida": fmtDate(a.fechaSalida), "Destino": a.destino || "",
      "DICOSE destino": a.dicoseDestino || "", "Guía salida": a.guiaSalida || "", "Causa muerte": a.causaMuerte || "",
      "Peso ingreso (kg)": a.pesoIngreso > 0 ? a.pesoIngreso : "", "Último peso (kg)": up ? up.peso : "", "Fecha último peso": up ? fmtDate(up.fecha) : "",
      "Observaciones": a.obs || "",
    };
  });
  const histRows = lista.flatMap((a) => (a.historial || []).slice().sort((x, y) => (x.fecha || "").localeCompare(y.fecha || "")).map((h) => ({
    "Caravana": a.caravana || "", "Fecha": fmtDate(h.fecha), "Evento": h.tipo || "", "Desde DICOSE": h.desde || "", "Hacia DICOSE": h.hacia || "",
    "Detalle": h.detalle || "", "Usuario": h.usuario || "",
  })));
  return { animalesRows, histRows };
}

function descargar(nombre, blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: nombre });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const aCSV = (rows) => {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [cols.join(";"), ...rows.map((r) => cols.map((c) => esc(r[c])).join(";"))].join("\r\n");
};

async function exportar() {
  const { animalesRows, histRows } = filasExport();
  if (!animalesRows.length) { toast("No hay animales en la lista para descargar", true); return; }
  const base = "trazabilidad_" + todayISO();
  try {
    const XLSX = await loadSheetJS();
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(animalesRows), "Animales");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(histRows.length ? histRows : [{ Caravana: "" }]), "Historial");
    XLSX.writeFile(wb, base + ".xlsx");
    toast(`Se descargó el Excel con ${pl(animalesRows.length, "animal", "animales")}`);
  } catch (err) {
    // sin conexión no se puede cargar la librería de Excel: se baja un CSV, que Excel también abre
    descargar(base + ".csv", new Blob(["﻿" + aCSV(animalesRows)], { type: "text/csv;charset=utf-8" }));
    toast("Sin conexión para armar el Excel: se descargó un CSV (se abre igual en Excel)");
  }
}
