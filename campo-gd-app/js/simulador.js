import { listenSetting, setSetting } from "./db.js";
import { el, toast, fmtDate, todayISO, confirmar } from "./utils.js";

// Simulador de margen: una calculadora para probar, ANTES de comprar o vender, cuánto deja el engorde
// de novillos, la recría o la cría. No guarda ningún caso: cambiás los datos y mirás cómo cambia el margen.
//
// Lo único que se guarda son los PRECIOS DEL MOMENTO (hacienda, ración, sanidad y campo), para que
// todos los que usan la app arranquen con los mismos. Los de hacienda salen de la nota de mercado del
// 18/12/2026; los de ración, sanidad y campo son estimados y se corrigen con los valores de cada uno.
// Una vez por semana se cargan los precios nuevos: cada vez que se guardan queda una línea con su fecha
// en el HISTORIAL SEMANAL (ajuste `simulador_historial`) y se ve cuánto cambió el novillo gordo.
//
// El botón "Actualizar desde INAC" trae solo el novillo gordo y la vaca gorda de la última semana del
// informe público del INAC. Un robot de GitHub (.github/workflows/precios-inac.yml) lee el PDF del INAC
// y deja los precios en datos/precios-inac.json. El INAC no publica terneros ni novillo flaco: esos
// siguen a mano (la lista completa de la ACG es de suscripción y no se puede leer con un robot).
//
// Todo se calcula en USD. Hacienda gorda: USD por kg de carcasa. Hacienda en pie (terneros, novillo
// flaco): USD por kg vivo. Los cálculos están en funciones puras (calcLote, calcCria) para poder probarlas.

const AJUSTE = "simulador_precios";
const AJUSTE_HIST = "simulador_historial";
const CLAVES_HACIENDA = ["novilloGordo", "vacaGorda", "ternero", "ternera", "novilloFlaco"];
const URL_INAC = "https://raw.githubusercontent.com/gabrieldebenedetti642-cmd/Campo-GD-/main/campo-gd-app/datos/precios-inac.json";

/* ------------------------------------ PRECIOS DEL MOMENTO ------------------------------------ */

export const FECHA_PRECIOS_BASE = "2026-12-18";
export const PRECIOS_BASE = {
  novilloGordo: 5.65, // USD/kg carcasa (mercado 18/12/2026: 5,60 a 5,70)
  vacaGorda: 5.2, //     USD/kg carcasa (5,10 a 5,30)
  ternero: 4.24, //      USD/kg en pie (remates: 4,09 / 4,22 / 4,41)
  ternera: 3.9, //       estimado
  novilloFlaco: 3.33, // USD/kg en pie, novillo para encierro (3,30 a 3,35)
  vaquillona: 850, //    estimado, USD por cabeza
  racionCorral: 0.25, // estimado, USD/kg
  suplemento: 0.28, //   estimado, USD/kg
  sanidadEngorde: 8, //  estimado, USD por animal por ciclo
  sanidadRecria: 12, //  estimado, USD por animal por ciclo
  sanidadCria: 14, //    estimado, USD por vaca por año
  campo: 100, //         estimado, USD por ha por año
};

export const GRUPOS_PRECIOS = [
  { grupo: "Hacienda", items: [
    { k: "novilloGordo", et: "Novillo gordo", un: "USD/kg carcasa", fuente: "Mercado del 18/12/2026: 5,60 a 5,70" },
    { k: "vacaGorda", et: "Vaca gorda (descarte)", un: "USD/kg carcasa", fuente: "Mercado del 18/12/2026: 5,10 a 5,30" },
    { k: "ternero", et: "Ternero de invernada", un: "USD/kg en pie", fuente: "Remates del 18/12/2026: 4,09 a 4,41" },
    { k: "ternera", et: "Ternera de invernada", un: "USD/kg en pie", est: true, fuente: "No figuraba en la nota: algo menos que el ternero" },
    { k: "novilloFlaco", et: "Novillo flaco (para encierro o reposición)", un: "USD/kg en pie", fuente: "Mercado del 18/12/2026: 3,30 a 3,35" },
    { k: "vaquillona", et: "Vaquillona de reposición", un: "USD/cabeza", est: true, fuente: "Estimado" },
  ] },
  { grupo: "Ración", items: [
    { k: "racionCorral", et: "Ración de terminación (corral)", un: "USD/kg", est: true, fuente: "Estimado (maíz y núcleo)" },
    { k: "suplemento", et: "Suplemento o ración de pasto", un: "USD/kg", est: true, fuente: "Estimado" },
  ] },
  { grupo: "Sanidad", items: [
    { k: "sanidadEngorde", et: "Sanidad de engorde", un: "USD/animal por ciclo", est: true, fuente: "Estimado (vacunas y antiparasitarios)" },
    { k: "sanidadRecria", et: "Sanidad de recría", un: "USD/animal por ciclo", est: true, fuente: "Estimado" },
    { k: "sanidadCria", et: "Sanidad de cría", un: "USD/vaca por año", est: true, fuente: "Estimado (aftosa, brucelosis, reproductivas)" },
  ] },
  { grupo: "Campo", items: [
    { k: "campo", et: "Renta del campo (arrendamiento)", un: "USD/ha por año", est: true, fuente: "Estimado: poné lo que paga o lo que vale el tuyo" },
  ] },
];

/* ------------------------------------ CASOS DE PARTIDA ------------------------------------ */

export const PRESETS_ENGORDE = {
  pasto: { kgEntrada: 330, gdp: 0.55, dias: 330, rend: 53.5, consumo: 0, carga: 0.9, otros: 0.1, mort: 1 },
  suplementado: { kgEntrada: 350, gdp: 0.9, dias: 240, rend: 54, consumo: 3, carga: 1.2, otros: 0.12, mort: 1 },
  corral: { kgEntrada: 380, gdp: 1.5, dias: 100, rend: 54, consumo: 11, carga: 0, otros: 0.35, mort: 1 },
};
const NOMBRE_SISTEMA = { pasto: "A pasto", suplementado: "Pasto con ración", corral: "Corral" };

export const casosBase = () => ({
  engorde: { sistema: "pasto", cantidad: 100, ...PRESETS_ENGORDE.pasto, comCompra: 2, comVenta: 2, flete: 6, interes: 0, pCompra: "", pVenta: "" },
  recria: { cantidad: 100, kgEntrada: 150, gdp: 0.5, dias: 365, consumo: 0.3, carga: 1.4, otros: 0.05, mort: 2, comCompra: 2, comVenta: 2, flete: 5, interes: 0, pCompra: "", pVenta: "" },
  cria: { cantidad: 100, destete: 70, machos: 50, pesoDestete: 155, descarte: 15, mort: 2, pesoVaca: 430, rendVaca: 48, supl: 40, toros: 18, otros: 25, carga: 0.7, flete: 3, comVenta: 2, interes: 0, pTernero: "", pTernera: "", pVaca: "" },
});

/* ------------------------------------ CÁLCULO ------------------------------------ */

const vacio = (v) => v === "" || v === null || v === undefined;
const n = (v, d = 0) => {
  const x = typeof v === "number" ? v : parseFloat(String(v).replace(",", "."));
  return isFinite(x) ? x : d;
};
const pos = (v) => Math.max(0, n(v));

// Raíz de una función lineal (el margen cambia en línea recta con cada precio): el precio que deja el margen en cero.
function cero(f, x0) {
  const m0 = f(x0), m1 = f(x0 + 1);
  const s = m1 - m0;
  if (Math.abs(s) < 1e-12) return null;
  const x = x0 - m0 / s;
  return isFinite(x) && x > 0 ? x : null;
}

