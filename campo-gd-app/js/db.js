import { firebaseConfig, FIREBASE_CONFIGURADO } from "./firebase-config.js";

export const modoLocal = !FIREBASE_CONFIGURADO;

// MODO ESTRICTO (el de siempre cuando la app se usa en internet): sin conexión NO se puede cargar ni
// cambiar nada. Antes, sin señal, la app guardaba en el aparato y esos datos nunca llegaban a la nube.
// Solo en la compu de desarrollo (localhost) se mantiene el respaldo local, para poder probar sin internet.
const guardado = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const EN_DESARROLLO = typeof location !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
export const ESTRICTO = !modoLocal && (!EN_DESARROLLO || guardado("campogd_estricto") === "1");

// ------------------------------------------------------------
// Varios campos: cada campo guarda sus datos en colecciones propias (se les antepone
// un prefijo). El primer campo (id vacío) no lleva prefijo, así sus datos son los de
// siempre. El resto de la app no se entera: sigue pidiendo "lotes", "ingresos", etc.
// ------------------------------------------------------------
let prefijo = "";
export function setCampoActivo(id) {
  prefijo = id ? `c-${id}-` : "";
}
// Lo que es de todos los campos por igual (no lleva prefijo): la lista de campos y el dólar.
const SETTINGS_GLOBALES = new Set(["campos", "cotizacion_usd", "titulares"]);
const nomColeccion = (c) => prefijo + c;
const nomSetting = (k) => (SETTINGS_GLOBALES.has(k) ? k : prefijo + k);

let db = null;
let fs = null; // funciones de firestore, cargadas dinámicamente solo si hace falta
let initPromise = null;

function initFirestore() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const { initializeApp } = await import("https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js");
    fs = await import("https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js");
    const app = initializeApp(firebaseConfig);
    db = fs.getFirestore(app);
  })();
  // si falló (sin señal al abrir la app), la próxima vez que se necesite se vuelve a intentar
  initPromise.catch(() => { initPromise = null; });
  return initPromise;
}

// Arranca la conexión en segundo plano apenas carga el archivo, SIN bloquear
// nada (la app tiene que poder mostrarse aunque no haya señal en el campo).
if (!modoLocal) {
  initFirestore().catch((e) => {
    console.error("No se pudo conectar a Firebase, sigo en modo local:", e);
  });
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

// Espera hasta `ms` a que Firestore esté listo. Si tarda más (sin señal, etc.)
// devuelve false y quien llama sigue con el respaldo local — nunca se cuelga.
async function firestoreListo(ms = 8000) {
  if (modoLocal) return false;
  try {
    await withTimeout(initFirestore(), ms);
    return !!db;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------
// Conexión real (modo estricto): no alcanza con que el aparato diga "online" (en el campo suele
// haber señal de datos "de mentira"), así que se le pregunta al servidor si contesta.
// ------------------------------------------------------------
export class SinConexionError extends Error {
  constructor(msg) {
    super(msg || "Sin conexión: no se puede cargar ni cambiar nada hasta que vuelva la señal. Esperá y probá de nuevo.");
    this.code = "sin-conexion";
  }
}

let conexion = { ok: false, t: 0 };
let sondeo = null;

async function sondear() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  if (!(await firestoreListo(8000))) return false;
  try {
    await withTimeout(fs.getDocFromServer(fs.doc(db, "settings", "_ping")), 8000);
    return true;
  } catch (e) {
    return !!(e && e.code === "permission-denied"); // el servidor contestó (aunque no deje leer): hay conexión
  }
}

function avisarConexion(ok) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("campogd:conexion", { detail: { ok } }));
}

// true si el servidor responde. maxEdad: cuánto tiempo vale la última comprobación buena.
export async function hayConexion({ maxEdad = 10000 } = {}) {
  if (!ESTRICTO) return firestoreListo();
  if (conexion.ok && Date.now() - conexion.t < maxEdad) return true;
  if (!sondeo) {
    sondeo = sondear().then((ok) => {
      const cambio = ok !== conexion.ok;
      conexion = { ok, t: Date.now() };
      if (cambio) avisarConexion(ok);
      return ok;
    }).finally(() => { sondeo = null; });
  }
  return sondeo;
}

