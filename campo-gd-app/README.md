# Campo GD — Dashboard + Contabilidad

Primer módulo de la versión software de la planilla. Hecho con HTML/CSS/JS
simple (sin build, sin frameworks pesados) + Firebase, el mismo esquema que
Registro Mangas GD.

## Qué incluye esta versión

**Cartel de cada pestaña**: debajo del título de cada pestaña hay un cartel que
dice si **se carga a mano**, si **se alimenta sola** o si **se carga y también
recibe datos solos**, y de dónde le llegan y a dónde van. En resumen:
- *Se cargan a mano*: Ingresos, Egresos, Pesadas, Lotes de Ganado, Agricultura, Lluvias, Labores y Apuntes.
- *Se arman solas*: Dashboard (solo se escribe la cotización; también recibe de Agricultura), Flujo de Caja (solo
  saldo inicial y supuestos) y Escenarios.
- *Mixtas*: Existencias (la compra y venta de Lotes entran solas), Trazabilidad
  (peso, lote y comparación con Existencias llegan solos) y Presupuesto (lo real
  sale de Ingresos y Egresos).
- Lotes de Ganado **no** genera facturas: la venta se carga en Ingresos y la
  compra en Egresos (rubro 2.9). Los textos están en `js/app.js` (`FLUJO`).

**Descargar Excel**: en **todas las pestañas** (arriba a la derecha, al lado del
título) hay un botón **Descargar Excel**. Baja un archivo `.xlsx` con lo que se
ve en pantalla, respetando los filtros que tengas puestos: una hoja por cada
tabla, más una hoja "Resumen" con los cuadros de totales. Los montos, las
cantidades y las fechas salen como **números y fechas de verdad** (se pueden
sumar, ordenar y filtrar en Excel) y se muestran igual que en la app ("USD 1.234",
"7 %", dd/mm/aaaa). Las caravanas y los números de comprobante quedan como
texto para que Excel no les cambie los dígitos. Funciona sin conexión y sin
librerías externas (lo arma `js/exportar.js`). Trazabilidad conserva su propio
botón "Descargar Excel (lista filtrada)" con la hoja de Historial.

**Copia de seguridad**: al pie de la app (abajo de todo, en cualquier pestaña) hay
dos botones que bajan **toda la base**, de todos los campos, no solo lo que se ve
en una pestaña. **Copia de seguridad** baja un archivo `.json` con todo (sirve para
guardarlo o para pasárselo a quien ajusta el software); **Todos los datos en Excel**
baja un `.xlsx` con una hoja por tabla (más "Resumen" con la cantidad de registros y
"Ajustes"). Solo lee: no modifica nada. Si no hay conexión, avisa en rojo que la
copia tiene únicamente lo guardado en ese aparato (en la versión en internet, sin
conexión directamente no arma copias). Las tablas que entran están en
`COLECCIONES` de `js/respaldo.js`: si se agrega una colección nueva a la app, hay que
sumarla ahí.

**Restaurar copia**: el tercer botón del pie vuelve a cargar los datos desde un archivo
`.json` de copia de seguridad. Antes de escribir nada compara la copia con lo que hay hoy
y muestra una tabla por campo y tabla (en la copia / ya están iguales / faltan /
cambiados). **Nunca borra nada.** Tiene dos modos: *Solo agregar lo que falta*
(recomendado: no toca nada de lo ya cargado) y *Agregar lo que falta y volver al estado
de la copia lo que cambió* (reemplaza lo que hoy es distinto; antes baja sola una copia
de lo de hoy, `..._antes-de-restaurar_...json`, y pide confirmar). La lista de campos se
completa con los campos de la copia que falten, nunca se reemplaza. Se escribe en tandas
y se puede repetir sin duplicar (cada registro se escribe con su mismo id). Requiere
conexión. La lógica está en `js/respaldo.js` (`validarCopia`, `planificarRestauracion`,
`operacionesDe`) y la escritura en `js/db.js` (`escribirCrudo`).

**Modo día / noche**: arriba a la derecha (y en las pantallas de entrada) hay un sol y
una luna. El sol es el modo de siempre; la luna pasa toda la app a colores oscuros, para
trabajar de noche o con poca luz. Se recuerda en cada aparato (arranca en día) y al
imprimir siempre sale en claro. Los colores están como variables al principio de
`css/style.css` (`:root` para el día, `:root[data-tema="oscuro"]` para la noche); la lógica,
en `js/tema.js`. Los gráficos del Dashboard, Flujo de Caja y Presupuesto se vuelven a
dibujar al cambiar.

