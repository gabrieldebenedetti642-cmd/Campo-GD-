import { addDocTo, updateDocIn, deleteDocFrom, listenTo, listenSetting } from "./db.js";
import { fmtDate, todayISO, el, toast, confirmar, CATEGORIAS_HACIENDA, MOTIVOS_EXISTENCIAS, MOTIVO_TRASLADO, normCaravana } from "./utils.js";
import { getUsuarioActual, usuarioBadge } from "./usuario.js";

const COL = "existencias";
const COL_POTREROS = "potreros";
let items = [];
let potreros = [];
let pesadas = [];
let editingId = null;
let editingPotreroId = null;
let unsub = null;
let unsubPotreros = null;
let unsubPesadas = null;
let unsubDicoses = null;
let unsubAnimales = null;
let animales = []; // los animales de Trazabilidad: sirven para dar de baja la caravana de una muerte
let dicosesLista = []; // "Mis DICOSE" (se arman en Trazabilidad)

// DICOSE sin espacios de más ("  123   456 " -> "123 456")
const lim = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
const signo = (i) => (i.movimiento === "Entrada" ? 1 : i.movimiento === "Salida" ? -1 : 0) * (i.cantidad || 0);
// La otra mitad de un traslado (la salida de una entrada o al revés)
const parDe = (it) => (it.trasladoId ? items.find((x) => x.trasladoId === it.trasladoId && x.id !== it.id) || null : null);

/* ------------------- muerte con caravana: da de baja el animal en Trazabilidad ------------------- */

const MOTIVO_MUERTE = "Muerte";
const estadoAnimal = (a) => a.estado || "En campo";

// Qué animal es el que escribió: se busca por caravana o por VID, sin espacios y en mayúsculas
function resolverCaravana(texto) {
  const t = normCaravana(texto);
  const hallados = animales.filter((a) => normCaravana(a.caravana) === t || (a.caravanaVisual && normCaravana(a.caravanaVisual) === t));
  if (!hallados.length) return { error: "No encuentro la caravana " + lim(texto) + " en Trazabilidad. Revisá el número, o dejá el casillero vacío si el animal no está identificado." };
  const enCampo = hallados.filter((a) => estadoAnimal(a) === "En campo");
  if (enCampo.length === 1) return { animal: enCampo[0] };
  if (enCampo.length > 1) return { error: "Hay más de un animal en campo con ese número: escribí la caravana completa." };
  return { error: "La caravana " + hallados[0].caravana + " ya figura como " + estadoAnimal(hallados[0]).toLowerCase() + " en Trazabilidad." };
}

// Misma baja que "Registrar muerte" en Trazabilidad, con el aviso de que vino de Existencias
async function darDeBajaAnimal(a, fecha, obs) {
  const detalle = [obs, "cargada en Existencias"].filter(Boolean).join(" · ");
  const historial = [...(a.historial || []), { fecha, usuario: getUsuarioActual(), tipo: "Muerte", desde: lim(a.dicoseActual), hacia: "", detalle }];
  await updateDocIn("animales", a.id, { estado: "Muerto", fechaSalida: fecha, causaMuerte: obs || "", historial });
}

// Si se borra el movimiento, el animal vuelve a "En campo" (solo si sigue figurando muerto por ese movimiento)
async function devolverAnimal(it) {
  const a = animales.find((x) => x.id === it.animalId);
  if (!a || estadoAnimal(a) !== "Muerto") return { salteado: true };
  if (animales.some((x) => x.id !== a.id && estadoAnimal(x) === "En campo" && normCaravana(x.caravana) === normCaravana(a.caravana))) {
    return { aviso: "La caravana " + a.caravana + " sigue como muerta porque ya hay otro animal en campo con ese número. Corregila en Trazabilidad." };
  }
  const historial = [...(a.historial || []), { fecha: todayISO(), tipo: "Corrección", desde: "", hacia: lim(a.dicoseActual), detalle: "Se deshizo la baja (muerte): se borró el movimiento de Existencias", usuario: getUsuarioActual() }];
  await updateDocIn("animales", a.id, { estado: "En campo", fechaSalida: "", destino: "", dicoseDestino: "", guiaSalida: "", pesoSalida: 0, causaMuerte: "", historial });
  return { ok: true };
}

