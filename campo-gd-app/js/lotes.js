import { addDocTo, updateDocIn, deleteDocFrom, listenTo, listenSetting } from "./db.js";
import { fmtDate, todayISO, el, toast, confirmar, CATEGORIAS_HACIENDA, daysBetween } from "./utils.js";
import { getUsuarioActual, usuarioBadge } from "./usuario.js";

// Logo de Campo GD (el trigo con el círculo dorado, el ícono de la app): va en la cabecera de la ficha del lote,
// en pantalla y en la imagen / el PDF. Se carga de entrada para que ya esté listo cuando se toca "Descargar".
const LOGO_URL = new URL("../icon-192.png", import.meta.url).href;
const LOGO = new Image();
LOGO.src = LOGO_URL;

// Un lote se carga en DOS pasos sobre el mismo registro:
//   1) El día que se compra: ID, categoría, cantidad, moneda, fecha, kg y precio de compra.
//   2) Cuando se vende (meses después): fecha, kg totales y precio de venta, desde el
//      botón "Registrar venta" del propio lote. La compra no se vuelve a escribir.
// Los nombres de campo (fechaVenta, kgVenta, precioVenta, ...) no cambian, porque el
// panel Comercialización del Dashboard y los totales de acá dependen de ellos.
//
// Existencias se carga solo: al guardar la compra se crea la Entrada (motivo Compra) en el
// DICOSE de la compra, y al registrar la venta se crea la Salida (motivo Venta) en el DICOSE
// de donde sale. Esos movimientos quedan atados al lote (loteId + loteTipo): si se corrige o
// se borra la compra/venta, se corrige o se borra también el movimiento.
// Se CREAN al cargar la compra o la venta por primera vez. Si se edita una venta vieja que no
// tiene su salida en Existencias, la app pregunta si descontarla ahora (por si ya la cargaron
// a mano, así no se duplica nada).
// La venta tiene su propio casillero "Cabezas vendidas" (cantidadVenta): si se murió alguna del
// lote, se venden menos de las que se compraron. Esa cantidad es la que sale de Existencias.

const COL = "lotes";
const COL_EX = "existencias";
let items = [];
let exItems = []; // movimientos de Existencias (para encontrar los que creó cada lote)
let exListo = Promise.resolve();
let exListoOk = () => {};
let editingId = null; // lote cuya COMPRA se está corrigiendo
let ventaId = null;   // lote al que se le está cargando o corrigiendo la VENTA
let unsub = null;
let unsubEx = null;
let unsubDicoses = null;
let dicosesLista = []; // "Mis DICOSE" (se cargan en Trazabilidad)

const num = (n, dec = 0) => n.toLocaleString("es-AR", { maximumFractionDigits: dec });
const limDicose = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
// Si hay un solo DICOSE en "Mis DICOSE", se ofrece solo
const dicoseUnico = () => (dicosesLista.length === 1 ? limDicose(dicosesLista[0].numero) : "");

/* ------------------------ MOVIMIENTOS EN EXISTENCIAS ------------------------ */

const movDe = (loteId, tipo) => exItems.find((m) => m.loteId === loteId && m.loteTipo === tipo);

// Espera (poco) a que lleguen los movimientos de Existencias, para no pasar por alto uno que ya existe
const esperarExistencias = () => Promise.race([exListo, new Promise((r) => setTimeout(r, 4000))]);

function datosMov(lote, tipo) {
  const compra = tipo === "compra";
  return {
    fecha: (compra ? lote.fechaCompra : lote.fechaVenta) || "",
    categoria: lote.categoria || "",
    movimiento: compra ? "Entrada" : "Salida",
    motivo: compra ? "Compra" : "Venta",
    cantidad: (compra ? lote.cantidad : vendidasDe(lote)) || 0,
    dicose: limDicose(compra ? lote.dicoseCompra : lote.dicoseVenta),
    observaciones: "Lote " + (lote.idLote || "") + " · automático" + (!compra && lote.observacionesVenta ? " · " + lote.observacionesVenta : ""),
    loteId: lote.id,
    loteTipo: tipo,
    loteNombre: lote.idLote || "",
  };
}

// Crea el movimiento de la compra o de la venta del lote
async function crearMov(lote, tipo) {
  await addDocTo(COL_EX, { ...datosMov(lote, tipo), usuario: getUsuarioActual() });
}

// Pone al día los movimientos que ya existen (compra y/o venta) con los datos actuales del lote
async function actualizarMovs(lote) {
  await esperarExistencias();
  for (const tipo of ["compra", "venta"]) {
    const m = movDe(lote.id, tipo);
    if (m) await updateDocIn(COL_EX, m.id, datosMov(lote, tipo));
  }
}

async function borrarMovs(loteId, tipos = ["compra", "venta"]) {
  await esperarExistencias();
  for (const tipo of tipos) {
    for (const m of exItems.filter((x) => x.loteId === loteId && x.loteTipo === tipo)) {
      await deleteDocFrom(COL_EX, m.id);
    }
  }
}

const textoDicose = (d) => (limDicose(d) ? " (DICOSE " + limDicose(d) + ")" : " sin DICOSE");

// Comisión de intermediario (en %). En la compra se SUMA al costo; en la venta se RESTA al ingreso.
// El flete de la compra es un monto total (en la moneda del lote) que también se SUMA al costo del ganado.
// La comisión se calcula sobre los animales (kg x precio), no sobre el flete.
const pct = (v) => Math.min(100, Math.max(0, parseFloat(v) || 0));
const fleteDe = (it) => Math.max(0, parseFloat(it.fleteCompra) || 0);
// Cabezas que se vendieron: las que se cargaron en la venta; si no hay, las que se compraron
// (cantidadVenta vacío o 0 = se vendieron todas las compradas; así, si se corrige la cantidad de la compra, la venta la sigue)
const vendidasDe = (it) => {
  const cv = parseInt(it.cantidadVenta, 10) || 0;
  return cv > 0 ? (it.cantidad > 0 ? Math.min(cv, it.cantidad) : cv) : it.cantidad || 0;
};
const costoDe = (it) => (it.kgCompra || 0) * (it.precioCompra || 0) * (1 + pct(it.comisionCompra) / 100) + fleteDe(it);
const ingresoDe = (it) => (it.kgVenta || 0) * (it.precioVenta || 0) * (1 - pct(it.comisionVenta) / 100);