**Fotos de fondo**: la pantalla de entrada (usuario y campo) usa `assets/fondo-campo.jpg`,
el Dashboard `assets/fondo-dashboard.jpg` (franja arriba, antes del título) y Agricultura
`assets/fondo-agricultura.jpg`. Para cambiar una, se reemplaza el archivo por otro con el
mismo nombre (conviene que pese menos de ~300 KB). El estilo está al final de
`css/style.css` ("fotos de fondo").

**Varios campos**: al entrar, la app pregunta **con qué campo vas a trabajar**.
Cada campo tiene sus propios números (ingresos, egresos, hacienda, lluvias,
lotes, presupuesto, etc.), separados de los de los otros. Desde esa misma
pantalla podés **agregar un campo nuevo** o **renombrar** uno. Arriba, junto al
logo, siempre dice en qué campo estás ("Campo: ... · cambiar"). Lo que ya estaba
cargado antes queda en el primer campo ("Campo GD"). La cotización del dólar es
la misma para todos los campos. La lista de campos se comparte entre los
aparatos, igual que los datos.

**Dashboard**: KPIs de Ingresos/Egresos/Balance en $ y USD filtrados por año,
cotización del dólar editable con balance consolidado, y gráficos. También
un panel de **Hacienda** con Stock total, Hectáreas, **Carga ganadera
(UG/ha)** y **Ganancia diaria promedio (kg/día)** — se actualizan solos a
medida que cargás en Existencias, Potreros y Pesadas. Y un panel de
**Comercialización** con Precio promedio de compra y de venta (USD/kg),
Margen promedio (USD/kg) y Kg promedio por cabeza de compra y de venta —
sale solo de lo que cargues en Lotes de Ganado, todo convertido a USD con
la cotización para poder comparar. Y un panel de **Agricultura**, por
**campaña** (de abril a marzo, no por año): siembras, hectáreas (propias y
arrendadas), costo total (y por ha), ingreso y margen en USD. Sale solo de lo
que cargues en la pestaña Agricultura y da los mismos números que su resumen:
el costo suma todas las siembras, el ingreso y el margen solo las que ya tienen
cosecha (en las pasturas, por año). Arranca en la campaña más reciente y se
puede cambiar a otra o a "Todas".

**Contabilidad**:
- **Ingresos** / **Egresos**: carga de facturas y gastos ordenada por el
  **plan de cuentas**: se elige la **Categoría (rubro)** y el desplegable de
  **Concepto (subrubro)** muestra solo los conceptos de ese rubro (Ingresos:
  1.1 Venta de hacienda, 1.2 Agricultura, 1.3 Rentas y servicios, 1.4 Otros
  ingresos; Egresos: 2.1 Sanidad … 2.8 Otros y 2.9 **Compra de hacienda**, con
  un concepto por categoría más Comisión de compra y Flete de hacienda; la
  lista completa está en `js/utils.js`, en `PLAN_INGRESOS` y `PLAN_EGRESOS`).
  Con "Otro" se puede
  escribir un concepto libre. Egresos suma N° Comprobante y la **fecha de
  vencimiento de la factura** (opcional): el Flujo de Caja cuenta el gasto
  en el mes del vencimiento; si no se carga, en la fecha de la factura.
  Las dos hojas tienen un casillero **"Detalle / observaciones"** (texto
  libre, hasta 300 caracteres) para anotar de qué es la factura; se ve en la
  columna "Detalle" de la lista y en las filas de facturas del Flujo de Caja
  (nivel 4), así se entiende de un vistazo de dónde viene cada una. El
  escáner no lo completa: se escribe a mano.
  Las dos hojas tienen un botón **"Escanear factura"**: sacás una foto (o
  subís una) y prueba en dos pasos, automático:
  1. Busca el QR de la factura (**DGI Uruguay** — e-Factura, y también AFIP
     Argentina por si algún día hace falta) y, si lo puede leer, te muestra
     Fecha, Monto, Moneda y N° de comprobante para confirmar con un botón.
  2. Si no hay QR legible (pasa seguido si la foto es de la hoja entera y el
     QR queda chico o borroso), lee el texto de toda la factura y te
     **sugiere** Fecha, Monto, N° de Comprobante y Proveedor/Cliente —
     revisables y editables antes de confirmar, con botones para elegir
     entre varios candidatos si encontró más de uno (por ejemplo, varios
     montos en la factura).
  Si en algún momento el QR de DGI deja de leerse bien (por ejemplo si DGI
  cambia el formato), siempre cae solo al paso 2 en vez de mostrar una
  tarjeta vacía. La moneda ($ o U$S) no siempre viene en el QR — la app
  revisa el texto de la factura buscando "USD"/"U$S"/"dólares" para
  sugerirla sola, y siempre queda como un desplegable editable con un toque
  en la tarjeta de confirmación por si hay que corregirla. Corrige la
  orientación de fotos sacadas con el celular. El proveedor es el campo
  menos confiable de adivinar (el OCR se confunde fácil con logos y texto
  chico) — conviene revisarlo siempre.