function nucleoLote(tipo, c, P) {
  const engorde = tipo === "engorde";
  const cant = pos(c.cantidad);
  const kgE = pos(c.kgEntrada), gdp = n(c.gdp), dias = pos(c.dias);
  const kgS = Math.max(0, kgE + gdp * dias);
  const pCompra = vacio(c.pCompra) ? (engorde ? P.novilloFlaco : P.ternero) : n(c.pCompra);
  const pVenta = vacio(c.pVenta) ? (engorde ? P.novilloGordo : P.novilloFlaco) : n(c.pVenta);
  const rend = engorde ? pos(c.rend) / 100 : 1;
  const compra = kgE * pCompra;
  const ventaBruta = kgS * rend * pVenta;
  const comCompra = compra * pos(c.comCompra) / 100;
  const comVenta = ventaBruta * pos(c.comVenta) / 100;
  const mortandad = (ventaBruta - comVenta) * pos(c.mort) / 100;
  const ingreso = ventaBruta - comVenta - mortandad;
  const flete = pos(c.flete);
  const pRacion = engorde && c.sistema === "corral" ? P.racionCorral : P.suplemento;
  const racion = pos(c.consumo) * dias * pRacion;
  const sanidad = engorde ? P.sanidadEngorde : P.sanidadRecria;
  const campo = pos(c.carga) > 0 ? (P.campo / pos(c.carga)) * (dias / 365) : 0;
  const otros = pos(c.otros) * dias;
  const capital = compra + comCompra + flete;
  const interes = (pos(c.interes) / 100) * (dias / 365) * (capital + 0.5 * (racion + sanidad + campo + otros));
  const costos = compra + comCompra + flete + racion + sanidad + campo + otros + interes;
  const margen = ingreso - costos;
  const kgGanados = Math.max(0, kgS - kgE);
  return {
    tipo, cant, kgE, gdp, dias, kgS, kgGanados, rend, pCompra, pVenta,
    compra, ventaBruta, comCompra, comVenta, mortandad, ingreso, flete, racion, sanidad, campo, otros, interes, capital,
    costos, margen, margenBruto: margen + campo,
  };
}

export function calcLote(tipo, c, P) {
  const r = nucleoLote(tipo, c, P);
  r.margenTotal = r.margen * r.cant;
  r.margenDia = r.dias > 0 ? r.margen / r.dias : null;
  r.margenHaAnio = pos(c.carga) > 0 && r.dias > 0 ? (r.margen / r.dias) * 365 * pos(c.carga) : null;
  r.retornoAnio = r.capital > 0 && r.dias > 0 ? (r.margen / r.capital) * (365 / r.dias) * 100 : null;
  r.costoKg = r.kgGanados > 0 ? (r.racion + r.sanidad + r.campo + r.otros + r.interes) / r.kgGanados : null;
  r.eqVenta = cero((x) => nucleoLote(tipo, { ...c, pVenta: x }, P).margen, r.pVenta);
  r.eqCompra = cero((x) => nucleoLote(tipo, { ...c, pCompra: x }, P).margen, r.pCompra);
  return r;
}

function nucleoCria(c, P, esc = 1) {
  const vacas = pos(c.cantidad);
  const dest = pos(c.destete) / 100;
  const machos = Math.min(1, pos(c.machos) / 100);
  const kg = pos(c.pesoDestete);
  const pTer = (vacio(c.pTernero) ? P.ternero : n(c.pTernero)) * esc;
  const pTna = (vacio(c.pTernera) ? P.ternera : n(c.pTernera)) * esc;
  const pVaca = vacio(c.pVaca) ? P.vacaGorda : n(c.pVaca);
  const descarte = pos(c.descarte) / 100;
  const mort = pos(c.mort) / 100;
  const ingTerneros = dest * kg * (machos * pTer + (1 - machos) * pTna);
  const valorDescarte = pos(c.pesoVaca) * (pos(c.rendVaca) / 100) * pVaca;
  const ingDescarte = descarte * valorDescarte;
  const ventaBruta = ingTerneros + ingDescarte;
  const comVenta = ventaBruta * pos(c.comVenta) / 100;
  const flete = dest * pos(c.flete);
  const reposicion = (descarte + mort) * P.vaquillona;
  const sanidad = P.sanidadCria;
  const toros = pos(c.toros);
  const supl = pos(c.supl) * P.suplemento;
  const otros = pos(c.otros);
  const campo = pos(c.carga) > 0 ? P.campo / pos(c.carga) : 0;
  const interes = (pos(c.interes) / 100) * (P.vaquillona + 0.5 * (sanidad + toros + supl + otros + campo));
  const costos = comVenta + flete + reposicion + sanidad + toros + supl + otros + campo + interes;
  const margen = ventaBruta - costos;
  const kgTernero = dest * kg;
  return {
    vacas, dest, machos, kg, pTer, pTna, pVaca, descarte, mort, ingTerneros, valorDescarte, ingDescarte, ventaBruta, comVenta, flete,
    reposicion, sanidad, toros, supl, otros, campo, interes, costos, margen, margenBruto: margen + campo, kgTernero,
    precioProm: machos * pTer + (1 - machos) * pTna,
  };
}

export function calcCria(c, P) {
  const r = nucleoCria(c, P);
  r.margenTotal = r.margen * r.vacas;
  r.margenHa = pos(c.carga) > 0 ? r.margen * pos(c.carga) : null;
  // lo que cuesta producir cada kg de ternero: todos los costos menos lo que entra por el descarte de vacas
  r.costoKg = r.kgTernero > 0 ? (r.costos - r.ingDescarte) / r.kgTernero : null;
  const s = cero((x) => nucleoCria(c, P, x).margen, 1);
  r.eqTernero = s !== null ? s * r.precioProm : null;
  // porcentaje de destete con el que el margen es cero (solo si cae entre 0 y 100)
  const d = cero((x) => nucleoCria({ ...c, destete: x }, P).margen, Math.max(1, pos(c.destete)));
  r.eqDestete = d !== null && d <= 100 ? d : null;
  return r;
}

const VAR = [-0.1, -0.05, 0, 0.05, 0.1];

// Margen por animal variando el precio de venta (filas) y el de compra (columnas)
export function sensibilidadLote(tipo, c, P) {
  const b = nucleoLote(tipo, c, P);
  return {
    filas: VAR.map((v) => ({ v, precio: b.pVenta * (1 + v) })),
    cols: VAR.map((v) => ({ v, precio: b.pCompra * (1 + v) })),
    celdas: VAR.map((vv) => VAR.map((vc) => nucleoLote(tipo, { ...c, pVenta: b.pVenta * (1 + vv), pCompra: b.pCompra * (1 + vc) }, P).margen)),
  };
}

// Margen por vaca variando el precio de los terneros (filas) y el porcentaje de destete (columnas)
export function sensibilidadCria(c, P) {
  const b = nucleoCria(c, P);
  const d0 = pos(c.destete);
  const dests = [-10, -5, 0, 5, 10].map((p) => Math.max(0, d0 + p));
  return {
    filas: VAR.map((v) => ({ v, precio: b.precioProm * (1 + v) })),
    cols: dests.map((d, i) => ({ d, pts: [-10, -5, 0, 5, 10][i] })),
    celdas: VAR.map((v) => dests.map((d) => nucleoCria({ ...c, destete: d }, P, 1 + v).margen)),
  };
}

/* ------------------------------------ FORMATO ------------------------------------ */

const nf = (x, d = 0) => (Number(x) || 0).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (x, d = 0) => {
  const r = Number((Number(x) || 0).toFixed(d));
  return (r < 0 ? "-" : "") + "USD " + nf(Math.abs(r), d);
};
const pct = (x, d = 1) => nf(x, d) + " %";
const signo = (v) => (v === 0 ? "actual" : (v > 0 ? "+" : "−") + nf(Math.abs(v) * 100, 0) + " %");

/* ------------------------------------ PANTALLA ------------------------------------ */

