// Modo día / modo noche (el sol y la luna, arriba a la derecha).
// La elección se guarda en este aparato (localStorage "campogd_tema") y se mantiene al reabrir la app.
// Por defecto arranca en modo día. Los colores salen de variables de css/style.css (bloque data-tema="oscuro").
// index.html pone el atributo apenas carga la página para que no parpadee en claro antes de oscurecerse.
import { el } from "./utils.js";

const LS_TEMA = "campogd_tema";

export function getTema() {
  try { return localStorage.getItem(LS_TEMA) === "oscuro" ? "oscuro" : "claro"; } catch { return "claro"; }
}
const esOscuro = () => document.documentElement.getAttribute("data-tema") === "oscuro";

// ---- Gráficos (Chart.js): texto y líneas claros, y verdes/dorados más vivos para que se vean sobre fondo oscuro ----
// (los dorados conservan la misma diferencia entre sí que en modo día, para que se distingan las series)
const A_OSCURO = {
  "#1b5e20": "#5FB36A", "#2e7d32": "#7CC47F", "#8a6d1d": "#A47C1F", "#c9a227": "#E0B93A",
  "#b3261e": "#F0766B", "#5c7f67": "#8FB89A", "#9e7b1e": "#BF9528", "#405c48": "#7FA38A",
  "#b08b2a": "#D2A730", "#6d4c41": "#A98274",
};
function colorGrafico(c) {
  if (Array.isArray(c)) return c.map(colorGrafico);
  if (typeof c === "string") return A_OSCURO[c.trim().toLowerCase()] || c;
  return c;
}
function colorDeGraficos() {
  const C = window.Chart;
  if (!C || !C.defaults) return;
  C.defaults.color = esOscuro() ? "#C3CABD" : "#666666";
  C.defaults.borderColor = esOscuro() ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.1)";
}
function prepararGraficos() {
  const C = window.Chart;
  if (!C || C.__campogdTema) return;
  C.__campogdTema = true;
  C.register({
    id: "campogdTema",
    beforeUpdate(chart) {
      if (!esOscuro()) return;
      chart.data.datasets.forEach((ds) => {
        ds.backgroundColor = colorGrafico(ds.backgroundColor);
        ds.borderColor = colorGrafico(ds.borderColor);
      });
    },
  });
  colorDeGraficos();
}

// ---- Botón ----
const SOL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const LUNA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

function pintarBotones() {
  const t = getTema();
  document.querySelectorAll(".tema-op").forEach((b) => {
    const activo = b.dataset.tema === t;
    b.classList.toggle("active", activo);
    b.setAttribute("aria-pressed", activo ? "true" : "false");
  });
}

export function setTema(t) {
  const oscuro = t === "oscuro";
  try { localStorage.setItem(LS_TEMA, oscuro ? "oscuro" : "claro"); } catch { /* sin almacenamiento: vale para esta sesión */ }
  if (oscuro) document.documentElement.setAttribute("data-tema", "oscuro");
  else document.documentElement.removeAttribute("data-tema");
  colorDeGraficos();
  pintarBotones();
  // los gráficos ya dibujados se vuelven a armar con los colores nuevos (lo resuelve app.js)
  document.dispatchEvent(new CustomEvent("campogd:tema", { detail: oscuro ? "oscuro" : "claro" }));
}

function nuevoBoton() {
  const mk = (tema, icono, texto) => {
    const b = el("button", { type: "button", class: "tema-op", "data-tema": tema, "aria-label": texto, title: texto });
    b.innerHTML = icono;
    b.addEventListener("click", () => { if (getTema() !== tema) setTema(tema); });
    return b;
  };
  return el("div", { class: "tema-toggle", role: "group", "aria-label": "Modo de pantalla" }, [
    mk("claro", SOL, "Modo día"),
    mk("oscuro", LUNA, "Modo noche"),
  ]);
}

// Las pantallas de entrada (usuario y campo) tapan toda la app: también llevan su sol y su luna.
let vigilando = false;
function vigilarPantallasDeEntrada() {
  if (vigilando) return;
  vigilando = true;
  const poner = (n) => {
    if (n.nodeType === 1 && n.classList.contains("user-gate") && !n.querySelector(".tema-toggle")) {
      n.appendChild(nuevoBoton());
      pintarBotones();
    }
  };
  document.querySelectorAll(".user-gate").forEach(poner);
  new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach(poner))).observe(document.body, { childList: true });
}

export function initTema() {
  if (getTema() === "oscuro") document.documentElement.setAttribute("data-tema", "oscuro");
  prepararGraficos();
  vigilarPantallasDeEntrada();
  const der = document.querySelector(".topbar-right");
  if (der && !der.querySelector(".tema-toggle")) der.insertBefore(nuevoBoton(), der.firstChild);
  pintarBotones();
}