- **Flujo de Caja**: plan de cuentas con códigos en la columna de la
  izquierda y los 12 meses del año en las columnas, más "Total anual". Cada
  categoría (fila verde) muestra el subtotal del mes; tocándola se ven sus
  conceptos, y tocando un concepto se ve cada factura cargada ahí. Los
  botones "Ver hasta" 1-2-3-4 abren de una todos los niveles (totales,
  categorías, conceptos, facturas). Se ve en pesos, en dólares o con todo
  pasado a dólares a la cotización del Dashboard. Incluye saldo inicial de
  caja, flujo neto, saldo acumulado y **supuestos** (se cargan por tipo →
  categoría → concepto, y las celdas con supuestos se marcan en amarillo).
- **Presupuesto**: presupuesto anual por categoría de egreso (y por
  ingresos totales), comparado contra lo real cargado, por año.
- **Escenarios**: grilla de sensibilidad del balance consolidado según
  variación del precio de hacienda y de la cotización del dólar, más 3
  escenarios de referencia (conservador/base/optimista).

**Hacienda y campo**:
- **Pesadas**: carga por caravana con cálculo automático de GDP (ganancia
  diaria de peso) y resumen (cantidad, min, max, promedio, GDP promedio).
  También podés **importar varias pesadas de una vez desde un Excel o CSV**
  (columnas Fecha, Caravana y Peso, en cualquier orden). También lee **el
  archivo que baja el lector (Tru-Test) tal cual**: EID, Date y Weight; si el
  archivo no trae peso, no se puede cargar acá (se carga en Trazabilidad).
  Las caravanas se guardan sin espacios y se comparan sin espacios.
- **Existencias**: movimientos de hacienda (Entrada/Salida, categoría,
  motivo y **DICOSE**), con stock actual/mortandad/ventas/compras por
  categoría, carga de potreros y hectáreas, y cálculo de carga animal.
  - Cada movimiento lleva el **DICOSE** en que ocurre (se elige de "Mis DICOSE"
    o se escribe; si tenés un solo DICOSE, viene completo). Los movimientos
    viejos quedan como "Sin DICOSE" hasta que los edites.
  - Motivo **"Traslado entre DICOSE"**: se carga una sola vez con el DICOSE de
    origen y el de destino. Se guarda como dos movimientos (Salida del origen y
    Entrada al destino), así que el stock total no cambia y no cuenta como
    compra, venta ni muerte. Al editar o borrar uno, se edita o borra el par.
  - Motivo **"Muerte"**: es siempre una **Salida** (al elegirlo, el movimiento pasa
    solo a Salida). Si murió un animal identificado, se pone su **Caravana** (o el
    VID; la app sugiere las que están en campo): al guardar, el animal se da de baja
    como **Muerto** en Trazabilidad (con la fecha, la causa y una nota en su
    historial), la cantidad queda en 1 y la categoría y el DICOSE se toman de la
    ficha del animal. Si el animal no está identificado, se deja la caravana vacía
    y queda solo en Existencias. Un movimiento atado a una caravana no se edita:
    se **borra** (la caravana vuelve a "En campo", si seguía como muerta) y se carga
    de nuevo. La baja hecha desde Trazabilidad ("Registrar muerte") no toca
    Existencias: por eso conviene cargar las muertes desde Existencias.
  - Panel **Stock por DICOSE**: cabezas por DICOSE y categoría según los
    movimientos, con una fila "Sin DICOSE" y el total.