export function renderLotes(container) {
  cerrarFicha();
  editingId = null;
  ventaId = null;
  container.innerHTML = "";
  container.appendChild(el("div", { class: "page-head" }, [el("h1", {}, "Lotes de Ganado")]));

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Registrar compra"),
      el("p", { style: "margin:0 0 14px; font-size:13px; color:var(--ink-muted)" },
        "Cargá el lote el día que lo comprás. Cuando lo vendas, buscalo en la lista de abajo y tocá \"Registrar venta\": la compra queda guardada y solo completás la venta."),
      buildForm(),
    ])
  );

  container.appendChild(buildVentaPanel());

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Totales"),
      el("div", { class: "stat-grid", id: "lotes-stats" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Lotes cargados"),
      el("div", { class: "table-wrap", id: "lotes-table-wrap" }),
    ])
  );

  if (unsubDicoses) unsubDicoses();
  unsubDicoses = listenSetting("dicoses", (v) => {
    dicosesLista = Array.isArray(v) ? v : [];
    renderDatalistDicose();
    // con un solo DICOSE en la lista, la compra nueva lo trae completo
    const inp = document.getElementById("lote-dicose-compra");
    if (inp && !inp.value && !editingId && dicoseUnico()) inp.value = dicoseUnico();
  });
  if (unsubEx) unsubEx();
  exListo = new Promise((r) => { exListoOk = r; });
  unsubEx = listenTo(COL_EX, (data) => { exItems = data; exListoOk(); });
  if (unsub) unsub();
  unsub = listenTo(COL, (data) => {
    items = data.sort((a, b) => (b.fechaCompra || "").localeCompare(a.fechaCompra || ""));
    // si el lote que se estaba editando ya no existe (lo borró otra persona), cerrar los paneles
    if (ventaId && !items.some((i) => i.id === ventaId)) closeVenta();
    if (editingId && !items.some((i) => i.id === editingId)) cancelEditCompra();
    renderAll();
  });
}

export function unmountLotes() {
  cerrarFicha();
  if (unsub) unsub();
  if (unsubEx) unsubEx();
  if (unsubDicoses) unsubDicoses();
}

// DICOSE que se ofrecen al cargar la compra: los de "Mis DICOSE" (se arman en Trazabilidad)
// más los que ya se usaron en algún lote.
function renderDatalistDicose() {
  const dl = document.getElementById("lote-dl-dicose");
  if (!dl) return;
  const nombres = new Map();
  dicosesLista.forEach((d) => { if (d && d.numero) nombres.set(String(d.numero).trim(), d.nombre || ""); });
  items.forEach((i) => { if (i.dicoseCompra && !nombres.has(i.dicoseCompra)) nombres.set(i.dicoseCompra, ""); });
  dl.innerHTML = "";
  [...nombres.keys()].sort((a, b) => a.localeCompare(b, "es", { numeric: true })).forEach((n) => {
    const o = el("option", { value: n });
    if (nombres.get(n)) o.setAttribute("label", nombres.get(n));
    dl.appendChild(o);
  });
}

/* ---------------------------- PASO 1: COMPRA ---------------------------- */

function buildForm() {
  const form = el("form", { class: "entry-form", id: "lote-form" });
  const fId = fieldInput("ID Lote", "text", "lote-id", "");
  const fCategoria = fieldSelect("Categoría", "lote-categoria", CATEGORIAS_HACIENDA);
  const fCantidad = fieldInput("Cantidad (cab.)", "number", "lote-cantidad", "");
  const fMoneda = fieldSelect("Moneda", "lote-moneda", ["$", "USD"]);
  const fFechaCompra = fieldInput("Fecha compra", "date", "lote-fecha-compra", todayISO());
  const fKgCompra = fieldInput("Kg totales compra", "number", "lote-kg-compra", "");
  fKgCompra.querySelector("input").step = "0.01";
  const fPrecioCompra = fieldInput("Precio compra (x kg)", "number", "lote-precio-compra", "");
  fPrecioCompra.querySelector("input").step = "0.01";
  const fDicose = fieldInput("DICOSE (quién compra)", "text", "lote-dicose-compra", "");
  Object.assign(fDicose.querySelector("input"), { placeholder: "Nº de DICOSE", autocomplete: "off" });
  fDicose.querySelector("input").setAttribute("list", "lote-dl-dicose");
  fDicose.appendChild(el("datalist", { id: "lote-dl-dicose" }));
  fDicose.title = "Número de DICOSE del que compra (el tuyo). Después sirve para cargar las caravanas en Trazabilidad.";
  const fComCompra = fieldInput("Comisión compra (%)", "number", "lote-com-compra", "");
  Object.assign(fComCompra.querySelector("input"), { step: "0.01", min: "0", max: "100", placeholder: "0" });
  const fFlete = fieldInput("Flete compra (total)", "number", "lote-flete-compra", "");
  Object.assign(fFlete.querySelector("input"), { step: "0.01", min: "0", placeholder: "0" });
  fFlete.title = "Monto total del flete, en la moneda del lote. Se suma al costo del ganado.";
  const cancelBtn = el("button", { class: "btn btn-ghost", type: "button", id: "lote-cancel-btn", style: "display:none" }, "Cancelar");
  cancelBtn.addEventListener("click", cancelEditCompra);
  const btnRow = el("div", { class: "field" }, [
    el("label", {}, " "),
    el("div", { style: "display:flex; gap:8px" }, [
      el("button", { class: "btn btn-primary", type: "submit", id: "lote-submit-btn" }, "Guardar compra"),
      cancelBtn,
    ]),
  ]);
  [fId, fCategoria, fCantidad, fMoneda, fFechaCompra, fDicose, fKgCompra, fPrecioCompra, fComCompra, fFlete, btnRow]
    .forEach((f) => form.appendChild(f));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = {
      idLote: document.getElementById("lote-id").value.trim(),
      categoria: document.getElementById("lote-categoria").value,
      cantidad: parseInt(document.getElementById("lote-cantidad").value, 10) || 0,
      moneda: document.getElementById("lote-moneda").value,
      fechaCompra: document.getElementById("lote-fecha-compra").value,
      kgCompra: parseFloat(document.getElementById("lote-kg-compra").value) || 0,
      precioCompra: parseFloat(document.getElementById("lote-precio-compra").value) || 0,
      comisionCompra: pct(document.getElementById("lote-com-compra").value),
      fleteCompra: Math.max(0, parseFloat(document.getElementById("lote-flete-compra").value) || 0),
      dicoseCompra: limDicose(document.getElementById("lote-dicose-compra").value),
    };
    if (!data.idLote || !data.fechaCompra || data.cantidad <= 0 || data.kgCompra <= 0 || data.precioCompra <= 0) {
      toast("Completá ID, fecha, cantidad, kg y precio de la compra", true);
      return;
    }
    let loteGuardado = false;
    try {
      if (editingId) {
        // solo se tocan los datos de compra: la venta (si ya existe) queda como está
        const it = items.find((x) => x.id === editingId);
        await updateDocIn(COL, editingId, data);
        loteGuardado = true;
        // si el lote tiene movimientos en Existencias, se corrigen con los datos nuevos
        if (it) await actualizarMovs({ ...it, ...data });
        toast("Compra actualizada");
        cancelEditCompra();
      } else {
        const nuevo = {
          ...data,
          fechaVenta: "",
          kgVenta: 0,
          precioVenta: 0,
          comisionVenta: 0,
          usuario: getUsuarioActual(),
        };
        const id = await addDocTo(COL, nuevo);
        loteGuardado = true;
        await crearMov({ ...nuevo, id }, "compra");
        toast("Compra guardada y cargada en Existencias" + textoDicose(data.dicoseCompra) + ". Cuando vendas el lote, registrá la venta desde la lista.");
        form.reset();
        document.getElementById("lote-fecha-compra").value = todayISO();
        if (dicoseUnico()) document.getElementById("lote-dicose-compra").value = dicoseUnico();
      }
    } catch (err) {
      toast(loteGuardado
        ? "El lote se guardó, pero no se pudo actualizar Existencias: " + err.message + ". Revisá los movimientos en Existencias."
        : "No se pudo guardar: " + err.message, true);
    }
  });
  return form;
}