// Ofrece las caravanas en campo que se parecen a lo que se escribe (máximo 30)
function sugerirCaravanas() {
  const dl = document.getElementById("ex-dl-caravana");
  const inp = document.getElementById("ex-caravana");
  if (!dl || !inp) return;
  const t = normCaravana(inp.value);
  dl.innerHTML = "";
  if (t.length < 2) return;
  animales
    .filter((a) => estadoAnimal(a) === "En campo" && (normCaravana(a.caravana).includes(t) || normCaravana(a.caravanaVisual).includes(t)))
    .slice(0, 30)
    .forEach((a) => {
      const o = el("option", { value: a.caravana });
      o.setAttribute("label", [a.caravanaVisual ? "VID " + a.caravanaVisual : "", a.categoria, lim(a.dicoseActual) ? "DICOSE " + lim(a.dicoseActual) : ""].filter(Boolean).join(" · "));
      dl.appendChild(o);
    });
}

// Debajo del casillero: qué animal es y qué va a pasar. Al elegir la caravana se completan categoría, DICOSE y cantidad.
function actualizarNotaCaravana(completar = false) {
  const inp = document.getElementById("ex-caravana");
  const nota = document.getElementById("ex-caravana-nota");
  if (!inp || !nota) return;
  const texto = lim(inp.value);
  nota.style.color = "";
  nota.style.display = document.getElementById("ex-motivo").value === MOTIVO_MUERTE ? "" : "none";
  if (!texto) { nota.textContent = "Si la ponés, ese animal se da de baja en Trazabilidad al guardar."; return; }
  const r = resolverCaravana(texto);
  if (r.error) { nota.textContent = r.error; nota.style.color = "var(--red)"; return; }
  const a = r.animal;
  nota.textContent = [a.categoria, lim(a.dicoseActual) ? "DICOSE " + lim(a.dicoseActual) : "", "se da de baja en Trazabilidad al guardar"].filter(Boolean).join(" · ");
  if (completar) {
    if (CATEGORIAS_HACIENDA.includes(a.categoria)) document.getElementById("ex-categoria").value = a.categoria;
    if (lim(a.dicoseActual)) document.getElementById("ex-dicose").value = lim(a.dicoseActual);
    document.getElementById("ex-cantidad").value = 1;
  }
}

