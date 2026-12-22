// Copia de seguridad: baja TODOS los datos de la app, de todos los campos (no solo lo que se ve en una pestaña).
//  - "Copia de seguridad": un archivo .json con todo. Sirve para guardarlo o para pasárselo a quien ajusta el software.
//  - "Todos los datos en Excel": una hoja por tabla, para mirarlo, filtrarlo y sumarlo.
//  - "Restaurar copia": vuelve a cargar los datos desde un .json de copia de seguridad (nunca borra nada).
// Las copias leen la base una sola vez y no modifican nada. Si algún día se agrega una colección nueva a la app,
// hay que sumarla a COLECCIONES para que entre en la copia (y en la restauración).
import { el, toast, todayISO, fmtDate, confirmar } from "./utils.js";
import { leerColeccionCruda, leerAjustesCrudos, escribirCrudo } from "./db.js";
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
  const btnRest = el("button", {
    class: "btn btn-ghost btn-sm", type: "button", id: "btn-restaurar",
    title: "Vuelve a cargar los datos desde un archivo de copia de seguridad (.json). No borra nada.",
  }, "Restaurar copia");
  const archivo = el("input", { type: "file", id: "restaurar-archivo", accept: ".json,application/json", style: "display:none" });
  const botones = [btnJson, btnXlsx, btnRest];
  btnJson.addEventListener("click", () => correr("json", botones, estado));
  btnXlsx.addEventListener("click", () => correr("xlsx", botones, estado));
  btnRest.addEventListener("click", () => { if (!ocupado) archivo.click(); });
  archivo.addEventListener("change", () => {
    const f = archivo.files && archivo.files[0];
    archivo.value = ""; // para poder elegir el mismo archivo otra vez
    if (f) empezarRestauracion(f, botones, estado);
  });
  pie.appendChild(el("div", { class: "respaldo-bar" }, [...botones, archivo]));
  pie.appendChild(estado);
}

/* ------------------------------ RESTAURAR ------------------------------ */
// Reglas de seguridad: NUNCA borra nada. Por defecto solo agrega lo que falta. Si se pide volver al estado de la
// copia, antes baja una copia de lo actual. La lista de campos se completa (no se reemplaza).

const CAMPO_INICIAL = { id: "", nombre: "Campo GD" };
const nombreSeguro = (x) => typeof x === "string" && x.length > 0 && x.length <= 200 && !x.includes("/") && x !== "." && x !== ".." && !/^__.*__$/.test(x);
const esObjeto = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

function estable(v) { // texto igual para valores iguales, sin importar el orden de las claves
  if (v === null || v === undefined) return "null";
  if (typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(estable).join(",") + "]";
  return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + estable(v[k])).join(",") + "}";
}
const sinId = (o) => { const r = { ...o }; delete r.id; return r; };

// Revisa que el archivo sea una copia de esta app y lo deja en forma segura. Tira un Error con el motivo si no sirve.
export function validarCopia(copia) {
  if (!esObjeto(copia) || typeof copia.app !== "string" || !copia.app.includes("Campo GD")) {
    throw new Error("este archivo no es una copia de seguridad de Campo GD.");
  }
  if (copia.formato !== 1) throw new Error("la copia es de una versión que esta app no conoce (formato " + copia.formato + ").");
  if (!Array.isArray(copia.campos) || !copia.campos.length) throw new Error("la copia no trae ningún campo.");
  let descartados = 0;
  const campos = copia.campos.map((c) => {
    if (!esObjeto(c) || typeof c.id !== "string" || (c.id && !nombreSeguro(c.id)) || typeof c.nombre !== "string") throw new Error("la copia tiene un campo mal armado.");
    const colecciones = {};
    COLECCIONES.forEach(([col]) => {
      const lista = c.colecciones && Array.isArray(c.colecciones[col]) ? c.colecciones[col] : [];
      colecciones[col] = lista.filter((it) => {
        const ok = esObjeto(it) && nombreSeguro(it.id);
        if (!ok) descartados += 1;
        return ok;
      });
    });
    const ajustes = {};
    if (esObjeto(c.ajustes)) Object.keys(c.ajustes).forEach((k) => { if (nombreSeguro(k)) ajustes[k] = c.ajustes[k]; else descartados += 1; });
    return { id: c.id, nombre: c.nombre, ajustes, colecciones };
  });
  const limpiar = (o) => {
    const r = {};
    if (esObjeto(o)) Object.keys(o).forEach((k) => { if (nombreSeguro(k)) r[k] = o[k]; else descartados += 1; });
    return r;
  };
  return {
    fecha: typeof copia.fecha === "string" ? copia.fecha : "",
    completa: copia.completa !== false,
    campos,
    ajustesGlobales: limpiar(copia.ajustesGlobales),
    ajustesSinCampo: limpiar(copia.ajustesSinCampo),
    descartados,
  };
}