async function exigirConexion() {
  if (await hayConexion()) return;
  const err = new SinConexionError();
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("campogd:sin-conexion", { detail: { mensaje: err.message } }));
  throw err;
}

// Una escritura que Firestore deja "pendiente" sin avisar (se cortó la señal justo ahora) no se da por guardada.
function confirmado(promesa, ms = 20000) {
  return withTimeout(promesa, ms).catch((e) => {
    if (e && e.message === "timeout") throw new Error("No se pudo confirmar el guardado: se cortó la señal. Mirá la lista antes de volver a cargarlo.");
    throw e;
  });
}

if (ESTRICTO && typeof window !== "undefined") {
  window.addEventListener("online", () => { conexion.t = 0; hayConexion({ maxEdad: 0 }); });
  window.addEventListener("offline", () => { conexion = { ok: false, t: Date.now() }; avisarConexion(false); });
}

// Espera (sin trabarse) a que haya conexión; sirve para que las pantallas se llenen solas cuando vuelve la señal.
async function esperarFirestore(cancelado) {
  while (!cancelado()) {
    if (await firestoreListo(8000)) return true;
    await new Promise((r) => setTimeout(r, 4000));
  }
  return false;
}

// Para la pastilla de estado en la barra de arriba: no bloquea la carga de
// la app, se puede llamar aparte y actualizar la UI cuando responda.
export async function estaConectado() {
  if (ESTRICTO) return hayConexion({ maxEdad: 20000 });
  return firestoreListo(6000);
}