export function renderExistencias(container) {
  container.innerHTML = "";
  container.appendChild(el("div", { class: "page-head" }, [el("h1", {}, "Existencias")]));

  container.appendChild(el("div", { class: "panel" }, [el("h2", {}, "Cargar movimiento"), buildForm()]));

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Stock actual por categoría"),
      el("div", { class: "table-wrap", id: "existencias-stock" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Stock por DICOSE"),
      el("p", { class: "sub", style: "margin:0 0 10px" },
        "Cabezas en cada DICOSE según los movimientos cargados. Para compararlo con las caravanas, mirá \"Hacienda por DICOSE\" en Trazabilidad."),
      el("div", { class: "table-wrap", id: "existencias-dicose" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Potreros y hectáreas"),
      buildPotreroForm(),
      el("div", { class: "table-wrap", id: "potreros-table-wrap", style: "margin-top:14px" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Carga animal"),
      el("div", { class: "stat-grid", id: "carga-animal-stats" }),
    ])
  );

  container.appendChild(
    el("div", { class: "panel" }, [
      el("h2", {}, "Movimientos cargados"),
      el("div", { class: "table-wrap", id: "existencias-table-wrap" }),
    ])
  );

  if (unsub) unsub();
  if (unsubPotreros) unsubPotreros();
  if (unsubPesadas) unsubPesadas();
  if (unsubDicoses) unsubDicoses();
  if (unsubAnimales) unsubAnimales();

  unsubAnimales = listenTo("animales", (data) => {
    animales = data;
    actualizarNotaCaravana();
  });
  unsubDicoses = listenSetting("dicoses", (v) => {
    dicosesLista = Array.isArray(v) ? v : [];
    renderDatalistDicose();
    renderStockDicose();
    // con un solo DICOSE en la lista se completa solo al cargar un movimiento nuevo
    const inp = document.getElementById("ex-dicose");
    if (inp && !inp.value && !editingId && dicosesLista.length === 1) inp.value = lim(dicosesLista[0].numero);
  });
  unsub = listenTo(COL, (data) => {
    items = data.sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));
    renderDatalistDicose();
    renderStockDicose();
    renderStock();
    renderTable();
    renderCargaAnimal();
  });
  unsubPotreros = listenTo(COL_POTREROS, (data) => {
    potreros = data.sort((a, b) => (a.nombre || "").localeCompare(b.nombre || ""));
    renderPotreros();
    renderCargaAnimal();
  });
  unsubPesadas = listenTo("pesadas", (data) => {
    pesadas = data;
    renderCargaAnimal();
  });
}

export function unmountExistencias() {
  if (unsub) unsub();
  if (unsubPotreros) unsubPotreros();
  if (unsubPesadas) unsubPesadas();
  if (unsubDicoses) unsubDicoses();
  if (unsubAnimales) unsubAnimales();
}

// Sugerencias de DICOSE: los de "Mis DICOSE" más los que ya se usaron en algún movimiento
function renderDatalistDicose() {
  const dl = document.getElementById("ex-dl-dicose");
  if (!dl) return;
  const nombres = new Map();
  dicosesLista.forEach((d) => { if (d && lim(d.numero)) nombres.set(lim(d.numero), d.nombre || ""); });
  items.forEach((i) => { if (lim(i.dicose) && !nombres.has(lim(i.dicose))) nombres.set(lim(i.dicose), ""); });
  dl.innerHTML = "";
  [...nombres.keys()].sort((a, b) => a.localeCompare(b, "es", { numeric: true })).forEach((n) => {
    const o = el("option", { value: n });
    if (nombres.get(n)) o.setAttribute("label", nombres.get(n));
    dl.appendChild(o);
  });
}

// En un traslado no se elige Entrada/Salida: se pide DICOSE de origen y de destino
function actualizarModoTraslado() {
  const tras = document.getElementById("ex-motivo").value === MOTIVO_TRASLADO;
  document.getElementById("ex-movimiento").closest(".field").style.display = tras ? "none" : "";
  document.getElementById("ex-dicose-destino").closest(".field").style.display = tras ? "" : "none";
  const lbl = document.querySelector('label[for="ex-dicose"]');
  if (lbl) lbl.textContent = tras ? "DICOSE de origen" : "DICOSE";
  // el casillero de la caravana solo aparece en una muerte
  const muerte = document.getElementById("ex-motivo").value === MOTIVO_MUERTE;
  document.getElementById("ex-caravana").closest(".field").style.display = muerte ? "" : "none";
  if (!muerte) document.getElementById("ex-caravana").value = "";
  actualizarNotaCaravana();
}

function limpiarForm(form) {
  form.reset();
  document.getElementById("ex-fecha").value = todayISO();
  actualizarModoTraslado();
  if (dicosesLista.length === 1) document.getElementById("ex-dicose").value = lim(dicosesLista[0].numero);
}

function nuevoTrasladoId() {
  return "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function buildForm() {
  const form = el("form", { class: "entry-form", id: "ex-form" });
  const fFecha = fieldInput("Fecha", "date", "ex-fecha", todayISO());
  const fCategoria = fieldSelect("Categoría", "ex-categoria", CATEGORIAS_HACIENDA);
  const fMovimiento = fieldSelect("Movimiento", "ex-movimiento", ["Entrada", "Salida"]);
  const fMotivo = fieldSelect("Motivo", "ex-motivo", MOTIVOS_EXISTENCIAS);
  const fDicose = fieldInput("DICOSE", "text", "ex-dicose", "");
  const fDestino = fieldInput("DICOSE de destino", "text", "ex-dicose-destino", "");
  [fDicose, fDestino].forEach((f) => {
    const inp = f.querySelector("input");
    inp.setAttribute("list", "ex-dl-dicose");
    inp.setAttribute("autocomplete", "off");
    inp.placeholder = "Nº de DICOSE";
  });
  fDicose.appendChild(el("datalist", { id: "ex-dl-dicose" }));
  fDestino.style.display = "none";
  const fCaravana = fieldInput("Caravana (opcional)", "text", "ex-caravana", "");
  {
    const inp = fCaravana.querySelector("input");
    inp.setAttribute("list", "ex-dl-caravana");
    inp.setAttribute("autocomplete", "off");
    inp.placeholder = "Caravana o VID (opcional)";
    fCaravana.appendChild(el("datalist", { id: "ex-dl-caravana" }));
    fCaravana.style.display = "none";
    inp.addEventListener("input", () => { sugerirCaravanas(); actualizarNotaCaravana(); });
    inp.addEventListener("change", () => actualizarNotaCaravana(true));
  }
  const fCantidad = fieldInput("Cantidad", "number", "ex-cantidad", "");
  const fObs = fieldInput("Observaciones", "text", "ex-obs", "");
  const btnRow = el("div", { class: "field" }, [
    el("label", {}, "\u00A0"),
    el("button", { class: "btn btn-primary", type: "submit", id: "ex-submit-btn" }, "Guardar"),
  ]);
  [fFecha, fCategoria, fMovimiento, fMotivo, fCaravana, fDicose, fDestino, fCantidad, fObs, btnRow].forEach((f) => form.appendChild(f));
  // qué animal es y qué va a pasar: una fila entera, debajo del botón, para no desacomodar el formulario
  form.appendChild(el("div", { id: "ex-caravana-nota", style: "grid-column:1/-1; display:none; font-size:13px; color:var(--ink-muted)" }));
  fMotivo.querySelector("select").addEventListener("change", () => {
    // una muerte siempre es una salida
    if (document.getElementById("ex-motivo").value === MOTIVO_MUERTE) document.getElementById("ex-movimiento").value = "Salida";
    actualizarModoTraslado();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const motivo = document.getElementById("ex-motivo").value;
    const base = {
      fecha: document.getElementById("ex-fecha").value,
      categoria: document.getElementById("ex-categoria").value,
      motivo,
      cantidad: parseInt(document.getElementById("ex-cantidad").value, 10) || 0,
      observaciones: document.getElementById("ex-obs").value.trim(),
      usuario: getUsuarioActual(),
    };
    const dicose = lim(document.getElementById("ex-dicose").value);
    const textoCaravana = motivo === MOTIVO_MUERTE ? lim(document.getElementById("ex-caravana").value) : "";
    if (textoCaravana) base.cantidad = 1; // una caravana es un animal
    if (!base.fecha || !base.cantidad) {
      toast("Completá al menos fecha y cantidad", true);
      return;
    }
    // muerte con caravana: se busca el animal en Trazabilidad antes de guardar nada
    let animal = null;
    if (textoCaravana) {
      const r = resolverCaravana(textoCaravana);
      if (r.error) { toast(r.error, true); return; }
      animal = r.animal;
      if (document.getElementById("ex-movimiento").value !== "Salida") { toast("Una muerte es una Salida", true); return; }
      if (animal.fechaIngreso && base.fecha < animal.fechaIngreso) {
        toast(`La fecha no puede ser anterior al ingreso de ${animal.caravana} (${fmtDate(animal.fechaIngreso)})`, true);
        return;
      }
      if (CATEGORIAS_HACIENDA.includes(animal.categoria)) base.categoria = animal.categoria;
    }
    const cur = editingId ? items.find((x) => x.id === editingId) : null;
    try {
      if (motivo === MOTIVO_TRASLADO) {
        // un traslado se guarda como dos movimientos: salida del origen y entrada al destino
        const destino = lim(document.getElementById("ex-dicose-destino").value);
        if (!dicose || !destino) { toast("En un traslado completá el DICOSE de origen y el de destino", true); return; }
        if (dicose === destino) { toast("El origen y el destino son el mismo DICOSE", true); return; }
        const tid = (cur && cur.trasladoId) || nuevoTrasladoId();
        const mitades = {
          Salida: { ...base, movimiento: "Salida", dicose, trasladoId: tid },
          Entrada: { ...base, movimiento: "Entrada", dicose: destino, trasladoId: tid },
        };
        const docs = { Salida: null, Entrada: null };
        if (cur) docs[cur.movimiento === "Salida" ? "Salida" : "Entrada"] = cur;
        const par = cur ? parDe(cur) : null;
        if (par) docs[par.movimiento === "Salida" ? "Salida" : "Entrada"] = par;
        for (const k of ["Salida", "Entrada"]) {
          if (docs[k]) await updateDocIn(COL, docs[k].id, mitades[k]);
          else await addDocTo(COL, mitades[k]);
        }
        toast(editingId ? "Traslado actualizado" : "Traslado guardado");
      } else {
        if (cur && cur.trasladoId) {
          toast("Este movimiento es parte de un traslado. Para cambiarlo, borrá el traslado y cargá el movimiento de nuevo.", true);
          return;
        }
        const data = { ...base, movimiento: document.getElementById("ex-movimiento").value, dicose };
        if (animal) {
          // el movimiento queda en el DICOSE donde estaba el animal y atado a él (caravana + animalId)
          if (lim(animal.dicoseActual)) data.dicose = lim(animal.dicoseActual);
          data.caravana = animal.caravana;
          data.animalId = animal.id;
        }
        if (editingId) await updateDocIn(COL, editingId, data);
        else await addDocTo(COL, data);
        if (animal) {
          try {
            await darDeBajaAnimal(animal, base.fecha, base.observaciones);
            toast("Muerte guardada y caravana " + animal.caravana + " dada de baja en Trazabilidad");
          } catch (err) {
            toast("El movimiento se guardó, pero no se pudo dar de baja la caravana " + animal.caravana + ": " + err.message + ". Hacelo en Trazabilidad con \"Registrar muerte\".", true);
          }
        } else {
          toast(editingId ? "Movimiento actualizado" : "Movimiento guardado");
        }
      }
      editingId = null;
      document.getElementById("ex-submit-btn").textContent = "Guardar";
      limpiarForm(form);
    } catch (err) {
      toast("No se pudo guardar: " + err.message, true);
    }
  });
  return form;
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

function buildPotreroForm() {
  const form = el("form", { class: "entry-form", id: "pot-form" });
  const fNombre = fieldInput("Potrero", "text", "pot-nombre", "");
  const fHa = fieldInput("Hectáreas", "number", "pot-ha", "");
  fHa.querySelector("input").step = "0.1";
  const btnRow = el("div", { class: "field" }, [
    el("label", {}, "\u00A0"),
    el("button", { class: "btn btn-primary", type: "submit", id: "pot-submit-btn" }, "Guardar"),
  ]);
  [fNombre, fHa, btnRow].forEach((f) => form.appendChild(f));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = {
      nombre: document.getElementById("pot-nombre").value.trim(),
      hectareas: parseFloat(document.getElementById("pot-ha").value) || 0,
    };
    if (!data.nombre) {
      toast("Completá el nombre del potrero", true);
      return;
    }
    try {
      if (editingPotreroId) {
        await updateDocIn(COL_POTREROS, editingPotreroId, data);
        toast("Potrero actualizado");
        editingPotreroId = null;
        document.getElementById("pot-submit-btn").textContent = "Guardar";
      } else {
        await addDocTo(COL_POTREROS, data);
        toast("Potrero guardado");
      }
      form.reset();
    } catch (err) {
      toast("No se pudo guardar: " + err.message, true);
    }
  });
  return form;
}