- **Lotes de Ganado**: se carga en **dos pasos sobre el mismo lote**.
  1. **Registrar compra** el día que comprás (ID, categoría, cantidad,
     moneda, fecha, **DICOSE de quién compra**, kg totales, precio por kg,
     **comisión %** y **flete**). El lote queda "En campo". El DICOSE se elige
     de "Mis DICOSE" (o se escribe) y después se completa solo en Trazabilidad
     cuando elegís ese lote.
  2. Cuando lo vendés (meses o un año después), en la lista tocás **"Registrar
     venta"** en ese lote y cargás fecha, **DICOSE de donde sale**, **cabezas
     vendidas**, kg totales, precio por kg y **comisión %** de la venta. No hay
     que volver a escribir la compra. Las cabezas vendidas vienen con las
     compradas; si se murió alguna del lote, se baja el número (por ejemplo,
     22 comprados y 1 muerto: se venden 21). Ese número es el que sale de
     Existencias y el que se usa para la venta por cabeza, el GDP y los kg
     promedio de venta del Dashboard. La venta también tiene un casillero
     **Observaciones** (texto libre, hasta 300 caracteres: comprador, guía, lo
     que haga falta): se ve en la columna "Observaciones" de la lista y se suma a
     la nota del movimiento que la venta crea en Existencias.
  3. **Ver** (botón de cada lote en la lista): abre una **ficha** prolija con
     todos los datos del lote (compra, venta, margen, días, GDP, observaciones y
     quién cargó cada paso). Desde ahí se baja como **imagen (PNG)** o como
     **PDF** (los arma la propia app, sin ventana de impresión), o se usa
     **Copiar imagen** para pegarla directo en WhatsApp, un mail o un documento.
     La cabecera de la ficha (en pantalla, en la imagen y en el PDF) lleva el
     **logo del trigo**, el mismo ícono de la app (`icon-192.png`), que también
     está en el encabezado de la app y en las pantallas vacías.

  **Existencias se carga solo.** Al guardar la compra se crea la Entrada
  (motivo Compra) en el DICOSE de la compra, y al registrar la venta se crea
  la Salida (motivo Venta) en el DICOSE de donde sale; la categoría es la del
  lote y la cantidad es la de la compra (en la Entrada) o las cabezas vendidas
  (en la Salida). Esos movimientos quedan marcados "Lote X ·
  automático" y atados al lote: si corregís la compra o la venta se corrigen
  también, "Quitar venta" saca la salida y "Borrar" el lote borra sus
  movimientos. En Existencias no se editan (se corrigen desde el lote); sí se
  pueden borrar, con un aviso. Con un solo DICOSE en "Mis DICOSE", viene
  completo. Los lotes cargados antes de este cambio no crean la compra solos
  (ya se había cargado a mano en Existencias). Si una venta vieja nunca bajó de
  Existencias, al tocar "Editar venta" y guardar la app **pregunta** si
  descontarla ahora (si ya la cargaste a mano, se toca Cancelar y no se duplica);
  la venta que registres de ahora en adelante descuenta sola.
  Mientras escribís la venta ves en vivo el ingreso, el margen y el GDP.
  La **comisión** (intermediario: 2 %, 3 %, etc.) se **suma al costo** en la
  compra y se **resta al ingreso** en la venta, así el margen es el real. El
  **flete** de la compra es un monto total (en la moneda del lote) que se suma
  al costo del ganado; la comisión se calcula solo sobre los animales, no
  sobre el flete.
  Fórmulas: costo = kg compra × precio × (1 + comisión%) + flete · ingreso =
  kg venta × precio × (1 − comisión%) · margen = ingreso − costo · compra
  por cabeza = costo ÷ cabezas compradas · venta por cabeza = ingreso ÷
  cabezas vendidas · margen por cabeza = margen ÷ cabezas compradas (el costo
  de la que se murió ya está dentro del margen) · GDP = (kg venta ÷ cabezas
  vendidas − kg compra ÷ cabezas compradas) ÷ días.
  Cálculo automático de costo, ingreso, margen, días en el campo, GDP, precio
  por cabeza de compra y de venta y margen por cabeza; "Editar compra", "Editar venta" y "Quitar venta" (vuelve a
  "En campo") para corregir. Los precios del panel Comercialización del
  Dashboard ya incluyen las comisiones.
