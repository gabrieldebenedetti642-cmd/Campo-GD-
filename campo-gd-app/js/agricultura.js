import { addDocTo, updateDocIn, deleteDocFrom, listenTo, listenSetting } from "./db.js";
import { fmtDate, todayISO, el, toast, confirmar, fieldSelectOtro, getSelectOtroValue, setSelectOtroValue } from "./utils.js";
import { getUsuarioActual, usuarioBadge } from "./usuario.js";

// Agricultura: cada SIEMBRA (un cultivo en una chacra, en una campaña) se carga en DOS pasos
// sobre el mismo registro, igual que Lotes de Ganado:
//   1) Al sembrar: campaña, cultivo, chacra, propio o arrendado, hectáreas, fecha y los costos
//      (semilla, siembra, fertilizantes, agroquímicos, combustible, otras labores, cosecha, flete, otros
//      y el arrendamiento). La siembra (lo que cuesta sembrar) y el combustible van cada uno en su casilla.
//   2) Al cosechar: kg y precio (o, en las pasturas, lo que rinden por año), desde el botón
//      "Registrar cosecha" de la propia siembra.
// Los costos se cargan por hectárea (lo normal) o como total de la siembra, a elección. El arrendamiento se
// carga en USD por hectárea (lo normal), en pesos por hectárea (con la cotización del dólar, que queda guardada
// en la siembra) o en kg de soja por hectárea (con el precio de la soja). Todo se lleva a USD.
// El resumen por cultivo suma las siembras y muestra costos y margen de cada uno.
//
// PASTURAS (raigrás, festuca, trébol, alfalfa): duran varios años. Se carga una estimación de años
// de duración y el costo de implantarla se reparte en esos años: el costo y el margen que se ven
// son POR AÑO. El arrendamiento se paga todos los años, así que no se reparte.

const COL = "agricultura";
let items = [];
let editingId = null;  // siembra que se está corrigiendo
let cosechaId = null;  // siembra a la que se le carga o corrige la cosecha
let unsub = null;
let campaniaTocada = false;
let cotizDash = 0;     // cotización del dólar que está cargada en el Dashboard ($ por USD)
let unsubCotiz = null;

export const CULTIVOS = ["Soja", "Maíz", "Girasol", "Trigo", "Cebada", "Avena", "Colza", "Raigrás", "Festuca", "Trébol", "Alfalfa"];
// Años de duración que se proponen al elegir una pastura (se pueden cambiar en cada siembra)
const ANIOS_TIPICOS = { "Raigrás": 1, "Festuca": 4, "Trébol": 3, "Alfalfa": 4 };
const esPastura = (c) => Object.prototype.hasOwnProperty.call(ANIOS_TIPICOS, c);

const COSTOS = [
  ["costoSemilla", "Semilla"],
  ["costoSiembra", "Siembra"],
  ["costoFertilizante", "Fertilizantes"],
  ["costoAgroquimicos", "Agroquímicos"],
  ["costoCombustible", "Combustible"],
  ["costoLabores", "Otras labores"],
  ["costoCosecha", "Cosecha / confección"],
  ["costoFlete", "Flete y acondicionamiento"],
  ["costoOtros", "Otros costos"],
];

const num = (n, dec = 0) => (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: dec });
const usd = (n, dec = 0) => (n < 0 ? "-" : "") + "USD " + num(Math.abs(n), dec);
// Celda de plata: se ve redondeada, pero lleva el valor exacto para el Excel (data-valor)
const tdUsd = (valor, dec = 0, cls = "num") => el("td", { class: cls, "data-valor": String(Math.round(valor * 1e6) / 1e6) }, usd(valor, dec));
const nz = (v) => Math.max(0, parseFloat(v) || 0);
const pct = (v) => Math.min(100, nz(v));

/* ------------------------------- CÁLCULOS ------------------------------- */

const aniosDe = (it) => (esPastura(it.cultivo) ? Math.max(0.5, parseFloat(it.anios) || ANIOS_TIPICOS[it.cultivo]) : 1);
// Costos: por hectárea (costoModo "ha") o el total de la siembra (los datos sin costoModo)
const costoConcepto = (it, k) => nz(it[k]) * (it.costoModo === "ha" ? nz(it.ha) : 1);
// Arrendamiento por hectárea y por año, llevado a USD: en $ (con la cotización de esa siembra), en USD, o en kg de soja (con el precio)
const arrendamientoHaUsd = (it) => {
  const monto = nz(it.arrendamientoHa);
  const modo = it.arrendamientoModo || "USD";
  if (modo === "$") return nz(it.cotizacionArr) > 0 ? monto / nz(it.cotizacionArr) : 0;
  if (modo === "soja") return (monto / 1000) * nz(it.precioSojaArr);
  return monto;
};
const arrendamientoDe = (it) => (it.tenencia === "Arrendado" ? arrendamientoHaUsd(it) * nz(it.ha) : 0);
const ARR_MODOS = { "USD por ha": "USD", "Pesos por ha": "$", "kg de soja por ha": "soja" };
const COSTO_MODOS = { "USD por ha": "ha", "USD en total": "total" };
const etiquetaDe = (mapa, codigo) => Object.keys(mapa).find((k) => mapa[k] === codigo);

// Costos de la campaña (o del año, si es una pastura): cada concepto ya repartido en los años,
// menos el arrendamiento, que se paga entero cada año.
function costosDe(it) {
  const an = aniosDe(it);
  const conceptos = {};
  let impl = 0;
  COSTOS.forEach(([k]) => { const v = costoConcepto(it, k); impl += v; conceptos[k] = v / an; });
  const arr = arrendamientoDe(it);
  return { conceptos, implantacion: impl, arrendamiento: arr, anios: an, periodo: impl / an + arr };
}

const cosechado = (it) => (esPastura(it.cultivo) ? nz(it.ingresoAnual) > 0 : nz(it.kgCosecha) > 0 && nz(it.precioTn) > 0);
const ingresoDe = (it) => (esPastura(it.cultivo) ? nz(it.ingresoAnual) : (nz(it.kgCosecha) / 1000) * nz(it.precioTn) * (1 - pct(it.gastosVenta) / 100));