function renderPotreros() {
  const wrap = document.getElementById("potreros-table-wrap");
  if (!wrap) return;
  if (potreros.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [el("p", {}, "Todavía no cargaste ningún potrero.")]));
    return;
  }
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [el("th", {}, "Potrero"), el("th", {}, "Hectáreas"), el("th", {}, "")])));
  const tbody = el("tbody");
  let total = 0;
  potreros.forEach((p) => {
    total += p.hectareas || 0;
    tbody.appendChild(el("tr", {}, [
      el("td", {}, p.nombre || ""),
      el("td", { class: "num" }, (p.hectareas ?? 0).toFixed(1)),
      el("td", {}, potreroActions(p)),
    ]));
  });
  tbody.appendChild(el("tr", { style: "font-weight:700;background:#F2F0E7" }, [
    el("td", {}, "TOTAL"), el("td", { class: "num" }, total.toFixed(1)), el("td", {}),
  ]));
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

function potreroActions(p) {
  const wrap = el("div", { class: "row-actions" });
  const editBtn = el("button", { class: "btn btn-ghost btn-sm" }, "Editar");
  editBtn.addEventListener("click", () => {
    editingPotreroId = p.id;
    document.getElementById("pot-nombre").value = p.nombre || "";
    document.getElementById("pot-ha").value = p.hectareas || "";
    document.getElementById("pot-submit-btn").textContent = "Guardar cambios";
  });
  const delBtn = el("button", { class: "btn btn-danger-ghost btn-sm" }, "Borrar");
  delBtn.addEventListener("click", async () => {
    if (!confirmar("¿Borrar este potrero?")) return;
    try {
      await deleteDocFrom(COL_POTREROS, p.id);
      toast("Potrero borrado");
    } catch (err) {
      toast("No se pudo borrar: " + err.message, true);
    }
  });
  wrap.appendChild(editBtn);
  wrap.appendChild(delBtn);
  return wrap;
}