let precios = { ...PRECIOS_BASE };
let preciosGuardados = { ...PRECIOS_BASE };
let fechaPrecios = FECHA_PRECIOS_BASE;
let fechaRepos = FECHA_PRECIOS_BASE; // última vez que se cargaron a mano los de reposición (ternero, ternera, novillo flaco)
let estadoINAC = "";
let leyendoINAC = false;
let casos = casosBase();
let bloque = "engorde";
let cotiz = 0;
let historial = []; // líneas guardadas del historial semanal, de la más vieja a la más nueva
let unsubPrecios = null, unsubCotiz = null, unsubHist = null;
let onResize = null;

const NOMBRE_BLOQUE = { engorde: "Engorde de novillo", recria: "Recría", cria: "Cría" };
const clavesPrecios = Object.keys(PRECIOS_BASE);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const esNumero = (x) => x !== null && x !== undefined && x !== "" && isFinite(Number(x));
const entradaValida = (e) => e && typeof e.fecha === "string" && ISO.test(e.fecha) && esNumero(e.novilloGordo) && esNumero(e.vacaGorda);
const porFecha = (a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0);
// mientras no se guardó ninguna semana, la primera línea es la de la nota de mercado del 18/12/2026
const entradaBase = () => ({ fecha: FECHA_PRECIOS_BASE, ...Object.fromEntries(CLAVES_HACIENDA.map((k) => [k, PRECIOS_BASE[k]])) });
const historialVisible = () => (historial.length ? historial : [entradaBase()]);
const diasDesde = (iso) => Math.round((Date.parse(todayISO() + "T00:00:00Z") - Date.parse(iso + "T00:00:00Z")) / 86400000);
const hayCambios = () => clavesPrecios.some((k) => Math.abs(n(precios[k]) - n(preciosGuardados[k])) > 1e-9);

function ponerAlturaTopbar() {
  const t = document.querySelector(".topbar");
  document.documentElement.style.setProperty("--sim-top", (t ? t.offsetHeight : 0) + "px");
}

export function renderSimulador(container) {
  container.innerHTML = "";
  container.appendChild(el("div", { class: "page-head" }, [el("h1", {}, "Simulador de margen")]));
  container.appendChild(el("p", { class: "sim-intro" },
    "Probá cuánto deja el engorde, la recría o la cría antes de comprar o vender: cambiás los datos y ves cómo cambia el margen."));

  container.appendChild(el("div", { class: "sim-precios-resumen", id: "sim-precios-resumen" }));

  const seg = el("div", { class: "seg-toggle", id: "sim-seg" });
  Object.keys(NOMBRE_BLOQUE).forEach((k) => {
    const b = el("button", { class: "seg-btn" + (bloque === k ? " active" : ""), type: "button", "data-bloque": k }, NOMBRE_BLOQUE[k]);
    b.addEventListener("click", () => {
      bloque = k;
      seg.querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x.dataset.bloque === k));
      pintarCaso();
      actualizar();
    });
    seg.appendChild(b);
  });
  container.appendChild(el("div", { class: "sim-seg-wrap" }, seg));
  container.appendChild(el("div", { class: "sim-strip", id: "sim-strip" }));
  container.appendChild(el("div", { id: "sim-caso" }));
  container.appendChild(el("div", { id: "sim-resultado" }));
  container.appendChild(panelPrecios());
  container.appendChild(el("div", { class: "panel", id: "sim-panel-historial" }, [
    el("h2", {}, "Historial semanal de precios"),
    el("p", { class: "sub", style: "margin-bottom:10px" },
      "Cada vez que guardás los precios queda una línea con su fecha. Las que dicen INAC traen solo novillo gordo y vaca gorda (lo demás no lo publica el INAC). El cambio del novillo gordo se compara con la línea anterior."),
    el("div", { class: "table-wrap", id: "sim-historial" }),
  ]));

  pintarCaso();
  pintarHistorial();
  refrescarPrecios(); // pone la fecha, marca si hay cambios y calcula

  ponerAlturaTopbar();
  onResize = () => ponerAlturaTopbar();
  window.addEventListener("resize", onResize);

  if (unsubPrecios) unsubPrecios();
  if (unsubCotiz) unsubCotiz();
  if (unsubHist) unsubHist();
  unsubHist = listenSetting(AJUSTE_HIST, (v) => {
    historial = Array.isArray(v) ? v.filter(entradaValida).sort(porFecha) : [];
    pintarHistorial();
  });
  unsubPrecios = listenSetting(AJUSTE, (v) => {
    if (v && typeof v === "object") {
      const g = { ...PRECIOS_BASE };
      clavesPrecios.forEach((k) => { if (isFinite(Number(v[k])) && v[k] !== null && v[k] !== "") g[k] = Number(v[k]); });
      const eraLimpio = !hayCambios();
      preciosGuardados = g;
      fechaPrecios = v.fecha || FECHA_PRECIOS_BASE;
      fechaRepos = v.fechaRepos || v.fecha || FECHA_PRECIOS_BASE;
      if (eraLimpio) precios = { ...g };
    } else {
      const eraLimpio = !hayCambios();
      preciosGuardados = { ...PRECIOS_BASE };
      fechaPrecios = FECHA_PRECIOS_BASE;
      fechaRepos = FECHA_PRECIOS_BASE;
      if (eraLimpio) precios = { ...PRECIOS_BASE };
    }
    refrescarPrecios();
  });
  unsubCotiz = listenSetting("cotizacion_usd", (v) => {
    cotiz = Number(v) > 0 ? Number(v) : 0;
    actualizar();
  });
}

export function unmountSimulador() {
  if (unsubPrecios) unsubPrecios();
  if (unsubCotiz) unsubCotiz();
  if (unsubHist) unsubHist();
  unsubPrecios = unsubCotiz = unsubHist = null;
  if (onResize) window.removeEventListener("resize", onResize);
  onResize = null;
}

/* ------ panel de precios ------ */

function inputNum(valor, alCambiar, { ph = "", etiqueta = "", dato = {} } = {}) {
  const inp = el("input", { type: "number", inputmode: "decimal", step: "any", class: "sim-input", "aria-label": etiqueta });
  Object.entries(dato).forEach(([k, v]) => inp.setAttribute("data-" + k, v));
  inp.value = vacio(valor) ? "" : valor;
  if (ph !== "") inp.placeholder = ph;
  inp.addEventListener("input", () => alCambiar(inp.value, inp));
  return inp;
}

