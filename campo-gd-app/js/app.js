import { renderDashboard, unmountDashboard } from "./dashboard.js";
import { renderIngresos, unmountIngresos } from "./ingresos.js";
import { renderEgresos, unmountEgresos } from "./egresos.js";
import { renderPesadas, unmountPesadas } from "./pesadas.js";
import { renderExistencias, unmountExistencias } from "./existencias.js";
import { renderLluvias, unmountLluvias } from "./lluvias.js";
import { renderLabores, unmountLabores } from "./labores.js";
import { renderLotes, unmountLotes } from "./lotes.js";
import { renderTrazabilidad, unmountTrazabilidad } from "./trazabilidad.js";
import { renderGuia, unmountGuia } from "./guia.js";
import { renderAgricultura, unmountAgricultura } from "./agricultura.js";
import { renderSimulador, unmountSimulador } from "./simulador.js";
import { agregarBotonExcel } from "./exportar.js";
import { agregarBotonesRespaldo } from "./respaldo.js";
import { initTema } from "./tema.js";
import { renderApuntes, unmountApuntes } from "./apuntes.js";
import { renderFlujoCaja, unmountFlujoCaja } from "./flujocaja.js";
import { renderPresupuesto, unmountPresupuesto } from "./presupuesto.js";
import { renderEscenarios, unmountEscenarios } from "./escenarios.js";
import { modoLocal, ESTRICTO, estaConectado, hayConexion } from "./db.js";
import { toast, el } from "./utils.js";
import { ensureUsuario, buildUsuarioPill } from "./usuario.js";
import { ensureCampo, buildCampoPill } from "./campo.js";

const views = {
  dashboard: { render: renderDashboard, unmount: unmountDashboard, label: "Dashboard" },
  ingresos: { render: renderIngresos, unmount: unmountIngresos, label: "Ingresos" },
  egresos: { render: renderEgresos, unmount: unmountEgresos, label: "Egresos" },
  flujocaja: { render: renderFlujoCaja, unmount: unmountFlujoCaja, label: "Flujo de Caja" },
  presupuesto: { render: renderPresupuesto, unmount: unmountPresupuesto, label: "Presupuesto" },
  escenarios: { render: renderEscenarios, unmount: unmountEscenarios, label: "Escenarios" },
  pesadas: { render: renderPesadas, unmount: unmountPesadas, label: "Pesadas" },
  existencias: { render: renderExistencias, unmount: unmountExistencias, label: "Existencias" },
  lotes: { render: renderLotes, unmount: unmountLotes, label: "Lotes de Ganado" },
  trazabilidad: { render: renderTrazabilidad, unmount: unmountTrazabilidad, label: "Trazabilidad" },
  guia: { render: renderGuia, unmount: unmountGuia, label: "Datos de guía" },
  simulador: { render: renderSimulador, unmount: unmountSimulador, label: "Simulador de margen" },
  agricultura: { render: renderAgricultura, unmount: unmountAgricultura, label: "Agricultura" },
  lluvias: { render: renderLluvias, unmount: unmountLluvias, label: "Lluvias" },
  labores: { render: renderLabores, unmount: unmountLabores, label: "Labores" },
  apuntes: { render: renderApuntes, unmount: unmountApuntes, label: "Apuntes" },
};

const GRUPOS_NAV = [
  { label: "", keys: ["dashboard"] },
  { label: "Contabilidad", keys: ["ingresos", "egresos", "flujocaja", "presupuesto", "escenarios"] },
  { label: "Hacienda y campo", keys: ["pesadas", "existencias", "lotes", "trazabilidad", "guia", "simulador"] },
  { label: "Agricultura", keys: ["agricultura"] },
  { label: "Campo", keys: ["lluvias", "labores", "apuntes"] },
];

