import { listenTo, listenSetting, setSetting } from "./db.js";
import { fmtMoney, el, monthLabel, years, daysBetween, normCaravana, CATEGORIAS_EGRESO, CATEGORIAS_HACIENDA, UG_POR_CATEGORIA, toast } from "./utils.js";
import { resumenAgricultura, campaniasDe } from "./agricultura.js";

let agricultura = [];
let unsubAgri = null;
let ingresos = [];
let egresos = [];
let pesadas = [];
let existencias = [];
let potreros = [];
let lotes = [];
let cotizacion = 1000;
let selectedYear = new Date().getFullYear();
let unsubIng = null, unsubEg = null, unsubCotiz = null, unsubPesadas = null, unsubExistencias = null, unsubPotreros = null, unsubLotes = null;
let charts = {};

const YEAR_MIN = 2026, YEAR_MAX = 2040;

export function renderDashboard(container) {
  container.innerHTML = "";

  const yearOptions = years(YEAR_MIN, YEAR_MAX)
    .map((y) => `<option value="${y}" ${y === selectedYear ? "selected" : ""}>${y}</option>`)
    .join("");

  container.appendChild(
    el("div", { class: "page-head" }, [
      el("h1", {}, "Dashboard"),
      el("div", { class: "year-filter" }, [
        el("label", {}, "Año"),
        el("select", {
          id: "dash-year",
          onchange: (e) => {
            selectedYear = parseInt(e.target.value, 10);
            recompute();
            recomputeHacienda();
            recomputeComercial();
          },
          html: yearOptions,
        }),
      ]),
    ])
  );

  container.appendChild(
    el("div", { class: "settings-row" }, [
      el("div", { class: "eyebrow" }, "Cotización"),
      el("div", { class: "field" }, [
        el("label", {}, "$ por USD"),
        el("input", {
          type: "number",
          id: "dash-cotiz",
          value: cotizacion,
          onchange: async (e) => {
            const v = parseFloat(e.target.value) || 0;
            cotizacion = v;
            await setSetting("cotizacion_usd", v);
            recompute();
            recomputeComercial();
            toast("Cotización actualizada");
          },
        }),
      ]),
    ])
  );

  container.appendChild(el("div", { class: "kpi-grid", id: "dash-kpis" }));

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Hacienda"),
      el("div", { class: "kpi-grid", id: "dash-hacienda-kpis" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Comercialización"),
      el("div", { class: "kpi-grid", id: "dash-comercial-kpis" }),
      el("p", { class: "sub", style: "margin-top:10px" },
        "Todo convertido a USD con la cotización de arriba, para poder comparar. Compra: lotes comprados en el año. Venta: lotes vendidos en el año (aunque se hayan comprado antes). Los precios ya incluyen las comisiones de intermediario: la de compra se suma al costo y la de venta se resta al ingreso."),
    ])
  );

  // Agricultura: por campaña (abril a marzo), como en la pestaña Agricultura, no por año calendario
  const selCamp = el("select", { id: "dash-agri-camp" });
  selCamp.addEventListener("change", () => { selCamp.dataset.tocada = "1"; recomputeAgricultura(); });
  container.appendChild(
    el("div", { class: "panel", id: "dash-agri-panel" }, [
      el("h2", {}, "Agricultura"),
      el("div", { class: "agri-filtros" }, el("div", { class: "field" }, [el("label", { for: "dash-agri-camp" }, "Campaña"), selCamp])),
      el("div", { class: "kpi-grid", id: "dash-agri-kpis" }),
      el("p", { class: "sub", style: "margin-top:10px", id: "dash-agri-nota" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Ingresos vs Egresos por mes"),
      el("div", { class: "chart-grid" }, [
        el("div", { class: "chart-box" }, el("canvas", { id: "chart-ie-ars" })),
        el("div", { class: "chart-box" }, el("canvas", { id: "chart-ie-usd" })),
      ]),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Balance mensual"),
      el("div", { class: "chart-grid" }, [
        el("div", { class: "chart-box" }, el("canvas", { id: "chart-balance" })),
        el("div", { class: "chart-box" }, el("canvas", { id: "chart-categoria" })),
      ]),
    ])
  );

  if (unsubIng) unsubIng();
  if (unsubEg) unsubEg();
  if (unsubCotiz) unsubCotiz();
  if (unsubPesadas) unsubPesadas();
  if (unsubExistencias) unsubExistencias();
  if (unsubPotreros) unsubPotreros();
  if (unsubAgri) unsubAgri();
  unsubAgri = listenTo("agricultura", (data) => {
    agricultura = data;
    recomputeAgricultura();
  });

  unsubIng = listenTo("ingresos", (data) => {
    ingresos = data;
    recompute();
  });
  unsubEg = listenTo("egresos", (data) => {
    egresos = data;
    recompute();
  });
  unsubCotiz = listenSetting("cotizacion_usd", (v) => {
    if (v !== undefined) {
      cotizacion = v;
      const inp = document.getElementById("dash-cotiz");
      if (inp) inp.value = v;
    }
    recompute();
    recomputeComercial();
  });
  unsubPesadas = listenTo("pesadas", (data) => {
    pesadas = data;
    recomputeHacienda();
  });
  unsubExistencias = listenTo("existencias", (data) => {
    existencias = data;
    recomputeHacienda();
  });
  unsubPotreros = listenTo("potreros", (data) => {
    potreros = data;
    recomputeHacienda();
  });
  unsubLotes = listenTo("lotes", (data) => {
    lotes = data;
    recomputeComercial();
  });
}

export function unmountDashboard() {
  if (unsubIng) unsubIng();
  if (unsubEg) unsubEg();
  if (unsubCotiz) unsubCotiz();
  if (unsubPesadas) unsubPesadas();
  if (unsubExistencias) unsubExistencias();
  if (unsubPotreros) unsubPotreros();
  if (unsubLotes) unsubLotes();
  if (unsubAgri) unsubAgri();
  Object.values(charts).forEach((c) => c && c.destroy());
  charts = {};
}

function sumBy(list, pred) {
  return list.filter(pred).reduce((s, x) => s + (Number(x.monto) || 0), 0);
}

function inYear(item, y) {
  return (item.fecha || "").startsWith(String(y));
}

function recompute() {
  const kpisEl = document.getElementById("dash-kpis");
  if (!kpisEl) return;

  const ingY = ingresos.filter((i) => inYear(i, selectedYear));
  const egY = egresos.filter((e) => inYear(e, selectedYear));

  const ingArs = sumBy(ingY, (i) => i.moneda !== "USD");
  const ingUsd = sumBy(ingY, (i) => i.moneda === "USD");
  const egArs = sumBy(egY, (e) => e.moneda !== "USD");
  const egUsd = sumBy(egY, (e) => e.moneda === "USD");
  const balArs = ingArs - egArs;
  const balUsd = ingUsd - egUsd;
  const balConsolidado = balArs + balUsd * cotizacion;

  kpisEl.innerHTML = "";
  kpisEl.appendChild(kpiCard("Ingresos $", fmtMoney(ingArs, "$")));
  kpisEl.appendChild(kpiCard("Egresos $", fmtMoney(egArs, "$")));
  kpisEl.appendChild(kpiCard("Ingresos USD", fmtMoney(ingUsd, "USD")));
  kpisEl.appendChild(kpiCard("Egresos USD", fmtMoney(egUsd, "USD")));
  kpisEl.appendChild(kpiCard("Balance $", fmtMoney(balArs, "$"), balArs < 0));
  kpisEl.appendChild(kpiCard("Balance USD", fmtMoney(balUsd, "USD"), balUsd < 0));
  kpisEl.appendChild(kpiCard("Balance consolidado ($)", fmtMoney(balConsolidado, "$"), balConsolidado < 0, "usa la cotización de arriba"));

  drawCharts(ingY, egY);
}

function kpiCard(label, value, neg = false, sub = "") {
  return el("div", { class: "kpi-card" }, [
    el("span", { class: "eyebrow" }, label),
    el("div", { class: "value" + (neg ? " neg" : "") }, value),
    sub ? el("div", { class: "sub" }, sub) : null,
  ]);
}

// GDP por pesada: compara cada pesada con la anterior de la misma caravana
// (misma lógica que en Pesadas).
function calcularGdpPromedio(lista) {
  const byCaravana = {};
  lista.forEach((it) => {
    if (!it.caravana) return;
    const k = normCaravana(it.caravana);
    (byCaravana[k] = byCaravana[k] || []).push(it);
  });
  const gdps = [];
  Object.values(byCaravana).forEach((arr) => {
    arr.sort((a, b) => (a.fecha || "").localeCompare(b.fecha || ""));
    for (let i = 1; i < arr.length; i++) {
      const dias = daysBetween(arr[i - 1].fecha, arr[i].fecha);
      if (dias > 0) gdps.push((arr[i].peso - arr[i - 1].peso) / dias);
    }
  });
  return gdps.length ? gdps.reduce((s, g) => s + g, 0) / gdps.length : 0;
}

function recomputeHacienda() {
  const wrap = document.getElementById("dash-hacienda-kpis");
  if (!wrap) return;

  const stockPorCategoria = {};
  CATEGORIAS_HACIENDA.forEach((cat) => {
    const deCat = existencias.filter((i) => i.categoria === cat);
    const entradas = deCat.filter((i) => i.movimiento === "Entrada").reduce((s, i) => s + (i.cantidad || 0), 0);
    const salidas = deCat.filter((i) => i.movimiento === "Salida").reduce((s, i) => s + (i.cantidad || 0), 0);
    stockPorCategoria[cat] = entradas - salidas;
  });
  const stockTotal = Object.values(stockPorCategoria).reduce((s, v) => s + v, 0);
  const ugTotal = CATEGORIAS_HACIENDA.reduce(
    (s, cat) => s + stockPorCategoria[cat] * (UG_POR_CATEGORIA[cat] || 1), 0
  );
  const haTotal = potreros.reduce((s, p) => s + (p.hectareas || 0), 0);
  const cargaUG = haTotal > 0 ? ugTotal / haTotal : 0;
  const gdpProm = calcularGdpPromedio(pesadas);

  wrap.innerHTML = "";
  wrap.appendChild(kpiCard("Stock total (cabezas)", String(stockTotal)));
  wrap.appendChild(kpiCard("Hectáreas totales", haTotal.toFixed(1)));
  wrap.appendChild(kpiCard("Carga ganadera (UG/ha)", cargaUG.toFixed(2), false, `${ugTotal.toFixed(1)} UG totales`));
  wrap.appendChild(kpiCard("Ganancia diaria promedio", gdpProm.toFixed(3) + " kg/día", gdpProm < 0));
}

// Convierte un monto a USD usando la cotización, según la moneda original.
function aUSD(monto, moneda, cotiz) {
  if (moneda === "USD") return monto;
  return cotiz > 0 ? monto / cotiz : 0;
}

function recomputeComercial() {
  const wrap = document.getElementById("dash-comercial-kpis");
  if (!wrap) return;

  const lotesCompra = lotes.filter((l) => (l.fechaCompra || "").startsWith(String(selectedYear)));
  const lotesVenta = lotes.filter((l) => l.fechaVenta && l.fechaVenta.startsWith(String(selectedYear)) && l.kgVenta > 0);

  const kgCompraTotal = lotesCompra.reduce((s, l) => s + (l.kgCompra || 0), 0);
  const cabezasCompraTotal = lotesCompra.reduce((s, l) => s + (l.cantidad || 0), 0);
  const costoUSDTotal = lotesCompra.reduce(
    (s, l) => s + aUSD((l.kgCompra || 0) * (l.precioCompra || 0) * (1 + (l.comisionCompra || 0) / 100) + (l.fleteCompra || 0), l.moneda, cotizacion), 0
  );

  const kgVentaTotal = lotesVenta.reduce((s, l) => s + (l.kgVenta || 0), 0);
  // cabezas vendidas: las de la venta (si se murió alguna del lote son menos que las compradas)
  const cabezasVentaTotal = lotesVenta.reduce((s, l) => s + (parseInt(l.cantidadVenta, 10) > 0 ? parseInt(l.cantidadVenta, 10) : l.cantidad || 0), 0);
  const ingresoUSDTotal = lotesVenta.reduce(
    (s, l) => s + aUSD((l.kgVenta || 0) * (l.precioVenta || 0) * (1 - (l.comisionVenta || 0) / 100), l.moneda, cotizacion), 0
  );

  const precioCompraUSD = kgCompraTotal > 0 ? costoUSDTotal / kgCompraTotal : 0;
  const precioVentaUSD = kgVentaTotal > 0 ? ingresoUSDTotal / kgVentaTotal : 0;
  const kgPromCompra = cabezasCompraTotal > 0 ? kgCompraTotal / cabezasCompraTotal : 0;
  const kgPromVenta = cabezasVentaTotal > 0 ? kgVentaTotal / cabezasVentaTotal : 0;
  const margenUSD = precioVentaUSD - precioCompraUSD;

  wrap.innerHTML = "";
  wrap.appendChild(kpiCard("Precio promedio compra (USD/kg)", precioCompraUSD.toFixed(2)));
  wrap.appendChild(kpiCard("Precio promedio venta (USD/kg)", precioVentaUSD.toFixed(2)));
  wrap.appendChild(kpiCard("Margen promedio (USD/kg)", margenUSD.toFixed(2), margenUSD < 0));
  wrap.appendChild(kpiCard("Kg promedio de compra (x cab.)", kgPromCompra.toFixed(1)));
  wrap.appendChild(kpiCard("Kg promedio de venta (x cab.)", kgPromVenta.toFixed(1)));
}

function recomputeAgricultura() {
  const wrap = document.getElementById("dash-agri-kpis");
  const sel = document.getElementById("dash-agri-camp");
  if (!wrap || !sel) return;
  // se conserva la campaña elegida; la primera vez, la más reciente
  const campanias = campaniasDe(agricultura);
  const opciones = ["Todas", ...campanias];
  const previo = sel.dataset.tocada === "1" ? sel.value : "";
  sel.innerHTML = "";
  opciones.forEach((c) => sel.appendChild(el("option", { value: c }, c)));
  sel.value = opciones.includes(previo) ? previo : campanias[0] || "Todas";

  const r = resumenAgricultura(agricultura, sel.value);
  const n = (v, dec = 0) => (Number(v) || 0).toLocaleString("es-AR", { maximumFractionDigits: dec });
  wrap.innerHTML = "";
  wrap.appendChild(kpiCard("Siembras", String(r.siembras), false, `${r.hechas} ya ${r.hechas === 1 ? "cosechada" : "cosechadas"}`));
  wrap.appendChild(kpiCard("Hectáreas sembradas", n(r.ha, 1), false, `${n(r.haPropias, 1)} propias / ${n(r.haArrendadas, 1)} arrendadas`));
  wrap.appendChild(kpiCard("Costo total (USD)", fmtMoney(r.costo, "USD"), false, r.ha > 0 ? `${fmtMoney(r.costo / r.ha, "USD")} por ha` : ""));
  wrap.appendChild(kpiCard("Ingreso (USD)", fmtMoney(r.ingreso, "USD"), false, "solo siembras cosechadas"));
  wrap.appendChild(kpiCard("Margen (USD)", fmtMoney(r.margen, "USD"), r.margen < 0, r.hechas > 0 && r.haHechas > 0 ? `${fmtMoney(r.margen / r.haHechas, "USD")} por ha cosechada` : "sin cosechas todavía"));

  const nota = document.getElementById("dash-agri-nota");
  if (nota) {
    nota.textContent = r.siembras
      ? "En USD. El costo suma todas las siembras de la campaña; el ingreso y el margen cuentan solo las que ya tienen cosecha. En las pasturas, el costo y el ingreso son por año. El detalle por cultivo está en la pestaña Agricultura."
      : "Todavía no hay siembras cargadas: se cargan en la pestaña Agricultura.";
  }
}

function monthlyTotals(list, year, currencyFilter) {
  const totals = new Array(12).fill(0);
  list.forEach((it) => {
    if (!it.fecha || !it.fecha.startsWith(String(year))) return;
    if ((it.moneda === "USD") !== (currencyFilter === "USD")) return;
    const m = parseInt(it.fecha.slice(5, 7), 10) - 1;
    if (m >= 0 && m < 12) totals[m] += Number(it.monto) || 0;
  });
  return totals;
}

const CHART_GREEN = "#1B5E20";
const CHART_GOLD = "#C9A227";
const CHART_RED = "#B3261E";
const PALETTE = ["#1B5E20", "#C9A227", "#5C7F67", "#8A6D1D", "#2E7D32", "#9E7B1E", "#405C48", "#B08B2A", "#6D4C41"];

function drawCharts(ingY, egY) {
  const labels = Array.from({ length: 12 }, (_, m) => monthLabel(selectedYear, m));

  const ingArsM = monthlyTotals(ingY, selectedYear, "$");
  const egArsM = monthlyTotals(egY, selectedYear, "$");
  const ingUsdM = monthlyTotals(ingY, selectedYear, "USD");
  const egUsdM = monthlyTotals(egY, selectedYear, "USD");
  const balArsM = ingArsM.map((v, i) => v - egArsM[i]);

  makeBarChart("chart-ie-ars", labels, [
    { label: "Ingresos $", data: ingArsM, backgroundColor: CHART_GREEN },
    { label: "Egresos $", data: egArsM, backgroundColor: CHART_RED },
  ]);
  makeBarChart("chart-ie-usd", labels, [
    { label: "Ingresos USD", data: ingUsdM, backgroundColor: CHART_GOLD },
    { label: "Egresos USD", data: egUsdM, backgroundColor: "#8A6D1D" },
  ]);
  makeLineChart("chart-balance", labels, [
    { label: "Balance $", data: balArsM, borderColor: CHART_GREEN, backgroundColor: "transparent" },
  ]);

  const catTotals = CATEGORIAS_EGRESO.map((cat) =>
    egY.filter((e) => e.categoria === cat && e.moneda !== "USD").reduce((s, e) => s + (Number(e.monto) || 0), 0)
  );
  makePieChart("chart-categoria", CATEGORIAS_EGRESO, catTotals);
}

function destroyIfExists(id) {
  if (charts[id]) {
    charts[id].destroy();
    delete charts[id];
  }
}

function makeBarChart(canvasId, labels, datasets) {
  destroyIfExists(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx || typeof Chart === "undefined") return;
  charts[canvasId] = new Chart(ctx, {
    type: "bar",
    data: { labels, datasets },
    options: chartBaseOptions(),
  });
}
function makeLineChart(canvasId, labels, datasets) {
  destroyIfExists(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx || typeof Chart === "undefined") return;
  charts[canvasId] = new Chart(ctx, {
    type: "line",
    data: { labels, datasets: datasets.map((d) => ({ ...d, tension: 0.3, fill: false })) },
    options: chartBaseOptions(),
  });
}
function makePieChart(canvasId, labels, data) {
  destroyIfExists(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx || typeof Chart === "undefined") return;
  charts[canvasId] = new Chart(ctx, {
    type: "doughnut",
    data: { labels, datasets: [{ data, backgroundColor: PALETTE }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right", labels: { boxWidth: 12, font: { size: 10.5 } } } } },
  });
}
function chartBaseOptions() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { labels: { font: { size: 11 } } } },
    scales: {
      x: { ticks: { font: { size: 10.5 } } },
      y: { ticks: { font: { size: 10.5 } } },
    },
  };
}