function panelPrecios() {
  const tbody = el("tbody");
  GRUPOS_PRECIOS.forEach((g) => {
    tbody.appendChild(el("tr", { class: "sim-grupo" }, el("td", { colspan: "4" }, g.grupo)));
    g.items.forEach((it) => {
      const tdEt = el("td", {}, it.et);
      if (it.est) tdEt.setAttribute("data-est", "1");
      const inp = inputNum(precios[it.k], (v, input) => {
        precios[it.k] = v === "" ? 0 : n(v);
        input.classList.toggle("cambiado", Math.abs(n(precios[it.k]) - n(preciosGuardados[it.k])) > 1e-9);
        actualizar();
        marcarCambios();
      }, { etiqueta: it.et, dato: { precio: it.k } });
      tbody.appendChild(el("tr", {}, [
        tdEt,
        el("td", { class: "sim-val" }, inp),
        el("td", { class: "sim-un" }, it.un),
        el("td", { class: "sim-fuente" }, it.fuente),
      ]));
    });
  });
  const tabla = el("table", { class: "sim-tabla", id: "sim-tabla-precios" }, [
    el("thead", {}, el("tr", {}, ["Concepto", "Valor", "Unidad", "De dónde sale"].map((t, i) => el("th", { class: i === 3 ? "sim-fuente" : "" }, t)))),
    tbody,
  ]);

  const guardar = el("button", { class: "btn btn-primary btn-sm", type: "button", id: "sim-guardar" }, "Guardar precios de la semana");
  const fechaInp = el("input", { type: "date", class: "sim-input sim-fecha", id: "sim-fecha-guardar", "aria-label": "Fecha de los precios", max: todayISO() });
  fechaInp.value = todayISO();
  guardar.addEventListener("click", async () => {
    const fecha = fechaInp.value;
    const ultima = historialVisible().slice(-1)[0].fecha;
    if (!ISO.test(fecha)) { toast("Poné la fecha de estos precios.", true); return; }
    if (fecha > todayISO()) { toast("La fecha no puede ser futura.", true); return; }
    if (fecha < ultima) { toast("Ya hay precios cargados al " + fmtDate(ultima) + ". Poné esa fecha o una más nueva.", true); return; }
    guardar.disabled = true;
    try {
      const obj = { fecha, fechaRepos: fecha };
      clavesPrecios.forEach((k) => { obj[k] = n(precios[k]); });
      const linea = { fecha };
      CLAVES_HACIENDA.forEach((k) => { linea[k] = obj[k]; });
      const nuevo = [...historialVisible().filter((e) => e.fecha !== fecha), linea].sort(porFecha);
      await setSetting(AJUSTE_HIST, nuevo);
      await setSetting(AJUSTE, obj);
      historial = nuevo;
      preciosGuardados = { ...precios };
      fechaPrecios = fecha;
      fechaRepos = fecha;
      toast("Precios guardados al " + fmtDate(fecha));
      pintarHistorial();
      refrescarPrecios();
    } catch (err) {
      toast((err && err.message) || "No se pudieron guardar los precios", true);
    }
    guardar.disabled = false;
    marcarCambios();
  });
  const inac = botonINAC("sim-inac");
  const deshacer = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "sim-deshacer" }, "Deshacer mis cambios");
  deshacer.addEventListener("click", () => { precios = { ...preciosGuardados }; refrescarPrecios(); });
  const fabrica = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "sim-fabrica" }, "Volver a los del 18/12/2026");
  fabrica.addEventListener("click", () => { precios = { ...PRECIOS_BASE }; refrescarPrecios(); });

  return el("div", { class: "panel", id: "sim-panel-precios" }, [
    el("h2", {}, "Precios del momento"),
    el("p", { class: "sub", id: "sim-fecha-precios", style: "margin-bottom:10px" }),
    el("div", { class: "table-wrap" }, tabla),
    el("p", { class: "sim-nota" },
      "Los de hacienda de partida salen de la nota de mercado del 18/12/2026 (El Observador, Blasina y Asociados). Los marcados «estimado» no salen de ninguna publicación: ponelos con tus valores. Los precios se usan en las tres simulaciones."),
    el("p", { class: "sim-nota" },
      "Novillo gordo y vaca gorda: apretá «Actualizar desde INAC» y se cargan solos con los de la última semana del informe público del INAC (queda una línea en el historial). Terneros, ternera y novillo flaco el INAC no los publica: ponelos a mano."),
    el("p", { class: "sim-nota" },
      "Para cargar todo a mano: poné los precios nuevos, elegí la fecha y apretá «Guardar precios de la semana». Queda una línea en el historial y los demás ven los precios nuevos."),
    el("div", { class: "sim-acciones" }, [
      inac, el("span", { class: "sim-inac-estado", "aria-live": "polite" }, estadoINAC),
    ]),
    el("div", { class: "sim-acciones" }, [
      el("label", { class: "sim-fecha-et", for: "sim-fecha-guardar" }, "Precios del día"), fechaInp,
      guardar, deshacer, fabrica, el("span", { class: "sim-aviso", id: "sim-aviso" }),
    ]),
  ]);
}

function marcarCambios() {
  const sucio = hayCambios();
  const av = document.getElementById("sim-aviso");
  if (av) av.textContent = sucio ? "Hay cambios sin guardar: se usan igual en el cálculo, pero los demás no los ven hasta que guardes." : "";
  const d = document.getElementById("sim-deshacer");
  if (d) d.disabled = !sucio;
}

/* ------ actualizar desde el INAC ------ */

const redondear2 = (x) => Math.round(Number(x) * 100) / 100;

function botonINAC(id) {
  const b = el("button", { class: "btn btn-primary btn-sm sim-inac-btn", type: "button", id,
    title: "Trae el novillo gordo y la vaca gorda de la última semana del informe del INAC" }, "Actualizar desde INAC");
  if (leyendoINAC) b.disabled = true;
  b.addEventListener("click", actualizarINAC);
  return b;
}

// lo que dejó el robot (datos/precios-inac.json); falla con un mensaje claro si no se puede leer
async function leerINAC() {
  const ctl = new AbortController();
  const corte = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(URL_INAC + "?t=" + Date.now(), { cache: "no-store", signal: ctl.signal });
    if (r.status === 404) throw new Error("Todavía no hay ningún informe del INAC cargado por el robot. Probá más tarde.");
    if (!r.ok) throw new Error("No se pudo leer el informe del INAC (error " + r.status + ").");
    return await r.json();
  } catch (e) {
    if (e && e.name === "AbortError") throw new Error("El informe del INAC tardó demasiado en llegar. Probá de nuevo.");
    if (e instanceof TypeError) throw new Error("No se pudo leer el informe del INAC: revisá la conexión.");
    if (e instanceof SyntaxError) throw new Error("El informe del INAC que dejó el robot no se entiende. Avisame y lo reviso.");
    throw e;
  } finally {
    clearTimeout(corte);
  }
}

function ponerEstadoINAC(texto) {
  estadoINAC = texto;
  document.querySelectorAll("#sim-panel-precios .sim-inac-estado").forEach((x) => { x.textContent = texto; });
}

async function actualizarINAC() {
  if (leyendoINAC) return;
  leyendoINAC = true;
  document.querySelectorAll(".sim-inac-btn").forEach((b) => { b.disabled = true; });
  ponerEstadoINAC("Leyendo el informe del INAC…");
  let aviso = null; // texto de error, si lo hay
  try {
    const d = await leerINAC();
    const nov = redondear2(d.novilloGordo), vaca = redondear2(d.vacaGorda);
    const fecha = d.semana_hasta;
    const desde = ISO.test(d.semana_desde || "") ? d.semana_desde : fecha;
    if (!ISO.test(fecha || "") || fecha > todayISO() || !(nov > 1 && nov < 15) || !(vaca > 1 && vaca < 15)) {
      throw new Error("El informe del INAC que dejó el robot no se entiende. Avisame y lo reviso.");
    }
    const semana = "la semana del " + fmtDate(desde) + " al " + fmtDate(fecha);
    const ultima = historialVisible().slice(-1)[0];
    let texto;
    if (fecha < ultima.fecha) {
      texto = "Ya tenés precios más nuevos (del " + fmtDate(ultima.fecha) + "). El último informe del INAC es de " + semana + ".";
    } else if (fecha === ultima.fecha) {
      texto = ultima.fuente === "INAC"
        ? "Ya estás al día: el último informe del INAC es de " + semana + " y ya está cargado."
        : "Ya hay precios cargados al " + fmtDate(fecha) + " y no los piso. El último informe del INAC es de " + semana + ".";
    } else {
      const linea = { fecha, novilloGordo: nov, vacaGorda: vaca, fuente: "INAC" };
      const nuevo = [...historialVisible().filter((e) => e.fecha !== fecha), linea].sort(porFecha);
      const guardados = { ...preciosGuardados, novilloGordo: nov, vacaGorda: vaca };
      await setSetting(AJUSTE_HIST, nuevo);
      await setSetting(AJUSTE, { ...guardados, fecha, fechaRepos });
      historial = nuevo;
      preciosGuardados = guardados;
      precios = { ...precios, novilloGordo: nov, vacaGorda: vaca };
      fechaPrecios = fecha;
      pintarHistorial();
      texto = "Listo: novillo gordo " + usd(nov, 2) + " y vaca gorda " + usd(vaca, 2) + " (INAC, " + semana + ").";
      toast("Precios del INAC cargados al " + fmtDate(fecha));
    }
    ponerEstadoINAC(texto);
  } catch (err) {
    aviso = (err && err.message) || "No se pudo actualizar desde el INAC";
    ponerEstadoINAC(aviso);
    toast(aviso, true);
  }
  leyendoINAC = false;
  document.querySelectorAll(".sim-inac-btn").forEach((b) => { b.disabled = false; });
  refrescarPrecios();
}