function cancelEditCompra() {
  editingId = null;
  const form = document.getElementById("lote-form");
  if (form) {
    form.reset();
    document.getElementById("lote-fecha-compra").value = todayISO();
    if (dicoseUnico()) document.getElementById("lote-dicose-compra").value = dicoseUnico();
    document.getElementById("lote-submit-btn").textContent = "Guardar compra";
    document.getElementById("lote-cancel-btn").style.display = "none";
  }
}

function startEditCompra(it) {
  editingId = it.id;
  document.getElementById("lote-id").value = it.idLote || "";
  document.getElementById("lote-categoria").value = it.categoria || CATEGORIAS_HACIENDA[0];
  document.getElementById("lote-cantidad").value = it.cantidad || "";
  document.getElementById("lote-moneda").value = it.moneda || "$";
  document.getElementById("lote-fecha-compra").value = it.fechaCompra || "";
  document.getElementById("lote-kg-compra").value = it.kgCompra || "";
  document.getElementById("lote-precio-compra").value = it.precioCompra || "";
  document.getElementById("lote-com-compra").value = it.comisionCompra || "";
  document.getElementById("lote-flete-compra").value = it.fleteCompra || "";
  document.getElementById("lote-dicose-compra").value = it.dicoseCompra || "";
  document.getElementById("lote-submit-btn").textContent = "Guardar cambios";
  document.getElementById("lote-cancel-btn").style.display = "";
  document.getElementById("lote-id").scrollIntoView({ behavior: "smooth", block: "center" });
}

/* ----------------------------- PASO 2: VENTA ----------------------------- */

function buildVentaPanel() {
  const panel = el("div", { class: "panel", id: "lote-venta-panel", style: "display:none" });
  panel.appendChild(el("h2", { id: "lote-venta-title" }, "Registrar venta"));
  panel.appendChild(el("p", { id: "lote-venta-resumen", style: "margin:0 0 14px; font-size:13px; color:var(--ink-muted)" }));

  const form = el("form", { class: "entry-form", id: "lote-venta-form" });
  const fFecha = fieldInput("Fecha venta", "date", "lote-v-fecha", todayISO());
  const fCant = fieldInput("Cabezas vendidas", "number", "lote-v-cant", "");
  Object.assign(fCant.querySelector("input"), { step: "1", min: "1" });
  fCant.title = "Cuántas cabezas se vendieron. Si se murió alguna del lote, poné solo las que se vendieron: esas son las que salen de Existencias.";
  const fKg = fieldInput("Kg totales venta", "number", "lote-v-kg", "");
  fKg.querySelector("input").step = "0.01";
  const fPrecio = fieldInput("Precio venta (x kg)", "number", "lote-v-precio", "");
  fPrecio.querySelector("input").step = "0.01";
  const fComVenta = fieldInput("Comisión venta (%)", "number", "lote-v-com", "");
  Object.assign(fComVenta.querySelector("input"), { step: "0.01", min: "0", max: "100", placeholder: "0" });
  const fObsV = fieldInput("Observaciones", "text", "lote-v-obs", "");
  fObsV.classList.add("tz-campo-ancho");
  Object.assign(fObsV.querySelector("input"), { maxLength: 300, placeholder: "Opcional: comprador, guía, lo que quieras anotar de esta venta", autocomplete: "off" });
  const fDicoseV = fieldInput("DICOSE de donde sale", "text", "lote-v-dicose", "");
  Object.assign(fDicoseV.querySelector("input"), { placeholder: "Nº de DICOSE", autocomplete: "off" });
  fDicoseV.querySelector("input").setAttribute("list", "lote-dl-dicose");
  fDicoseV.title = "DICOSE del que sale la hacienda vendida. Con eso se descuenta de ese DICOSE en Existencias.";

  const quitarBtn = el("button", { class: "btn btn-danger-ghost", type: "button", id: "lote-v-quitar", style: "display:none" }, "Quitar venta");
  quitarBtn.addEventListener("click", quitarVenta);
  const cancelBtn = el("button", { class: "btn btn-ghost", type: "button" }, "Cancelar");
  cancelBtn.addEventListener("click", closeVenta);
  const btnRow = el("div", { class: "field" }, [
    el("label", {}, " "),
    el("div", { style: "display:flex; gap:8px; flex-wrap:wrap" }, [
      el("button", { class: "btn btn-primary", type: "submit", id: "lote-v-submit" }, "Guardar venta"),
      cancelBtn,
      quitarBtn,
    ]),
  ]);
  [fFecha, fDicoseV, fCant, fKg, fPrecio, fComVenta, fObsV, btnRow].forEach((f) => form.appendChild(f));
  ["lote-v-fecha", "lote-v-cant", "lote-v-kg", "lote-v-precio", "lote-v-com"].forEach((id) => {
    form.querySelector("#" + id).addEventListener("input", updateVentaPreview);
  });
  panel.appendChild(form);
  panel.appendChild(el("div", { id: "lote-v-preview", style: "margin-top:14px; font-size:13.5px" }));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const it = items.find((i) => i.id === ventaId);
    if (!it) {
      closeVenta();
      toast("Ese lote ya no existe", true);
      return;
    }
    const fechaVenta = document.getElementById("lote-v-fecha").value;
    const kgVenta = parseFloat(document.getElementById("lote-v-kg").value) || 0;
    const precioVenta = parseFloat(document.getElementById("lote-v-precio").value) || 0;
    const comisionVenta = pct(document.getElementById("lote-v-com").value);
    const cantidadVenta = parseInt(document.getElementById("lote-v-cant").value, 10) || 0;
    const observacionesVenta = document.getElementById("lote-v-obs").value.trim().replace(/\s+/g, " ").slice(0, 300);
    if (!fechaVenta || kgVenta <= 0 || precioVenta <= 0) {
      toast("Completá fecha, kg totales y precio de la venta", true);
      return;
    }
    if (cantidadVenta <= 0) {
      toast("Completá las cabezas vendidas", true);
      return;
    }
    if (it.cantidad > 0 && cantidadVenta > it.cantidad) {
      toast("No se pueden vender más cabezas (" + cantidadVenta + ") de las que se compraron (" + it.cantidad + ")", true);
      return;
    }
    if (it.fechaCompra && fechaVenta < it.fechaCompra) {
      toast("La fecha de venta no puede ser anterior a la de compra (" + fmtDate(it.fechaCompra) + ")", true);
      return;
    }
    const dicoseVenta = limDicose(document.getElementById("lote-v-dicose").value);
    const yaVendido = !!it.fechaVenta && it.kgVenta > 0;
    let loteGuardado = false;
    try {
      // se guarda solo si son menos que las compradas; si se vendieron todas queda en 0
      const venta = { fechaVenta, kgVenta, precioVenta, comisionVenta, dicoseVenta, observacionesVenta, cantidadVenta: cantidadVenta === it.cantidad ? 0 : cantidadVenta };
      await updateDocIn(COL, it.id, { ...venta, usuarioVenta: getUsuarioActual() });
      loteGuardado = true;
      const lote = { ...it, ...venta };
      await esperarExistencias();
      let aviso = "";
      if (movDe(it.id, "venta")) {
        await actualizarMovs(lote);
        aviso = " (Existencias al día)";
      } else if (!yaVendido) {
        // venta nueva: se descuenta de Existencias
        await crearMov(lote, "venta");
        aviso = " y descontada de Existencias" + textoDicose(dicoseVenta);
      } else if (confirmar(
        "Esta venta todavía no está descontada de Existencias. ¿Descontar ahora " + cantidadVenta + " cabezas" +
        textoDicose(dicoseVenta) + "?\n\nSi ya la cargaste a mano en Existencias, tocá Cancelar: así no queda duplicada.")) {
        // venta vieja, de antes de que esto fuera automático: solo se descuenta si lo confirmás
        await crearMov(lote, "venta");
        aviso = " y descontada de Existencias" + textoDicose(dicoseVenta);
      }
      toast("Venta registrada en el lote " + (it.idLote || "") + aviso);
      closeVenta();
    } catch (err) {
      toast(loteGuardado
        ? "La venta se guardó, pero no se pudo actualizar Existencias: " + err.message + ". Revisá los movimientos en Existencias."
        : "No se pudo guardar: " + err.message, true);
    }
  });
  return panel;
}