function calc(it) {
  const c = costosDe(it);
  const ha = nz(it.ha);
  const hecho = cosechado(it);
  const ingreso = hecho ? ingresoDe(it) : null;
  const margen = hecho ? ingreso - c.periodo : null;
  const kg = esPastura(it.cultivo) ? 0 : nz(it.kgCosecha);
  return {
    ...c, ha, hecho, ingreso, margen,
    costoHa: ha > 0 ? c.periodo / ha : null,
    margenHa: hecho && ha > 0 ? margen / ha : null,
    rinde: hecho && kg > 0 && ha > 0 ? kg / ha : null,
    costoTn: hecho && kg > 0 ? c.periodo / (kg / 1000) : null,
    estado: esPastura(it.cultivo) ? (hecho ? "En producción" : "Implantada") : (hecho ? "Cosechado" : "Sembrado"),
  };
}

// Campaña que corresponde a una fecha de siembra: de abril en adelante es la que empieza ese año (2026/27)
function campaniaDe(iso) {
  const [y, m] = (iso || todayISO()).split("-").map(Number);
  const a = m >= 4 ? y : y - 1;
  return a + "/" + String((a + 1) % 100).padStart(2, "0");
}

// Para el Dashboard: los mismos números que el resumen de esta pestaña. El costo es el de todas las siembras;
// el ingreso y el margen, solo los de las siembras que ya tienen cosecha (en las pasturas, por año).
export const campaniasDe = (lista) => [...new Set(lista.map((i) => i.campania).filter(Boolean))].sort().reverse();
export function resumenAgricultura(lista, campania = "Todas") {
  const t = { siembras: 0, hechas: 0, ha: 0, haPropias: 0, haHechas: 0, costo: 0, costoHechas: 0, ingreso: 0 };
  lista.filter((i) => campania === "Todas" || i.campania === campania).forEach((it) => {
    const c = calc(it);
    t.siembras++;
    t.ha += c.ha;
    if (it.tenencia !== "Arrendado") t.haPropias += c.ha;
    t.costo += c.periodo;
    if (c.hecho) { t.hechas++; t.haHechas += c.ha; t.ingreso += c.ingreso; t.costoHechas += c.periodo; }
  });
  return { ...t, haArrendadas: t.ha - t.haPropias, margen: t.ingreso - t.costoHechas };
}

/* --------------------------------- PANTALLA --------------------------------- */