// vuelve a poner en los casilleros lo que dice la memoria (después de guardar, deshacer o recibir precios nuevos)
function refrescarPrecios() {
  const f = document.getElementById("sim-fecha-precios");
  if (f) f.textContent = "Precios al " + fmtDate(fechaPrecios) + (fechaPrecios === FECHA_PRECIOS_BASE && !historial.length ? " (los de la nota de mercado; ración, sanidad y campo son estimados)" : " (los últimos que se guardaron en la app)");
  document.querySelectorAll("#sim-tabla-precios input[data-precio]").forEach((inp) => {
    if (document.activeElement === inp) return;
    const k = inp.getAttribute("data-precio");
    inp.value = precios[k];
    inp.classList.toggle("cambiado", Math.abs(n(precios[k]) - n(preciosGuardados[k])) > 1e-9);
  });
  marcarCambios();
  actualizar();
}

/* ------ historial semanal ------ */

function pintarHistorial() {
  const cont = document.getElementById("sim-historial");
  if (!cont) return;
  cont.innerHTML = "";
  const h = historialVisible();
  const guardado = historial.length > 0;
  const tbody = el("tbody");
  [...h].reverse().forEach((e) => {
    const i = h.indexOf(e);
    const ant = i > 0 ? h[i - 1] : null;
    const d = ant ? e.novilloGordo - ant.novilloGordo : null;
    const dp = ant && ant.novilloGordo ? (d / ant.novilloGordo) * 100 : null;
    const cls = d === null || Math.abs(d) < 0.005 ? "" : d > 0 ? "gdp-pos" : "gdp-neg";
    const celda = (k, extra = "") => esNumero(e[k])
      ? el("td", { class: ("num " + extra).trim(), "data-valor": String(e[k]) }, usd(e[k], 2))
      : el("td", { class: ("num " + extra).trim() }, "—");
    const fechaTd = el("td", {}, fmtDate(e.fecha));
    if (e.fuente === "INAC") fechaTd.setAttribute("data-fuente", "INAC");
    const tr = el("tr", {}, [
      fechaTd,
      celda("novilloGordo"), celda("vacaGorda"), celda("ternero"),
      celda("ternera", "sim-hide-cel"),
      celda("novilloFlaco"),
      d === null ? el("td", { class: "num sim-hide-cel" }, "—") : el("td", { class: "num sim-hide-cel " + cls, "data-valor": String(Math.round(d * 100) / 100) }, usd(d, 2)),
      dp === null ? el("td", { class: "num" }, "—") : el("td", { class: "num " + cls, "data-valor": String(Math.round(dp * 100) / 100) }, pct(dp, 1)),
    ]);
    const td = el("td", { class: "sim-borrar" });
    if (guardado) {
      const b = el("button", { class: "btn btn-danger-ghost btn-sm", type: "button", title: "Borrar esta línea del historial" }, "Borrar");
      b.addEventListener("click", async () => {
        if (!confirmar("¿Borrar la línea del " + fmtDate(e.fecha) + " del historial de precios? Los precios de arriba no cambian.")) return;
        try {
          const nuevo = historial.filter((x) => x.fecha !== e.fecha);
          await setSetting(AJUSTE_HIST, nuevo);
          historial = nuevo;
          pintarHistorial();
          toast("Línea borrada");
        } catch (err) {
          toast((err && err.message) || "No se pudo borrar", true);
        }
      });
      td.appendChild(b);
    }
    tr.appendChild(td);
    tbody.appendChild(tr);
  });
  const titulos = ["Fecha", "Novillo gordo", "Vaca gorda", "Ternero", "Ternera", "Novillo flaco", "Cambio del novillo gordo (USD)", "Cambio del novillo gordo (%)", ""];
  cont.appendChild(el("table", { class: "sim-tabla sim-hist" }, [
    el("thead", {}, el("tr", {}, titulos.map((t, i) => el("th", { class: (i ? "num " : "") + (i === 4 || i === 6 ? "sim-hide-cel" : "") }, t)))),
    tbody,
  ]));
  if (!guardado) cont.appendChild(el("p", { class: "sim-nota" }, "Esta primera línea es la de la nota de mercado del 18/12/2026. Cuando guardes los precios de la semana se suma la siguiente."));
}

/* ------ datos del caso ------ */

function filasCaso() {
  if (bloque === "cria") {
    return [
      { grupo: "El rodeo" },
      { k: "cantidad", et: "Cantidad de vacas", un: "cabezas" },
      { k: "destete", et: "Destete (terneros destetados cada 100 vacas)", un: "%" },
      { k: "machos", et: "Terneros machos entre los destetados", un: "%" },
      { k: "pesoDestete", et: "Peso del ternero al destete", un: "kg" },
      { k: "descarte", et: "Vacas que se descartan por año", un: "%" },
      { k: "mort", et: "Vacas que se mueren por año", un: "%" },
      { k: "pesoVaca", et: "Peso de la vaca de descarte", un: "kg vivo" },
      { k: "rendVaca", et: "Rendimiento de la vaca (carcasa sobre peso vivo)", un: "%" },
      { grupo: "Precios del caso (vacío: se usa el del momento)" },
      { k: "pTernero", et: "Precio del ternero", un: "USD/kg en pie", ph: "ternero" },
      { k: "pTernera", et: "Precio de la ternera", un: "USD/kg en pie", ph: "ternera" },
      { k: "pVaca", et: "Precio de la vaca de descarte", un: "USD/kg carcasa", ph: "vacaGorda" },
      { grupo: "Costos" },
      { k: "carga", et: "Carga del campo (0 = no cuenta el campo)", un: "vacas/ha" },
      { k: "supl", et: "Ración o suplemento", un: "kg/vaca por año" },
      { k: "toros", et: "Toros (compra, desgaste y mantenimiento)", un: "USD/vaca por año" },
      { k: "otros", et: "Mano de obra y otros costos", un: "USD/vaca por año" },
      { k: "flete", et: "Flete de venta", un: "USD/ternero vendido" },
      { k: "comVenta", et: "Comisión de venta", un: "%" },
      { k: "interes", et: "Interés del capital (0 = no se cuenta)", un: "% por año" },
    ];
  }
  const engorde = bloque === "engorde";
  return [
    { grupo: "Los animales" },
    { k: "cantidad", et: "Cantidad de animales", un: "cabezas" },
    { k: "kgEntrada", et: engorde ? "Peso de entrada" : "Peso del ternero al entrar", un: "kg vivo" },
    { k: "gdp", et: "Ganancia diaria", un: "kg/día" },
    { k: "dias", et: "Días del ciclo", un: "días" },
    ...(engorde ? [{ k: "rend", et: "Rendimiento (carcasa sobre peso vivo)", un: "%" }] : []),
    { grupo: "Precios del caso (vacío: se usa el del momento)" },
    { k: "pCompra", et: "Precio de compra", un: "USD/kg en pie", ph: engorde ? "novilloFlaco" : "ternero" },
    { k: "pVenta", et: "Precio de venta", un: engorde ? "USD/kg carcasa" : "USD/kg en pie", ph: engorde ? "novilloGordo" : "novilloFlaco" },
    { grupo: "Costos" },
    { k: "consumo", et: engorde ? "Ración" : "Ración o suplemento", un: "kg/animal por día" },
    { k: "carga", et: "Carga del campo (0 = no cuenta el campo)", un: "animales/ha" },
    { k: "otros", et: engorde && casos.engorde.sistema === "corral" ? "Mano de obra, corral y otros" : "Mano de obra y otros", un: "USD/animal por día" },
    { k: "flete", et: "Flete de compra y de venta", un: "USD/animal" },
    { k: "comCompra", et: "Comisión de compra", un: "%" },
    { k: "comVenta", et: "Comisión de venta", un: "%" },
    { k: "mort", et: "Mortandad", un: "%" },
    { k: "interes", et: "Interés del capital (0 = no se cuenta)", un: "% por año" },
  ];
}

