#!/usr/bin/env python3
"""Lee el informe semanal de precios de hacienda del INAC y deja los precios en datos/precios-inac.json.

Lo corre un robot de GitHub (.github/workflows/precios-inac.yml) y el botón "Actualizar desde INAC" del
Simulador de margen lee ese archivo. El informe del INAC es público y trae solo hacienda GORDA
(novillo, vaca y vaquillona, en pie y en 4ta balanza). No trae terneros ni novillo flaco.

Uso:  python3 herramientas/leer_precios_inac.py                  (baja el PDF y actualiza el JSON)
      python3 herramientas/leer_precios_inac.py --pdf archivo.pdf (lee un PDF que ya está en el disco)
      python3 herramientas/leer_precios_inac.py --texto prueba.txt (lee texto ya extraído; para pruebas)
Si no puede leer bien el informe no toca el JSON y sale con error (el robot queda en rojo y GitHub avisa).
"""
import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
import urllib.request

PAGINA = "https://www.inac.uy/innovaportal/v/17274/37/innova.bs/precios-de-hacienda-bovinos-y-ovinos"
URL = "https://www.inac.uy/innovaportal/file/17274/1/precios-de-hacienda-bovina-y-ovina.pdf"
URL_VIEJA = "https://www.inac.uy/innovaportal/file/17275/1/precios-de-hacienda-bovina-y-ovina.pdf"
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
SALIDA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "datos", "precios-inac.json")
GRUPOS = ("novillo", "vaca", "vaquillona")
MESES = {"enero": 1, "febrero": 2, "marzo": 3, "abril": 4, "mayo": 5, "junio": 6, "julio": 7, "agosto": 8,
         "setiembre": 9, "septiembre": 9, "octubre": 10, "noviembre": 11, "diciembre": 12}


class ErrorLectura(Exception):
    pass