function renderCargaAnimal() {
  const wrap = document.getElementById("carga-animal-stats");
  if (!wrap) return;
  const stockTotal = CATEGORIAS_HACIENDA.reduce((sum, cat) => {
    const deCat = items.filter((i) => i.categoria === cat);
    const entradas = deCat.filter((i) => i.movimiento === "Entrada").reduce((s, i) => s + (i.cantidad || 0), 0);
    const salidas = deCat.filter((i) => i.movimiento === "Salida").reduce((s, i) => s + (i.cantidad || 0), 0);
    return sum + (entradas - salidas);
  }, 0);
  const haTotal = potreros.reduce((s, p) => s + (p.hectareas || 0), 0);
  const pesos = pesadas.map((p) => p.peso).filter((p) => typeof p === "number");
  const pesoProm = pesos.length ? pesos.reduce((s, p) => s + p, 0) / pesos.length : 0;
  const cargaAnimal = haTotal > 0 ? stockTotal / haTotal : 0;
  const kgVivoHa = haTotal > 0 ? (stockTotal * pesoProm) / haTotal : 0;

  const stat = (label, value) => el("div", { class: "stat-card" }, [
    el("span", { class: "eyebrow" }, label),
    el("div", { class: "value" }, value),
  ]);
  wrap.innerHTML = "";
  wrap.appendChild(stat("Stock total (cabezas)", String(stockTotal)));
  wrap.appendChild(stat("Hectáreas totales", haTotal.toFixed(1)));
  wrap.appendChild(stat("Carga animal (cab/ha)", cargaAnimal.toFixed(2)));
  wrap.appendChild(stat("Peso promedio general (kg)", pesoProm.toFixed(1)));
  wrap.appendChild(stat("Kg vivo estimado/ha", kgVivoHa.toFixed(0)));
  wrap.appendChild(el("div", { class: "sub", style: "grid-column:1/-1;margin-top:4px" },
    "Estimación: aplica el peso promedio general a todo el stock, no reemplaza un pesaje real por categoría."));
}