function pintarCaso() {
  const cont = document.getElementById("sim-caso");
  if (!cont) return;
  cont.innerHTML = "";
  const c = casos[bloque];
  const tbody = el("tbody");
  filasCaso().forEach((f) => {
    if (f.grupo) { tbody.appendChild(el("tr", { class: "sim-grupo" }, el("td", { colspan: "3" }, f.grupo))); return; }
    const inp = inputNum(c[f.k], (v) => { c[f.k] = v; actualizar(); }, { etiqueta: f.et, dato: f.ph ? { ph: f.ph } : {} });
    tbody.appendChild(el("tr", {}, [el("td", {}, f.et), el("td", { class: "sim-val" }, inp), el("td", { class: "sim-un" }, f.un)]));
  });
  const tabla = el("table", { class: "sim-tabla", id: "sim-tabla-caso" }, [
    el("thead", {}, el("tr", {}, ["Concepto", "Valor", "Unidad"].map((t) => el("th", {}, t)))),
    tbody,
  ]);

  const cabeza = [];
  if (bloque === "engorde") {
    const chips = el("div", { class: "chip-picker", id: "sim-sistemas" });
    Object.keys(NOMBRE_SISTEMA).forEach((s) => {
      const b = el("button", { class: "chip-btn" + (c.sistema === s ? " active" : ""), type: "button", "data-sistema": s }, NOMBRE_SISTEMA[s]);
      b.addEventListener("click", () => {
        casos.engorde = { ...casos.engorde, ...PRESETS_ENGORDE[s], sistema: s };
        pintarCaso();
        actualizar();
      });
      chips.appendChild(b);
    });
    cabeza.push(el("p", { class: "sim-nota", style: "margin-top:0" }, "Elegí cómo se engorda y te completo los datos típicos. Después cambiá lo que quieras."));
    cabeza.push(chips);
  }
  const reset = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "sim-reset" }, "Volver a los datos de partida");
  reset.addEventListener("click", () => { casos[bloque] = casosBase()[bloque]; pintarCaso(); actualizar(); });

  cont.appendChild(el("div", { class: "panel" }, [
    el("h2", {}, "Datos del caso: " + NOMBRE_BLOQUE[bloque].toLowerCase()),
    ...cabeza,
    el("div", { class: "table-wrap" }, tabla),
    el("div", { class: "sim-acciones" }, reset),
  ]));
}

/* ------ resultado ------ */

const stat = (et, valor, sub, neg) => el("div", { class: "stat-card" }, [
  el("span", { class: "eyebrow" }, et),
  el("div", { class: "value" + (neg ? " neg" : "") }, valor),
  sub ? el("div", { class: "sub" }, sub) : null,
]);
const enPesos = (x) => (cotiz > 0 ? "≈ $ " + nf(x * cotiz, 0) : "");

function celdaUsd(x, d = 0, extra = "", sinUsd = false) {
  const r = Number((Number(x) || 0).toFixed(d));
  const texto = sinUsd ? (r < 0 ? "-" : "") + nf(Math.abs(r), d) : usd(x, d);
  return el("td", { class: "num " + extra, "data-valor": String(Math.round(x * 100) / 100) }, texto);
}

function actualizar() {
  const res = document.getElementById("sim-resultado");
  const strip = document.getElementById("sim-strip");
  if (!res || !strip) return;
  // los casilleros de precio del caso muestran el precio del momento cuando están vacíos
  document.querySelectorAll("#sim-caso input[data-ph]").forEach((inp) => { inp.placeholder = nf(precios[inp.getAttribute("data-ph")] === undefined ? 0 : n(precios[inp.getAttribute("data-ph")]), 2); });

  const P = {};
  clavesPrecios.forEach((k) => { P[k] = n(precios[k]); });
  pintarResumenPrecios(P);
  const c = casos[bloque];
  res.innerHTML = "";
  strip.innerHTML = "";

  if (bloque === "cria") resultadoCria(res, strip, c, P);
  else resultadoLote(res, strip, bloque, c, P);
}

