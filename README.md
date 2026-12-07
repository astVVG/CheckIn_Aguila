# CheckIn Águila – Plataforma PWA de Control de Rondines, Mantenimiento Preventivo y Auditoría de Infraestructura

## Descripción

Hoy los rondines de vigilancia se registran en papel o se marcan sin comprobar que el guardia estuvo en el lugar, lo que genera "rondines fantasma". Las fallas de infraestructura no tienen trazabilidad: se reportan de palabra y se pierden. Además, muchas zonas del recorrido no tienen red, así que el registro no puede depender de una conexión constante. Por último, las incidencias críticas llegan tarde al supervisor. CheckIn Águila busca resolver esto con una PWA que funciona sin conexión, valida la ubicación y guarda evidencia de cada punto.

## Demo

URL de GitHub Pages: https://astvvg.github.io/CheckIn_Aguila/

## Restricciones del proyecto

1. 100% HTML, CSS y JavaScript Vanilla. Prohibido cualquier framework (React, Angular, Vue) y cualquier librería externa para PWA o base de datos (Workbox, Dexie, PouchDB, idb), ni CDNs.
2. Cero async/await. Toda la asincronía se hace con new Promise(), .then(), .catch() y Promise.all().
3. Producción en GitHub Pages bajo HTTPS en un subdirectorio (https://astvvg.github.io/CheckIn_Aguila/). Todas las rutas son relativas con "./" y nunca empiezan con "/". Debe verificarse en Android e iOS.

## Estructura de carpetas

```
CheckIn_Aguila/
├── README.md
├── .gitignore
├── .nojekyll
├── index.html
├── manifest.json
├── sw.js
├── offline.html
├── css/
│   └── styles.css
├── js/
│   ├── app.js
│   ├── db-helper.js
│   ├── outbox.js
│   ├── pre-permiso.js
│   ├── geo-helper.js
│   ├── camera-helper.js
│   ├── sync-client.js
│   ├── diagnostico-hw.js
│   ├── geocerca.js
│   ├── rondin.js
│   ├── tablero.js
│   ├── install.js
│   ├── sw-register.js
│   ├── router.js
│   └── storage-quota.js
├── icons/
└── data/
    ├── rutas.json
    ├── puntos.json
    ├── checklists.json
    ├── inspectores.json
    └── tickets.json
```

## Integrantes y módulos

| Integrante   | Nombre      | Módulo |
|--------------|-------------|--------|
| Integrante 1 | Astrid Valeria Ventura Gil | Arquitectura base, App Shell, manifest, instalabilidad y estrategias de caché. |
| Integrante 2 | Abril Aidee Medina Villa | Motor de persistencia IndexedDB y patrón Outbox multi-store. |
| Integrante 3 | Orlando Ruiz Santos | Background Sync, postMessage, geo-helper.js y camera-helper.js. |
| Integrante 4 | Angel Ocampo | Lógica de negocio, Haversine, validación secuencial de rutas y panel de supervisión. |

## Flujo de trabajo con git

- main está protegido por convención: nadie hace push directo.
- Cada integrante trabaja en su rama feature/iN-descripcion (ej. feature/i2-indexeddb-wrapper).
- Commits pequeños, en español, con prefijos feat, fix, docs, style, refactor.
- La integración a main es solo por Pull Request revisado por otro integrante.
- Antes de abrir el PR, hacer git pull origin main en la rama y resolver los conflictos localmente.

## Cómo ejecutar en local

El service worker no funciona con file://, así que hay que servir la carpeta con un servidor estático:

- Extensión Live Server de VS Code, o
- `python -m http.server 8080` y abrir http://localhost:8080

## Arquitectura de IndexedDB

Base de datos `checkin-aguila-db`, versión 1. El código está en dos archivos:

- `js/db-helper.js`: wrapper promisificado de IndexedDB. Abre la base, crea los stores y tiene el CRUD y los estados de sincronización.
- `js/outbox.js`: patrón Outbox. Guarda primero en IndexedDB y después intenta enviar a la API.

Los dos archivos no usan `window` ni `document` para su lógica, así que se cargan igual en la página (`<script>`) y en el service worker (`importScripts`). Todo se publica en `self.DB` y `self.Outbox`.

### Object Stores

| Store | Llave primaria | Índices | Qué guarda |
|-------|----------------|---------|------------|
| `rutas_control` | `idRuta` | `turno` | Cada ruta con sus puntos de control completos y en orden (`puntos[]`): coordenadas, radio de geocerca, `esInteriorSinGPS` y checklist |
| `checklists_zona` | `codigoZona` | — | Ítems de verificación de cada zona |
| `outbox_rondines` | `folioRondin` | `estatusSync`, `idRuta`, `idInspector` | Registros de rondín (`RegistroRondin`) |
| `ordenes_mantenimiento` | `folioTicket` | `estatusSync`, `folioRondinOrigen`, `prioridad` | Tickets de mantenimiento (`TicketMantenimiento`) con su foto en base64 |

Los stores se crean en `onupgradeneeded`, que solo corre cuando la base es nueva o cuando sube `DB_VERSION`. Para agregar un store en el futuro hay que subir la versión a 2.

Los puntos de control se guardan dentro de cada ruta y no en un store aparte: así, al abrir una ruta sin red, ya trae todo lo que necesita la geocerca y el checklist en una sola lectura.

### Catálogos del turno

Al abrir la app, `Outbox.cargarCatalogos()` descarga `rutas.json`, `puntos.json` y `checklists.json` (pasan por el Cache First con TTL del service worker) y los guarda en `rutas_control` y `checklists_zona` en una sola transacción. Si no hay red ni caché, la app trabaja con lo que ya estaba en IndexedDB.

### Transacciones

Todas las operaciones usan la función `transaccion(stores, modo, operacion)`:

- Se usa `readonly` para leer y `readwrite` para escribir.
- La promesa se cumple en `tx.oncomplete`, cuando los datos ya quedaron guardados, y no en `req.onsuccess`.
- Se rechaza en `tx.onerror` o `tx.onabort`. Si una validación falla dentro de la transacción, se llama `tx.abort()` y no se guarda nada.
- Se reutiliza una sola conexión. Si otra pestaña sube la versión, `onversionchange` la cierra para no bloquearla.

**Encolado dual:** `DB.guardarRondinConTicket(rondin, ticket)` abre una sola transacción sobre `outbox_rondines` y `ordenes_mantenimiento`. O se guardan los dos o ninguno: nunca queda un ticket sin su rondín. Se usa `add` y no `put`, para que un folio repetido falle en lugar de sobrescribir.

### Estados de sincronización

```
            envío correcto
pendiente ──────────────────> sincronizado   (bloqueado, RN-07)
    │  ▲
    │  │ el supervisor lo reintenta
    ▼  │
 escalado   (3 rechazos del servidor)
```

| Estado | Significado |
|--------|-------------|
| `pendiente` | Guardado en el dispositivo, falta enviarlo |
| `sincronizado` | El servidor lo confirmó. Ya no se puede modificar |
| `escalado` | El servidor lo rechazó 3 veces (`MAX_INTENTOS_SYNC`). Deja de reintentarse solo para no entrar en un ciclo infinito y queda para revisión del supervisor |

- Una **falla de red** no cuenta como intento: el registro sigue `pendiente`.
- Una **respuesta de error del servidor** suma un intento en `intentosSync` y guarda el motivo en `ultimoError`.
- `DB.reintentarEscalado(store, folio)` regresa un registro escalado a `pendiente`.

### Reglas de negocio que cuida la capa de datos

- **RN-05:** un ticket no se guarda sin `evidenciaFotoBase64`, con una prioridad distinta de `baja`, `media` o `critica`, o sin descripción.
- **RN-07:** `timestampInicio` y `timestampCierre` deben ser números (`Date.now()`) y el cierre no puede ser anterior al inicio. `DB.actualizar()` rechaza cambios a un registro `sincronizado` (`RegistroBloqueadoError`) y a los campos de folio y de tiempo (`CampoInmutableError`).

### Patrón Outbox

1. `Outbox.registrarRondin(rondin, ticket)` guarda en IndexedDB como `pendiente`. Desde aquí el registro ya está a salvo aunque se cierre la app.
2. Dispara el evento `outbox:encolado` en la página.
3. Si hay red, llama a `Outbox.sincronizarPendientes()`.

`Outbox.sincronizarPendientes()` lee los pendientes de los dos stores con `DB.obtenerPendientes()` y los envía **en paralelo con `Promise.all()`**. Cada envío atrapa su propio error, así que una falla no detiene a los demás. Al terminar resuelve con `{ total, enviados, fallosRed, fallosServidor, escalados, errores }` y dispara `outbox:actualizado`. Si se llama mientras ya está sincronizando, devuelve la misma promesa para no mandar registros duplicados.

La API es simulada: `https://jsonplaceholder.typicode.com/posts` (configurable en `Outbox.config`).

### Uso desde los otros módulos

**Integrante 4 (lógica del rondín):**

```js
Outbox.registrarRondin({
  idRuta: 'RUTA-NOC',
  idPunto: 'PTO-004',
  idInspector: 'INS-001',
  timestampInicio: inicio,           // Date.now() al iniciar el punto
  timestampCierre: Date.now(),       // Date.now() al cerrar el punto
  coordenadas: null,
  metodoValidacion: 'codigo_interior',
  respuestasChecklist: [{ idItem: 'SOT-02', respuesta: 'Falla' }]
}, {
  prioridad: 'critica',
  descripcionFalla: 'Fuga en la bomba principal',
  evidenciaFotoBase64: fotoComprimida
}).then(function (resultado) {
  console.log(resultado.folios);     // { folioRondin, folioTicket }
});
```

Lecturas: `DB.obtenerRutasPorTurno('nocturno')`, `DB.obtenerRuta('RUTA-NOC')`, `DB.obtenerChecklist('ZN-SOTANO')`, `DB.resumenOutbox()`.

**Integrante 3 (Background Sync):** en `sw.js` se cargan los dos archivos y el evento `sync` usa el mismo motor:

```js
importScripts('./js/db-helper.js', './js/outbox.js');

self.addEventListener('sync', function (event) {
  if (event.tag === 'sync-checkin') {
    event.waitUntil(
      Outbox.sincronizarPendientes().then(function (resumen) {
        // aquí va el postMessage a las pestañas
        if (resumen.fallosRed > 0) {
          throw new Error('Sin red: el navegador reintentará');
        }
      })
    );
  }
});
```

En la página, el evento `outbox:encolado` es el momento de registrar la etiqueta `sync` (y el fallback `online` en navegadores sin `SyncManager`).

### Verificación en DevTools

Application → IndexedDB → `checkin-aguila-db`: aparecen los 4 stores. La vista de Inicio muestra la tabla "Bandeja de salida" con los conteos de cada estado.

## Fórmula de geocerca (Haversine)

Código: `js/geocerca.js` (`self.Geocerca`). Es lógica pura (no usa `window` ni `document` ni sensores): recibe la lectura que entrega `GeoHelper.obtenerPosicion()` y decide si el punto se puede registrar. Así el sensor (Integrante 3) y la regla de negocio (Integrante 4) quedan separados.

La distancia entre el dispositivo y el punto de control se mide sobre la superficie de la Tierra, no en línea recta en un plano:

```
a = sin²(Δφ / 2) + cos φ1 · cos φ2 · sin²(Δλ / 2)
c = 2 · atan2( √a, √(1 − a) )
d = R · c
```

- φ = latitud y λ = longitud, convertidas a radianes (`grados · π / 180`).
- Δφ y Δλ son las diferencias entre el dispositivo y `(latitudRef, longitudRef)`.
- R = 6 371 000 m (radio medio de la Tierra, el mismo de `geo-helper.js`), así que `d` sale en metros.
- `atan2` en lugar de `asin` es más estable con distancias muy cortas, como los 50 m de una geocerca.

Ejemplo con los datos del proyecto: de la caseta (PTO-001) al estacionamiento norte (PTO-002) hay unos 122 m. Si el guardia marca la caseta parado en el estacionamiento, queda 72 m fuera del radio de 50 m y el registro se bloquea.

### Decisión de la geocerca (RN-01 y RN-02)

`Geocerca.evaluarProximidad(punto, posicion, errorGps)` devuelve uno de cuatro resultados:

| Condición | Resultado | Qué pasa |
|-----------|-----------|----------|
| `esInteriorSinGPS: true` | `plan_b` | No se pide GPS: se exige el `codigoZona` rotulado en el muro (RN-02) |
| Error de GPS (`TIMEOUT`, `NO_DISPONIBLE`, `PERMISO_DENEGADO`, `CANCELADO`) | `plan_b` | Plan B de verificación física (RN-02) |
| `accuracy` > 100 m | `plan_b` | La lectura no sirve, típico en interiores (RN-02) |
| 40 m < `accuracy` ≤ 100 m | `reintentar` | La señal no alcanza para decidir; se pide salir a un área abierta |
| `accuracy` ≤ 40 m y distancia > `radioGeocercaMetros` | `fuera` | Registro bloqueado: "Estás a 122 m del punto: 72 m fuera del rango permitido de 50 m" (RN-01) |
| `accuracy` ≤ 40 m y distancia ≤ radio | `dentro` | Se valida con `metodoValidacion: 'gps_geocerca'` |

`Geocerca.validarCodigoZona(punto, texto)` compara el código capturado sin importar mayúsculas ni espacios y, si coincide, valida con `metodoValidacion: 'codigo_interior'`.

## Lógica de negocio del rondín

Código: `js/rondin.js` (`self.Rondin`) con las reglas, y `js/app.js` con la interfaz de la vista Rondín.

Flujo de cada punto: **Iniciar punto → validar presencia (GPS o código) → checklist → ticket (si hubo falla) → Cerrar punto**.

| Regla | Dónde se cumple |
|-------|-----------------|
| RN-01 / RN-02 | `Geocerca.evaluarProximidad` y `validarCodigoZona`. `Rondin.cerrarPunto` rechaza cerrar un punto sin validación aprobada |
| RN-03 | `Rondin.puedeIniciarPunto`: un punto solo se inicia si todos los anteriores están completados u omitidos. `Rondin.omitirPunto` solo acepta "Acceso bloqueado" o "Área restringida" y deja el registro en la bitácora con `omitido: true` |
| RN-04 | `Rondin.validarChecklist`: cada ítem debe tener `OK`, `Falla` o `No Aplica`. La interfaz marca en rojo los que faltan |
| RN-05 | Al marcar una `Falla` se despliega el ticket con descripción generada (`Rondin.borradorTicket`) y la foto es obligatoria antes de cerrar |
| RN-07 | `timestampInicio` se toma al tocar "Iniciar punto" y `timestampCierre` al cerrar, ambos con `Date.now()`. No hay campos de hora en la interfaz |

La sesión del rondín (ruta, inspector y estado de cada punto) se guarda en `localStorage`, así que si se cierra la app a medio recorrido se retoma donde se quedó. Cada punto cerrado u omitido se encola con `Outbox.registrarRondin()` del Integrante 2 (rondín + ticket en una sola transacción).

### Ticket automático y prioridad

Cuando el checklist tiene al menos una falla, el ticket se arma solo: `[ZN-SOTANO] Sótano de bombeo: falla en bomba principal sin fugas.` La prioridad se sugiere así:

- **critica**: la falla compromete la seguridad (fugas, agua, eléctrico, extintores, evacuación, accesos, perímetro, cámaras). En este caso el inspector no puede bajarla.
- **media**: dos o más fallas en el mismo punto.
- **baja**: una sola falla menor.

El inspector puede subir la prioridad y agregar observaciones.

## Panel de supervisión

Código: `js/tablero.js` (`self.Tablero`).

### Tablero de cumplimiento por turno

Turnos: matutino 06:00–14:00, vespertino 14:00–22:00 y nocturno 22:00–06:00. El nocturno cruza la medianoche, por eso de 00:00 a 05:59 cuenta para la jornada del día anterior.

Para la jornada y el turno elegidos, el tablero lee `rutas_control` y `outbox_rondines` y calcula por ruta (de la última sesión dentro del turno):

- **% de cumplimiento** = puntos completados / puntos de la ruta. Los omitidos se muestran aparte porque están justificados pero no se visitaron.
- **Fuera de tolerancia**: si entre el cierre de un punto y el inicio del siguiente pasan más minutos que `toleranciaMinutos` de la ruta.
- Fallas detectadas, tickets del turno y registros que faltan por sincronizar.
- Alerta con los tickets **críticos** que no están resueltos (locales y de `tickets.json`).

### Bandeja de tickets

Une los tickets guardados en el dispositivo (`ordenes_mantenimiento`) con los del servidor (`./data/tickets.json`, Network First). Se ordenan por prioridad (crítica primero) y estado de atención, y se pueden filtrar. Si no hay red se ven los del dispositivo y la última copia en caché.

### Integración con los módulos de hardware (Integrante 3)

| Paso del rondín | Función | Qué devuelve |
|-----------------|---------|--------------|
| Validar ubicación | `GeoHelper.obtenerPosicion()` (pre-permiso + `getCurrentPosition`) | `{ lat, lng, precisionMetros }` → se pasa a `Geocerca.evaluarProximidad()` |
| Error del GPS | rechazo con `error.codigo` | `Geocerca` activa el Plan B con el código de zona |
| Evidencia de la falla | `CameraHelper.capturarEvidencia({ titulo })` | `{ base64 }`, ya comprimida a 800 px JPEG 0.7 (RN-06), va a `evidenciaFotoBase64` |
| Foto cancelada | rechazo con `error.codigo === 'CANCELADO'` | No se puede cerrar el punto: la foto es obligatoria (RN-05) |

Al cerrar el punto, `Outbox.registrarRondin()` dispara `outbox:encolado` y `sync-client.js` registra el Background Sync. Cuando el service worker termina de sincronizar, `sync-client.js` dispara `outbox:actualizado` y el tablero y la bandeja de tickets se vuelven a pintar solos.

## Estrategias de caché

| Recurso | Estrategia | Caché | Detalle |
|---------|------------|-------|---------|
| App Shell (HTML, CSS, JS, iconos, manifest) | Cache First | checkin-aguila-shell-vN | Se precachea en install y se sirve sin red. |
| Datos del turno (rutas, puntos, checklists, inspectores) | Cache First con TTL de 24 h | checkin-aguila-datos-vN | Cada copia lleva la cabecera x-sw-timestamp. |
| Tickets e historial (tickets.json) | Network First con FIFO de 30 | checkin-aguila-dinamica-vN | Red primero, caché como respaldo. |

### App Shell (Cache First)

En el evento install se precachean con cache.addAll todos los archivos del arreglo APP_SHELL (index, offline, manifest, estilos, scripts e iconos). Después las peticiones se responden desde caché y solo van a la red si el archivo no existe. La constante VERSION da nombre a las cachés; al subirla (por ejemplo de v1 a v2) se instala un caché nuevo y en activate se borran todas las cachés que empiezan con "checkin-aguila-" y no están vigentes.

### Datos del turno (Cache First con TTL de 24 h)

Cuando se guarda un recurso en CACHE_DATOS se crea una copia de la respuesta con la cabecera x-sw-timestamp con el valor de Date.now(). Al pedirlo se lee esa cabecera: si han pasado menos de 24 horas se responde desde caché sin usar la red; si no, se consulta la red y se guarda la copia nueva. Si la red falla se devuelve la copia vencida, porque un guardia debe poder terminar su turno sin conexión aunque los datos tengan más de 24 horas. Solo si no hay copia alguna se responde un JSON con status 503 y { "error": "sin_conexion_y_sin_cache" }. En install se intenta precargar estos datos, pero un fallo de red no cancela la instalación.

### Tickets e historial (Network First con FIFO de 30)

Los tickets cambian constantemente, así que un dato en caché puede estar desactualizado. Por eso se intenta primero la red y la copia en CACHE_DINAMICA solo se usa si no hay conexión. La clave de cada copia es la URL completa, con query. Para no crecer sin límite, después de cada guardado limitarCache deja máximo 30 entradas: cache.keys() devuelve las entradas en orden de inserción, así que borrar las primeras es expulsar las más antiguas (FIFO). Antes de guardar se elimina la entrada de la misma URL para que al reinsertarse quede como la más reciente.

### Gestión de cuota

En el cliente, js/storage-quota.js usa navigator.storage.estimate() para mostrar el uso y la cuota en MB y el porcentaje en la vista de Inicio, con una advertencia si se pasa del 80 %. También consulta persisted() y, si aún no es persistente, llama persist() para que el navegador no borre los datos cuando falte espacio. En el service worker, si cache.put falla con QuotaExceededError se expulsa por FIFO la mitad de CACHE_DINAMICA y se reintenta una sola vez. Si vuelve a fallar solo se registra en consola y la respuesta al usuario se entrega igual.

## Instalación

- Android / Chrome: la app escucha el evento beforeinstallprompt, guarda el evento y muestra el botón propio "Instalar". Al tocarlo se llama prompt() y el navegador muestra el diálogo de instalación.
- iOS / Safari: Safari no soporta beforeinstallprompt, así que la app muestra una guía manual: tocar Compartir, elegir "Agregar a inicio" y confirmar con "Agregar". iOS se detecta por capacidades del navegador (pantalla táctil y navigator.standalone o -webkit-touch-callout) y no por userAgent.

## Sincronización en segundo plano (Integrante 3)

Archivos: `sw.js` (eventos `sync` y `message`) y `js/sync-client.js` (lado de la página).

### Flujo

1. `Outbox.registrarRondin()` guarda el rondín y su ticket en IndexedDB como `pendiente` y dispara `outbox:encolado`.
2. Si no hay red, `sync-client.js` registra la etiqueta `sync-checkin` con `registration.sync.register()`. Si la página intentó enviar y el resumen trae `fallosRed > 0`, también la registra.
3. Cuando vuelve la conexión el navegador despierta al service worker **aunque la PWA esté cerrada** y dispara `sync`. El SW carga `db-helper.js` y `outbox.js` con `importScripts` y llama a `Outbox.sincronizarPendientes()`, que envía `outbox_rondines` y `ordenes_mantenimiento` en paralelo con `Promise.all()`.
4. Si quedan registros sin red, la promesa de `event.waitUntil` se rechaza y el navegador reintenta más tarde. En `event.lastChance` ya no se rechaza: se avisa a la interfaz y los registros siguen `pendiente`.

### postMessage (bidireccional)

| Dirección | Mensaje | Para qué |
|-----------|---------|----------|
| SW → página | `SYNC_COMPLETADO` + `resumen` | La página dispara `outbox:actualizado` (se refresca la tabla de la bandeja) y muestra un aviso. |
| SW → página | `SYNC_AGOTADO` | El navegador dejó de reintentar. |
| Página → SW | `SINCRONIZAR_AHORA` | Botón "Sincronizar ahora"; la respuesta llega por un `MessageChannel`. |
| Página → SW | `OBTENER_VERSION` | Diagnóstico: devuelve la `VERSION` de las cachés. |

Los eventos que llegan del SW llevan `origen: 'service-worker'` para que la página no vuelva a registrar el sync y no se forme un ciclo.

### Fallback para Safari / iOS

Safari y Firefox no tienen `SyncManager`. Solo en esos navegadores (`!('SyncManager' in window)`) se escucha `window.addEventListener('online')`; al volver la red se esperan 2 s para que se estabilice y se llama `Outbox.sincronizarPendientes()` desde la página. Además, al abrir la app se revisa si hay pendientes de un turno anterior. El candado de `Outbox` evita envíos dobles si se llama dos veces.

## Módulos de hardware (Integrante 3)

### Pre-Permiso ético (`js/pre-permiso.js`)

- Ningún sensor se activa al abrir la app: GPS y cámara solo se encienden al tocar un botón.
- Antes de `getCurrentPosition()` o `getUserMedia()` se muestra una tarjeta que explica para qué se usa el sensor, qué se guarda y que se puede negar.
- Con `navigator.permissions.query()` se revisa el estado: si ya está `granted` no se repite la tarjeta; si está `denied` se explica cómo reactivarlo en los ajustes. Safari no soporta `query({ name: 'camera' })`, en ese caso siempre se muestra la tarjeta.

### Geocerca y calidad de señal (`js/geo-helper.js`)

Distancia con la fórmula de Haversine (R = 6 371 000 m):

```
a = sin²(Δφ/2) + cos φ1 · cos φ2 · sin²(Δλ/2)
c = 2 · atan2(√a, √(1−a))
d = R · c
```

`coords.accuracy` es el radio de error en metros de la lectura:

| Precisión | Resultado |
|-----------|-----------|
| ≤ 40 m | Válida. Si `d > radioGeocercaMetros` se bloquea indicando cuántos metros faltan (RN-01). |
| 41 a 100 m | Insuficiente: se pide reintentar en un área abierta. |
| > 100 m | Plan B con el código de zona (RN-02). |

`esInteriorSinGPS: true` no enciende el GPS y va directo al Plan B. Un `TIMEOUT`, falta de señal o permiso negado también activan el Plan B. `metodoValidacion` queda en `gps_geocerca` o `codigo_interior`.

Se pide `enableHighAccuracy: true`, `timeout: 15000` y `maximumAge: 0` para no aceptar posiciones viejas.

API: `GeoHelper.verificarPunto(punto)` (siempre resuelve con `{ permitido, requierePlanB, mensaje, distanciaMetros, fueraPorMetros, coordenadas, metodoValidacion }`), `GeoHelper.validarCodigoZona(punto, codigo)`, `GeoHelper.distanciaMetros(lat1, lng1, lat2, lng2)`.

### Evidencia fotográfica (`js/camera-helper.js`)

- `CameraHelper.capturarEvidencia()` muestra la tarjeta de pre-permiso, abre un modal con la cámara trasera (`facingMode: 'environment'`) y resuelve con `{ base64, ancho, alto, bytes }`.
- El `<video>` usa `playsinline`, `autoplay` y `muted` para que iOS no lo abra en pantalla completa.
- RN-06: la foto se dibuja en un `<canvas>` que no se agrega al DOM, con ancho máximo de 800 px, y se exporta con `toDataURL('image/jpeg', 0.7)`.
- En cuanto se captura se llama `track.stop()` en cada pista del stream. También se apaga si la app pasa a segundo plano (`visibilitychange`) o se cierra (`pagehide`).
- Respaldo: si no hay `getUserMedia` o la cámara está bloqueada, se usa `<input type="file" accept="image/*" capture="environment">` y la imagen pasa por la misma compresión.

### Permisos en iOS: Safari vs PWA instalada

En iOS la PWA instalada en la pantalla de inicio corre aislada de Safari: tiene su propio almacenamiento (IndexedDB y Cache) y sus propios permisos. Aceptar ubicación o cámara en Safari no los concede a la app instalada, y viceversa; la primera vez dentro de la PWA se vuelven a pedir.

### Panel de prueba

En Inicio está "Prueba de sensores y sincronización" (`js/diagnostico-hw.js`): validar geocerca (o crear un punto de prueba en la ubicación actual), Plan B con código, tomar foto comprimida, guardar un rondín de prueba y sincronizar. Sirve para la demostración mientras se integra el flujo completo del rondín.