function openVenta(it) {
  ventaId = it.id;
  const yaVendido = !!it.fechaVenta && it.kgVenta > 0;
  const mon = it.moneda || "$";
  document.getElementById("lote-venta-panel").style.display = "";
  document.getElementById("lote-venta-title").textContent =
    (yaVendido ? "Editar venta" : "Registrar venta") + " — lote " + (it.idLote || "");
  document.getElementById("lote-venta-resumen").textContent =
    `Compra: ${it.cantidad || 0} cab. ${it.categoria || ""} el ${fmtDate(it.fechaCompra)} · ` +
    `${num(it.kgCompra || 0, 1)} kg a ${mon} ${num(it.precioCompra || 0, 2)}/kg` +
    (pct(it.comisionCompra) > 0 ? ` + ${num(pct(it.comisionCompra), 2)}% de comisión` : "") +
    (fleteDe(it) > 0 ? ` + flete ${mon} ${num(fleteDe(it))}` : "") +
    ` (costo ${mon} ${num(costoDe(it))}` + (it.cantidad > 0 ? `, ${mon} ${num(costoDe(it) / it.cantidad, 1)} por cabeza` : "") +
    `). La venta se carga en ${mon}, la moneda del lote.`;
  document.getElementById("lote-v-fecha").value = it.fechaVenta || todayISO();
  document.getElementById("lote-v-dicose").value = it.dicoseVenta || it.dicoseCompra || dicoseUnico();
  const cantV = document.getElementById("lote-v-cant");
  cantV.value = vendidasDe(it) || "";
  if (it.cantidad > 0) cantV.max = String(it.cantidad); else cantV.removeAttribute("max");
  document.getElementById("lote-v-kg").value = yaVendido ? it.kgVenta : "";
  document.getElementById("lote-v-precio").value = yaVendido ? it.precioVenta : "";
  document.getElementById("lote-v-com").value = yaVendido && it.comisionVenta ? it.comisionVenta : "";
  document.getElementById("lote-v-obs").value = yaVendido ? it.observacionesVenta || "" : "";
  document.getElementById("lote-v-submit").textContent = yaVendido ? "Guardar cambios" : "Guardar venta";
  document.getElementById("lote-v-quitar").style.display = yaVendido ? "" : "none";
  updateVentaPreview();
  document.getElementById("lote-venta-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  document.getElementById("lote-v-kg").focus({ preventScroll: true });
}

function closeVenta() {
  ventaId = null;
  const panel = document.getElementById("lote-venta-panel");
  if (panel) panel.style.display = "none";
}

async function quitarVenta() {
  const it = items.find((i) => i.id === ventaId);
  if (!it) return;
  await esperarExistencias();
  const conMov = !!movDe(it.id, "venta");
  if (!confirmar("¿Quitar la venta de este lote? Vuelve a quedar \"En campo\" y la compra no se toca." +
    (conMov ? " También se saca la salida que esta venta cargó en Existencias." : ""))) return;
  try {
    await updateDocIn(COL, it.id, { fechaVenta: "", kgVenta: 0, precioVenta: 0, comisionVenta: 0, usuarioVenta: "", dicoseVenta: "", cantidadVenta: 0, observacionesVenta: "" });
    try {
      await borrarMovs(it.id, ["venta"]);
    } catch (err) {
      toast("La venta se quitó, pero no se pudo sacar la salida de Existencias: " + err.message + ". Borrala a mano en Existencias.", true);
      closeVenta();
      return;
    }
    toast("Venta quitada: el lote vuelve a estar en campo" + (conMov ? " y se sacó de Existencias" : ""));
    closeVenta();
  } catch (err) {
    toast("No se pudo quitar: " + err.message, true);
  }
}

// Muestra en vivo cuánto da la venta mientras se escribe
function updateVentaPreview() {
  const box = document.getElementById("lote-v-preview");
  if (!box) return;
  const it = items.find((i) => i.id === ventaId);
  if (!it) { box.textContent = ""; return; }
  const fecha = document.getElementById("lote-v-fecha").value;
  const kg = parseFloat(document.getElementById("lote-v-kg").value) || 0;
  const precio = parseFloat(document.getElementById("lote-v-precio").value) || 0;
  if (!fecha || kg <= 0 || precio <= 0) {
    box.textContent = "Escribí los kg y el precio para ver el resultado.";
    box.style.color = "var(--ink-muted)";
    return;
  }
  const mon = it.moneda || "$";
  const costo = costoDe(it);
  const com = pct(document.getElementById("lote-v-com").value);
  const bruto = kg * precio;
  const ingreso = bruto * (1 - com / 100);
  const margen = ingreso - costo;
  const dias = it.fechaCompra ? daysBetween(it.fechaCompra, fecha) : 0;
  // cabezas vendidas: lo que dice el casillero (si está vacío, las compradas)
  const vend = parseInt(document.getElementById("lote-v-cant").value, 10) || it.cantidad || 0;
  const gdp = dias > 0 && it.cantidad > 0 && vend > 0 ? (kg / vend - (it.kgCompra || 0) / it.cantidad) / dias : null;
  box.style.color = "";
  box.textContent =
    `Ingreso ${mon} ${num(ingreso)}` +
    (vend > 0 ? ` (${mon} ${num(ingreso / vend, 1)} por cabeza vendida)` : "") +
    (com > 0 ? ` (${mon} ${num(bruto)} menos ${num(com, 2)}% de comisión = ${mon} ${num(bruto - ingreso)})` : "") +
    ` · Margen ${mon} ${num(margen)}` +
    (it.cantidad > 0 ? ` (${mon} ${num(margen / it.cantidad)} por cabeza comprada)` : "") +
    ` · ${dias} días en el campo` +
    (gdp !== null ? ` · GDP ${gdp.toFixed(3)} kg/cab/día` : "");
}

/* ------------------------------ FICHA DEL LOTE (botón "Ver") ------------------------------ */
// Un pantallazo prolijo con todos los datos del lote: se ve en pantalla, se baja como imagen (PNG)
// o como PDF, o se copia para pegarla.

let fichaEl = null;

function cerrarFicha() {
  if (fichaEl) fichaEl.remove();
  fichaEl = null;
  document.removeEventListener("keydown", fichaTecla);
  document.body.classList.remove("tz-modal-open", "lf-modal-open");
}
function fichaTecla(e) { if (e.key === "Escape") cerrarFicha(); }

// Todos los datos del lote ya con formato (los usan la ficha en pantalla y la imagen)
function fichaDatos(it) {
  const c = calc(it);
  const mon = it.moneda || "$";
  const din = (n, dec = 0) => mon + " " + num(n, dec);
  const kgCab = (kg, cab) => (cab > 0 ? num(kg / cab, 1) + " kg" : "-");
  const vend = vendidasDe(it);
  const comision = (v) => (pct(v) > 0 ? num(pct(v), 2) + " %" : "-");
  const compra = [
    ["Fecha de compra", it.fechaCompra ? fmtDate(it.fechaCompra) : "-"],
    ["Categoría", it.categoria || "-"],
    ["Cabezas compradas", String(it.cantidad ?? 0)],
    ["DICOSE de compra", it.dicoseCompra || "-"],
    ["Kg totales", num(it.kgCompra || 0, 1) + " kg"],
    ["Kg por cabeza", kgCab(it.kgCompra || 0, it.cantidad)],
    ["Precio por kg", din(it.precioCompra || 0, 2)],
    ["Comisión de compra", comision(it.comisionCompra)],
    ["Flete", fleteDe(it) > 0 ? din(fleteDe(it)) : "-"],
    ["Costo total", din(c.costoTotal || 0)],
    ["Costo por cabeza", c.compraCabeza === null ? "-" : din(c.compraCabeza, 1)],
  ];
  const venta = c.vendido
    ? [
        ["Fecha de venta", fmtDate(it.fechaVenta)],
        ["DICOSE de donde salió", it.dicoseVenta || "-"],
        ["Cabezas vendidas", String(vend) + (vend < (it.cantidad || 0) ? " (de " + it.cantidad + " compradas)" : "")],
        ["Kg totales", num(it.kgVenta || 0, 1) + " kg"],
        ["Kg por cabeza", kgCab(it.kgVenta || 0, vend)],
        ["Precio por kg", din(it.precioVenta || 0, 2)],
        ["Comisión de venta", comision(it.comisionVenta)],
        ["Ingreso total", din(c.ingresoTotal || 0)],
        ["Venta por cabeza", c.ventaCabeza === null ? "-" : din(c.ventaCabeza, 1)],
      ]
    : [["Estado", "Todavía en campo"], ["Días en el campo", c.dias === null ? "-" : String(c.dias)]];
  const kpis = c.vendido
    ? [
        ["Margen total", din(c.margen || 0), (c.margen || 0) < 0],
        ["Margen por cabeza", c.margenCabeza === null ? "-" : din(c.margenCabeza, 1), (c.margenCabeza || 0) < 0],
        ["Días en el campo", c.dias === null ? "-" : String(c.dias), false],
        ["GDP (kg/cab/día)", c.gdp === null ? "-" : c.gdp.toFixed(3), false],
      ]
    : [
        ["Costo total", din(c.costoTotal || 0), false],
        ["Costo por cabeza", c.compraCabeza === null ? "-" : din(c.compraCabeza, 1), false],
        ["Días en el campo", c.dias === null ? "-" : String(c.dias), false],
        ["Kg por cabeza (compra)", kgCab(it.kgCompra || 0, it.cantidad), false],
      ];
  const pie = "Compra cargada por " + (it.usuario || "-") + (c.vendido && it.usuarioVenta ? " · Venta cargada por " + it.usuarioVenta : "");
  return {
    titulo: "Lote " + (it.idLote || ""),
    sub: (it.categoria || "") + " · " + (it.cantidad || 0) + " cabezas",
    estado: c.estado, vendido: c.vendido,
    compra, venta, kpis,
    obs: c.vendido ? it.observacionesVenta || "" : "",
    pie, emitido: fmtDate(todayISO()),
  };
}

// La misma ficha dibujada como imagen (PNG), con el estilo del software
function fichaCanvas(d) {
  const S = 2, W = 960, PAD = 28, GAP = 20;
  const FONT = '"Inter", "Helvetica Neue", Arial, sans-serif';
  const VERDE = "#12362A", DORADO = "#C9A227", GRIS = "#6B7060", TINTA = "#1E2119", LINEA = "#E1DDD0", ROJO = "#B3261E";
  const medidor = document.createElement("canvas").getContext("2d");
  const ancho = (txt, font) => { medidor.font = font; return medidor.measureText(txt).width; };
  const cortar = (txt, font, max) => {
    if (ancho(txt, font) <= max) return txt;
    let t = txt;
    while (t.length > 1 && ancho(t + "…", font) > max) t = t.slice(0, -1);
    return t + "…";
  };
  const envolver = (txt, font, max) => {
    const out = [];
    let linea = "";
    String(txt).split(/\s+/).forEach((w) => {
      const prueba = linea ? linea + " " + w : w;
      if (ancho(prueba, font) > max && linea) { out.push(linea); linea = w; } else linea = prueba;
    });
    if (linea) out.push(linea);
    return out;
  };
  const colW = (W - PAD * 2 - GAP) / 2;
  const ROW = 32, HEAD = 96, SEC = 40, KPI_H = 88;
  const filas = Math.max(d.compra.length, d.venta.length);
  const obsFont = "500 14px " + FONT;
  const obsLineas = d.obs ? envolver(d.obs, obsFont, W - PAD * 2 - 28) : [];
  const obsH = d.obs ? 36 + obsLineas.length * 20 + 10 : 0;
  const bloqueH = SEC + filas * ROW + 8;
  const H = HEAD + 22 + bloqueH + 16 + KPI_H + (d.obs ? 16 + obsH : 0) + 16 + 44;

  const cv = document.createElement("canvas");
  cv.width = W * S;
  cv.height = H * S;
  const ctx = cv.getContext("2d");
  ctx.scale(S, S);
  const rect = (x, y, w, h, r, fill, stroke) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
  };
  const texto = (txt, x, y, font, color, align = "left") => {
    ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "alphabetic";
    ctx.fillText(txt, x, y);
  };

  // fondo
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, W, H);
  // cabecera
  ctx.fillStyle = VERDE;
  ctx.fillRect(0, 0, W, HEAD);
  // logo a la izquierda (si por algo no cargó, la ficha sale igual, sin el logo)
  const logoOk = LOGO.complete && LOGO.naturalWidth > 0;
  const LOGO_T = 76;
  const tx = logoOk ? PAD + LOGO_T + 16 : PAD;
  if (logoOk) {
    const ly = (HEAD - LOGO_T) / 2, lr = 16;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(PAD + lr, ly);
    ctx.arcTo(PAD + LOGO_T, ly, PAD + LOGO_T, ly + LOGO_T, lr);
    ctx.arcTo(PAD + LOGO_T, ly + LOGO_T, PAD, ly + LOGO_T, lr);
    ctx.arcTo(PAD, ly + LOGO_T, PAD, ly, lr);
    ctx.arcTo(PAD, ly, PAD + LOGO_T, ly, lr);
    ctx.closePath();
    ctx.clip();
    // se recorta el margen del ícono (412 de sus 512 px) para que el trigo y el círculo llenen el cuadrito
    const k = LOGO.naturalWidth / 512;
    ctx.drawImage(LOGO, 50 * k, 30 * k, 412 * k, 412 * k, PAD, ly, LOGO_T, LOGO_T);
    ctx.restore();
  }
  texto("CAMPO GD · GESTIÓN", tx, 30, "700 12px " + FONT, "#E8C55C");
  texto(cortar(d.titulo, "800 34px " + FONT, W - tx - PAD - 170), tx, 66, "800 34px " + FONT, "#FFFFFF");
  texto(d.sub, tx, 86, "500 14px " + FONT, "#C9D6CC");
  const estado = d.estado.toUpperCase();
  const ew = ancho(estado, "800 13px " + FONT) + 28;
  rect(W - PAD - ew, 34, ew, 30, 15, d.vendido ? DORADO : "#2E7D32");
  texto(estado, W - PAD - ew / 2, 54, "800 13px " + FONT, d.vendido ? VERDE : "#FFFFFF", "center");

  // dos bloques: compra y venta
  const y0 = HEAD + 22;
  const bloque = (x, titulo, filasB) => {
    rect(x, y0, colW, bloqueH, 12, "#FCFBF8", LINEA);
    texto(titulo.toUpperCase(), x + 16, y0 + 26, "800 13px " + FONT, "#1B5E20");
    ctx.strokeStyle = LINEA; ctx.beginPath(); ctx.moveTo(x + 16, y0 + 34); ctx.lineTo(x + colW - 16, y0 + 34); ctx.stroke();
    filasB.forEach(([k, v], i) => {
      const y = y0 + SEC + i * ROW + 21;
      texto(k, x + 16, y, "500 13px " + FONT, GRIS);
      const maxV = colW - 32 - ancho(k, "500 13px " + FONT) - 12;
      texto(cortar(v, "700 14px " + FONT, maxV), x + colW - 16, y, "700 14px " + FONT, TINTA, "right");
      if (i < filasB.length - 1) {
        ctx.strokeStyle = "#EFEBDD"; ctx.beginPath(); ctx.moveTo(x + 16, y0 + SEC + (i + 1) * ROW); ctx.lineTo(x + colW - 16, y0 + SEC + (i + 1) * ROW); ctx.stroke();
      }
    });
  };
  bloque(PAD, "Compra", d.compra);
  bloque(PAD + colW + GAP, "Venta", d.venta);

  // resultado
  const yk = y0 + bloqueH + 16;
  const kw = (W - PAD * 2 - GAP * 3) / 4;
  d.kpis.forEach(([k, v, neg], i) => {
    const x = PAD + i * (kw + GAP);
    rect(x, yk, kw, KPI_H, 12, neg ? "#FBE9E7" : "#E8F3E7");
    texto(k.toUpperCase(), x + 14, yk + 26, "700 11px " + FONT, neg ? ROJO : "#1B5E20");
    texto(cortar(v, "800 21px " + FONT, kw - 28), x + 14, yk + 60, "800 21px " + FONT, neg ? ROJO : VERDE);
  });

  // observaciones
  let yy = yk + KPI_H + 16;
  if (d.obs) {
    rect(PAD, yy, W - PAD * 2, obsH, 12, "#FFFFFF", LINEA);
    texto("OBSERVACIONES", PAD + 14, yy + 24, "800 11px " + FONT, GRIS);
    obsLineas.forEach((l, i) => texto(l, PAD + 14, yy + 46 + i * 20, obsFont, TINTA));
    yy += obsH + 16;
  }
  // pie
  ctx.strokeStyle = LINEA; ctx.beginPath(); ctx.moveTo(PAD, yy + 4); ctx.lineTo(W - PAD, yy + 4); ctx.stroke();
  texto(cortar(d.pie, "500 12px " + FONT, W - PAD * 2 - 150), PAD, yy + 28, "500 12px " + FONT, GRIS);
  texto("Emitido el " + d.emitido, W - PAD, yy + 28, "500 12px " + FONT, GRIS, "right");
  return cv;
}