- **Trazabilidad**: un registro **por animal (por caravana)**. Sirve para saber,
  de cada ternero, de dónde vino (compra, lote, guía), en qué **DICOSE** está,
  por cuáles pasó y cómo salió (venta o muerte).
  - **Cargar animales**: elegís el lote (de Lotes de Ganado; completa fecha,
    categoría, origen y el DICOSE de la compra), el DICOSE donde queda, la
    procedencia y la guía, y pegás las caravanas (una por renglón, o armás un
    rango "desde / hasta"). También se pueden **importar desde Excel**: sirve
    **el archivo del lector tal cual** (EID, VID, Date, Time, NOTA, SEXO) o un
    Excel armado a mano (Caravana + opcionales Fecha, Categoría, DICOSE, Lote,
    Peso, Procedencia). El EID es la caravana (se guarda sin espacios) y el VID
    queda como "caravana visual"; la fecha del archivo manda sobre la de arriba;
    si arriba está Terneros o Terneras, el SEXO decide cuál es; NOTA pasa a
    observaciones; lo que el archivo no trae se completa con los datos de
    arriba. Una caravana que ya está en campo no se carga dos veces (ni la que
    viene repetida dentro del archivo). El buscador encuentra por EID o por VID.
  - **Hacienda por DICOSE**: cuántos animales hay en cada DICOSE, por categoría
    (la lista "Mis DICOSE" se arma ahí mismo, con nombre opcional). Si en
    Existencias ya cargás el DICOSE en los movimientos, se agregan las columnas
    **Existencias** y **Diferencia** ("faltan identificar N" / "sobran N" /
    "ok"). Ojo: un traslado hecho acá en Trazabilidad no crea el movimiento en
    Existencias; la columna Diferencia lo marca hasta que lo cargues allá.
  - **Lotes comprados e identificados**: compara lo comprado en Lotes de Ganado
    con las caravanas cargadas y avisa lo que falta, lo que sobra y los lotes
    ya vendidos que todavía tienen animales en campo.
  - **Registro de animales**: filtros por caravana, estado, DICOSE, lote y
    categoría. Se eligen varios y se **trasladan de DICOSE**, se registra la
    **venta** (comprador, guía, DICOSE de destino) o la **muerte**; cada
    movimiento queda en el historial del animal. La **ficha** de cada animal
    muestra todo su historial y sus pesos: las pesadas se leen de la pestaña
    Pesadas por número de caravana (con la ganancia diaria entre pesadas).
    "Descargar Excel" baja la lista filtrada con su historial (hoja
    "Animales" y hoja "Historial"; sin conexión baja un CSV).
  Los precios y márgenes siguen en Lotes de Ganado; acá solo va la identificación.
  Cada animal es un documento de la colección `animales`; la lista de DICOSE se
  guarda como ajuste de cada campo.
- **Datos de guía**: los datos de cada titular (nombre, RUT si tiene, N° DICOSE,
  paraje / ubicación, N° de registro de la marca y el dibujo de la marca) para
  completar la **guía de propiedad y tránsito**. De cada titular se arma la
  **ficha** como imagen (PNG, 1560 px de ancho), que se baja con "Descargar
  imagen" o se manda con "Compartir" (en el celular abre el menú de compartir).
  Con "Agregar otro titular" se suman más; "Editar" y "Borrar" están en la lista. El
  dibujo de la marca se saca con la cámara o se elige de la galería (se achica solo
  a 600 px). Es un registro **aparte**: no alimenta ninguna otra pestaña. Los
  titulares son los mismos para todos los campos (ajuste `titulares`, sin prefijo
  de campo) y entran en la copia de seguridad (en el Excel de la copia, el dibujo
  figura como "imagen: está en la copia JSON"; la imagen completa está en el JSON).
  La ficha se dibuja en `js/guia.js` con el mismo formato en todos los casos.
- **Simulador de margen** (en Hacienda y campo): una calculadora para probar cuánto
  deja el **engorde de novillo** (a pasto, pasto con ración o corral), la **recría** y la
  **cría**, antes de comprar o vender. Todo en USD. Arriba están los **precios del momento**
  (novillo gordo, vaca gorda, ternero, ternera, novillo flaco y vaquillona de reposición;
  ración de corral y suplemento; sanidad de engorde, recría y cría; costo del campo por
  hectárea). Los de hacienda salen de la nota de mercado del 18/12/2026; ración, sanidad,
  campo, ternera y vaquillona son **estimados** (marcados como tales) y se cambian con los
  valores de cada uno. **Carga semanal:** se ponen los precios de la semana, se elige la
  fecha y "Guardar precios de la semana" los deja como ajuste de cada campo
  (`simulador_precios`, para que todos arranquen con los mismos) y anota una línea en el
  **historial semanal** (`simulador_historial`: fecha, novillo gordo, vaca gorda, ternero,
  ternera y novillo flaco, con el cambio del novillo gordo contra la línea anterior en USD y
  en %). Misma fecha reemplaza la línea; no deja guardar fechas futuras ni anteriores a la
  última del historial; cada línea se puede borrar sin tocar los precios actuales. Arriba
  avisa cuántos días hace que no se actualizan si pasaron más de 7. Sin guardar, el cambio se
  usa igual en el cálculo pero no lo ven los demás aparatos. **Actualizar desde INAC:** el botón (arriba y en el panel de precios) trae solo el
  **novillo gordo** y la **vaca gorda** de la última semana del informe público de precios
  de hacienda del INAC, los guarda con la fecha del último día de esa semana y suma una línea
  al historial marcada "INAC" (esas líneas no traen terneros ni novillo flaco: el INAC no los
  publica, y se muestran con guiones). Si el informe es más viejo que lo ya cargado, o ya está
  cargado, o hay una línea hecha a mano con la misma fecha, no cambia nada y lo explica. Los
  terneros y el novillo flaco siguen a mano; si pasan más de 7 días avisa. La lista completa
  de la ACG (con terneros y reposición) es de suscripción y sus términos prohíben leerla con
  un robot: no se usa. El botón lee `datos/precios-inac.json` (vía raw.githubusercontent.com),
  que deja un robot de GitHub, ver "Robot de los precios del INAC" más abajo. Cada simulación muestra margen
  por animal (o por vaca), total, por día, por hectárea, margen antes y después de pagar el
  campo, precio de venta de equilibrio y precio máximo de compra, el desglose de ingresos y
  costos, y una tabla de sensibilidad explicada (precio de venta contra precio de compra; en
  cría, precio del ternero contra porcentaje de destete): casilleros verdes si ganás y rojos
  si perdés, el caso del usuario marcado "TU CASO", y un recuadro "Cómo leerlo con tu caso"
  con el efecto de cada 5 % y los precios (o el destete) mínimos para no perder. En los casilleros de precio del caso,
  vacío quiere decir "usar el del momento". **No guarda ningún caso** ni toca Lotes,
  Existencias, Ingresos ni Egresos. Las cuentas están en `js/simulador.js` (`calcLote`,
  `calcCria`). "Descargar Excel" baja los precios, los datos del caso, el desglose, la
  sensibilidad y el historial semanal de precios de la simulación que se está viendo.