export function renderAgricultura(container) {
  editingId = null;
  cosechaId = null;
  campaniaTocada = false;
  container.innerHTML = "";
  container.appendChild(el("div", { class: "page-head" }, [el("h1", {}, "Agricultura")]));

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Registrar siembra"),
      el("p", { style: "margin:0 0 14px; font-size:13px; color:var(--ink-muted)" },
        "Cargá la siembra con sus costos (en USD; el arrendamiento, en USD, en pesos o en kg de soja). Cuando coseches, buscala en la lista de abajo y tocá \"Registrar cosecha\": " +
        "la siembra queda guardada y solo completás los kg y el precio."),
      buildForm(),
    ])
  );

  container.appendChild(buildCosechaPanel());

  container.appendChild(
    el("div", { class: "panel", id: "agri-resumen-panel" }, [
      el("h2", {}, "Costos y margen por cultivo"),
      el("div", { class: "agri-filtros" }, [
        campoFiltro("Campaña", "agri-f-campania"),
        campoFiltro("Tenencia", "agri-f-tenencia", ["Todos", "Propio", "Arrendado"]),
      ]),
      el("div", { class: "stat-grid", id: "agri-stats" }),
      el("div", { class: "table-wrap", id: "agri-resumen-wrap", style: "margin-top:14px" }),
      el("p", { class: "agri-nota", id: "agri-resumen-nota" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Siembras cargadas"),
      el("div", { class: "table-wrap", id: "agri-table-wrap" }),
    ])
  );

  if (unsubCotiz) unsubCotiz();
  unsubCotiz = listenSetting("cotizacion_usd", (v) => {
    cotizDash = Number(v) > 0 ? Number(v) : 0;
    const inp = document.getElementById("agri-arr-cot");
    if (inp && !inp.value && !editingId && cotizDash > 0) { inp.value = cotizDash; updatePreview(); }
  });
  if (unsub) unsub();
  unsub = listenTo(COL, (data) => {
    items = data.sort((a, b) => (b.fechaSiembra || "").localeCompare(a.fechaSiembra || ""));
    if (cosechaId && !items.some((i) => i.id === cosechaId)) closeCosecha();
    if (editingId && !items.some((i) => i.id === editingId)) cancelEdit();
    renderAll();
  });
}

export function unmountAgricultura() {
  if (unsub) unsub();
  if (unsubCotiz) unsubCotiz();
}

function campoFiltro(label, id, opciones = ["Todas"]) {
  const sel = el("select", { id }, opciones.map((o) => el("option", { value: o }, o)));
  sel.addEventListener("change", renderResumen);
  return el("div", { class: "field" }, [el("label", { for: id }, label), sel]);
}

function fieldInput(label, type, id, value) {
  const wrap = el("div", { class: "field" });
  wrap.appendChild(el("label", { for: id }, label));
  wrap.appendChild(el("input", { type, id, value }));
  return wrap;
}
function fieldSelect(label, id, options) {
  const wrap = el("div", { class: "field" });
  wrap.appendChild(el("label", { for: id }, label));
  const select = el("select", { id });
  options.forEach((o) => select.appendChild(el("option", { value: o }, o)));
  wrap.appendChild(select);
  return wrap;
}
const conPaso = (f, step, min = "0") => { Object.assign(f.querySelector("input"), { step, min }); return f; };

/* ---------------------------- PASO 1: SIEMBRA ---------------------------- */

function buildForm() {
  const form = el("form", { class: "entry-form", id: "agri-form" });

  const fCampania = fieldInput("Campaña", "text", "agri-campania", campaniaDe(todayISO()));
  Object.assign(fCampania.querySelector("input"), { placeholder: "2026/27", autocomplete: "off", maxLength: 12 });
  fCampania.querySelector("input").setAttribute("list", "agri-dl-campania");
  fCampania.appendChild(el("datalist", { id: "agri-dl-campania" }));
  fCampania.querySelector("input").addEventListener("input", () => { campaniaTocada = true; });

  const fCultivo = fieldSelectOtro("Cultivo", "agri-cultivo", [...CULTIVOS, "Otro"]);
  const fChacra = fieldInput("Chacra / potrero", "text", "agri-chacra", "");
  Object.assign(fChacra.querySelector("input"), { placeholder: "Ej: Chacra 3", autocomplete: "off", maxLength: 60 });
  fChacra.querySelector("input").setAttribute("list", "agri-dl-chacra");
  fChacra.appendChild(el("datalist", { id: "agri-dl-chacra" }));
  const fTenencia = fieldSelect("Tenencia", "agri-tenencia", ["Propio", "Arrendado"]);
  const fHa = conPaso(fieldInput("Hectáreas", "number", "agri-ha", ""), "0.01");
  const fFecha = fieldInput("Fecha de siembra", "date", "agri-fecha", todayISO());
  const fAnios = conPaso(fieldInput("Años estimados de duración", "number", "agri-anios", ""), "0.5", "0.5");
  fAnios.id = "agri-f-anios";
  fAnios.style.display = "none";
  fAnios.title = "Cuántos años calculás que dura esta pastura. El costo de implantarla se reparte en esos años.";
  const oculto = (f, id, titulo) => { f.id = id; f.style.display = "none"; if (titulo) f.title = titulo; return f; };
  const fArrModo = oculto(fieldSelect("Pago del arrendamiento", "agri-arr-modo", Object.keys(ARR_MODOS)), "agri-f-arrmodo",
    "En qué se paga el arrendamiento: en pesos, en dólares o en kilos de soja por hectárea. Siempre por año.");
  const fArr = oculto(conPaso(fieldInput("Arrendamiento", "number", "agri-arr", ""), "0.01"), "agri-f-arr", "Lo que pagás por hectárea y por año.");
  const fArrCot = oculto(conPaso(fieldInput("Cotización ($ por USD)", "number", "agri-arr-cot", ""), "0.01"), "agri-f-arrcot",
    "Con cuántos pesos por dólar se pasa el arrendamiento a USD. Viene de la cotización del Dashboard y queda guardada en esta siembra.");
  const fArrSoja = oculto(conPaso(fieldInput("Precio de la soja (USD/tn)", "number", "agri-arr-soja", ""), "0.01"), "agri-f-arrsoja",
    "Con qué precio se valoran los kilos de soja del arrendamiento, para pasarlos a USD.");

  [fCampania, fCultivo, fChacra, fTenencia, fHa, fFecha, fAnios, fArrModo, fArr, fArrCot, fArrSoja].forEach((f) => form.appendChild(f));

  form.appendChild(el("div", { class: "agri-ancho agri-sub", id: "agri-costos-sub" }, "Costos"));
  form.appendChild(fieldSelect("Cargo los costos", "agri-costo-modo", Object.keys(COSTO_MODOS)));
  COSTOS.forEach(([k, label]) => {
    const f = conPaso(fieldInput(label, "number", "agri-" + k, ""), "0.01");
    f.querySelector("input").placeholder = "0";
    f.querySelector("label").dataset.base = label;
    form.appendChild(f);
  });

  const fObs = fieldInput("Observaciones", "text", "agri-obs", "");
  fObs.classList.add("agri-ancho");
  Object.assign(fObs.querySelector("input"), { maxLength: 300, placeholder: "Opcional: variedad, densidad, lo que quieras anotar", autocomplete: "off" });
  form.appendChild(fObs);

  const cancelBtn = el("button", { class: "btn btn-ghost", type: "button", id: "agri-cancel-btn", style: "display:none" }, "Cancelar");
  cancelBtn.addEventListener("click", cancelEdit);
  form.appendChild(el("div", { class: "field" }, [
    el("label", {}, " "),
    el("div", { style: "display:flex; gap:8px" }, [
      el("button", { class: "btn btn-primary", type: "submit", id: "agri-submit-btn" }, "Guardar siembra"),
      cancelBtn,
    ]),
  ]));
  form.appendChild(el("div", { class: "agri-ancho", id: "agri-preview", style: "font-size:13.5px" }));

  // qué campos se ven según el cultivo y si el campo es propio o arrendado
  const selCultivo = form.querySelector("#agri-cultivo");
  selCultivo.addEventListener("change", () => {
    const c = selCultivo.value;
    // los años que se proponen cambian con el cultivo, salvo que ya los hayas escrito vos
    const inpAnios = form.querySelector("#agri-anios");
    if (esPastura(c) && (!inpAnios.value || inpAnios.dataset.auto === "1")) { inpAnios.value = ANIOS_TIPICOS[c]; inpAnios.dataset.auto = "1"; }
    ajustarCampos();
    updatePreview();
  });
  form.querySelector("#agri-anios").addEventListener("input", (e) => { e.target.dataset.auto = ""; });
  form.querySelector("#agri-tenencia").addEventListener("change", () => { ajustarCampos(); updatePreview(); });
  form.querySelector("#agri-arr-modo").addEventListener("change", () => { ajustarCampos(); updatePreview(); });
  form.querySelector("#agri-costo-modo").addEventListener("change", () => { ajustarCampos(); updatePreview(); });
  form.querySelector("#agri-fecha").addEventListener("change", () => {
    if (!campaniaTocada && !editingId) form.querySelector("#agri-campania").value = campaniaDe(form.querySelector("#agri-fecha").value);
  });
  form.addEventListener("input", updatePreview);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = leerForm();
    if (!data.cultivo || !data.campania || !data.fechaSiembra || data.ha <= 0) {
      toast("Completá campaña, cultivo, hectáreas y fecha de siembra", true);
      return;
    }
    if (data.tenencia === "Arrendado" && data.arrendamientoHa > 0) {
      if (data.arrendamientoModo === "$" && data.cotizacionArr <= 0) { toast("Cargá la cotización ($ por USD) para pasar el arrendamiento a USD", true); return; }
      if (data.arrendamientoModo === "soja" && data.precioSojaArr <= 0) { toast("Cargá el precio de la soja (USD/tn) para valorar el arrendamiento", true); return; }
    }
    if (data.tenencia === "Arrendado" && data.arrendamientoHa <= 0 &&
      !confirmar("No cargaste el arrendamiento. ¿Guardar la siembra igual, sin ese costo?")) return;
    try {
      if (editingId) {
        await updateDocIn(COL, editingId, data);
        toast("Siembra actualizada");
        cancelEdit();
      } else {
        await addDocTo(COL, {
          ...data,
          fechaCosecha: "", kgCosecha: 0, precioTn: 0, gastosVenta: 0, ingresoAnual: 0, observacionesCosecha: "",
          usuario: getUsuarioActual(),
        });
        toast("Siembra guardada. Cuando coseches, registrá la cosecha desde la lista.");
        form.reset();
        resetForm();
      }
    } catch (err) {
      toast("No se pudo guardar: " + err.message, true);
    }
  });
  setTimeout(ajustarCampos, 0);
  return form;
}