function pintarResumenPrecios(P) {
  const r = document.getElementById("sim-precios-resumen");
  if (!r) return;
  r.innerHTML = "";
  const btn = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "sim-ver-precios" }, "Ver y cambiar los precios");
  btn.addEventListener("click", () => {
    const pan = document.getElementById("sim-panel-precios");
    if (pan) pan.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  const viejoGordo = diasDesde(fechaPrecios) > 7;
  const viejoRepos = diasDesde(fechaRepos) > 7;
  let aviso = null;
  if (viejoGordo) aviso = ` Hace ${diasDesde(fechaPrecios)} días que no se actualizan: apretá «Actualizar desde INAC» o cargá los de esta semana.`;
  else if (viejoRepos) aviso = ` Terneros y novillo flaco son del ${fmtDate(fechaRepos)} (hace ${diasDesde(fechaRepos)} días): cargalos a mano.`;
  r.appendChild(el("span", { class: "sim-pr-txt" }, [
    el("strong", {}, "Precios del " + fmtDate(fechaPrecios) + ": "),
    `novillo gordo ${usd(P.novilloGordo, 2)} · ternero ${usd(P.ternero, 2)} · novillo flaco ${usd(P.novilloFlaco, 2)} · ración ${usd(P.racionCorral, 2)}/kg` + (hayCambios() ? " (con cambios sin guardar)" : ""),
    aviso ? el("span", { class: "sim-viejo", id: "sim-viejo" }, aviso) : null,
    estadoINAC ? el("span", { class: "sim-inac-estado sim-inac-top", "aria-live": "polite" }, " " + estadoINAC) : null,
  ]));
  r.appendChild(botonINAC("sim-inac-top"));
  r.appendChild(btn);
}

function barra(strip, etMargen, margen, partes) {
  strip.appendChild(el("span", { class: "sim-strip-bloque" }, [
    el("span", { class: "sim-strip-et" }, etMargen),
    el("strong", { class: "sim-strip-val " + (margen < 0 ? "neg" : "pos") }, usd(margen)),
  ]));
  partes.forEach(([et, val]) => strip.appendChild(el("span", { class: "sim-strip-bloque" }, [el("span", { class: "sim-strip-et" }, et), el("span", { class: "sim-strip-val2" }, val)])));
}

function tablaDesglose(filas, titulo, colUnidad, colTotal) {
  const tbody = el("tbody");
  filas.forEach((f) => {
    if (f.sep) { tbody.appendChild(el("tr", { class: "sim-grupo" }, el("td", { colspan: "3" }, f.sep))); return; }
    const clase = (f.total ? "sim-total " : "") + (f.fuerte ? "sim-fuerte" : "");
    tbody.appendChild(el("tr", { class: clase.trim() }, [
      el("td", {}, f.et),
      celdaUsd(f.u, f.dec || 0, f.fuerte ? (f.u < 0 ? "gdp-neg" : "gdp-pos") : ""),
      celdaUsd(f.t, 0, f.fuerte ? (f.t < 0 ? "gdp-neg" : "gdp-pos") : ""),
    ]));
  });
  return el("div", { class: "panel" }, [
    el("h2", {}, titulo),
    el("div", { class: "table-wrap" }, el("table", { class: "sim-tabla sim-desglose" }, [
      el("thead", {}, el("tr", {}, ["Concepto", colUnidad, colTotal].map((t, i) => el("th", { class: i ? "num" : "" }, t)))),
      tbody,
    ])),
  ]);
}

// Tabla de "¿y si cambian los precios?": cada casillero es el margen por animal (o por vaca) con otro par de valores.
// filas / cols: [{ l1: texto de arriba, l2: texto de abajo, base: es el caso cargado }]
function tablaSens({ titulo, explica, eje, esquina, filas, cols, celdas, lectura }) {
  // "Comprás a " se ve solo en pantallas anchas; en el celular queda el precio y la variación (hay menos lugar)
  const dosLineas = (x) => [el("span", { class: "sim-h1" }, [el("span", { class: "sim-pre" }, x.pre), x.l1]), " ", el("span", { class: "sim-h2" }, x.l2)];
  const tbody = el("tbody");
  filas.forEach((f, i) => {
    tbody.appendChild(el("tr", {}, [
      el("td", { class: "sim-sens-fila" }, dosLineas(f)),
      ...celdas[i].map((x, j) => {
        const td = celdaUsd(x, 0, x < 0 ? "gdp-neg" : "gdp-pos", true);
        if (f.base && cols[j].base) { td.classList.add("sim-sens-base"); td.title = "Es el caso que cargaste"; }
        return td;
      }),
    ]));
  });
  return el("div", { class: "panel", id: "sim-panel-sens" }, [
    el("h2", {}, titulo),
    el("p", { class: "sim-explica" }, explica),
    el("div", { class: "sim-leyenda" }, [
      el("span", {}, [el("i", { class: "ok" }), " ganás"]),
      el("span", {}, [el("i", { class: "mal" }), " perdés"]),
      el("span", {}, [el("i", { class: "base" }), " tu caso"]),
      el("span", { class: "sim-eje" }, eje),
    ]),
    el("p", { class: "sim-desliza" }, "Deslizá la tabla hacia los costados para ver todas las columnas →"),
    el("div", { class: "table-wrap" }, el("table", { class: "sim-tabla sim-sens" }, [
      el("thead", {}, el("tr", {}, [el("th", {}, esquina), ...cols.map((x) => el("th", { class: "num" }, dosLineas(x)))])),
      tbody,
    ])),
    el("div", { class: "sim-lectura" }, [
      el("h3", {}, "Cómo leerlo con tu caso"),
      el("ul", {}, lectura.map((t) => el("li", {}, t))),
    ]),
  ]);
}

const masMenos = (v) => (v === 0 ? "tu precio" : nf(Math.abs(v) * 100, 0) + " % " + (v > 0 ? "más" : "menos"));

function resultadoLote(res, strip, tipo, c, P) {
  const r = calcLote(tipo, c, P);
  const engorde = tipo === "engorde";
  barra(strip, "Margen por animal", r.margen, [
    ["Total (" + nf(r.cant) + ")", usd(r.margenTotal)],
    ["Por día", r.margenDia === null ? "—" : usd(r.margenDia, 2)],
  ]);

  const stats = el("div", { class: "stat-grid" }, [
    stat("Margen por animal", usd(r.margen), "Después de pagar la renta y todos los costos", r.margen < 0),
    stat("Margen total (" + nf(r.cant) + " animales)", usd(r.margenTotal), enPesos(r.margenTotal), r.margenTotal < 0),
    stat("Margen por día por animal", r.margenDia === null ? "—" : usd(r.margenDia, 2), r.dias > 0 ? "En " + nf(r.dias) + " días" : "", r.margenDia !== null && r.margenDia < 0),
    stat("Margen por hectárea por año", r.margenHaAnio === null ? "—" : usd(r.margenHaAnio), r.margenHaAnio === null ? "Falta la carga del campo" : "Con " + nf(pos(c.carga), 2) + " animales por ha", r.margenHaAnio !== null && r.margenHaAnio < 0),
    stat("Margen antes de pagar la renta", usd(r.margenBruto), "Por animal: lo que queda para pagar la renta", r.margenBruto < 0),
    stat("Sobre lo invertido (por año)", r.retornoAnio === null ? "—" : pct(r.retornoAnio), "Margen sobre lo que se paga al comprar", r.retornoAnio !== null && r.retornoAnio < 0),
    stat("Peso de salida", nf(r.kgS, 0) + " kg", "Ganó " + nf(r.kgGanados, 0) + " kg"),
    stat("Costo de cada kg ganado", r.costoKg === null ? "—" : usd(r.costoKg, 2), "Sin contar lo que cuesta el animal"),
    stat("Precio de venta de equilibrio", r.eqVenta === null ? "—" : usd(r.eqVenta, 2), "Por kg " + (engorde ? "de carcasa" : "en pie") + ": con menos perdés"),
    stat("Precio máximo de compra", r.eqCompra === null ? "—" : usd(r.eqCompra, 2), "Por kg en pie: pagando más perdés"),
  ]);
  res.appendChild(el("div", { class: "panel" }, [el("h2", {}, "Resultado"), stats]));

  const k = r.cant;
  const filas = [
    { sep: "Lo que entra" },
    { et: engorde
        ? `Venta: ${nf(r.kgS, 0)} kg × ${nf(r.rend * 100, 1)} % de rendimiento a USD ${nf(r.pVenta, 2)} por kg carcasa`
        : `Venta: ${nf(r.kgS, 0)} kg a USD ${nf(r.pVenta, 2)} por kg en pie`, u: r.ventaBruta, t: r.ventaBruta * k },
    { et: "Comisión de venta", u: -r.comVenta, t: -r.comVenta * k },
    { et: "Pérdida por mortandad", u: -r.mortandad, t: -r.mortandad * k },
    { et: "Ingreso neto", u: r.ingreso, t: r.ingreso * k, total: true },
    { sep: "Lo que sale" },
    { et: `Compra: ${nf(r.kgE, 0)} kg a USD ${nf(r.pCompra, 2)} por kg en pie`, u: -r.compra, t: -r.compra * k },
    { et: "Comisión de compra", u: -r.comCompra, t: -r.comCompra * k },
    { et: "Flete", u: -r.flete, t: -r.flete * k },
    { et: "Ración", u: -r.racion, t: -r.racion * k },
    { et: "Sanidad", u: -r.sanidad, t: -r.sanidad * k },
    { et: "Renta del campo", u: -r.campo, t: -r.campo * k },
    { et: "Mano de obra y otros", u: -r.otros, t: -r.otros * k },
    { et: "Interés del capital", u: -r.interes, t: -r.interes * k },
    { et: "Total de costos", u: -r.costos, t: -r.costos * k, total: true },
    { sep: "Margen" },
    { et: "Margen antes de pagar la renta", u: r.margenBruto, t: r.margenBruto * k, total: true },
    { et: "Margen después de pagar la renta", u: r.margen, t: r.margenTotal, total: true, fuerte: true },
  ];
  res.appendChild(tablaDesglose(filas, "Desglose (por animal y total)", "Por animal", "Total de " + nf(k) + " animales"));

  const s = sensibilidadLote(tipo, c, P);
  const base = r.margen;
  const mas5Venta = Math.abs(nucleoLote(tipo, { ...c, pVenta: r.pVenta * 1.05 }, P).margen - base);
  const mas5Compra = Math.abs(nucleoLote(tipo, { ...c, pCompra: r.pCompra * 1.05 }, P).margen - base);
  const kgVenta = engorde ? "por kg de carcasa" : "por kg en pie";
  const lectura = [
    `Con los datos que cargaste ${base >= 0 ? "ganás" : "perdés"} ${usd(Math.abs(base))} por animal (el casillero marcado).`,
    `Cada 5 % que cambia el precio de venta, el margen cambia unos ${usd(mas5Venta)} por animal. Cada 5 % que cambia el precio de compra, unos ${usd(mas5Compra)}.`,
  ];
  if (r.eqVenta !== null && r.eqCompra !== null) {
    lectura.push(`Para no perder plata tenés que vender a ${usd(r.eqVenta, 2)} ${kgVenta} o más (hoy ${usd(r.pVenta, 2)}), o comprar a ${usd(r.eqCompra, 2)} por kg en pie o menos (hoy ${usd(r.pCompra, 2)}).`);
  }
  res.appendChild(tablaSens({
    titulo: "Si cambian los precios",
    explica: `Cada casillero dice cuánto te deja cada animal, en USD, si el precio de venta (las filas, ${kgVenta}) y el de compra (las columnas, por kg en pie) fueran otros. Los demás datos quedan como los cargaste. Sirve para ver cuánto margen te sobra y a partir de qué precio empezás a perder.`,
    eje: "Filas: a cuánto vendés. Columnas: a cuánto comprás.",
    esquina: "En USD por animal",
    filas: s.filas.map((f) => ({ pre: "Vendés a ", l1: usd(f.precio, 2), l2: masMenos(f.v), base: f.v === 0 })),
    cols: s.cols.map((x) => ({ pre: "Comprás a ", l1: usd(x.precio, 2), l2: masMenos(x.v), base: x.v === 0 })),
    celdas: s.celdas,
    lectura,
  }));
}

function resultadoCria(res, strip, c, P) {
  const r = calcCria(c, P);
  barra(strip, "Margen por vaca", r.margen, [
    ["Total (" + nf(r.vacas) + " vacas)", usd(r.margenTotal)],
    ["Por ha", r.margenHa === null ? "—" : usd(r.margenHa)],
  ]);

  const stats = el("div", { class: "stat-grid" }, [
    stat("Margen por vaca por año", usd(r.margen), "Después de pagar la renta y todos los costos", r.margen < 0),
    stat("Margen total (" + nf(r.vacas) + " vacas)", usd(r.margenTotal), enPesos(r.margenTotal), r.margenTotal < 0),
    stat("Margen por hectárea", r.margenHa === null ? "—" : usd(r.margenHa), r.margenHa === null ? "Falta la carga del campo" : "Con " + nf(pos(c.carga), 2) + " vacas por ha", r.margenHa !== null && r.margenHa < 0),
    stat("Margen antes de pagar la renta", usd(r.margenBruto), "Por vaca: lo que queda para pagar la renta", r.margenBruto < 0),
    stat("Kg de ternero por vaca", nf(r.kgTernero, 0) + " kg", nf(r.dest * 100, 0) + " % de destete a " + nf(r.kg, 0) + " kg"),
    stat("Costo de cada kg de ternero", r.costoKg === null ? "—" : usd(r.costoKg, 2), "Con el descarte de vacas ya descontado"),
    stat("Precio de equilibrio del ternero", r.eqTernero === null ? "—" : usd(r.eqTernero, 2), "Por kg en pie (promedio de machos y hembras): con menos perdés"),
    stat("Precio promedio que se usa", usd(r.precioProm, 2), "Por kg en pie"),
  ]);
  res.appendChild(el("div", { class: "panel" }, [el("h2", {}, "Resultado"), stats]));

  const k = r.vacas;
  const filas = [
    { sep: "Lo que entra" },
    { et: `Terneros: ${nf(r.dest * 100, 0)} % de destete, ${nf(r.kg, 0)} kg (machos a USD ${nf(r.pTer, 2)}, hembras a USD ${nf(r.pTna, 2)} por kg)`, u: r.ingTerneros, t: r.ingTerneros * k },
    { et: `Vacas de descarte: ${nf(r.descarte * 100, 0)} % al año, ${nf(pos(c.pesoVaca), 0)} kg a USD ${nf(r.pVaca, 2)} por kg carcasa`, u: r.ingDescarte, t: r.ingDescarte * k },
    { et: "Total de ingresos", u: r.ventaBruta, t: r.ventaBruta * k, total: true },
    { sep: "Lo que sale" },
    { et: `Reposición de vacas (${nf((r.descarte + r.mort) * 100, 0)} % al año, a USD ${nf(P.vaquillona, 0)} cada una)`, u: -r.reposicion, t: -r.reposicion * k },
    { et: "Sanidad", u: -r.sanidad, t: -r.sanidad * k },
    { et: "Toros", u: -r.toros, t: -r.toros * k },
    { et: "Ración o suplemento", u: -r.supl, t: -r.supl * k },
    { et: "Mano de obra y otros", u: -r.otros, t: -r.otros * k },
    { et: "Comisión y flete de venta", u: -(r.comVenta + r.flete), t: -(r.comVenta + r.flete) * k },
    { et: "Renta del campo", u: -r.campo, t: -r.campo * k },
    { et: "Interés del capital", u: -r.interes, t: -r.interes * k },
    { et: "Total de costos", u: -r.costos, t: -r.costos * k, total: true },
    { sep: "Margen" },
    { et: "Margen antes de pagar la renta", u: r.margenBruto, t: r.margenBruto * k, total: true },
    { et: "Margen después de pagar la renta", u: r.margen, t: r.margenTotal, total: true, fuerte: true },
  ];
  res.appendChild(tablaDesglose(filas, "Desglose (por vaca y total)", "Por vaca por año", "Total de " + nf(k) + " vacas"));

  const s = sensibilidadCria(c, P);
  const base = r.margen;
  const mas5Ternero = Math.abs(nucleoCria(c, P, 1.05).margen - base);
  const mas5Destete = Math.abs(nucleoCria({ ...c, destete: pos(c.destete) + 5 }, P).margen - base);
  const lectura = [
    `Con los datos que cargaste ${base >= 0 ? "ganás" : "perdés"} ${usd(Math.abs(base))} por vaca por año (el casillero marcado).`,
    `Cada 5 % que cambia el precio de los terneros, el margen cambia unos ${usd(mas5Ternero)} por vaca. Cada 5 puntos de destete, unos ${usd(mas5Destete)}.`,
  ];
  if (r.eqTernero !== null) {
    lectura.push(`Para no perder plata tenés que vender los terneros a ${usd(r.eqTernero, 2)} por kg en pie o más (hoy, promedio, ${usd(r.precioProm, 2)})` +
      (r.eqDestete !== null ? `, o destetar ${nf(r.eqDestete, 0)} % de las vacas o más (hoy ${nf(r.dest * 100, 0)} %).` : "."));
  }
  res.appendChild(tablaSens({
    titulo: "Si cambian precio y destete",
    explica: "Cada casillero dice cuánto te deja cada vaca por año, en USD, si el precio de los terneros (las filas, promedio de machos y hembras por kg en pie) y el porcentaje de destete (las columnas) fueran otros. Los demás datos quedan como los cargaste. Sirve para ver cuánto pesa cada uno y a partir de dónde empezás a perder.",
    eje: "Filas: a cuánto vendés los terneros. Columnas: cuántos terneros destetás cada 100 vacas.",
    esquina: "En USD por vaca por año",
    filas: s.filas.map((f) => ({ pre: "Terneros a ", l1: usd(f.precio, 2), l2: masMenos(f.v), base: f.v === 0 })),
    cols: s.cols.map((x) => ({ pre: "Destete ", l1: nf(x.d, 0) + " %", l2: x.pts === 0 ? "el tuyo" : nf(Math.abs(x.pts), 0) + " puntos " + (x.pts > 0 ? "más" : "menos"), base: x.pts === 0 })),
    celdas: s.celdas,
    lectura,
  }));
}
