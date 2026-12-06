# CheckIn Águila – Plataforma PWA de Control de Rondines, Mantenimiento Preventivo y Auditoría de Infraestructura

## Descripción

Hoy los rondines de vigilancia se registran en papel o se marcan sin comprobar que el guardia estuvo en el lugar, lo que genera "rondines fantasma". Las fallas de infraestructura no tienen trazabilidad: se reportan de palabra y se pierden. Además, muchas zonas del recorrido no tienen red, así que el registro no puede depender de una conexión constante. Por último, las incidencias críticas llegan tarde al supervisor. CheckIn Águila busca resolver esto con una PWA que funciona sin conexión, valida la ubicación y guarda evidencia de cada punto.

## Demo

URL de GitHub Pages: https://USUARIO.github.io/REPO/

## Restricciones del proyecto

1. 100% HTML, CSS y JavaScript Vanilla. Prohibido cualquier framework (React, Angular, Vue) y cualquier librería externa para PWA o base de datos (Workbox, Dexie, PouchDB, idb), ni CDNs.
2. Cero async/await. Toda la asincronía se hace con new Promise(), .then(), .catch() y Promise.all().
3. Producción en GitHub Pages bajo HTTPS en un subdirectorio (https://usuario.github.io/checkin-aguila/). Todas las rutas son relativas con "./" y nunca empiezan con "/". Debe verificarse en Android e iOS.

## Estructura de carpetas

```
checkin-aguila/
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
| Integrante 1 | (pendiente) | Arquitectura base, App Shell, manifest, instalabilidad y estrategias de caché. |
| Integrante 2 | (pendiente) | Motor de persistencia IndexedDB y patrón Outbox multi-store. |
| Integrante 3 | (pendiente) | Background Sync, postMessage, geo-helper.js y camera-helper.js. |
| Integrante 4 | (pendiente) | Lógica de negocio, Haversine, validación secuencial de rutas y panel de supervisión. |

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

(se documenta en su módulo)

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
- iOS / Safari: Safari no soporta beforeinstallprompt, así que la app muestra una guía manual: tocar Compartir, elegir "Agregar a inicio" y confirmar con "Agregar".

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