function renderStock() {
  const wrap = document.getElementById("existencias-stock");
  if (!wrap) return;
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    el("th", {}, "Categoría"), el("th", {}, "Stock actual"), el("th", {}, "Mortandad"),
    el("th", {}, "Ventas"), el("th", {}, "Compras"),
  ])));
  const tbody = el("tbody");
  let totStock = 0, totMort = 0, totVentas = 0, totCompras = 0;
  CATEGORIAS_HACIENDA.forEach((cat) => {
    const deCat = items.filter((i) => i.categoria === cat);
    const entradas = deCat.filter((i) => i.movimiento === "Entrada").reduce((s, i) => s + (i.cantidad || 0), 0);
    const salidas = deCat.filter((i) => i.movimiento === "Salida").reduce((s, i) => s + (i.cantidad || 0), 0);
    const stock = entradas - salidas;
    const mortandad = deCat.filter((i) => i.movimiento === "Salida" && i.motivo === "Muerte").reduce((s, i) => s + (i.cantidad || 0), 0);
    const ventas = deCat.filter((i) => i.movimiento === "Salida" && i.motivo === "Venta").reduce((s, i) => s + (i.cantidad || 0), 0);
    const compras = deCat.filter((i) => i.movimiento === "Entrada" && i.motivo === "Compra").reduce((s, i) => s + (i.cantidad || 0), 0);
    totStock += stock; totMort += mortandad; totVentas += ventas; totCompras += compras;
    tbody.appendChild(el("tr", {}, [
      el("td", {}, cat),
      el("td", { class: "num" }, String(stock)),
      el("td", { class: "num" }, String(mortandad)),
      el("td", { class: "num" }, String(ventas)),
      el("td", { class: "num" }, String(compras)),
    ]));
  });
  tbody.appendChild(el("tr", { style: "font-weight:700;background:#F2F0E7" }, [
    el("td", {}, "TOTAL"),
    el("td", { class: "num" }, String(totStock)),
    el("td", { class: "num" }, String(totMort)),
    el("td", { class: "num" }, String(totVentas)),
    el("td", { class: "num" }, String(totCompras)),
  ]));
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

// Qué se muestra en la columna DICOSE de un movimiento
function dicoseTexto(it) {
  const d = lim(it.dicose);
  if (!d) return "-";
  if (it.motivo === MOTIVO_TRASLADO) return (it.movimiento === "Salida" ? "desde " : "hacia ") + d;
  return d;
}