def sin_acentos(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def _pedir(url, aceptar):
    pedido = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": aceptar})
    with urllib.request.urlopen(pedido, timeout=60) as r:
        return r.read()


def buscar_enlace_pdf():
    """Mira la página de precios del INAC y devuelve el enlace al PDF (el número del archivo ya cambió una vez)."""
    try:
        html = _pedir(PAGINA, "text/html,*/*").decode("utf-8", "replace")
    except (OSError, ValueError):
        return None
    m = re.search(r'(?:href|src)=["\']([^"\']*/innovaportal/file/\d+/\d+/precios-de-hacienda-bovina-y-ovina\.pdf)["\']', html)
    return urllib.parse.urljoin(PAGINA, m.group(1)) if m else None


def bajar_pdf():
    """Baja el PDF: prueba el enlace que figura hoy en la página del INAC y, si falla, las direcciones conocidas."""
    global URL
    candidatas = []
    for u in (buscar_enlace_pdf(), URL, URL_VIEJA):
        if u and u not in candidatas:
            candidatas.append(u)
    errores = []
    for u in candidatas:
        try:
            datos = _pedir(u, "application/pdf,*/*")
        except (OSError, ValueError) as e:
            errores.append("%s: %s" % (u, e))
            continue
        if datos.startswith(b"%PDF"):
            URL = u
            return datos
        errores.append("%s: no es un PDF" % u)
    raise ErrorLectura("no pude bajar el PDF (%s)" % "; ".join(errores))


def extraer_texto(pdf_bytes):
    """Texto del PDF: primero con pdftotext y, si no está o no devuelve nada, con pypdf."""
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as f:
        f.write(pdf_bytes)
        ruta = f.name
    try:
        try:
            out = subprocess.run(["pdftotext", "-layout", ruta, "-"], capture_output=True, text=True, timeout=60)
            if out.returncode == 0 and out.stdout.strip():
                return out.stdout
        except (OSError, subprocess.SubprocessError):
            pass
        try:
            from pypdf import PdfReader
        except ImportError as e:
            raise ErrorLectura("no hay pdftotext ni pypdf para leer el PDF") from e
        texto = "\n".join((p.extract_text() or "") for p in PdfReader(ruta).pages)
        if not texto.strip():
            raise ErrorLectura("el PDF no tiene texto (puede ser una imagen)")
        return texto
    finally:
        os.unlink(ruta)


def _fecha(d, m, a):
    try:
        return dt.date(int(a), int(m), int(d))
    except ValueError:
        return None


def _anio(a, defecto):
    if a is None:
        return defecto
    a = int(a)
    return a + 2000 if a < 100 else a


def leer_fechas(texto):
    """Devuelve (desde, hasta, informe_al, inferida). 'hasta' es el último día de la semana relevada."""
    t = sin_acentos(re.sub(r"\s+", " ", texto)).lower()
    informe_al = None
    m = re.search(r"actualizado (?:al|el) (\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})", t)
    if m:
        informe_al = _fecha(m.group(1), m.group(2), _anio(m.group(3), None))
    desde = hasta = None
    # 14/12/2026 al 20/12/2026  |  14/12 al 20/12/2026
    m = re.search(r"semana (?:actual:? )?(?:del )?(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))? (?:al|a|-) (\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})", t)
    if m:
        a2 = _anio(m.group(6), None)
        a1 = _anio(m.group(3), a2)
        desde, hasta = _fecha(m.group(1), m.group(2), a1), _fecha(m.group(4), m.group(5), a2)
    if not hasta:
        # semana del 14 al 20 de diciembre de 2026  |  del 28 de diciembre al 3 de enero de 2027
        m = re.search(r"semana (?:actual:? )?(?:del )?(\d{1,2})(?: de ([a-z]+))? al (\d{1,2}) de ([a-z]+)(?: de (\d{4}))?", t)
        if m and m.group(4) in MESES:
            a2 = int(m.group(5)) if m.group(5) else (informe_al.year if informe_al else None)
            if a2:
                mes2 = MESES[m.group(4)]
                mes1 = MESES.get(m.group(2) or "", mes2)
                a1 = a2 - 1 if mes1 > mes2 else a2
                desde, hasta = _fecha(m.group(1), mes1, a1), _fecha(m.group(3), mes2, a2)
    inferida = False
    if not hasta and informe_al:
        # sin la semana escrita: el sábado anterior al informe (el informe sale a mitad de semana)
        hasta = informe_al - dt.timedelta(days=(informe_al.weekday() - 5) % 7 or 7)
        desde = hasta - dt.timedelta(days=6)
        inferida = True
    if not hasta:
        raise ErrorLectura("no encontré la semana del informe en el texto")
    if desde is None:
        desde = hasta - dt.timedelta(days=6)
    return desde, hasta, informe_al, inferida


ES_PRECIO = re.compile(r"^\d{1,2}[.,]\d{2,3}$")
ES_VARIACION = re.compile(r"^[-+\u2212\u2013]?\d{1,3}[.,]\d{1,2}%?$")


def num(s):
    return float(s.replace(",", ".").replace("\u2212", "-").replace("\u2013", "-").rstrip("%"))


def leer_filas(texto):
    """Filas de la tabla: (grupo, etiqueta, actual, anterior, variacion). Funciona con el texto en columnas o suelto."""
    tokens = texto.split()
    filas = []
    grupo = None
    inicio = 0
    i = 0
    while i < len(tokens):
        if i + 2 < len(tokens) and ES_PRECIO.match(tokens[i]) and ES_PRECIO.match(tokens[i + 1]) and ES_VARIACION.match(tokens[i + 2]):
            etiqueta = tokens[inicio:i]
            for w in etiqueta:
                g = sin_acentos(w).lower().strip(".,:;")
                if g in GRUPOS:
                    grupo = g
            # solo las últimas palabras antes de los números son la etiqueta de la fila
            filas.append((grupo or "", " ".join(etiqueta[-8:]), num(tokens[i]), num(tokens[i + 1]), num(tokens[i + 2])))
            i += 3
            inicio = i
        else:
            if sin_acentos(tokens[i]).lower().strip(".,:;") in GRUPOS and inicio == i:
                grupo = sin_acentos(tokens[i]).lower().strip(".,:;")
            i += 1
    return filas


NUM = r"\d{1,2}[.,]\d{2,3}"
FILA_DIRECTA = re.compile(
    r"\b(novillo|vaca|vaquillona)\s+((?:campo\s+)?(?:en\s+pie|(?:en\s+)?4ta\s+bza\.?|45\s+dias\s+a\s+levantar))\s+"
    r"(" + NUM + r")\s+(" + NUM + r")\s+([-+\u2212\u2013]?\d{1,3}[.,]\d{1,2})(?![\d.,])")


def leer_filas_directo(texto):
    """El informe actual (exportado de Power BI) trae cada fila en una línea: 'Novillo en 4ta bza. 5,950 5,997 -0,8',
    mezclada con textos de los gráficos y repetida en varias páginas. Se buscan esas líneas completas y se
    juntan las repetidas. Si la misma fila aparece con números distintos, el texto no es confiable."""
    t = sin_acentos(re.sub(r"\s+", " ", texto)).lower()
    vistas = {}
    for m in FILA_DIRECTA.finditer(t):
        g, tipo = m.group(1), m.group(2)
        valores = (num(m.group(3)), num(m.group(4)), num(m.group(5)))
        if vistas.setdefault((g, tipo), valores) != valores:
            raise ErrorLectura("la fila '%s %s' aparece con números distintos" % (g, tipo))
    return [(g, "%s %s" % (g.capitalize(), tipo), a, b, v) for (g, tipo), (a, b, v) in vistas.items()]


def elegir(filas, grupo):
    """La fila 'gordo en 4ta balanza' de cada grupo: tiene 4ta y no es 'campo', ni 45 días, ni en pie."""
    candidatas = []
    for g, et, actual, anterior, var in filas:
        e = " " + sin_acentos(et).lower() + " "
        if g != grupo or "4ta" not in e or "campo" in e or " 45 " in e or " pie " in e:
            continue
        # la etiqueta puede traer palabras sueltas de más al principio: solo importa lo que está después del grupo
        candidatas.append((et, actual, anterior, var))
    if len({(c[1], c[2]) for c in candidatas}) != 1:
        raise ErrorLectura("no pude identificar la fila de %s en 4ta balanza (encontré %d)" % (grupo, len(candidatas)))
    return candidatas[0]


def regrupar(filas):
    """Si el nombre del grupo está en una celda combinada (a mitad del bloque), el texto lo deja fuera de lugar.
    Entonces cada grupo empieza en la fila 'en pie' y los grupos van en el orden novillo, vaca, vaquillona."""
    bloques = []
    for f in filas:
        pie = re.search(r"(?:^|\s)(?:en\s+)?pie$", sin_acentos(f[1]).lower().strip())
        if pie or not bloques:
            bloques.append([])
        bloques[-1].append(f)
    if len(bloques) != len(GRUPOS):
        raise ErrorLectura("no pude ordenar las filas por grupo")
    return [(g, et, a, b, v) for g, bl in zip(GRUPOS, bloques) for (_, et, a, b, v) in bl]


def parsear(texto):
    desde, hasta, informe_al, inferida = leer_fechas(texto)
    elegidas = None
    filas = leer_filas_directo(texto)
    if filas:
        try:
            elegidas = {g: elegir(filas, g) for g in GRUPOS}
        except ErrorLectura:
            elegidas = None
    if elegidas is None:
        filas = leer_filas(texto)
        if len(filas) < 6:
            raise ErrorLectura("encontré solo %d filas de precios (esperaba unas 13)" % len(filas))
        try:
            elegidas = {g: elegir(filas, g) for g in GRUPOS}
        except ErrorLectura:
            filas = regrupar(filas)
            elegidas = {g: elegir(filas, g) for g in GRUPOS}
    for g, (_, actual, _, _) in elegidas.items():
        if not (1.0 < actual < 15.0):
            raise ErrorLectura("el precio de %s (%s) está fuera de lo razonable" % (g, actual))
    salida = {
        "fuente": "INAC",
        "semana_desde": desde.isoformat(),
        "semana_hasta": hasta.isoformat(),
        "informe_al": informe_al.isoformat() if informe_al else None,
        "novilloGordo": round(elegidas["novillo"][1], 3),
        "vacaGorda": round(elegidas["vaca"][1], 3),
        "vaquillonaGorda": round(elegidas["vaquillona"][1], 3),
        "detalle": [
            {"grupo": g, "categoria": " ".join(et.split()), "actual": a, "anterior": b, "variacion_pct": v}
            for g, et, a, b, v in filas
        ],
        "url": URL,
    }
    if inferida:
        salida["semana_inferida"] = True
    return salida


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pdf", help="leer este PDF en vez de bajarlo")
    ap.add_argument("--texto", help="leer este texto ya extraído (pruebas)")
    ap.add_argument("--salida", default=SALIDA, help="dónde dejar el JSON")
    a = ap.parse_args()
    texto = None
    try:
        if a.texto:
            with open(a.texto, encoding="utf-8") as f:
                texto = f.read()
        else:
            pdf = open(a.pdf, "rb").read() if a.pdf else bajar_pdf()
            texto = extraer_texto(pdf)
        nuevo = parsear(texto)
    except (ErrorLectura, OSError, ValueError) as e:
        print("ERROR: no se pudo leer el informe del INAC: %s" % e, file=sys.stderr)
        if texto:
            print("--- primeras líneas del texto que se leyó (para revisar el formato) ---", file=sys.stderr)
            print("\n".join(texto.splitlines()[:90]), file=sys.stderr)
        return 1

    anterior = None
    try:
        with open(a.salida, encoding="utf-8") as f:
            anterior = json.load(f)
    except (OSError, ValueError):
        pass
    sin_hora = lambda d: {k: v for k, v in (d or {}).items() if k != "leido"}
    if anterior and sin_hora(anterior) == sin_hora(nuevo):
        print("Sin cambios: semana del %s al %s, novillo %.3f, vaca %.3f" % (nuevo["semana_desde"], nuevo["semana_hasta"], nuevo["novilloGordo"], nuevo["vacaGorda"]))
        return 0
    nuevo["leido"] = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    os.makedirs(os.path.dirname(os.path.abspath(a.salida)), exist_ok=True)
    with open(a.salida, "w", encoding="utf-8") as f:
        json.dump(nuevo, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")
    print("Actualizado: semana del %s al %s, novillo %.3f, vaca %.3f, vaquillona %.3f" % (
        nuevo["semana_desde"], nuevo["semana_hasta"], nuevo["novilloGordo"], nuevo["vacaGorda"], nuevo["vaquillonaGorda"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
