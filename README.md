# CheckIn Águila – Plataforma PWA de Control de Rondines, Mantenimiento Preventivo y Auditoría de Infraestructura

## Descripción

Hoy los rondines de vigilancia se registran en papel o se marcan sin comprobar que el guardia estuvo en el lugar, lo que genera "rondines fantasma". Las fallas de infraestructura no tienen trazabilidad: se reportan de palabra y se pierden. Además, muchas zonas del recorrido no tienen red, así que el registro no puede depender de una conexión constante. Por último, las incidencias críticas llegan tarde al supervisor. CheckIn Águila busca resolver esto con una PWA que funciona sin conexión, valida la ubicación y guarda evidencia de cada punto.

## Demo

URL de GitHub Pages: (pendiente)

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
├── manifest.json          (por implementar)
├── sw.js                  (por implementar)
├── offline.html           (por implementar)
├── css/
│   └── styles.css
├── js/
│   ├── app.js
│   ├── db-helper.js
│   ├── geo-helper.js
│   ├── camera-helper.js
│   ├── install.js         (por implementar)
│   ├── sw-register.js     (por implementar)
│   └── router.js          (por implementar)
├── icons/
└── data/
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

(se documenta en su módulo)

## Sincronización en segundo plano

(se documenta en su módulo)