function leerForm() {
  const v = (id) => document.getElementById(id).value;
  const cultivo = getSelectOtroValue("agri-cultivo");
  const data = {
    campania: v("agri-campania").trim().slice(0, 12),
    cultivo,
    chacra: v("agri-chacra").trim().replace(/\s+/g, " ").slice(0, 60),
    tenencia: v("agri-tenencia"),
    ha: nz(v("agri-ha")),
    fechaSiembra: v("agri-fecha"),
    anios: esPastura(cultivo) ? Math.max(0.5, parseFloat(v("agri-anios")) || ANIOS_TIPICOS[cultivo]) : 0,
    costoModo: COSTO_MODOS[v("agri-costo-modo")] || "ha",
    arrendamientoModo: v("agri-tenencia") === "Arrendado" ? ARR_MODOS[v("agri-arr-modo")] || "USD" : "",
    arrendamientoHa: v("agri-tenencia") === "Arrendado" ? nz(v("agri-arr")) : 0,
    cotizacionArr: v("agri-tenencia") === "Arrendado" && ARR_MODOS[v("agri-arr-modo")] === "$" ? nz(v("agri-arr-cot")) : 0,
    precioSojaArr: v("agri-tenencia") === "Arrendado" && ARR_MODOS[v("agri-arr-modo")] === "soja" ? nz(v("agri-arr-soja")) : 0,
    observaciones: v("agri-obs").trim().replace(/\s+/g, " ").slice(0, 300),
  };
  COSTOS.forEach(([k]) => { data[k] = nz(v("agri-" + k)); });
  return data;
}

// Muestra u oculta los campos según el cultivo y la tenencia, y pone en cada uno la unidad que corresponde
function ajustarCampos() {
  const c = getSelectOtroValue("agri-cultivo");
  const arrendado = document.getElementById("agri-tenencia").value === "Arrendado";
  const modoArr = ARR_MODOS[document.getElementById("agri-arr-modo").value] || "USD";
  const mostrar = (id, ver) => { const f = document.getElementById(id); if (f) f.style.display = ver ? "" : "none"; };
  mostrar("agri-f-anios", esPastura(c));
  mostrar("agri-f-arrmodo", arrendado);
  mostrar("agri-f-arr", arrendado);
  mostrar("agri-f-arrcot", arrendado && modoArr === "$");
  mostrar("agri-f-arrsoja", arrendado && modoArr === "soja");
  const labArr = document.querySelector("#agri-f-arr label");
  if (labArr) labArr.textContent = "Arrendamiento (" + { "$": "pesos por ha por año", USD: "USD por ha por año", soja: "kg de soja por ha por año" }[modoArr] + ")";
  const porHa = COSTO_MODOS[document.getElementById("agri-costo-modo").value] === "ha";
  document.getElementById("agri-costos-sub").textContent = porHa ? "Costos (USD por hectárea)" : "Costos (USD, el total de la siembra)";
  COSTOS.forEach(([k]) => {
    const lab = document.querySelector("#agri-" + k).parentElement.querySelector("label");
    lab.textContent = lab.dataset.base + (porHa ? " (USD/ha)" : " (USD)");
  });
}

// Cuánto cuesta la siembra, en vivo, mientras se escribe
function updatePreview() {
  const box = document.getElementById("agri-preview");
  if (!box) return;
  const it = leerForm();
  const c = costosDe(it);
  if (it.ha <= 0 || c.periodo <= 0) {
    box.textContent = "";
    return;
  }
  const pastura = esPastura(it.cultivo);
  box.style.color = "";
  let falta = "";
  if (it.tenencia === "Arrendado" && it.arrendamientoHa > 0) {
    if (it.arrendamientoModo === "$" && it.cotizacionArr <= 0) falta = " · Falta la cotización ($ por USD) para pasar el arrendamiento a USD";
    else if (it.arrendamientoModo === "soja" && it.precioSojaArr <= 0) falta = " · Falta el precio de la soja (USD/tn) para valorar el arrendamiento";
  }
  box.textContent = (pastura
    ? `Costo por año: ${usd(c.periodo)} (${usd(c.periodo / it.ha, 1)} por ha) · implantación ${usd(c.implantacion)} repartida en ${num(c.anios, 1)} ` +
      (c.anios === 1 ? "año" : "años") + (c.arrendamiento > 0 ? ` + arrendamiento ${usd(c.arrendamiento)} por año` : "")
    : `Costo de la siembra: ${usd(c.periodo)} (${usd(c.periodo / it.ha, 1)} por ha)` +
      (c.arrendamiento > 0 ? ` · incluye arrendamiento ${usd(c.arrendamiento)}` : "")) + falta;
}

function resetForm() {
  campaniaTocada = false;
  document.getElementById("agri-campania").value = campaniaDe(todayISO());
  document.getElementById("agri-fecha").value = todayISO();
  document.getElementById("agri-cultivo-otro").style.display = "none";
  document.getElementById("agri-anios").dataset.auto = "";
  if (cotizDash > 0) document.getElementById("agri-arr-cot").value = cotizDash;
  document.getElementById("agri-submit-btn").textContent = "Guardar siembra";
  document.getElementById("agri-cancel-btn").style.display = "none";
  ajustarCampos();
  updatePreview();
}

function cancelEdit() {
  editingId = null;
  const form = document.getElementById("agri-form");
  if (form) { form.reset(); resetForm(); }
}