**Agricultura** (grupo propio en la barra de arriba):
- **Registrar siembra** (paso 1): campaña (se propone sola según la fecha: de
  abril a marzo, por ejemplo 2026/27), **cultivo** (soja, maíz, girasol, trigo,
  cebada, avena, colza, raigrás, festuca, trébol y alfalfa), chacra, **tenencia**
  (Propio o Arrendado), hectáreas y fecha de siembra.
- **Costos por cultivo**: semilla, **siembra** (lo que cuesta sembrar, en su
  propia casilla), fertilizantes, agroquímicos, **combustible** (también en su
  casilla), otras labores, cosecha / confección, flete y acondicionamiento, y
  otros. Se cargan **en USD por hectárea** (lo normal) o **en USD en total**
  para toda la siembra: el casillero "Cargo los costos" lo elige. Abajo del
  formulario aparece el costo total y por hectárea mientras escribís.
- **Arrendamiento** (solo si la tenencia es Arrendado), siempre **por hectárea y
  por año**, pagado en: **USD por ha** (lo normal), **pesos por ha** (se pide la
  cotización del dólar, que viene del Dashboard y queda guardada en esa siembra)
  o **kg de soja por ha** (para los campos que se pagan en soja; se pide el
  precio de la soja en USD/tn). Todo se pasa a USD para sumarlo a los costos.
- **Praderas** (raigrás, festuca, trébol, alfalfa): aparece el cuadrito **Años
  estimados de duración** (propone 1, 4, 3 y 4 años; se puede cambiar). El costo
  de implantación (semilla, fertilizantes, etc.) se reparte en esos años y el
  arrendamiento se paga entero cada año. En la cosecha de una pradera se carga el
  **ingreso de un año**, así el margen es por año.
- **Registrar cosecha o ingreso** (paso 2): en la lista, el botón de la siembra
  pide fecha de cosecha, kg, precio USD/tn y gastos de venta % (granos), o el
  ingreso anual (praderas). Calcula ingreso, rinde (kg/ha), margen, margen por
  hectárea y costo por tonelada.
- **Costos y margen por cultivo**: una fila por cultivo (las praderas dicen
  "por año") con cada costo, el costo total y por hectárea, ingreso y margen;
  filtra por campaña y por tenencia, y muestra las hectáreas propias y
  arrendadas. El margen cuenta solo las siembras que ya tienen cosecha.
- Cada siembra es un documento de la colección `agricultura`. Las siembras que
  se cargaron antes de existir el selector (si las hubiera) se leen como costos
  en total y arrendamiento en USD por ha, sin cambiar sus números.

**Campo**:
- **Lluvias**: carga diaria de mm, con grilla mensual (días × meses)
  calculada sola, filtrable por año.
- **Labores**: trabajos de campo (potrero, área, tipo de labor, horas,
  gasoil), con resumen de horas y gasoil por tipo.
- **Apuntes**: mantenimiento de vehículos y equipos, con aviso de próximos
  vencimientos (30 días) arriba de la tabla.

Con esto ya está todo lo que tenía la planilla Excel, ahora como app.

## Quién cargó cada dato

