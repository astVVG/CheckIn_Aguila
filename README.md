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
│   ├── geo-helper.js
│   ├── camera-helper.js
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

(se documenta en su módulo)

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

## Sincronización en segundo plano

(se documenta en su módulo)