function startEdit(it) {
  editingId = it.id;
  campaniaTocada = true;
  const set = (id, val) => { document.getElementById(id).value = val === undefined || val === null || val === 0 ? "" : val; };
  set("agri-campania", it.campania);
  setSelectOtroValue("agri-cultivo", it.cultivo || CULTIVOS[0], [...CULTIVOS, "Otro"]);
  set("agri-chacra", it.chacra);
  document.getElementById("agri-tenencia").value = it.tenencia === "Arrendado" ? "Arrendado" : "Propio";
  set("agri-ha", it.ha);
  set("agri-fecha", it.fechaSiembra);
  set("agri-anios", it.anios);
  document.getElementById("agri-anios").dataset.auto = "";
  document.getElementById("agri-costo-modo").value = etiquetaDe(COSTO_MODOS, it.costoModo === "ha" ? "ha" : "total");
  document.getElementById("agri-arr-modo").value = etiquetaDe(ARR_MODOS, it.arrendamientoModo || "USD");
  set("agri-arr", it.arrendamientoHa);
  set("agri-arr-cot", it.cotizacionArr || cotizDash);
  set("agri-arr-soja", it.precioSojaArr);
  COSTOS.forEach(([k]) => set("agri-" + k, it[k]));
  set("agri-obs", it.observaciones);
  document.getElementById("agri-submit-btn").textContent = "Guardar cambios";
  document.getElementById("agri-cancel-btn").style.display = "";
  ajustarCampos();
  updatePreview();
  document.getElementById("agri-campania").scrollIntoView({ behavior: "smooth", block: "center" });
}

/* ---------------------------- PASO 2: COSECHA ---------------------------- */

function buildCosechaPanel() {
  const panel = el("div", { class: "panel", id: "agri-cosecha-panel", style: "display:none" });
  panel.appendChild(el("h2", { id: "agri-cosecha-title" }, "Registrar cosecha"));
  panel.appendChild(el("p", { id: "agri-cosecha-resumen", style: "margin:0 0 14px; font-size:13px; color:var(--ink-muted)" }));

  const form = el("form", { class: "entry-form", id: "agri-cosecha-form" });
  const fFecha = fieldInput("Fecha de cosecha", "date", "agri-c-fecha", todayISO());
  const fKg = conPaso(fieldInput("Kg cosechados (total)", "number", "agri-c-kg", ""), "1");
  fKg.id = "agri-c-f-kg";
  const fPrecio = conPaso(fieldInput("Precio (USD por tonelada)", "number", "agri-c-precio", ""), "0.01");
  fPrecio.id = "agri-c-f-precio";
  const fGastos = fieldInput("Gastos de venta (%)", "number", "agri-c-gastos", "");
  Object.assign(fGastos.querySelector("input"), { step: "0.01", min: "0", max: "100", placeholder: "0" });
  fGastos.id = "agri-c-f-gastos";
  fGastos.title = "Comisión, secado, descuentos: se restan del ingreso.";
  const fIng = conPaso(fieldInput("Ingreso por año (USD)", "number", "agri-c-ing", ""), "0.01");
  fIng.id = "agri-c-f-ing";
  fIng.title = "Lo que rinde la pastura en un año: venta de rollos o semilla, pastaje, o el valor del forraje que le calculás.";
  const fObs = fieldInput("Observaciones", "text", "agri-c-obs", "");
  fObs.classList.add("agri-ancho");
  Object.assign(fObs.querySelector("input"), { maxLength: 300, placeholder: "Opcional: comprador, destino, humedad, lo que quieras anotar", autocomplete: "off" });

  const quitarBtn = el("button", { class: "btn btn-danger-ghost", type: "button", id: "agri-c-quitar", style: "display:none" }, "Quitar cosecha");
  quitarBtn.addEventListener("click", quitarCosecha);
  const cancelBtn = el("button", { class: "btn btn-ghost", type: "button" }, "Cancelar");
  cancelBtn.addEventListener("click", closeCosecha);
  const btnRow = el("div", { class: "field" }, [
    el("label", {}, " "),
    el("div", { style: "display:flex; gap:8px; flex-wrap:wrap" }, [
      el("button", { class: "btn btn-primary", type: "submit", id: "agri-c-submit" }, "Guardar cosecha"),
      cancelBtn,
      quitarBtn,
    ]),
  ]);
  [fFecha, fKg, fPrecio, fGastos, fIng, fObs, btnRow].forEach((f) => form.appendChild(f));
  form.addEventListener("input", updateCosechaPreview);
  panel.appendChild(form);
  panel.appendChild(el("div", { id: "agri-c-preview", style: "margin-top:14px; font-size:13.5px" }));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const it = items.find((i) => i.id === cosechaId);
    if (!it) { closeCosecha(); toast("Esa siembra ya no existe", true); return; }
    const fecha = document.getElementById("agri-c-fecha").value;
    const pastura = esPastura(it.cultivo);
    const kg = nz(document.getElementById("agri-c-kg").value);
    const precio = nz(document.getElementById("agri-c-precio").value);
    const ing = nz(document.getElementById("agri-c-ing").value);
    if (!fecha) { toast("Completá la fecha", true); return; }
    if (pastura ? ing <= 0 : kg <= 0 || precio <= 0) {
      toast(pastura ? "Completá el ingreso por año" : "Completá los kg cosechados y el precio", true);
      return;
    }
    if (it.fechaSiembra && fecha < it.fechaSiembra) {
      toast("La fecha no puede ser anterior a la siembra (" + fmtDate(it.fechaSiembra) + ")", true);
      return;
    }
    try {
      await updateDocIn(COL, it.id, {
        fechaCosecha: fecha,
        kgCosecha: pastura ? 0 : kg,
        precioTn: pastura ? 0 : precio,
        gastosVenta: pastura ? 0 : pct(document.getElementById("agri-c-gastos").value),
        ingresoAnual: pastura ? ing : 0,
        observacionesCosecha: document.getElementById("agri-c-obs").value.trim().replace(/\s+/g, " ").slice(0, 300),
        usuarioCosecha: getUsuarioActual(),
      });
      toast((pastura ? "Ingreso registrado en " : "Cosecha registrada en ") + (it.cultivo || "la siembra") + (it.chacra ? " · " + it.chacra : ""));
      closeCosecha();
    } catch (err) {
      toast("No se pudo guardar: " + err.message, true);
    }
  });
  return panel;
}