// Qué se carga a mano y qué llega solo, pestaña por pestaña. Se muestra arriba de cada una.
//   tipo "manual": se carga acá.  "auto": se arma sola.  "mixto": se carga y además recibe datos solo.
const FLUJO = {
  dashboard: { tipo: "auto",
    carga: "Solo la cotización del dólar, en el casillero Cotización.",
    recibe: "Ingresos, Egresos, Pesadas, Existencias, Lotes de Ganado y Agricultura." },
  ingresos: { tipo: "manual",
    carga: "Las facturas de venta, una por una. La venta de un lote en Lotes de Ganado no genera la factura: se carga acá.",
    alimenta: "Dashboard, Flujo de Caja, Presupuesto y Escenarios." },
  egresos: { tipo: "manual",
    carga: "Las facturas de gastos, una por una. La compra de un lote no genera el gasto: se carga acá (rubro 2.9 Compra de hacienda).",
    alimenta: "Dashboard, Flujo de Caja, Presupuesto y Escenarios." },
  flujocaja: { tipo: "auto",
    carga: "Solo el saldo inicial y los supuestos (lo que pensás que va a pasar).",
    recibe: "Ingresos y Egresos (el gasto cuenta en el mes del vencimiento) y la cotización del Dashboard." },
  presupuesto: { tipo: "mixto",
    carga: "El presupuesto de cada rubro, año por año.",
    recibe: "Lo real sale solo de Ingresos y Egresos." },
  escenarios: { tipo: "auto",
    carga: "Nada: solo elegís el año base.",
    recibe: "Ingresos y Egresos del año y la cotización del Dashboard." },
  pesadas: { tipo: "manual",
    carga: "Los pesos de cada animal.",
    alimenta: "Trazabilidad (peso de cada caravana), Existencias (carga animal) y Dashboard." },
  existencias: { tipo: "mixto",
    carga: "Nacimientos, muertes, cambios de categoría, traslados entre DICOSE y los potreros.",
    recibe: "La compra y la venta de Lotes de Ganado entran solas, con su DICOSE. Los pesos salen de Pesadas.",
    alimenta: "Dashboard y la comparación de Trazabilidad. Una muerte con caravana también da de baja ese animal en Trazabilidad." },
  lotes: { tipo: "manual",
    carga: "La compra y la venta de cada lote.",
    alimenta: "Existencias: la compra (entrada) y la venta (salida) se cargan solas, con su DICOSE. También Dashboard y Trazabilidad. No genera facturas: Ingresos y Egresos se cargan aparte." },
  trazabilidad: { tipo: "mixto",
    carga: "Las caravanas (archivo del lector, Excel o pegadas) y los traslados, ventas y muertes de cada animal.",
    recibe: "El peso de cada caravana (de Pesadas), los datos del lote (de Lotes de Ganado) y la comparación con Existencias. Una muerte cargada en Existencias con caravana también da de baja el animal acá." },
  guia: { tipo: "manual",
    carga: "Los datos de cada titular (nombre, DICOSE, paraje y marca) para armar la ficha de la guía de propiedad y tránsito.",
    alimenta: "Nada: es un registro aparte. De acá bajás la ficha como imagen." },
  simulador: { tipo: "manual",
    carga: "Los datos de cada caso que querés probar (animales, pesos, días, costos). Los precios del momento (hacienda, ración, sanidad y campo) vienen cargados y los podés cambiar y guardar.",
    alimenta: "Nada: es una calculadora. No guarda los casos ni toca Lotes, Existencias ni los gastos reales." },
  agricultura: { tipo: "manual",
    carga: "Cada siembra (cultivo, chacra, hectáreas, costos y si el campo es propio o arrendado) y, cuando cosechás, los kg y el precio.",
    alimenta: "El bloque Agricultura del Dashboard. Es un registro aparte: las facturas de venta de granos y los gastos de insumos se cargan en Ingresos y Egresos." },
  lluvias: { tipo: "manual", carga: "Los milímetros de cada lluvia.", alimenta: "Nada: es un registro aparte." },
  labores: { tipo: "manual", carga: "Las labores que hacés.", alimenta: "Nada: es un registro aparte." },
  apuntes: { tipo: "manual", carga: "Lo que quieras anotar.", alimenta: "Nada: es un registro aparte." },
};
const FLUJO_CHIP = { manual: "Se carga a mano", auto: "Se alimenta solo", mixto: "Se carga y también recibe solo" };