function descargarBlob(nombre, blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: nombre });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function descargarImagenFicha(it) {
  const d = fichaDatos(it);
  const cv = fichaCanvas(d);
  const nombre = nombreFicha(it, "png");
  cv.toBlob((blob) => {
    if (!blob) { toast("No se pudo armar la imagen", true); return; }
    descargarBlob(nombre, blob);
    toast("Imagen descargada: " + nombre);
  }, "image/png");
}

// PDF de una página A4 con la ficha (la imagen va adentro), armado a mano: no usa la ventana de
// impresión del navegador, que en algunas ventanas (apps de escritorio) no se abre.
function armarPdf(jpeg, wPx, hPx) {
  const enc = new TextEncoder();
  const pageW = 595.28, pageH = 841.89, margen = 28;
  const w = pageW - margen * 2;
  const h = (w * hPx) / wPx;
  const partes = [];
  const offsets = [];
  let largo = 0;
  const poner = (d) => { const b = typeof d === "string" ? enc.encode(d) : d; partes.push(b); largo += b.length; };
  poner("%PDF-1.4\n%âãÏÓ\n");
  const objeto = (n, cuerpo) => { offsets[n] = largo; poner(n + " 0 obj\n" + cuerpo + "\nendobj\n"); };
  objeto(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objeto(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  objeto(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + pageW + " " + pageH + "] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>");
  offsets[4] = largo;
  poner("4 0 obj\n<< /Type /XObject /Subtype /Image /Width " + wPx + " /Height " + hPx +
    " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n");
  poner(jpeg);
  poner("\nendstream\nendobj\n");
  const contenido = "q " + w.toFixed(2) + " 0 0 " + h.toFixed(2) + " " + margen.toFixed(2) + " " + (pageH - margen - h).toFixed(2) + " cm /Im0 Do Q";
  objeto(5, "<< /Length " + contenido.length + " >>\nstream\n" + contenido + "\nendstream");
  const xref = largo;
  let tabla = "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i++) tabla += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  poner(tabla + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
  const todo = new Uint8Array(largo);
  let pos = 0;
  partes.forEach((b) => { todo.set(b, pos); pos += b.length; });
  return new Blob([todo], { type: "application/pdf" });
}

const nombreFicha = (it, ext) => ("Lote_" + (it.idLote || "sin_id")).replace(/[^\wÁÉÍÓÚáéíóúñÑ-]+/g, "_") + "_" + todayISO() + "." + ext;

async function descargarPdfFicha(it) {
  try {
    const cv = fichaCanvas(fichaDatos(it));
    const blob = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.92));
    if (!blob) throw new Error("no se pudo armar la imagen");
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    const nombre = nombreFicha(it, "pdf");
    descargarBlob(nombre, armarPdf(jpeg, cv.width, cv.height));
    toast("PDF descargado: " + nombre);
  } catch (err) {
    toast("No se pudo armar el PDF: " + err.message, true);
  }
}