function openCosecha(it) {
  cosechaId = it.id;
  const pastura = esPastura(it.cultivo);
  const hecho = cosechado(it);
  const c = costosDe(it);
  document.getElementById("agri-cosecha-panel").style.display = "";
  document.getElementById("agri-cosecha-title").textContent =
    (hecho ? (pastura ? "Editar ingreso" : "Editar cosecha") : (pastura ? "Registrar ingreso" : "Registrar cosecha")) +
    " — " + (it.cultivo || "") + (it.chacra ? " · " + it.chacra : "") + " (" + (it.campania || "") + ")";
  document.getElementById("agri-cosecha-resumen").textContent =
    `Siembra: ${num(it.ha, 2)} ha ${it.tenencia === "Arrendado" ? "arrendadas" : "propias"} el ${fmtDate(it.fechaSiembra)} · ` +
    (pastura
      ? `costo por año ${usd(c.periodo)} (implantación ${usd(c.implantacion)} en ${num(c.anios, 1)} ${c.anios === 1 ? "año" : "años"}` + (c.arrendamiento > 0 ? " + arrendamiento" : "") + ")"
      : `costo ${usd(c.periodo)} (${usd(c.periodo / (nz(it.ha) || 1), 1)} por ha)`) + ". Todo en USD.";
  document.getElementById("agri-c-f-kg").style.display = pastura ? "none" : "";
  document.getElementById("agri-c-f-precio").style.display = pastura ? "none" : "";
  document.getElementById("agri-c-f-gastos").style.display = pastura ? "none" : "";
  document.getElementById("agri-c-f-ing").style.display = pastura ? "" : "none";
  document.getElementById("agri-c-fecha").value = it.fechaCosecha || todayISO();
  document.getElementById("agri-c-kg").value = hecho && !pastura ? it.kgCosecha : "";
  document.getElementById("agri-c-precio").value = hecho && !pastura ? it.precioTn : "";
  document.getElementById("agri-c-gastos").value = hecho && !pastura && it.gastosVenta ? it.gastosVenta : "";
  document.getElementById("agri-c-ing").value = hecho && pastura ? it.ingresoAnual : "";
  document.getElementById("agri-c-obs").value = hecho ? it.observacionesCosecha || "" : "";
  document.getElementById("agri-c-submit").textContent = hecho ? "Guardar cambios" : "Guardar cosecha";
  document.getElementById("agri-c-quitar").style.display = hecho ? "" : "none";
  updateCosechaPreview();
  document.getElementById("agri-cosecha-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  document.getElementById(pastura ? "agri-c-ing" : "agri-c-kg").focus({ preventScroll: true });
}

function closeCosecha() {
  cosechaId = null;
  const panel = document.getElementById("agri-cosecha-panel");
  if (panel) panel.style.display = "none";
}

async function quitarCosecha() {
  const it = items.find((i) => i.id === cosechaId);
  if (!it) return;
  if (!confirmar("¿Quitar la cosecha de esta siembra? Vuelve a quedar sin cosechar y la siembra no se toca.")) return;
  try {
    await updateDocIn(COL, it.id, { fechaCosecha: "", kgCosecha: 0, precioTn: 0, gastosVenta: 0, ingresoAnual: 0, observacionesCosecha: "", usuarioCosecha: "" });
    toast("Cosecha quitada");
    closeCosecha();
  } catch (err) {
    toast("No se pudo quitar: " + err.message, true);
  }
}

// Muestra en vivo cuánto da la cosecha mientras se escribe
function updateCosechaPreview() {
  const box = document.getElementById("agri-c-preview");
  if (!box) return;
  const it = items.find((i) => i.id === cosechaId);
  if (!it) { box.textContent = ""; return; }
  const pastura = esPastura(it.cultivo);
  const kg = nz(document.getElementById("agri-c-kg").value);
  const precio = nz(document.getElementById("agri-c-precio").value);
  const ing = nz(document.getElementById("agri-c-ing").value);
  if (pastura ? ing <= 0 : kg <= 0 || precio <= 0) {
    box.textContent = pastura ? "Escribí el ingreso por año para ver el margen." : "Escribí los kg y el precio para ver el resultado.";
    box.style.color = "var(--ink-muted)";
    return;
  }
  const g = pct(document.getElementById("agri-c-gastos").value);
  const ingreso = pastura ? ing : (kg / 1000) * precio * (1 - g / 100);
  const c = costosDe(it);
  const ha = nz(it.ha);
  const margen = ingreso - c.periodo;
  box.style.color = "";
  box.textContent =
    (pastura ? "" : `Rinde ${num(kg / (ha || 1), 0)} kg/ha · `) +
    `Ingreso ${usd(ingreso)}` + (!pastura && g > 0 ? ` (${num(g, 2)}% de gastos de venta)` : "") +
    ` · Costo ${usd(c.periodo)}${pastura ? " por año" : ""} · Margen ${usd(margen)}` +
    (ha > 0 ? ` (${usd(margen / ha, 1)} por ha${pastura ? " por año" : ""})` : "");
}

/* ------------------------------- RESUMEN ------------------------------- */

function renderAll() {
  renderDatalists();
  renderResumen();
  renderTable();
}

function renderDatalists() {
  const llenar = (id, valores) => {
    const dl = document.getElementById(id);
    if (!dl) return;
    dl.innerHTML = "";
    valores.forEach((v) => dl.appendChild(el("option", { value: v })));
  };
  const campanias = new Set([campaniaDe(todayISO())]);
  items.forEach((i) => i.campania && campanias.add(i.campania));
  llenar("agri-dl-campania", [...campanias].sort().reverse());
  llenar("agri-dl-chacra", [...new Set(items.map((i) => i.chacra).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es", { numeric: true })));
}

function renderResumen() {
  const wrap = document.getElementById("agri-resumen-wrap");
  if (!wrap) return;
  // filtros: se conserva lo elegido aunque cambien los datos
  const selC = document.getElementById("agri-f-campania");
  const selT = document.getElementById("agri-f-tenencia");
  const previo = selC.value || "Todas";
  const campanias = [...new Set(items.map((i) => i.campania).filter(Boolean))].sort().reverse();
  selC.innerHTML = "";
  ["Todas", ...campanias].forEach((c) => selC.appendChild(el("option", { value: c }, c)));
  selC.value = ["Todas", ...campanias].includes(previo) ? previo : "Todas";
  const lista = items.filter((i) =>
    (selC.value === "Todas" || i.campania === selC.value) &&
    (selT.value === "Todos" || (i.tenencia === "Arrendado" ? "Arrendado" : "Propio") === selT.value));

  // totales de arriba
  const grupos = new Map();
  lista.forEach((it) => {
    const k = it.cultivo || "Sin cultivo";
    if (!grupos.has(k)) grupos.set(k, { cultivo: k, siembras: 0, ha: 0, conceptos: {}, arr: 0, costo: 0, hechas: 0, haHechas: 0, ingreso: 0, costoHechas: 0, kg: 0, kgHa: 0 });
    const g = grupos.get(k);
    const c = calc(it);
    g.siembras++;
    g.ha += c.ha;
    COSTOS.forEach(([ck]) => { g.conceptos[ck] = (g.conceptos[ck] || 0) + c.conceptos[ck]; });
    g.arr += c.arrendamiento;
    g.costo += c.periodo;
    if (c.hecho) {
      g.hechas++;
      g.haHechas += c.ha;
      g.ingreso += c.ingreso;
      g.costoHechas += c.periodo;
      if (!esPastura(k)) { g.kg += nz(it.kgCosecha); g.kgHa += c.ha; }
    }
  });
  const orden = (k) => { const i = CULTIVOS.indexOf(k); return i < 0 ? 99 : i; };
  const filas = [...grupos.values()].sort((a, b) => orden(a.cultivo) - orden(b.cultivo) || a.cultivo.localeCompare(b.cultivo, "es"));

  const tot = filas.reduce((t, g) => ({
    siembras: t.siembras + g.siembras, ha: t.ha + g.ha, costo: t.costo + g.costo, ingreso: t.ingreso + g.ingreso,
    costoHechas: t.costoHechas + g.costoHechas, haHechas: t.haHechas + g.haHechas, hechas: t.hechas + g.hechas,
  }), { siembras: 0, ha: 0, costo: 0, ingreso: 0, costoHechas: 0, haHechas: 0, hechas: 0 });
  const margenTot = tot.ingreso - tot.costoHechas;
  const haPropias = lista.filter((i) => i.tenencia !== "Arrendado").reduce((s, i) => s + nz(i.ha), 0);

  const stat = (label, value, neg = false) => el("div", { class: "stat-card" }, [
    el("span", { class: "eyebrow" }, label),
    el("div", { class: "value" + (neg ? " neg" : "") }, value),
  ]);
  const stats = document.getElementById("agri-stats");
  stats.innerHTML = "";
  stats.appendChild(stat("Siembras", String(tot.siembras)));
  stats.appendChild(stat("Hectáreas", num(tot.ha, 1)));
  stats.appendChild(stat("Ha propias / arrendadas", num(haPropias, 1) + " / " + num(tot.ha - haPropias, 1)));
  stats.appendChild(stat("Costo total USD", usd(tot.costo)));
  stats.appendChild(stat("Ingreso USD", usd(tot.ingreso)));
  stats.appendChild(stat("Margen USD", usd(margenTot), margenTot < 0));

  const nota = document.getElementById("agri-resumen-nota");
  if (!filas.length) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [
      el("div", { class: "tag-mark" }, el("span", {}, "GD")),
      el("p", {}, items.length ? "No hay siembras con ese filtro." : "Todavía no cargaste ninguna siembra."),
    ]));
    nota.textContent = "";
    return;
  }
  const hayPastura = filas.some((g) => esPastura(g.cultivo));
  nota.textContent =
    "El margen se calcula solo con las siembras que ya tienen cosecha (columna Cosechadas): al ingreso se le resta el costo de esas siembras." +
    (hayPastura ? " En las pasturas (por año) el costo de implantación se reparte en los años estimados de duración, y el ingreso es el de un año." : "");

  const th = (t, tip) => el("th", tip ? { title: tip } : {}, t);
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    th("Cultivo"), th("Siembras"), th("Cosechadas", "Siembras que ya tienen cosecha o ingreso cargado"), th("Ha"),
    ...COSTOS.map(([, l]) => th(l)), th("Arrendamiento"),
    th("Costo total", "Suma de todos los costos de las siembras. En pasturas, por año"), th("Costo/ha"),
    th("Ingreso", "Solo de las siembras ya cosechadas"), th("Margen", "Ingreso menos el costo de las siembras ya cosechadas"),
    th("Margen/ha"), th("Rinde (kg/ha)", "Kilos cosechados por hectárea, promedio ponderado"),
  ])));
  const tbody = el("tbody");
  const celda = (v, cls = "num") => el("td", { class: cls }, v);
  filas.forEach((g) => {
    const margen = g.hechas ? g.ingreso - g.costoHechas : null;
    tbody.appendChild(el("tr", {}, [
      el("td", {}, g.cultivo + (esPastura(g.cultivo) ? " (por año)" : "")),
      celda(String(g.siembras)), celda(String(g.hechas)), celda(num(g.ha, 2)),
      ...COSTOS.map(([k]) => (g.conceptos[k] > 0 ? tdUsd(g.conceptos[k]) : celda("-"))),
      g.arr > 0 ? tdUsd(g.arr) : celda("-"),
      tdUsd(g.costo),
      g.ha > 0 ? tdUsd(g.costo / g.ha, 1) : celda("-"),
      g.hechas ? tdUsd(g.ingreso) : celda("-"),
      margen === null ? celda("-") : tdUsd(margen, 0, "num " + (margen >= 0 ? "gdp-pos" : "gdp-neg")),
      margen === null || !g.haHechas ? celda("-") : tdUsd(margen / g.haHechas, 1, "num " + (margen >= 0 ? "gdp-pos" : "gdp-neg")),
      celda(g.kg > 0 && g.kgHa > 0 ? num(g.kg / g.kgHa) : "-"),
    ]));
  });
  if (filas.length > 1) {
    tbody.appendChild(el("tr", { class: "agri-total" }, [
      el("td", {}, "Total"), celda(String(tot.siembras)), celda(String(tot.hechas)), celda(num(tot.ha, 2)),
      ...COSTOS.map(([k]) => tdUsd(filas.reduce((s, g) => s + (g.conceptos[k] || 0), 0))),
      tdUsd(filas.reduce((s, g) => s + g.arr, 0)),
      tdUsd(tot.costo), tot.ha > 0 ? tdUsd(tot.costo / tot.ha, 1) : celda("-"),
      tot.hechas ? tdUsd(tot.ingreso) : celda("-"),
      tot.hechas ? tdUsd(margenTot, 0, "num " + (margenTot >= 0 ? "gdp-pos" : "gdp-neg")) : celda("-"),
      tot.hechas && tot.haHechas > 0 ? tdUsd(margenTot / tot.haHechas, 1, "num " + (margenTot >= 0 ? "gdp-pos" : "gdp-neg")) : celda("-"),
      celda("-"),
    ]));
  }
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