// ------------------------------------------------------------
// Modo local (localStorage) — mismo formato/API que la versión Firestore
// ------------------------------------------------------------
function localGetAll(coleccion) {
  try {
    return JSON.parse(localStorage.getItem("campogd_" + coleccion) || "[]");
  } catch {
    return [];
  }
}
function localSaveAll(coleccion, items) {
  localStorage.setItem("campogd_" + coleccion, JSON.stringify(items));
}
function uid() {
  return "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const listenersLocal = {}; // coleccion -> [callbacks]
function notifyLocal(coleccion) {
  (listenersLocal[coleccion] || []).forEach((cb) => cb(localGetAll(coleccion)));
}

function localAdd(coleccion, data) {
  const items = localGetAll(coleccion);
  const item = { id: uid(), ...data };
  items.push(item);
  localSaveAll(coleccion, items);
  notifyLocal(coleccion);
  return item.id;
}
function localUpdate(coleccion, id, data) {
  const items = localGetAll(coleccion);
  const idx = items.findIndex((i) => i.id === id);
  if (idx >= 0) items[idx] = { ...items[idx], ...data };
  localSaveAll(coleccion, items);
  notifyLocal(coleccion);
}
function localDelete(coleccion, id) {
  const items = localGetAll(coleccion).filter((i) => i.id !== id);
  localSaveAll(coleccion, items);
  notifyLocal(coleccion);
}
function localListen(coleccion, callback) {
  listenersLocal[coleccion] = listenersLocal[coleccion] || [];
  listenersLocal[coleccion].push(callback);
  callback(localGetAll(coleccion));
  return () => {
    listenersLocal[coleccion] = listenersLocal[coleccion].filter((c) => c !== callback);
  };
}

// ------------------------------------------------------------
// API pública: funciona igual esté en modo local o con Firestore.
// Nunca se cuelga. Sin conexión: en modo estricto avisa y no guarda (SinConexionError);
// solo en desarrollo (localhost) usa el respaldo local.
// ------------------------------------------------------------
async function escribir(accion, local) {
  if (ESTRICTO) {
    await exigirConexion();
    return confirmado(accion());
  }
  if (await firestoreListo()) return accion();
  return local();
}

export async function addDocTo(coleccion, data) {
  coleccion = nomColeccion(coleccion);
  return escribir(() => fs.addDoc(fs.collection(db, coleccion), data).then((ref) => ref.id), () => localAdd(coleccion, data));
}

export async function updateDocIn(coleccion, id, data) {
  coleccion = nomColeccion(coleccion);
  return escribir(() => fs.updateDoc(fs.doc(db, coleccion, id), data), () => localUpdate(coleccion, id, data));
}

export async function deleteDocFrom(coleccion, id) {
  coleccion = nomColeccion(coleccion);
  return escribir(() => fs.deleteDoc(fs.doc(db, coleccion, id)), () => localDelete(coleccion, id));
}

// callback recibe un array de {id, ...campos}. Devuelve una función para
// dejar de escuchar (unsubscribe), disponible de inmediato aunque la
// conexión a Firestore todavía se esté resolviendo.
export function listenTo(coleccion, callback) {
  coleccion = nomColeccion(coleccion);
  if (modoLocal) return localListen(coleccion, callback);

  let cancelado = false;
  let unsub = null;
  const listo_ = ESTRICTO ? esperarFirestore(() => cancelado) : firestoreListo();
  listo_.then((listo) => {
    if (cancelado) return;
    if (listo) {
      const q = fs.query(fs.collection(db, coleccion));
      unsub = fs.onSnapshot(
        q,
        (snap) => {
          const items = [];
          snap.forEach((d) => items.push({ id: d.id, ...d.data() }));
          callback(items);
        },
        (err) => {
          console.error("Error escuchando " + coleccion + ":", err);
          callback([], err);
        }
      );
    } else {
      unsub = localListen(coleccion, callback);
    }
  });
  return () => {
    cancelado = true;
    if (unsub) unsub();
  };
}

// settings: documento único por clave (ej. cotización dólar)
export async function setSetting(key, value) {
  key = nomSetting(key);
  if (ESTRICTO) {
    await exigirConexion();
    return confirmado(fs.setDoc(fs.doc(db, "settings", key), { value }, { merge: true }));
  }
  if (await firestoreListo()) {
    return fs.setDoc(fs.doc(db, "settings", key), { value }, { merge: true });
  }
  const settings = JSON.parse(localStorage.getItem("campogd_settings") || "{}");
  settings[key] = value;
  localStorage.setItem("campogd_settings", JSON.stringify(settings));
  notifyLocal("settings");
}

export function listenSetting(key, callback) {
  key = nomSetting(key);
  if (modoLocal) return listenSettingLocal(key, callback);

  let cancelado = false;
  let unsub = null;
  const listo_ = ESTRICTO ? esperarFirestore(() => cancelado) : firestoreListo();
  listo_.then((listo) => {
    if (cancelado) return;
    if (listo) {
      unsub = fs.onSnapshot(fs.doc(db, "settings", key), (d) => {
        callback(d.exists() ? d.data().value : undefined);
      });
    } else {
      unsub = listenSettingLocal(key, callback);
    }
  });
  return () => {
    cancelado = true;
    if (unsub) unsub();
  };
}

function listenSettingLocal(key, callback) {
  const read = () => {
    const settings = JSON.parse(localStorage.getItem("campogd_settings") || "{}");
    callback(settings[key]);
  };
  listenersLocal["settings"] = listenersLocal["settings"] || [];
  listenersLocal["settings"].push(read);
  read();
  return () => {
    listenersLocal["settings"] = listenersLocal["settings"].filter((c) => c !== read);
  };
}

// ------------------------------------------------------------
// Copia de seguridad: lectura ÚNICA (no se queda escuchando) por nombre completo de colección,
// o sea con el prefijo del campo ya puesto (no usa el campo activo). No modifica nada.
// Si hay conexión lee la nube; si no, lo que haya guardado en este aparato (y avisa con `origen`).
// ------------------------------------------------------------
function plano(v) { // los Timestamp de Firestore pasan a texto; lo demás queda igual
  if (v === null || typeof v !== "object") return v;
  if (typeof v.toDate === "function") {
    try { return v.toDate().toISOString(); } catch { return String(v); }
  }
  if (Array.isArray(v)) return v.map(plano);
  const o = {};
  for (const k of Object.keys(v)) o[k] = plano(v[k]);
  return o;
}

async function exigirNubeParaLeer() {
  if (ESTRICTO && !(await hayConexion({ maxEdad: 15000 }))) {
    throw new SinConexionError("Sin conexión: esto necesita leer todos los datos de la nube. Probá cuando vuelva la señal.");
  }
}

export async function leerColeccionCruda(nombre) {
  await exigirNubeParaLeer();
  if (await firestoreListo(10000)) {
    const snap = await withTimeout(fs.getDocs(fs.collection(db, nombre)), 30000);
    const items = [];
    snap.forEach((d) => items.push({ id: d.id, ...plano(d.data()) }));
    return { items, origen: "nube" };
  }
  return { items: localGetAll(nombre), origen: "este aparato" };
}

// Todos los ajustes de todos los campos: { clave: valor }
export async function leerAjustesCrudos() {
  await exigirNubeParaLeer();
  if (await firestoreListo(10000)) {
    const snap = await withTimeout(fs.getDocs(fs.collection(db, "settings")), 30000);
    const valores = {};
    snap.forEach((d) => { valores[d.id] = plano(d.data().value); });
    return { valores, origen: "nube" };
  }
  let valores = {};
  try { valores = JSON.parse(localStorage.getItem("campogd_settings") || "{}"); } catch { /* vacío */ }
  return { valores, origen: "este aparato" };
}

// ------------------------------------------------------------
// Restaurar una copia de seguridad: escribe por nombre completo (con el prefijo del campo ya puesto)
// y en tandas. docs: [{col, id, data}], ajustes: [{clave, valor}]. Pisa el documento si ya existe.
// ------------------------------------------------------------
export async function escribirCrudo({ docs = [], ajustes = [] }, progreso = () => {}) {
  const total = docs.length + ajustes.length;
  if (!total) return 0;
  if (ESTRICTO) await exigirConexion();
  if (ESTRICTO || (!modoLocal && (await firestoreListo()))) {
    const ops = [
      ...docs.map((d) => ({ ref: fs.doc(db, d.col, d.id), data: d.data })),
      ...ajustes.map((a) => ({ ref: fs.doc(db, "settings", a.clave), data: { value: a.valor } })),
    ];
    // tandas de hasta 400 escrituras o ~4 MB (lo que llegue primero)
    const tandas = [];
    let actual = [];
    let peso = 0;
    ops.forEach((o) => {
      const p = JSON.stringify(o.data).length;
      if (actual.length && (actual.length >= 400 || peso + p > 4000000)) { tandas.push(actual); actual = []; peso = 0; }
      actual.push(o);
      peso += p;
    });
    if (actual.length) tandas.push(actual);
    let hecho = 0;
    for (const tanda of tandas) {
      const b = fs.writeBatch(db);
      tanda.forEach((o) => b.set(o.ref, o.data));
      await confirmado(b.commit(), 60000);
      hecho += tanda.length;
      progreso(hecho, total);
    }
    return total;
  }
  const porCol = {};
  docs.forEach((d) => { (porCol[d.col] = porCol[d.col] || []).push(d); });
  Object.entries(porCol).forEach(([col, lista]) => {
    const items = localGetAll(col);
    lista.forEach((d) => {
      const i = items.findIndex((x) => x.id === d.id);
      const nuevo = { ...d.data, id: d.id };
      if (i >= 0) items[i] = nuevo; else items.push(nuevo);
    });
    localSaveAll(col, items);
    notifyLocal(col);
  });
  if (ajustes.length) {
    const settings = JSON.parse(localStorage.getItem("campogd_settings") || "{}");
    ajustes.forEach((a) => { settings[a.clave] = a.valor; });
    localStorage.setItem("campogd_settings", JSON.stringify(settings));
    notifyLocal("settings");
  }
  progreso(total, total);
  return total;
}
