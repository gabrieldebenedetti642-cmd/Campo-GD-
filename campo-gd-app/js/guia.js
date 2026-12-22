// Datos de guía: los datos de cada titular (nombre, RUT, DICOSE, paraje y marca) para la guía
// de propiedad y tránsito. De cada uno se arma la "ficha" como imagen, lista para bajar o compartir.
// Se guardan juntos en un solo ajuste (settings/titulares), el mismo para todos los campos.
import { listenSetting, setSetting } from "./db.js";
import { el, toast, confirmar } from "./utils.js";

const KEY = "titulares";
const MAX_BYTES = 900 * 1024; // un documento de Firestore admite 1 MB: se deja margen
const SANS = 'Arial, "Liberation Sans", "Helvetica Neue", Helvetica, sans-serif';
const MONO = '"Courier New", Courier, "Liberation Mono", monospace';

let titulares = [];
let sel = null; // titular cuya ficha se está viendo
let editId = null; // titular que se está editando (null = agregando uno nuevo)
let marcaForm = ""; // dibujo de la marca cargado en el formulario (data URL)
let unsub = null;
let dibujoSeq = 0;

const $ = (id) => document.getElementById(id);

export function renderGuia(container) {
  editId = null;
  marcaForm = "";
  container.innerHTML = "";
  container.appendChild(el("div", { class: "page-head" }, [el("h1", {}, "Datos de guía")]));
  container.appendChild(el("div", { class: "panel" }, [
    el("h2", {}, "Titulares cargados"),
    el("div", { class: "table-wrap", id: "gu-tabla" }),
  ]));
  container.appendChild(panelFicha());
  container.appendChild(panelForm());

  if (unsub) unsub();
  unsub = listenSetting(KEY, (v) => {
    titulares = Array.isArray(v) ? v : [];
    if (!titulares.some((t) => t.id === sel)) sel = titulares.length ? titulares[0].id : null;
    pintarTabla();
    pintarFicha();
  });
}

export function unmountGuia() {
  if (unsub) unsub();
  unsub = null;
  dibujoSeq++;
}

/* ------------------------------- pantalla ------------------------------- */

function panelFicha() {
  const bajar = el("button", { class: "btn btn-primary", type: "button", id: "gu-bajar" }, "Descargar imagen");
  bajar.addEventListener("click", () => bajarFicha());
  const compartir = el("button", { class: "btn btn-ghost", type: "button", id: "gu-compartir" }, "Compartir");
  compartir.addEventListener("click", () => compartirFicha());
  const p = el("div", { class: "panel", id: "gu-ficha", style: "display:none" }, [
    el("h2", { id: "gu-ficha-h" }, "Ficha"),
    el("div", { class: "gu-acciones" }, [bajar, compartir]),
    el("div", { id: "gu-canvas-wrap" }),
  ]);
  return p;
}

function campo(label, id, placeholder, extra = {}) {
  return el("div", { class: "field" }, [
    el("label", { for: id }, label),
    el("input", { type: "text", id, placeholder, autocomplete: "off", ...extra }),
  ]);
}

function panelForm() {
  const form = el("form", { class: "entry-form", id: "gu-form" });
  form.appendChild(campo("Nombre", "gu-nombre", "Titular", { required: "required" }));
  form.appendChild(campo("RUT (si tiene)", "gu-rut", "Opcional"));
  form.appendChild(campo("N° DICOSE", "gu-dicose", "N° de DICOSE"));
  form.appendChild(campo("Paraje / ubicación", "gu-paraje", "Paraje, ruta y km"));
  form.appendChild(campo("N° Reg. Gral. (marca)", "gu-marcanro", "N° de registro"));

  const file = el("input", { type: "file", accept: "image/*", id: "gu-marca-file", class: "gu-file" });
  const elegir = el("button", { class: "btn btn-ghost", type: "button", id: "gu-marca-btn" }, "Sacar foto o elegir imagen");
  elegir.addEventListener("click", () => file.click());
  const quitar = el("button", { class: "btn btn-danger-ghost btn-sm", type: "button", id: "gu-marca-quitar", style: "display:none" }, "Quitar");
  quitar.addEventListener("click", () => { marcaForm = ""; pintarMarcaForm(); });
  const prev = el("img", { class: "gu-marca-prev", id: "gu-marca-prev", alt: "Dibujo de la marca", style: "display:none" });
  file.addEventListener("change", async () => {
    const f = file.files && file.files[0];
    file.value = "";
    if (!f) return;
    try {
      marcaForm = await reducirImagen(f);
      pintarMarcaForm();
    } catch (err) {
      toast("No se pudo leer la imagen: " + err.message, true);
    }
  });
  form.appendChild(el("div", { class: "field" }, [
    el("label", {}, "Dibujo de la marca"),
    el("div", { class: "gu-marca-fila" }, [elegir, prev, quitar, file]),
  ]));

  const guardar = el("button", { class: "btn btn-primary", type: "submit", id: "gu-guardar" }, "Guardar titular");
  const cancelar = el("button", { class: "btn btn-ghost", type: "button", id: "gu-cancelar", style: "display:none" }, "Cancelar");
  cancelar.addEventListener("click", () => limpiarForm());
  form.appendChild(el("div", { class: "field" }, [el("label", {}, "\u00A0"), el("div", { class: "gu-acciones" }, [guardar, cancelar])]));
  form.addEventListener("submit", guardarTitular);

  return el("div", { class: "panel" }, [el("h2", { id: "gu-form-h" }, "Agregar otro titular"), form]);
}