La primera vez que abrís la app en un aparato, te pide el nombre — lo
guarda ahí (en ese navegador) y no lo vuelve a pedir. Ese nombre queda
guardado en cada Ingreso, Egreso, Pesada, movimiento de Existencias, Lote,
Lluvia, Labor, Siembra y Apunte que cargues, con un color propio (el mismo nombre
siempre tiene el mismo color, sin que haga falta configurar nada). Arriba a
la derecha hay una pastilla con tu nombre y un link "cambiar" por si te
equivocaste o varias personas comparten el mismo aparato.

Esto no es una contraseña ni una cuenta — cualquiera puede escribir
cualquier nombre. Es solo para saber quién cargó qué, no para restringir el
acceso.

## Si no hay señal

La app nunca se cuelga esperando a Firebase, pero **sin conexión no deja cargar ni
cambiar nada**: todo lo que se guarda tiene que llegar a la nube (antes se guardaba
solo en el aparato y esos datos nunca llegaban a los demás). Qué pasa sin señal:

- Aparece un cartel rojo arriba ("Sin señal. Podés mirar lo que ya estaba cargado, pero
  no se puede cargar ni cambiar nada…") y la pastilla pasa a "Sin conexión: no se puede
  cargar". Se puede mirar lo que ya estaba en pantalla.
- Si se intenta guardar, editar o borrar, no se hace nada y sale un aviso. Tampoco se da
  un guardado por bueno si la señal se corta justo en el medio (no se confirma en 20
  segundos): el aviso lo dice, para mirar la lista antes de volver a cargarlo.
- La conexión se comprueba de verdad (se le pregunta al servidor, no alcanza con que el
  teléfono diga "online"), cada ~45 segundos con señal (cada 5 sin señal), al volver a la
  app y al volver la señal. Apenas vuelve, el cartel se va solo y las pantallas se llenan
  solas. El botón
  "Reintentar" fuerza la comprobación; si no alcanza, ofrece "Recargar la app".
- Las copias de seguridad no se pueden armar sin conexión (no saldría una copia vacía
  o vieja).
- Se decide en `js/db.js` (`ESTRICTO`). En la compu de desarrollo (`localhost`) sigue el
  respaldo local para poder probar sin internet; se puede forzar el modo estricto ahí
  con `localStorage.campogd_estricto = "1"`. En "modo local" (sin Firebase configurado)
  no cambia nada.

## Carga ganadera (UG)

La Unidad Ganadera (UG) es la forma estándar de comparar carga animal entre
categorías de distinto tamaño: 1 UG equivale a una vaca de ~380-400 kg que
gesta y desteta un ternero. Los coeficientes que usa la app (Cocimano et
al., 1975 — la referencia clásica en Argentina/Uruguay) están en
`js/utils.js` (`UG_POR_CATEGORIA`), por si en algún momento los querés
ajustar a tu criterio.

## Probarla ya, sin configurar nada

La app funciona en **"modo local"** apenas la abrís: guarda los datos en
este navegador (localStorage) sin necesitar Firebase. Sirve para probar
todo el funcionamiento, pero **no sincroniza entre aparatos** y si borrás
los datos del navegador, se pierde.

Para probarla en tu computadora:

1. Abrí una terminal en esta carpeta.
2. Corré: `python3 -m http.server 8000` (o cualquier servidor local; no se
   puede abrir el `index.html` haciendo doble clic porque el navegador
   bloquea los módulos JS si no vienen de un servidor).
3. Andá a `http://localhost:8000` en el navegador.

## Pasar a modo "de verdad" (sincronizado entre tus aparatos)

Cuando quieras que los datos se sincronicen solos entre tu Mac, celular e
iPad (como en Registro Mangas GD):

1. Andá a [console.firebase.google.com](https://console.firebase.google.com)
   y creá un proyecto nuevo (ej: `campo-gd`).
2. Adentro del proyecto: **Compilación → Firestore Database → Crear base de
   datos** (modo producción, región `southamerica-east1` u otra cercana).
3. **Configuración del proyecto** (ícono de tuerca) → **Tus apps** → ícono
   `</>` (Web) → registrá una app → copiá el objeto `firebaseConfig`.
4. Pegalo en `js/firebase-config.js`, reemplazando los valores de ejemplo.
5. En **Firestore → Reglas**, para arrancar rápido:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /{document=**} {
         allow read, write: if true;
       }
     }
   }
   ```
   (Más adelante podemos sumarle usuario/clave si querés restringir el
   acceso.)
6. Recargá la app — el cartel de arriba a la derecha va a decir
   "Sincronizado" en vez de "Modo local".

Los datos que ya hayas cargado en modo local **no se migran solos** a
Firebase (quedan guardados aparte, en este navegador). Si ya cargaste datos
de prueba y querés arrancar limpio en Firebase, no hace falta hacer nada
más que configurar el paso de arriba.

## Publicarla en GitHub Pages

Igual que con Registro Mangas GD:

1. Creá un repositorio nuevo en GitHub (ej: `campo-gd-app`).
2. Subí el contenido de esta carpeta (`index.html`, `css/`, `js/`,
   `assets/`).
3. Configuración del repo → **Pages** → Source: rama `main`, carpeta `/
   (root)`.
4. En unos minutos queda publicada en
   `https://TU_USUARIO.github.io/campo-gd-app/`.