/* ------------------------------ LISTA DE SIEMBRAS ------------------------------ */

function renderTable() {
  const wrap = document.getElementById("agri-table-wrap");
  if (!wrap) return;
  if (items.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [
      el("div", { class: "tag-mark" }, el("span", {}, "GD")),
      el("p", {}, "Todavía no cargaste ninguna siembra."),
    ]));
    return;
  }
  const th = (t, tip) => el("th", tip ? { title: tip } : {}, t);
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    th("Campaña"), th("Cultivo"), th("Chacra"), th("Tenencia"), th("Ha"), th("F. siembra"),
    th("Años", "Años estimados de duración (solo pasturas)"),
    th("Costo", "Costo de la siembra, con el arrendamiento. En pasturas es por año: la implantación repartida en los años de duración"),
    th("Costo/ha"), th("F. cosecha"), th("Kg cosechados"), th("Rinde (kg/ha)"), th("USD/tn"),
    th("Ingreso", "En granos: kg x precio, menos los gastos de venta. En pasturas: el ingreso de un año"),
    th("Margen"), th("Margen/ha"), th("Costo/tn", "Costo dividido las toneladas cosechadas"),
    th("Observaciones"), th("Estado"), th("Usuario"), th(""),
  ])));
  const tbody = el("tbody");
  items.forEach((it) => {
    const c = calc(it);
    const pastura = esPastura(it.cultivo);
    const mClass = c.margen === null ? "" : c.margen >= 0 ? "gdp-pos" : "gdp-neg";
    const obs = [it.observaciones, c.hecho ? it.observacionesCosecha : ""].filter(Boolean).join(" · ");
    tbody.appendChild(el("tr", {}, [
      el("td", {}, it.campania || ""),
      el("td", {}, it.cultivo || ""),
      el("td", {}, it.chacra || "-"),
      el("td", {}, el("span", { class: "badge " + (it.tenencia === "Arrendado" ? "usd" : "ars") }, it.tenencia === "Arrendado" ? "Arrendado" : "Propio")),
      el("td", { class: "num" }, num(it.ha, 2)),
      el("td", {}, fmtDate(it.fechaSiembra)),
      el("td", { class: "num" }, pastura ? num(c.anios, 1) : "-"),
      tdUsd(c.periodo),
      c.costoHa === null ? el("td", { class: "num fc-precio-cab" }, "-") : tdUsd(c.costoHa, 1, "num fc-precio-cab"),
      el("td", {}, it.fechaCosecha && c.hecho ? fmtDate(it.fechaCosecha) : "-"),
      el("td", { class: "num" }, c.hecho && !pastura ? num(it.kgCosecha) : "-"),
      el("td", { class: "num" }, c.rinde === null ? "-" : num(c.rinde)),
      el("td", { class: "num" }, c.hecho && !pastura ? num(it.precioTn, 2) : "-"),
      c.ingreso === null ? el("td", { class: "num" }, "-") : tdUsd(c.ingreso),
      c.margen === null ? el("td", { class: "num" }, "-") : tdUsd(c.margen, 0, "num " + mClass),
      c.margenHa === null ? el("td", { class: "num" }, "-") : tdUsd(c.margenHa, 1, "num " + mClass),
      c.costoTn === null ? el("td", { class: "num" }, "-") : tdUsd(c.costoTn),
      el("td", { style: "white-space:normal; min-width:160px; max-width:300px" }, obs),
      el("td", {}, el("span", { class: "badge " + (c.hecho ? "ars" : "usd") }, c.estado)),
      el("td", {}, [
        el("span", { title: "Cargó la siembra" }, usuarioBadge(it.usuario)),
        c.hecho && it.usuarioCosecha && it.usuarioCosecha !== it.usuario ? " " : null,
        c.hecho && it.usuarioCosecha && it.usuarioCosecha !== it.usuario ? el("span", { title: "Cargó la cosecha" }, usuarioBadge(it.usuarioCosecha)) : null,
      ]),
      el("td", {}, rowActions(it, c.hecho)),
    ]));
  });
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

function rowActions(it, hecho) {
  const wrap = el("div", { class: "row-actions" });
  const pastura = esPastura(it.cultivo);
  const cosBtn = el("button", { class: "btn btn-sm " + (hecho ? "btn-ghost" : "btn-primary"), type: "button", "data-accion": "cosecha" },
    hecho ? (pastura ? "Editar ingreso" : "Editar cosecha") : (pastura ? "Registrar ingreso" : "Registrar cosecha"));
  cosBtn.addEventListener("click", () => openCosecha(it));
  const editBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", "data-accion": "siembra" }, "Editar siembra");
  editBtn.addEventListener("click", () => startEdit(it));
  const delBtn = el("button", { class: "btn btn-danger-ghost btn-sm", type: "button", "data-accion": "borrar" }, "Borrar");
  delBtn.addEventListener("click", async () => {
    if (!confirmar("¿Borrar esta siembra completa (con su cosecha)?")) return;
    try {
      await deleteDocFrom(COL, it.id);
      toast("Siembra borrada");
    } catch (err) {
      toast("No se pudo borrar: " + err.message, true);
    }
  });
  [cosBtn, editBtn, delBtn].forEach((b) => wrap.appendChild(b));
  return wrap;
}