function pintarMarcaForm() {
  $("gu-marca-prev").src = marcaForm || "";
  $("gu-marca-prev").style.display = marcaForm ? "" : "none";
  $("gu-marca-quitar").style.display = marcaForm ? "" : "none";
  $("gu-marca-btn").textContent = marcaForm ? "Cambiar imagen" : "Sacar foto o elegir imagen";
}

function limpiarForm() {
  editId = null;
  marcaForm = "";
  ["gu-nombre", "gu-rut", "gu-dicose", "gu-paraje", "gu-marcanro"].forEach((id) => ($(id).value = ""));
  $("gu-form-h").textContent = "Agregar otro titular";
  $("gu-guardar").textContent = "Guardar titular";
  $("gu-cancelar").style.display = "none";
  pintarMarcaForm();
}

function editar(t) {
  editId = t.id;
  $("gu-nombre").value = t.nombre || "";
  $("gu-rut").value = t.rut || "";
  $("gu-dicose").value = t.dicose || "";
  $("gu-paraje").value = t.paraje || "";
  $("gu-marcanro").value = t.marcaNro || "";
  marcaForm = t.marcaImg || "";
  $("gu-form-h").textContent = "Editar titular";
  $("gu-guardar").textContent = "Guardar cambios";
  $("gu-cancelar").style.display = "";
  pintarMarcaForm();
  $("gu-form").scrollIntoView({ behavior: "smooth", block: "center" });
  $("gu-nombre").focus({ preventScroll: true });
}