// Compara la copia con lo que hay hoy en la base. No escribe nada.
export async function planificarRestauracion(copia) {
  const aj = await leerAjustesCrudos();
  const actualAj = aj.valores;
  const filas = [];  // para la tabla: { campo, tabla, enCopia, iguales, faltan, distintos }
  const docs = [];   // { campo, col, id, data, estado }
  const ajustes = []; // { campo, clave, nombre, valor, estado }

  for (const c of copia.campos) {
    const pref = c.id ? "c-" + c.id + "-" : "";
    const lecturas = await Promise.all(COLECCIONES.map(([col]) => (c.colecciones[col].length ? leerColeccionCruda(pref + col) : null)));
    COLECCIONES.forEach(([col, nombre], i) => {
      const items = c.colecciones[col];
      if (!items.length) return;
      const hoy = new Map(lecturas[i].items.map((x) => [x.id, x]));
      const fila = { campo: c.nombre, tabla: nombre, enCopia: items.length, iguales: 0, faltan: 0, distintos: 0 };
      items.forEach((it) => {
        const ahora = hoy.get(it.id);
        const estado = !ahora ? "falta" : (estable(sinId(ahora)) === estable(sinId(it)) ? "igual" : "distinto");
        if (estado === "igual") fila.iguales += 1; else if (estado === "falta") fila.faltan += 1; else fila.distintos += 1;
        if (estado !== "igual") docs.push({ campo: c.nombre, col: pref + col, id: it.id, data: sinId(it), estado });
      });
      filas.push(fila);
    });
    Object.keys(c.ajustes).forEach((k) => ajustes.push({ campo: c.nombre, clave: pref + k, nombre: k, valor: c.ajustes[k] }));
  }
  Object.keys(copia.ajustesGlobales).forEach((k) => { if (k !== "campos") ajustes.push({ campo: "Todos los campos", clave: k, nombre: k, valor: copia.ajustesGlobales[k] }); });
  Object.keys(copia.ajustesSinCampo).forEach((k) => ajustes.push({ campo: "Sin campo", clave: k, nombre: k, valor: copia.ajustesSinCampo[k] }));
  const filaAj = { campo: "Configuraciones", tabla: "Ajustes", enCopia: ajustes.length, iguales: 0, faltan: 0, distintos: 0 };
  const ajustesPendientes = [];
  ajustes.forEach((a) => {
    const ahora = actualAj[a.clave];
    a.estado = ahora === undefined ? "falta" : (estable(ahora) === estable(a.valor) ? "igual" : "distinto");
    if (a.estado === "igual") filaAj.iguales += 1; else if (a.estado === "falta") filaAj.faltan += 1; else filaAj.distintos += 1;
    if (a.estado !== "igual") ajustesPendientes.push(a);
  });
  if (ajustes.length) filas.push(filaAj);

  // lista de campos: se le suman los que la copia trae y hoy no están
  const hoyCampos = listaValida(actualAj.campos) ? actualAj.campos : [CAMPO_INICIAL];
  const camposNuevos = copia.campos.filter((c) => !hoyCampos.some((x) => x.id === c.id)).map((c) => ({ id: c.id, nombre: c.nombre }));
  return { filas, docs, ajustes: ajustesPendientes, camposNuevos, camposListaHoy: hoyCampos, origen: aj.origen };
}

// Qué se escribe según el modo: "agregar" (solo lo que falta) o "todo" (también vuelve a la versión de la copia lo que cambió)
export function operacionesDe(plan, modo) {
  const sirve = (x) => x.estado === "falta" || (modo === "todo" && x.estado === "distinto");
  const docs = plan.docs.filter(sirve);
  const ajustes = plan.ajustes.filter(sirve).map((a) => ({ clave: a.clave, valor: a.valor }));
  if (plan.camposNuevos.length) ajustes.push({ clave: "campos", valor: [...plan.camposListaHoy, ...plan.camposNuevos] });
  return {
    docs: docs.map((d) => ({ col: d.col, id: d.id, data: d.data })),
    ajustes,
    nuevos: docs.filter((d) => d.estado === "falta").length + plan.ajustes.filter((a) => a.estado === "falta").length + plan.camposNuevos.length,
    pisados: docs.filter((d) => d.estado === "distinto").length + plan.ajustes.filter((a) => modo === "todo" && a.estado === "distinto").length,
  };
}