// Stock de cada DICOSE por categoría: entradas menos salidas de los movimientos que lo nombran
function renderStockDicose() {
  const wrap = document.getElementById("existencias-dicose");
  if (!wrap) return;
  if (!items.some((i) => lim(i.dicose))) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [el("p", {},
      "Todavía no cargaste movimientos con DICOSE. Elegí el DICOSE al cargar cada movimiento; los que ya estaban quedan como \"Sin DICOSE\" hasta que los edites.")]));
    return;
  }
  const nombres = new Map();
  dicosesLista.forEach((d) => { if (d && lim(d.numero)) nombres.set(lim(d.numero), d.nombre || ""); });
  const set = new Set(nombres.keys());
  items.forEach((i) => { if (lim(i.dicose)) set.add(lim(i.dicose)); });
  const filas = [...set].sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
  const haySin = items.some((i) => !lim(i.dicose));
  const cats = CATEGORIAS_HACIENDA.filter((c) => items.some((i) => i.categoria === c));
  const cuenta = (d, c) => items.filter((i) => lim(i.dicose) === d && (c === null || i.categoria === c)).reduce((s, i) => s + signo(i), 0);
  const celda = (n) => el("td", { class: "num" + (n < 0 ? " gdp-neg" : "") }, n === 0 ? "·" : String(n));

  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    el("th", {}, "DICOSE"), el("th", {}, "Nombre"),
    ...cats.map((c) => el("th", { class: "num" }, c)), el("th", { class: "num" }, "Total"),
  ])));
  const tbody = el("tbody");
  let negativo = false;
  const fila = (d, etiqueta, nombre, sin) => {
    const tr = el("tr", { class: sin ? "tz-sin" : "" }, [el("td", {}, el("strong", {}, etiqueta)), el("td", {}, nombre || "")]);
    cats.forEach((c) => { const n = cuenta(d, c); if (n < 0) negativo = true; tr.appendChild(celda(n)); });
    const t = cuenta(d, null);
    if (t < 0) negativo = true;
    const tc = celda(t);
    tc.style.fontWeight = "700";
    tr.appendChild(tc);
    tbody.appendChild(tr);
  };
  filas.forEach((d) => fila(d, d, nombres.get(d), false));
  if (haySin) fila("", "Sin DICOSE", "movimientos viejos", true);
  const tot = el("tr", { class: "tz-total" }, [el("td", {}, "TOTAL"), el("td", {})]);
  cats.forEach((c) => tot.appendChild(el("td", { class: "num" }, String(items.filter((i) => i.categoria === c).reduce((s, i) => s + signo(i), 0)))));
  tot.appendChild(el("td", { class: "num" }, String(items.reduce((s, i) => s + signo(i), 0))));
  tbody.appendChild(tot);
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
  if (negativo) wrap.appendChild(el("p", { class: "sub", style: "margin-top:8px" },
    "Hay números negativos: a ese DICOSE le falta una entrada (por ejemplo la compra o el traslado que lo trajo)." +
    (haySin ? " Los movimientos viejos sin DICOSE se arreglan con \"Editar\"." : "")));
}

function renderTable() {
  const wrap = document.getElementById("existencias-table-wrap");
  if (!wrap) return;
  if (items.length === 0) {
    wrap.innerHTML = "";
    wrap.appendChild(el("div", { class: "empty-state" }, [
      el("div", { class: "tag-mark" }, el("span", {}, "GD")),
      el("p", {}, "Todavía no cargaste ningún movimiento."),
    ]));
    return;
  }
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    el("th", {}, "Fecha"), el("th", {}, "Categoría"), el("th", {}, "Mov."), el("th", {}, "Motivo"), el("th", {}, "DICOSE"),
    el("th", {}, "Cant."), el("th", {}, "Obs."), el("th", {}, "Usuario"), el("th", {}, ""),
  ])));
  const tbody = el("tbody");
  items.forEach((it) => {
    tbody.appendChild(el("tr", {}, [
      el("td", {}, fmtDate(it.fecha)),
      el("td", {}, it.categoria || ""),
      el("td", {}, el("span", { class: "badge " + (it.movimiento === "Entrada" ? "ars" : "usd") }, it.movimiento || "")),
      el("td", {}, it.motivo || ""),
      el("td", {}, dicoseTexto(it)),
      el("td", { class: "num" }, String(it.cantidad ?? "")),
      el("td", {}, [it.caravana ? el("strong", {}, "Caravana " + it.caravana + (it.observaciones ? " · " : "")) : null, it.observaciones || ""]),
      el("td", {}, usuarioBadge(it.usuario)),
      el("td", {}, rowActions(it)),
    ]));
  });
  table.appendChild(tbody);
  wrap.innerHTML = "";
  wrap.appendChild(table);
}