// Copia la imagen de la ficha para pegarla (WhatsApp, mail, etc.)
async function copiarImagenFicha(it) {
  try {
    const cv = fichaCanvas(fichaDatos(it));
    const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Imagen copiada: pegala donde quieras (WhatsApp, mail, un documento)");
  } catch (err) {
    toast("No se pudo copiar la imagen: " + err.message + ". Probá con Descargar imagen.", true);
  }
}

function verLote(it) {
  cerrarFicha();
  const d = fichaDatos(it);
  const tabla = (filas) => el("table", { class: "lf-tabla" }, el("tbody", {}, filas.map(([k, v]) =>
    el("tr", {}, [el("th", {}, k), el("td", {}, v)]))));
  const verImg = el("button", { class: "btn btn-primary btn-sm", type: "button", id: "lf-imagen" }, "Descargar imagen");
  verImg.addEventListener("click", () => descargarImagenFicha(it));
  const verPdf = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "lf-pdf" }, "Descargar PDF");
  verPdf.addEventListener("click", () => descargarPdfFicha(it));
  const copiar = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "lf-copiar" }, "Copiar imagen");
  copiar.addEventListener("click", () => copiarImagenFicha(it));
  const cerrar = el("button", { class: "btn btn-ghost btn-sm", type: "button", id: "lf-cerrar", "aria-label": "Cerrar" }, "Cerrar");
  cerrar.addEventListener("click", cerrarFicha);

  const ficha = el("div", { class: "lf-ficha", id: "lote-ficha" }, [
    el("div", { class: "lf-head" }, [
      el("div", { class: "lf-logo", role: "img", "aria-label": "Campo GD" }),
      el("div", { class: "lf-head-txt" }, [el("div", { class: "lf-marca" }, "Campo GD · Gestión"), el("h2", { class: "lf-titulo" }, d.titulo), el("div", { class: "lf-sub" }, d.sub)]),
      el("span", { class: "badge " + (d.vendido ? "ars" : "usd"), id: "lf-estado" }, d.estado),
    ]),
    el("div", { class: "lf-grid" }, [
      el("div", { class: "lf-bloque" }, [el("h3", {}, "Compra"), tabla(d.compra)]),
      el("div", { class: "lf-bloque" }, [el("h3", {}, "Venta"), tabla(d.venta)]),
    ]),
    el("div", { class: "lf-kpis" }, d.kpis.map(([k, v, neg]) =>
      el("div", { class: "lf-kpi" + (neg ? " lf-neg" : "") }, [el("span", {}, k), el("strong", {}, v)]))),
    d.obs ? el("div", { class: "lf-obs" }, [el("span", {}, "Observaciones"), el("p", {}, d.obs)]) : null,
    el("div", { class: "lf-pie" }, [el("span", {}, d.pie), el("span", {}, "Emitido el " + d.emitido)]),
  ]);

  const back = el("div", { class: "tz-modal-back", id: "lote-modal" });
  const card = el("div", { class: "tz-modal lf-modal" }, [
    el("div", { class: "tz-modal-head lf-no-print" }, [el("div", { class: "lf-acc" }, [verImg, verPdf, copiar]), cerrar]),
    ficha,
  ]);
  back.appendChild(card);
  back.addEventListener("mousedown", (e) => { if (e.target === back) cerrarFicha(); });
  document.body.appendChild(back);
  document.body.classList.add("tz-modal-open", "lf-modal-open");
  document.addEventListener("keydown", fichaTecla);
  fichaEl = back;
}