async function empezarRestauracion(archivo, botones, estado) {
  if (ocupado) return;
  ocupado = true;
  botones.forEach((b) => { b.disabled = true; });
  estado.className = "respaldo-estado";
  estado.textContent = "Leyendo la copia y comparando con los datos de hoy…";
  let liberar = true;
  try {
    let crudo;
    try { crudo = JSON.parse(await archivo.text()); } catch { throw new Error("no se pudo leer el archivo (tiene que ser el .json de la copia de seguridad)."); }
    const copia = validarCopia(crudo);
    const plan = await planificarRestauracion(copia);
    estado.textContent = "";
    liberar = false; // el diálogo se hace cargo hasta que se cierre
    abrirDialogoRestaurar(copia, plan, archivo.name, () => {
      ocupado = false;
      botones.forEach((b) => { b.disabled = false; });
    }, estado);
  } catch (err) {
    estado.className = "respaldo-estado warn";
    estado.textContent = "No se pudo restaurar: " + err.message;
    toast("No se pudo restaurar", true);
  } finally {
    if (liberar) {
      ocupado = false;
      botones.forEach((b) => { b.disabled = false; });
    }
  }
}

function abrirDialogoRestaurar(copia, plan, nombreArchivo, alCerrar, estadoPie) {
  const totalEnCopia = plan.filas.reduce((s, f) => s + f.enCopia, 0);
  const hayDistintos = plan.filas.some((f) => f.distintos > 0);
  let modo = "agregar";
  let trabajando = false;

  const cuerpoTabla = el("tbody", {}, plan.filas.map((f) => el("tr", {}, [
    el("td", { class: "rs-que" }, [el("strong", {}, f.tabla), el("small", {}, f.campo)]),
    el("td", { class: "num" }, String(f.enCopia)),
    el("td", { class: "num" }, String(f.iguales)),
    el("td", { class: "num rs-falta" }, String(f.faltan)),
    el("td", { class: "num rs-dist" }, String(f.distintos)),
  ])));
  const tabla = el("table", { class: "data-table rs-tabla", id: "rs-tabla" }, [
    el("thead", {}, el("tr", {}, ["Qué", "Copia", "Iguales", "Faltan", "Cambiados"].map((h, i) => el("th", { class: i > 0 ? "num" : "" }, h)))),
    cuerpoTabla,
  ]);

  const radio = (valor, titulo, detalle, marcado) => {
    const inp = el("input", { type: "radio", name: "rs-modo", value: valor, id: "rs-modo-" + valor });
    if (marcado) inp.checked = true;
    inp.addEventListener("change", () => { modo = valor; actualizar(); });
    return el("label", { class: "rs-opcion", for: "rs-modo-" + valor }, [inp, el("span", {}, [el("strong", {}, titulo), el("small", {}, detalle)])]);
  };
  const opciones = el("div", { class: "rs-opciones" }, [
    radio("agregar", "Solo agregar lo que falta (recomendado)", "No toca nada de lo que ya está cargado.", true),
    hayDistintos || plan.ajustes.some((a) => a.estado === "distinto")
      ? radio("todo", "Agregar lo que falta y volver al estado de la copia lo que cambió", "Lo que hoy es distinto a la copia se reemplaza por la versión de la copia. Antes de hacerlo se baja una copia de lo de hoy.", false)
      : null,
  ]);

  const aviso = el("p", { class: "rs-aviso", id: "rs-aviso" });
  const progreso = el("p", { class: "rs-progreso", id: "rs-progreso" });
  const btnCancelar = el("button", { class: "btn btn-ghost", type: "button", id: "rs-cancelar" }, "Cancelar");
  const btnOk = el("button", { class: "btn btn-primary", type: "button", id: "rs-restaurar" }, "Restaurar");

  const cerrar = () => {
    if (trabajando) return;
    document.removeEventListener("keydown", teclas);
    back.remove();
    document.body.classList.remove("tz-modal-open");
    alCerrar();
  };
  const teclas = (e) => { if (e.key === "Escape") cerrar(); };
  document.addEventListener("keydown", teclas);
  btnCancelar.addEventListener("click", cerrar);

  const fechaTxt = copia.fecha ? fmtDate(copia.fecha.slice(0, 10)) : "sin fecha";
  const cabecera = el("p", { class: "rs-resumen" }, [
    "Copia del ", el("strong", {}, fechaTxt), " · ", nombreArchivo, " · ", String(copia.campos.length), copia.campos.length === 1 ? " campo" : " campos",
    " · ", String(totalEnCopia), " registros y configuraciones.",
  ]);
  const notas = [];
  if (!copia.completa) notas.push("Esta copia se hizo sin conexión y puede estar incompleta.");
  if (copia.descartados) notas.push(copia.descartados + " elementos del archivo estaban mal armados y se ignoran.");
  if (plan.origen !== "nube") notas.push("No hay conexión con la nube: la comparación es contra lo que hay en este aparato.");

  function actualizar() {
    const op = operacionesDe(plan, modo);
    const total = op.docs.length + op.ajustes.length;
    btnOk.disabled = total === 0;
    const cambiados = plan.docs.filter((d) => d.estado === "distinto").length + plan.ajustes.filter((a) => a.estado === "distinto").length;
    btnOk.textContent = total === 0 ? "No hay nada para restaurar" : (modo === "todo" ? "Restaurar y reemplazar lo cambiado" : "Agregar lo que falta");
    if (total > 0) {
      aviso.textContent = "Se van a escribir " + total + " cosas: " + op.nuevos + " que faltan" + (modo === "todo" ? " y " + op.pisados + " que se reemplazan." : ".") + " No se borra nada.";
    } else if (cambiados > 0) {
      aviso.textContent = "No falta nada. Hay " + cambiados + " cosas distintas a la copia (cargadas o cambiadas después): si querés volver a la versión de la copia, elegí la otra opción.";
    } else {
      aviso.textContent = "Todo lo de la copia ya está cargado igual. No hace falta restaurar nada.";
    }
  }

  btnOk.addEventListener("click", async () => {
    if (trabajando) return;
    const op = operacionesDe(plan, modo);
    if (modo === "todo" && !confirmar("Esto reemplaza " + op.pisados + " registros o configuraciones por la versión de la copia (primero se baja una copia de lo de hoy). ¿Seguís?")) return;
    trabajando = true;
    [btnOk, btnCancelar].forEach((b) => { b.disabled = true; });
    progreso.className = "rs-progreso";
    try {
      if (modo === "todo") {
        progreso.textContent = "Bajando una copia de lo de hoy, por las dudas…";
        const hoy = await juntarTodo();
        if (!hoy.completa) throw new Error("no se pudo leer todo lo de hoy para guardarlo antes; no se cambió nada.");
        descargar("Campo-GD_copia-de-seguridad_antes-de-restaurar_" + todayISO() + ".json", new Blob([JSON.stringify(hoy, null, 1)], { type: "application/json" }));
      }
      progreso.textContent = "Escribiendo… 0 de " + (op.docs.length + op.ajustes.length);
      await escribirCrudo({ docs: op.docs, ajustes: op.ajustes }, (hecho, total) => { progreso.textContent = "Escribiendo… " + hecho + " de " + total; });
      const msg = "Listo: se agregaron " + op.nuevos + " y se reemplazaron " + op.pisados + ". No se borró nada.";
      progreso.textContent = msg;
      progreso.className = "rs-progreso ok";
      estadoPie.className = "respaldo-estado";
      estadoPie.textContent = "Restauración: " + msg;
      toast("Copia restaurada");
      trabajando = false;
      btnCancelar.disabled = false;
      btnCancelar.textContent = "Cerrar";
      btnOk.style.display = "none";
    } catch (err) {
      trabajando = false;
      progreso.className = "rs-progreso warn";
      progreso.textContent = "No se pudo terminar: " + err.message + " Podés volver a intentar: lo que ya se escribió no se duplica.";
      btnCancelar.disabled = false;
      btnOk.disabled = false;
    }
  });

  const back = el("div", { class: "tz-modal-back rs-back", id: "rs-modal", role: "dialog", "aria-modal": "true" }, [
    el("div", { class: "tz-modal rs-modal" }, [
      el("div", { class: "tz-modal-head" }, [el("h2", {}, "Restaurar copia de seguridad")]),
      cabecera,
      ...notas.map((n) => el("p", { class: "rs-aviso warn" }, n)),
      el("div", { class: "table-wrap" }, tabla),
      opciones,
      el("p", { class: "rs-nota" }, "Ojo: si algo lo borraste a propósito después de hacer la copia, va a volver a aparecer."),
      aviso,
      progreso,
      el("div", { class: "rs-botones" }, [btnCancelar, btnOk]),
    ]),
  ]);
  document.body.appendChild(back);
  document.body.classList.add("tz-modal-open");
  actualizar();
}