function pintarTabla() {
  const wrap = $("gu-tabla");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (!titulares.length) {
    wrap.appendChild(el("div", { class: "empty-state" }, [
      el("div", { class: "tag-mark" }, el("span", {}, "GD")),
      el("p", {}, "Todavía no hay titulares cargados."),
      el("p", {}, "Agregá el primero con el formulario de abajo."),
    ]));
    return;
  }
  const table = el("table", { class: "data-table" });
  table.appendChild(el("thead", {}, el("tr", {}, [
    el("th", {}, "Nombre"), el("th", {}, "RUT"), el("th", {}, "N° DICOSE"),
    el("th", {}, "Paraje / ubicación"), el("th", {}, "N° Reg. Gral."), el("th", {}, ""),
  ])));
  const tbody = el("tbody");
  titulares.forEach((t) => {
    const ver = el("button", { class: "btn btn-primary btn-sm", type: "button", "data-ver": t.id }, "Ver ficha");
    ver.addEventListener("click", () => {
      sel = t.id;
      pintarFicha();
      const p = $("gu-ficha");
      if (p) p.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    const ed = el("button", { class: "btn btn-ghost btn-sm", type: "button" }, "Editar");
    ed.addEventListener("click", () => editar(t));
    const del = el("button", { class: "btn btn-danger-ghost btn-sm", type: "button" }, "Borrar");
    del.addEventListener("click", () => borrar(t));
    tbody.appendChild(el("tr", {}, [
      el("td", {}, el("strong", {}, t.nombre || "")),
      el("td", {}, t.rut || ""),
      el("td", {}, t.dicose || ""),
      el("td", {}, t.paraje || ""),
      el("td", {}, t.marcaNro || ""),
      el("td", {}, el("div", { class: "row-actions" }, [ver, ed, del])),
    ]));
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
}

async function pintarFicha() {
  const panel = $("gu-ficha");
  if (!panel) return;
  const t = titulares.find((x) => x.id === sel);
  if (!t) {
    panel.style.display = "none";
    return;
  }
  panel.style.display = "";
  $("gu-ficha-h").textContent = "Ficha: " + (t.nombre || "");
  const n = ++dibujoSeq;
  const canvas = await dibujarFicha(t);
  if (n !== dibujoSeq || !$("gu-canvas-wrap")) return; // cambió algo mientras se dibujaba
  canvas.className = "gu-canvas";
  canvas.id = "gu-canvas";
  const wrap = $("gu-canvas-wrap");
  wrap.innerHTML = "";
  wrap.appendChild(canvas);
}

/* -------------------------------- acciones -------------------------------- */

async function guardarTitular(e) {
  e.preventDefault();
  const nombre = $("gu-nombre").value.trim();
  if (!nombre) {
    toast("Falta el nombre del titular", true);
    return;
  }
  const rec = {
    id: editId || "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    nombre,
    rut: $("gu-rut").value.trim(),
    dicose: $("gu-dicose").value.trim(),
    paraje: $("gu-paraje").value.trim(),
    marcaNro: $("gu-marcanro").value.trim(),
    marcaImg: marcaForm || "",
  };
  const lista = editId ? titulares.map((t) => (t.id === editId ? rec : t)) : [...titulares, rec];
  if (JSON.stringify(lista).length > MAX_BYTES) {
    toast("Ya hay demasiadas imágenes cargadas: borrá algún dibujo de marca que no uses", true);
    return;
  }
  const eraNuevo = !editId;
  sel = rec.id; // queda a la vista la ficha del que se acaba de guardar
  try {
    await setSetting(KEY, lista);
    toast(eraNuevo ? "Titular guardado" : "Cambios guardados");
    sel = rec.id;
    limpiarForm();
    pintarFicha();
  } catch (err) {
    toast("No se pudo guardar: " + err.message, true);
  }
}

async function borrar(t) {
  if (!confirmar("¿Borrar a " + (t.nombre || "este titular") + "? Se pierden sus datos y el dibujo de la marca.")) return;
  try {
    await setSetting(KEY, titulares.filter((x) => x.id !== t.id));
    if (editId === t.id) limpiarForm();
    toast("Titular borrado");
  } catch (err) {
    toast("No se pudo borrar: " + err.message, true);
  }
}

function nombreImagen(t) {
  const base = (t.nombre || "titular").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return "Datos de guia - " + base + ".png";
}

const aBlob = (canvas) => new Promise((ok, ko) => canvas.toBlob((b) => (b ? ok(b) : ko(new Error("no se pudo armar la imagen"))), "image/png"));

async function fichaActual() {
  const t = titulares.find((x) => x.id === sel);
  if (!t) return null;
  const canvas = await dibujarFicha(t);
  return { t, blob: await aBlob(canvas) };
}

async function bajarFicha() {
  try {
    const f = await fichaActual();
    if (!f) return;
    const url = URL.createObjectURL(f.blob);
    const a = el("a", { href: url, download: nombreImagen(f.t) });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("Imagen descargada: " + nombreImagen(f.t));
  } catch (err) {
    toast("No se pudo descargar: " + err.message, true);
  }
}

async function compartirFicha() {
  try {
    const f = await fichaActual();
    if (!f) return;
    const archivo = new File([f.blob], nombreImagen(f.t), { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
      await navigator.share({ files: [archivo], title: "Datos para la guía - " + f.t.nombre });
    } else {
      toast("Este navegador no permite compartir imágenes: usá \"Descargar imagen\"", true);
    }
  } catch (err) {
    if (err && err.name === "AbortError") return; // cerró el menú de compartir
    toast("No se pudo compartir: " + err.message, true);
  }
}

/* ------------------------------- imágenes ------------------------------- */

function cargarImagen(src) {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => ok(null);
    img.src = src;
  });
}

// Foto o imagen del dibujo de la marca: se achica (600 px) y se pasa a JPEG sobre fondo blanco
async function reducirImagen(file) {
  let fuente;
  try {
    fuente = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch (_) {
    const url = URL.createObjectURL(file);
    fuente = await cargarImagen(url);
    URL.revokeObjectURL(url);
    if (!fuente) throw new Error("el archivo no es una imagen");
  }
  const w = fuente.width, h = fuente.height;
  const esc = Math.min(1, 600 / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * esc));
  c.height = Math.max(1, Math.round(h * esc));
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(fuente, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
}

/* ------------------------------ la ficha (imagen) ------------------------------ */

function rectRedondo(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// Texto con separación entre letras (letra por letra); si no entra en maxW se achica.
function texto(g, txt, x, y, o) {
  const sp = o.sp || 0;
  const medir = (size) => {
    g.font = `${o.peso || "normal"} ${size}px ${o.fam}`;
    let w = 0;
    for (const ch of txt) w += g.measureText(ch).width + sp;
    return sp ? w - sp : g.measureText(txt).width;
  };
  let size = o.size;
  let w = medir(size);
  if (o.maxW && w > o.maxW) {
    size = Math.max(18, Math.floor((size * o.maxW) / w));
    w = medir(size);
  }
  g.fillStyle = o.color;
  g.textBaseline = "alphabetic";
  if (!sp) {
    g.fillText(txt, x, y);
  } else {
    let cx = x;
    for (const ch of txt) {
      g.fillText(ch, cx, y);
      cx += g.measureText(ch).width + sp;
    }
  }
  return x + w;
}

function caja(g, y, h, titulo) {
  const x = 60, w = 1440, r = 26;
  g.save();
  rectRedondo(g, x, y, w, h, r);
  g.clip();
  g.fillStyle = "#ffffff";
  g.fillRect(x, y, w, h);
  g.fillStyle = "#cfe8de";
  g.fillRect(x, y, w, 76);
  g.restore();
  g.strokeStyle = "#2f6f5e";
  g.lineWidth = 4;
  rectRedondo(g, x + 2, y + 2, w - 4, h - 4, r - 2);
  g.stroke();
  texto(g, titulo, 92, y + 50, { size: 34, peso: "bold", fam: SANS, color: "#174c3a" });
}

const separador = (g, y) => {
  g.fillStyle = "#ddddee";
  g.fillRect(64, y, 1432, 2);
};

export async function dibujarFicha(t) {
  const marca = t.marcaImg ? await cargarImagen(t.marcaImg) : null;
  const rut = (t.rut || "").trim();
  const dy = rut ? 0 : -64; // sin RUT la ficha queda más corta
  const W = 1560, H = 1216 + dy;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, W, H);

  const nombre = (t.nombre || "").toUpperCase();
  texto(g, nombre, 60, 108, { size: 60, peso: "bold", fam: SANS, color: "#1a1a1a", sp: 2, maxW: 1440 });
  if (rut) {
    const fin = texto(g, "RUT", 60, 180, { size: 44, fam: SANS, color: "#1a1a1a" });
    texto(g, rut, fin + 11, 180, { size: 54, peso: "bold", fam: MONO, color: "#1a1a1a", sp: 2.75, maxW: 1500 - fin - 11 });
  }
  texto(g, "Datos para la guía de propiedad y tránsito", 60, 230 + dy, { size: 32, fam: SANS, color: "#666666" });

  // --- Datos del establecimiento
  const y1 = 280 + dy;
  caja(g, y1, 340, "Datos del establecimiento");
  separador(g, y1 + 76);
  separador(g, y1 + 160);
  separador(g, y1 + 252);
  const et = { size: 34, fam: SANS, color: "#555555" };
  const vx = 552, vmax = 1470 - vx;
  texto(g, "Nombre", 92, y1 + 130, et);
  texto(g, nombre, vx, y1 + 130, { size: 40, peso: "bold", fam: SANS, color: "#1a1a1a", maxW: vmax });
  texto(g, "N° DICOSE", 92, y1 + 214, et);
  texto(g, t.dicose || "—", vx, y1 + 218, { size: 48, peso: "bold", fam: MONO, color: "#1a1a1a", sp: 6, maxW: vmax });
  texto(g, "Paraje / ubicación", 92, y1 + 306, et);
  texto(g, t.paraje || "—", vx, y1 + 306, { size: 40, peso: "bold", fam: SANS, color: "#1a1a1a", maxW: vmax });

  // --- Marca
  const y2 = 652 + dy;
  caja(g, y2, 472, "Marca");
  texto(g, "N° Reg. Gral.", 92, y2 + 246, et);
  texto(g, t.marcaNro || "—", 92, y2 + 310, { size: 68, peso: "bold", fam: MONO, color: "#1a1a1a", sp: 6, maxW: 480 });
  const bx = 612, by = y2 + 104, bw = 360, bh = 336;
  g.fillStyle = "#fafafa";
  rectRedondo(g, bx, by, bw, bh, 14);
  g.fill();
  if (marca) {
    // el dibujo entra completo en la caja, sin deformarse; "multiply" deja el blanco del fondo transparente
    const pad = 10;
    const iw = bw - pad * 2, ih = bh - pad * 2;
    const esc = Math.min(iw / marca.width, ih / marca.height);
    const dw = marca.width * esc, dh = marca.height * esc;
    g.save();
    rectRedondo(g, bx + 1, by + 1, bw - 2, bh - 2, 13);
    g.clip();
    g.globalCompositeOperation = "multiply";
    g.drawImage(marca, bx + (bw - dw) / 2, by + (bh - dh) / 2, dw, dh);
    g.restore();
  }
  g.strokeStyle = "#cccccc";
  g.lineWidth = 2;
  rectRedondo(g, bx + 1, by + 1, bw - 2, bh - 2, 13);
  g.stroke();
  return c;
}