function cartelFlujo(name) {
  const f = FLUJO[name];
  if (!f) return null;
  const linea = (titulo, texto) => {
    if (!texto) return null;
    const p = document.createElement("p");
    const b = document.createElement("strong");
    b.textContent = titulo + " ";
    p.appendChild(b);
    p.appendChild(document.createTextNode(texto));
    return p;
  };
  const box = document.createElement("div");
  box.className = "flujo-nota flujo-" + f.tipo;
  box.id = "flujo-nota";
  const chip = document.createElement("span");
  chip.className = "flujo-chip";
  chip.textContent = FLUJO_CHIP[f.tipo];
  const lineas = document.createElement("div");
  lineas.className = "flujo-lineas";
  [linea("Cargás acá:", f.carga), linea("Llega solo de:", f.recibe), linea("Alimenta a:", f.alimenta)].forEach((l) => l && lineas.appendChild(l));
  box.appendChild(chip);
  box.appendChild(lineas);
  return box;
}

let current = null;

function switchTo(name) {
  if (current && views[current]) views[current].unmount && views[current].unmount();
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  const container = document.getElementById("view-container");
  container.dataset.vista = name; // para estilos propios de cada pestaña (la foto del Dashboard)
  views[name].render(container);
  // "Descargar Excel" arriba a la derecha (Trazabilidad ya tiene el suyo, con la lista filtrada y el historial)
  if (name !== "trazabilidad") agregarBotonExcel(container, views[name].label);
  // el cartel va justo debajo del título de la pestaña
  const cartel = cartelFlujo(name);
  if (cartel) {
    const cab = container.querySelector(".page-head") || (container.querySelector("h1") && container.querySelector("h1").parentElement);
    if (cab) cab.after(cartel);
    else container.insertBefore(cartel, container.firstChild);
  }
  current = name;
  window.location.hash = name;
}

function initTabs() {
  const navEl = document.getElementById("nav-groups");
  GRUPOS_NAV.forEach((grupo) => {
    const groupEl = document.createElement("div");
    groupEl.className = "nav-group";
    if (grupo.label) {
      const labelEl = document.createElement("span");
      labelEl.className = "nav-group-label";
      labelEl.textContent = grupo.label;
      groupEl.appendChild(labelEl);
    }
    grupo.keys.forEach((key) => {
      const v = views[key];
      const btn = document.createElement("button");
      btn.className = "tab-btn";
      btn.dataset.view = key;
      btn.textContent = v.label;
      btn.addEventListener("click", () => switchTo(key));
      groupEl.appendChild(btn);
    });
    navEl.appendChild(groupEl);
  });
}

function initSyncPill() {
  const pill = document.getElementById("sync-pill");
  const dot = pill.querySelector(".sync-dot");
  const label = pill.querySelector(".sync-label");
  if (modoLocal) {
    dot.classList.add("off");
    label.textContent = "Modo local (este aparato)";
    return;
  }
  label.textContent = "Conectando…";
  if (!ESTRICTO) {
    estaConectado().then((ok) => {
      if (ok) {
        label.textContent = "Sincronizado";
      } else {
        dot.classList.add("err");
        label.textContent = "Sin conexión (guardando local)";
      }
    });
    return;
  }
  initSenal(dot, label);
}