## Estructura de archivos

```
index.html          — página principal, arma la barra de navegación
css/style.css        — estilos (colores, tipografía, layout)
js/firebase-config.js — tus credenciales de Firebase (editar acá)
js/db.js              — capa de datos (Firestore o localStorage)
js/utils.js            — funciones y listas compartidas (plan de cuentas, formato, etc.)
js/ingresos.js          — vista de Ingresos (con dropdown de concepto y escáner)
js/egresos.js            — vista de Egresos (con dropdown de concepto y escáner)
js/dashboard.js           — vista de Dashboard (KPIs y gráficos)
js/flujocaja.js            — vista de Flujo de Caja (plan de cuentas por niveles)
js/presupuesto.js           — vista de Presupuesto vs Real
js/escenarios.js              — vista de Escenarios de Precio
js/pesadas.js                   — vista de Pesadas (con GDP e importar Excel / archivo del lector)
js/importar.js                    — utilidad de importación desde Excel/CSV (SheetJS)
js/facturaScanner.js                — escáner de factura por foto/QR de AFIP (jsQR)
js/usuario.js                         — quién sos, color por persona, insignia en las tablas
js/existencias.js                — vista de Existencias (stock, DICOSE y traslados, hectáreas, carga animal)
js/lotes.js                        — vista de Lotes de Ganado (compra-venta, márgenes)
js/agricultura.js                    — vista de Agricultura (siembras, costos, cosecha, margen por cultivo)
js/exportar.js                         — "Descargar Excel" de todas las pestañas (arma el .xlsx)
js/respaldo.js                       — copia de seguridad de toda la base (.json y Excel), botones al pie
js/tema.js                              — modo día / noche (sol y luna) y colores de los gráficos
js/trazabilidad.js                   — vista de Trazabilidad (registro por caravana, DICOSE, traslados)
js/guia.js                              — vista de Datos de guía (titulares y ficha como imagen)
js/simulador.js                        — vista del Simulador de margen (engorde, recría y cría; precios del momento)
herramientas/leer_precios_inac.py      — lee el PDF del INAC y deja datos/precios-inac.json (lo corre el robot)
datos/precios-inac.json                — último informe del INAC leído (novillo, vaca y vaquillona gordos)
../.github/workflows/precios-inac.yml  — robot de GitHub: cada 6 horas busca un informe nuevo del INAC
js/lluvias.js                        — vista de Lluvias (con grilla mensual)
js/labores.js                          — vista de Labores (con resumen por tipo)
js/apuntes.js                            — vista de Apuntes (mantenimiento)
js/campo.js                                — elegir/crear campo al entrar, y cambiar de campo
js/app.js                                  — navegación entre vistas
assets/logo_gd.png                          — tu logo
```

## Robot de los precios del INAC

El INAC publica una vez por semana (a mitad de semana) un PDF público con los precios de hacienda
gorda: novillo, vaca y vaquillona, en pie y en 4ta balanza
(página https://www.inac.uy/innovaportal/v/17274/37/innova.bs/precios-de-hacienda-bovinos-y-ovinos; el PDF es una
exportación de un tablero de Power BI y su número de archivo ya cambió una vez, por eso el lector busca el enlace
en la página y, si falla, prueba las direcciones conocidas).
`.github/workflows/precios-inac.yml` lo baja cada 6 horas con `herramientas/leer_precios_inac.py`,
lo lee (con `pdftotext` o `pypdf`) y, solo si cambió, guarda `datos/precios-inac.json` en el
repositorio con un commit. Toma como novillo gordo y vaca gorda las filas "en 4ta bza." (no las "Campo"
ni las de "45 días a levantar" ni las "en pie"). Si no puede leer bien el informe (formato distinto,
precio fuera de lo razonable, sin semana) **no toca el archivo** y sale con error: el robot queda en
rojo y GitHub avisa por mail al dueño del repositorio, y el botón sigue usando lo último bueno.
Se puede correr a mano desde la pestaña Actions > "Precios del INAC" > Run workflow, y desde una
terminal con `python3 campo-gd-app/herramientas/leer_precios_inac.py` (o `--pdf archivo.pdf`).
