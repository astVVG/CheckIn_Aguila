/*
 * Service worker de CheckIn Águila.
 * Va en la raíz para que su scope sea "./" y cubra toda la app.
 * Sin async/await.
 */

// Subir VERSION cada vez que cambie un archivo del App Shell
const VERSION = 'v1';
const CACHE_SHELL = 'checkin-aguila-shell-' + VERSION;

// Se implementa en la tarea 02 / 03
const CACHE_DATOS = 'checkin-aguila-datos-' + VERSION;
const CACHE_DINAMICA = 'checkin-aguila-dinamica-' + VERSION;
const TTL_DATOS_MS = 24 * 60 * 60 * 1000;
const LIMITE_DINAMICA = 30;

const PREFIJO_CACHE = 'checkin-aguila-';
const CACHES_VIGENTES = [CACHE_SHELL, CACHE_DATOS, CACHE_DINAMICA];

const APP_SHELL = [
  './',
  './index.html',
  './offline.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/install.js',
  './js/sw-register.js',
  './js/router.js',
  './js/db-helper.js',
  './js/geo-helper.js',
  './js/camera-helper.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

// URLs absolutas del App Shell para comparar contra cada petición
const URLS_SHELL = APP_SHELL.map(function (ruta) {
  return new URL(ruta, self.location.href).href;
});

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_SHELL)
      .then(function (cache) {
        return cache.addAll(APP_SHELL);
      })
      .then(function () {
        return self.skipWaiting();
      })
      .catch(function (err) {
        console.error('[sw] falló la instalación:', err);
        return reportarFallidos().then(function () {
          throw err;
        });
      })
  );
});

// addAll no dice cuál archivo falló, así que se prueba uno por uno
function reportarFallidos() {
  return Promise.all(APP_SHELL.map(function (ruta) {
    return fetch(ruta)
      .then(function (resp) { return resp.ok ? null : ruta; })
      .catch(function () { return ruta; });
  })).then(function (resultados) {
    const fallidos = resultados.filter(Boolean);
    console.error('[sw] archivos del App Shell que fallaron:', fallidos);
  });
}

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (nombres) {
        return Promise.all(nombres.filter(function (nombre) {
          return nombre.indexOf(PREFIJO_CACHE) === 0 && CACHES_VIGENTES.indexOf(nombre) === -1;
        }).map(function (nombre) {
          return caches.delete(nombre);
        }));
      })
      .then(function () {
        return self.clients.claim();
      })
  );
});

function esAppShell(url) {
  const limpia = new URL(url.href);
  limpia.search = '';
  limpia.hash = '';
  return URLS_SHELL.indexOf(limpia.href) !== -1;
}

// Decide qué estrategia usar según la petición
function elegirEstrategia(request) {
  const url = new URL(request.url);

  if (esAppShell(url)) {
    return 'cache-first-shell';
  }

  // Tarea 02: Cache First con TTL para ./data/rutas.json, ./data/puntos.json
  // y ./data/inspectores.json (usa CACHE_DATOS y TTL_DATOS_MS).

  // Tarea 03: Network First con FIFO para el tablero de tickets
  // (usa CACHE_DINAMICA y LIMITE_DINAMICA).

  return 'red';
}

function cacheFirstShell(request) {
  return caches.match(request, { ignoreSearch: true })
    .then(function (enCache) {
      if (enCache) { return enCache; }

      return fetch(request).catch(function (err) {
        if (request.mode === 'navigate') {
          return caches.match('./offline.html');
        }
        throw err;
      });
    });
}

self.addEventListener('fetch', function (event) {
  const request = event.request;

  if (request.method !== 'GET') { return; }
  if (new URL(request.url).origin !== self.location.origin) { return; }

  if (elegirEstrategia(request) === 'cache-first-shell') {
    event.respondWith(cacheFirstShell(request));
  }
  // El resto va directo a la red sin intervenir
});