function rowActions(it) {
  const wrap = el("div", { class: "row-actions" });
  const editBtn = el("button", { class: "btn btn-ghost btn-sm" }, "Editar");
  editBtn.addEventListener("click", () => startEdit(it));
  const delBtn = el("button", { class: "btn btn-danger-ghost btn-sm" }, "Borrar");
  delBtn.addEventListener("click", async () => {
    const par = parDe(it);
    if (!confirmar(it.trasladoId
      ? "Este movimiento es parte de un traslado: se borran las dos partes (la salida y la entrada). ¿Borrar el traslado?"
      : it.loteId
        ? `Este movimiento lo cargó solo el lote ${it.loteNombre || ""} de Lotes de Ganado. Si lo borrás, el lote queda como está y Existencias deja de contar esas cabezas. ¿Borrarlo igual?`
        : it.animalId
          ? `Este movimiento dio de baja la caravana ${it.caravana || ""} en Trazabilidad. Si lo borrás, la caravana vuelve a "En campo". ¿Borrarlo?`
          : "¿Borrar este movimiento?")) return;
    try {
      await deleteDocFrom(COL, it.id);
      if (par) await deleteDocFrom(COL, par.id);
      let extra = "";
      if (it.animalId) {
        try {
          const r = await devolverAnimal(it);
          if (r.ok) extra = ` La caravana ${it.caravana || ""} volvió a "En campo" en Trazabilidad.`;
          else if (r.aviso) extra = " " + r.aviso;
        } catch (err) {
          extra = ` No se pudo devolver la caravana a "En campo": ${err.message}. Hacelo en Trazabilidad.`;
        }
      }
      toast((par ? "Traslado borrado" : "Movimiento borrado") + extra);
    } catch (err) {
      toast("No se pudo borrar: " + err.message, true);
    }
  });
  wrap.appendChild(editBtn);
  wrap.appendChild(delBtn);
  return wrap;
}

function startEdit(it) {
  // lo cargó Lotes de Ganado solo: se corrige desde la compra o la venta del lote
  if (it.loteId) {
    toast(`Este movimiento lo cargó solo el lote ${it.loteNombre || ""} de Lotes de Ganado. Para cambiarlo, editá la ${it.loteTipo === "venta" ? "venta" : "compra"} de ese lote en Lotes de Ganado.`, true);
    return;
  }
  // dio de baja una caravana en Trazabilidad: se corrige borrándolo y cargándolo de nuevo
  if (it.animalId) {
    toast(`Este movimiento dio de baja la caravana ${it.caravana || ""} en Trazabilidad. Para corregirlo, borralo (la caravana vuelve a "En campo") y cargalo de nuevo.`, true);
    return;
  }
  editingId = it.id;
  document.getElementById("ex-fecha").value = it.fecha || "";
  document.getElementById("ex-categoria").value = it.categoria || CATEGORIAS_HACIENDA[0];
  document.getElementById("ex-movimiento").value = it.movimiento || "Entrada";
  document.getElementById("ex-motivo").value = it.motivo || MOTIVOS_EXISTENCIAS[0];
  if (it.motivo === MOTIVO_TRASLADO) {
    // se muestran los dos DICOSE del traslado (origen = la salida, destino = la entrada)
    const par = parDe(it);
    const salida = it.movimiento === "Salida" ? it : par;
    const entrada = it.movimiento === "Entrada" ? it : par;
    document.getElementById("ex-dicose").value = salida ? lim(salida.dicose) : "";
    document.getElementById("ex-dicose-destino").value = entrada ? lim(entrada.dicose) : "";
  } else {
    document.getElementById("ex-dicose").value = lim(it.dicose);
    document.getElementById("ex-dicose-destino").value = "";
  }
  actualizarModoTraslado();
  document.getElementById("ex-cantidad").value = it.cantidad || "";
  document.getElementById("ex-obs").value = it.observaciones || "";
  document.getElementById("ex-submit-btn").textContent = "Guardar cambios";
  document.getElementById("ex-fecha").scrollIntoView({ behavior: "smooth", block: "center" });
}