/* --------------------------- CAMPOS AUXILIARES --------------------------- */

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

/* ------------------------------- CÁLCULOS ------------------------------- */

function calc(it) {
  const costoTotal = costoDe(it);
  const vendido = !!it.fechaVenta && it.kgVenta > 0;
  const ingresoTotal = vendido ? ingresoDe(it) : null;
  const margen = vendido ? ingresoTotal - costoTotal : null;
  const margenKg = vendido ? it.kgVenta - it.kgCompra : null;
  const dias = it.fechaCompra ? daysBetween(it.fechaCompra, it.fechaVenta || todayISO()) : null;
  const vend = vendidasDe(it);
  // GDP: kg por cabeza al vender (sobre las vendidas) menos kg por cabeza al comprar (sobre las compradas)
  const gdp = vendido && dias > 0 && it.cantidad > 0 && vend > 0 ? (it.kgVenta / vend - (it.kgCompra || 0) / it.cantidad) / dias : null;
  const margenCabeza = vendido && it.cantidad > 0 ? margen / it.cantidad : null;
  // precio promedio por cabeza = total dividido las cabezas (compradas en la compra, vendidas en la venta)
  const compraCabeza = it.cantidad > 0 ? costoTotal / it.cantidad : null;
  const ventaCabeza = vendido && vend > 0 ? ingresoTotal / vend : null;
  const estado = vendido ? "Vendido" : "En campo";
  return { costoTotal, ingresoTotal, margen, margenKg, dias, gdp, margenCabeza, compraCabeza, ventaCabeza, estado, vendido };
}

function renderAll() {
  renderDatalistDicose();
  renderStats();
  renderTable();
}

function renderStats() {
  const wrap = document.getElementById("lotes-stats");
  if (!wrap) return;
  const vendidos = items.filter((it) => calc(it).vendido);
  const enCampo = items.filter((it) => !calc(it).vendido);
  const cabezasEnCampo = enCampo.reduce((s, it) => s + (it.cantidad || 0), 0);
  const margenArs = vendidos.filter((it) => it.moneda !== "USD").reduce((s, it) => s + calc(it).margen, 0);
  const margenUsd = vendidos.filter((it) => it.moneda === "USD").reduce((s, it) => s + calc(it).margen, 0);
  const gdps = vendidos.map((it) => calc(it).gdp).filter((g) => g !== null && !isNaN(g));
  const gdpProm = gdps.length ? gdps.reduce((s, g) => s + g, 0) / gdps.length : 0;

  const stat = (label, value, neg = false) => el("div", { class: "stat-card" }, [
    el("span", { class: "eyebrow" }, label),
    el("div", { class: "value" + (neg ? " neg" : "") }, value),
  ]);
  wrap.innerHTML = "";
  wrap.appendChild(stat("Lotes en campo", String(enCampo.length)));
  wrap.appendChild(stat("Cabezas en campo", String(cabezasEnCampo)));
  wrap.appendChild(stat("Lotes vendidos", String(vendidos.length)));
  wrap.appendChild(stat("Margen total $", "$ " + num(margenArs), margenArs < 0));
  wrap.appendChild(stat("Margen total USD", "USD " + num(margenUsd), margenUsd < 0));
  wrap.appendChild(stat("GDP promedio (kg/cab/día)", gdpProm.toFixed(3)));
}