// Sin señal no se puede cargar ni cambiar nada (todo lo que se guarda tiene que llegar a la nube):
// se mira lo que ya estaba en pantalla, y un cartel rojo avisa. Se vuelve a comprobar solo.
function initSenal(dot, label) {
  let banner = null;
  let intentosFallidos = 0;

  function mostrarBanner() {
    if (banner) return;
    const msg = el("span", { class: "sin-senal-msg" }, [
      el("strong", {}, "Sin señal. "),
      "Podés mirar lo que ya estaba cargado, pero no se puede cargar ni cambiar nada hasta que vuelva la conexión.",
    ]);
    const btn = el("button", { class: "sin-senal-btn", type: "button", id: "sin-senal-btn" }, "Reintentar");
    btn.addEventListener("click", async () => {
      if (btn.dataset.recargar === "1") { window.location.reload(); return; }
      btn.disabled = true;
      btn.textContent = "Probando…";
      const ok = await hayConexion({ maxEdad: 0 });
      btn.disabled = false;
      if (ok) return; // el cartel se va solo
      intentosFallidos += 1;
      toast("Todavía no hay conexión.", true);
      if (intentosFallidos >= 2) { btn.dataset.recargar = "1"; btn.textContent = "Recargar la app"; } else btn.textContent = "Reintentar";
    });
    banner = el("div", { class: "sin-senal", id: "sin-senal", role: "alert" }, [msg, btn]);
    const topbar = document.querySelector(".topbar");
    if (topbar && topbar.parentElement) topbar.insertAdjacentElement("afterend", banner);
    else document.body.prepend(banner);
  }

  let hayOk = false;
  function pintar(ok) {
    hayOk = ok;
    dot.classList.toggle("err", !ok);
    label.textContent = ok ? "Sincronizado" : "Sin conexión: no se puede cargar";
    document.body.classList.toggle("sin-red", !ok);
    if (ok) {
      intentosFallidos = 0;
      if (banner) { banner.remove(); banner = null; }
    } else {
      mostrarBanner();
    }
  }

  window.addEventListener("campogd:conexion", (e) => pintar(!!(e.detail && e.detail.ok)));
  // si una pantalla intentó guardar sin señal, se avisa con un cartelito (aunque esa pantalla no lo atrape)
  window.addEventListener("campogd:sin-conexion", (e) => toast((e.detail && e.detail.mensaje) || "Sin conexión: no se guardó nada.", true));
  window.addEventListener("online", () => hayConexion({ maxEdad: 0 }));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) hayConexion({ maxEdad: 5000 }); });
  // con señal se comprueba cada ~45 s (es una lectura mínima); sin señal, cada 5 s, para que el cartel se vaya apenas vuelva
  setInterval(() => { if (!document.hidden) hayConexion({ maxEdad: hayOk ? 45000 : 0 }); }, 5000);

  hayConexion({ maxEdad: 0 }).then(pintar);
}

function initUsuarioPill() {
  const syncPill = document.getElementById("sync-pill");
  const rightWrap = document.createElement("div");
  rightWrap.className = "topbar-right";
  rightWrap.style.marginLeft = "auto";
  syncPill.parentElement.insertBefore(rightWrap, syncPill);
  syncPill.style.marginLeft = "0";
  rightWrap.appendChild(buildUsuarioPill());
  rightWrap.appendChild(syncPill);
}

// El subtítulo de la marca pasa a mostrar con qué campo se está trabajando.
function initCampoPill() {
  const small = document.querySelector(".topbar .brand small");
  if (!small) return;
  small.classList.add("campo-pill");
  buildCampoPill(small);
}

// Al cambiar entre sol y luna, las pestañas con gráficos se vuelven a dibujar con los colores nuevos
// (las demás cambian solas, no hace falta tocarlas: así no se pierde nada de lo que se esté escribiendo).
document.addEventListener("campogd:tema", () => {
  if (!["dashboard", "flujocaja", "presupuesto"].includes(current)) return;
  const y = window.scrollY;
  switchTo(current);
  window.scrollTo(0, y);
});

document.addEventListener("DOMContentLoaded", () => {
  initTema(); // el sol y la luna también en las pantallas de entrada
  // primero quién sos, después con qué campo vas a trabajar
  ensureUsuario(() => {
    ensureCampo(() => {
      initTabs();
      initSyncPill();
      initUsuarioPill();
      initCampoPill();
      agregarBotonesRespaldo();
      initTema();
      const startView = (window.location.hash || "#dashboard").slice(1);
      switchTo(views[startView] ? startView : "dashboard");
    });
  });
});