function renderTable() {
  const wrap = document.getElementById("lotes-table-wrap");
  if (!wrap) return;
  if (items.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [
      el("div", { class: "tag-mark" }, el("span", {}, "GD")),
      el("p", {}, "Todavía no cargaste ningún lote."),
    ]));
    return;
  }
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    el("th", {}, "ID"), el("th", {}, "Categoría"), el("th", {}, "Cant."), el("th", {}, "Moneda"),
    el("th", {}, "F. compra"), el("th", { title: "DICOSE de quién compra" }, "DICOSE compra"), el("th", {}, "Kg compra"), el("th", {}, "Comisión"),
    el("th", { title: "Flete de la compra (total). Ya está sumado al costo" }, "Flete"), el("th", {}, "Costo"),
    el("th", { title: "Costo total dividido la cantidad de cabezas (incluye la comisión y el flete de la compra)" }, "Compra x cab."),
    el("th", {}, "F. venta"), el("th", {}, "Kg venta"), el("th", {}, "Ingreso"),
    el("th", { title: "Ingreso total dividido las cabezas vendidas (ya sin la comisión de venta)" }, "Venta x cab."),
    el("th", {}, "Margen"), el("th", {}, "Días"), el("th", {}, "GDP"),
    el("th", { title: "Margen dividido las cabezas compradas (si se murió alguna, su costo ya está en el margen)" }, "Margen x cab."),
    el("th", { title: "Lo que anotaste al cargar la venta" }, "Observaciones"), el("th", {}, "Estado"), el("th", {}, "Usuario"), el("th", {}, ""),
  ])));
  const tbody = el("tbody");
  items.forEach((it) => {
    const c = calc(it);
    const margenClass = c.margen === null ? "" : c.margen >= 0 ? "gdp-pos" : "gdp-neg";
    const mostrarUsuarioVenta = c.vendido && it.usuarioVenta && it.usuarioVenta !== it.usuario;
    tbody.appendChild(el("tr", {}, [
      el("td", {}, it.idLote || ""),
      el("td", {}, it.categoria || ""),
      el("td", { class: "num", title: c.vendido && vendidasDe(it) < (it.cantidad || 0) ? "Se compraron " + it.cantidad + " y se vendieron " + vendidasDe(it) : "" },
        String(it.cantidad ?? "") + (c.vendido && vendidasDe(it) < (it.cantidad || 0) ? " (vend. " + vendidasDe(it) + ")" : "")),
      el("td", {}, el("span", { class: "badge " + (it.moneda === "USD" ? "usd" : "ars") }, it.moneda || "$")),
      el("td", {}, fmtDate(it.fechaCompra)),
      el("td", {}, it.dicoseCompra || "-"),
      el("td", { class: "num" }, num(it.kgCompra || 0, 1)),
      el("td", { class: "num" }, comisionTxt(it, c.vendido)),
      el("td", { class: "num", "data-valor": String(fleteDe(it)) }, fleteDe(it) > 0 ? num(fleteDe(it)) : "-"),
      el("td", { class: "num", "data-valor": String(c.costoTotal || 0) }, num(c.costoTotal || 0)),
      el("td", { class: "num fc-precio-cab", "data-valor": c.compraCabeza === null ? "" : String(c.compraCabeza) }, c.compraCabeza === null ? "-" : num(c.compraCabeza, 1)),
      el("td", {}, it.fechaVenta ? fmtDate(it.fechaVenta) : "-"),
      el("td", { class: "num" }, c.vendido ? num(it.kgVenta, 1) : "-"),
      el("td", { class: "num", "data-valor": c.ingresoTotal === null ? "" : String(c.ingresoTotal) }, c.ingresoTotal === null ? "-" : num(c.ingresoTotal)),
      el("td", { class: "num fc-precio-cab", "data-valor": c.ventaCabeza === null ? "" : String(c.ventaCabeza) }, c.ventaCabeza === null ? "-" : num(c.ventaCabeza, 1)),
      el("td", { class: "num " + margenClass, "data-valor": c.margen === null ? "" : String(c.margen) }, c.margen === null ? "-" : num(c.margen)),
      el("td", { class: "num" }, c.dias === null ? "-" : String(c.dias)),
      el("td", { class: "num" }, c.gdp === null ? "-" : c.gdp.toFixed(3)),
      el("td", { class: "num", "data-valor": c.margenCabeza === null ? "" : String(c.margenCabeza) }, c.margenCabeza === null ? "-" : num(c.margenCabeza, 1)),
      el("td", { style: "white-space:normal; min-width:160px; max-width:300px" }, c.vendido ? it.observacionesVenta || "" : ""),
      el("td", {}, el("span", { class: "badge " + (c.vendido ? "ars" : "usd") }, c.estado)),
      el("td", {}, [
        el("span", { title: "Cargó la compra" }, usuarioBadge(it.usuario)),
        mostrarUsuarioVenta ? " " : null,
        mostrarUsuarioVenta ? el("span", { title: "Cargó la venta" }, usuarioBadge(it.usuarioVenta)) : null,
      ]),
      el("td", {}, rowActions(it, c.vendido)),
    ]));
  });
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

// "2% / 3%" = comisión de compra / de venta (con guion si no hubo)
function comisionTxt(it, vendido) {
  const cc = pct(it.comisionCompra), cv = pct(it.comisionVenta);
  if (!cc && !cv) return "-";
  return `${cc ? num(cc, 2) + "%" : "-"} / ${vendido && cv ? num(cv, 2) + "%" : "-"}`;
}

function rowActions(it, vendido) {
  const wrap = el("div", { class: "row-actions" });
  const verBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", "data-accion": "ver", title: "Ver la ficha del lote (imagen o PDF)" }, "Ver");
  verBtn.addEventListener("click", () => verLote(it));
  const ventaBtn = el(
    "button",
    { class: "btn btn-sm " + (vendido ? "btn-ghost" : "btn-primary"), type: "button", "data-accion": "venta" },
    vendido ? "Editar venta" : "Registrar venta"
  );
  ventaBtn.addEventListener("click", () => openVenta(it));
  const editBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", "data-accion": "compra" }, "Editar compra");
  editBtn.addEventListener("click", () => startEditCompra(it));
  const delBtn = el("button", { class: "btn btn-danger-ghost btn-sm", type: "button", "data-accion": "borrar" }, "Borrar");
  delBtn.addEventListener("click", async () => {
    await esperarExistencias();
    const conMov = exItems.some((m) => m.loteId === it.id);
    if (!confirmar("¿Borrar este lote completo (compra y venta)?" +
      (conMov ? " También se borran sus movimientos de Existencias." : ""))) return;
    try {
      await deleteDocFrom(COL, it.id);
    } catch (err) {
      toast("No se pudo borrar: " + err.message, true);
      return;
    }
    try {
      await borrarMovs(it.id);
      toast("Lote borrado" + (conMov ? " y sacado de Existencias" : ""));
    } catch (err) {
      toast("El lote se borró, pero no se pudieron borrar sus movimientos de Existencias: " + err.message + ". Borralos a mano en Existencias.", true);
    }
  });
  wrap.appendChild(verBtn);
  wrap.appendChild(ventaBtn);
  wrap.appendChild(editBtn);
  wrap.appendChild(delBtn);
  return wrap;
}
