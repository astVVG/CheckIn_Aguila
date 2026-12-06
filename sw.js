/*
 * Service worker de CheckIn Águila.
 * Va en la raíz para que su scope sea "./" y cubra toda la app.
 * Sin async/await.
 */

// Motor de IndexedDB y Outbox compartido con la página (Integrante 2), usado por el evento 'sync'
importScripts('./js/db-helper.js', './js/outbox.js');

// Subir VERSION cada vez que cambie un archivo del App Shell
const VERSION = 'v5';
const CACHE_SHELL = 'checkin-aguila-shell-' + VERSION;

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
  './js/storage-quota.js',
  './js/sw-register.js',
  './js/router.js',
  './js/db-helper.js',
  './js/outbox.js',
  './js/pre-permiso.js',
  './js/geo-helper.js',
  './js/camera-helper.js',
  './js/sync-client.js',
  './js/diagnostico-hw.js',
  './js/geocerca.js',
  './js/rondin.js',
  './js/tablero.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

// Datos del turno: Cache First con TTL de 24 h
const RECURSOS_TTL = [
  './data/rutas.json',
  './data/puntos.json',
  './data/checklists.json',
  './data/inspectores.json'
];

// Datos que cambian seguido: Network First con caché dinámica limitada
const RECURSOS_NETWORK_FIRST = ['./data/tickets.json'];

// Las rutas se resuelven contra el scope para que funcione en el subdirectorio de GitHub Pages
function resolverContraScope(ruta) {
  return new URL(ruta, self.registration.scope).href;
}

const URLS_SHELL = APP_SHELL.map(resolverContraScope);
const URLS_TTL = RECURSOS_TTL.map(resolverContraScope);
const URLS_NETWORK_FIRST = RECURSOS_NETWORK_FIRST.map(resolverContraScope);

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_SHELL)
      .then(function (cache) {
        return cache.addAll(APP_SHELL);
      })
      .then(function () {
        // Un fallo de red en los datos no debe impedir la instalación
        return precargarDatos().catch(function (err) {
          console.warn('[sw] no se pudieron precargar los datos del turno:', err);
        });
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

function esRecursoTTL(url) {
  return URLS_TTL.indexOf(url.origin + url.pathname) !== -1;
}

// Acepta también variantes con query, como ./data/tickets.json?folio=...
function esRecursoNetworkFirst(url) {
  const base = url.origin + url.pathname;
  return URLS_NETWORK_FIRST.some(function (patron) {
    return base.indexOf(patron) === 0;
  });
}

// Decide qué estrategia usar según la petición
function elegirEstrategia(request) {
  const url = new URL(request.url);

  if (esAppShell(url)) { return 'cache-first-shell'; }
  if (esRecursoTTL(url)) { return 'cache-first-ttl'; }
  if (esRecursoNetworkFirst(url)) { return 'network-first-fifo'; }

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

function respuestaSinConexion() {
  return new Response(JSON.stringify({ error: 'sin_conexion_y_sin_cache' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Guarda en caché sin dejar que un error rompa la respuesta al usuario
function guardarSeguro(cache, request, response) {
  return cache.put(request, response.clone()).catch(function (err) {
    if (!err || err.name !== 'QuotaExceededError') {
      console.error('[sw] no se pudo guardar en caché:', err);
      return null;
    }
    // Sin espacio: se libera la mitad de la caché dinámica y se reintenta una sola vez
    return expulsarMitad(CACHE_DINAMICA)
      .then(function () {
        return cache.put(request, response.clone());
      })
      .catch(function (err2) {
        console.error('[sw] cuota agotada, no se guardó la copia:', err2);
        return null;
      });
  });
}

function expulsarMitad(nombre) {
  return caches.open(nombre).then(function (cache) {
    return cache.keys().then(function (keys) {
      const sobrantes = keys.slice(0, Math.ceil(keys.length / 2));
      return Promise.all(sobrantes.map(function (key) {
        return cache.delete(key);
      }));
    });
  });
}

// Copia la respuesta agregando la cabecera x-sw-timestamp con la hora de guardado
function guardarConTimestamp(cache, request, response) {
  return response.clone().blob().then(function (blob) {
    const headers = new Headers(response.headers);
    headers.set('x-sw-timestamp', String(Date.now()));
    const copia = new Response(blob, {
      status: response.status,
      statusText: response.statusText,
      headers: headers
    });
    return guardarSeguro(cache, request, copia);
  });
}

function precargarDatos() {
  return caches.open(CACHE_DATOS).then(function (cache) {
    return Promise.all(URLS_TTL.map(function (url) {
      return fetch(url, { cache: 'reload' })
        .then(function (resp) {
          return resp.ok ? guardarConTimestamp(cache, url, resp) : null;
        })
        .catch(function (err) {
          console.warn('[sw] sin precarga de', url, err);
        });
    }));
  });
}

function estaVigente(respuesta) {
  const marca = Number(respuesta.headers.get('x-sw-timestamp'));
  // Sin marca válida se considera vencida
  return marca > 0 && (Date.now() - marca) < TTL_DATOS_MS;
}

function cacheFirstConTTL(request) {
  return caches.open(CACHE_DATOS).then(function (cache) {
    return cache.match(request).then(function (enCache) {
      if (enCache && estaVigente(enCache)) { return enCache; }

      return fetch(request).then(
        function (resp) {
          if (!resp.ok) { return enCache || resp; }
          return guardarConTimestamp(cache, request, resp)
            .catch(function (err) {
              console.error('[sw] error al guardar con timestamp:', err);
            })
            .then(function () {
              return resp;
            });
        },
        function () {
          // Sin red: la copia vencida sigue sirviendo para trabajar el turno offline
          return enCache || respuestaSinConexion();
        }
      );
    });
  });
}

// cache.keys() devuelve las entradas en orden de inserción, por eso borrar las primeras es FIFO
function limitarCache(nombre, maximo) {
  return caches.open(nombre).then(function (cache) {
    return cache.keys().then(function (keys) {
      if (keys.length <= maximo) { return null; }
      return Promise.all(keys.slice(0, keys.length - maximo).map(function (key) {
        return cache.delete(key);
      }));
    });
  });
}

function guardarDinamica(request, response) {
  return caches.open(CACHE_DINAMICA).then(function (cache) {
    // Se borra la entrada previa para que al reinsertarse quede como la más reciente
    return cache.delete(request).then(function () {
      return guardarSeguro(cache, request, response);
    });
  }).then(function () {
    return limitarCache(CACHE_DINAMICA, LIMITE_DINAMICA);
  }).catch(function (err) {
    console.error('[sw] error en la caché dinámica:', err);
  });
}

function networkFirstConFIFO(request) {
  return fetch(request).then(
    function (resp) {
      if (!resp.ok) { return resp; }
      return guardarDinamica(request, resp.clone()).then(function () {
        return resp;
      });
    },
    function () {
      return caches.open(CACHE_DINAMICA)
        .then(function (cache) { return cache.match(request); })
        .then(function (enCache) {
          return enCache || respuestaSinConexion();
        });
    }
  );
}

self.addEventListener('fetch', function (event) {
  const request = event.request;

  if (request.method !== 'GET') { return; }
  if (new URL(request.url).origin !== self.location.origin) { return; }

  const estrategia = elegirEstrategia(request);

  if (estrategia === 'cache-first-shell') {
    event.respondWith(cacheFirstShell(request));
  } else if (estrategia === 'cache-first-ttl') {
    event.respondWith(cacheFirstConTTL(request));
  } else if (estrategia === 'network-first-fifo') {
    event.respondWith(networkFirstConFIFO(request));
  } else if (estrategia === 'red' && request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(function () {
      return caches.match('./offline.html');
    }));
  }
  // El resto va directo a la red sin intervenir
});

// ---------------------------------------------------------------------------
// Background Sync y postMessage (Integrante 3)
// ---------------------------------------------------------------------------

const TAG_SYNC = 'sync-checkin';

// SW → todas las pestañas abiertas de la app
function avisarClientes(mensaje) {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(function (clientes) {
      clientes.forEach(function (cliente) {
        cliente.postMessage(mensaje);
      });
    });
}

// Envía outbox_rondines y ordenes_mantenimiento en paralelo (Promise.all dentro de Outbox)
function ejecutarSincronizacion(origen) {
  return Outbox.sincronizarPendientes().then(function (resumen) {
    return avisarClientes({ tipo: 'SYNC_COMPLETADO', origen: origen, resumen: resumen })
      .then(function () {
        return resumen;
      });
  });
}

/*
 * Se dispara cuando vuelve la conexión, aunque la PWA esté cerrada.
 * Si la promesa de waitUntil se rechaza, el navegador vuelve a intentar más tarde.
 */
self.addEventListener('sync', function (event) {
  if (event.tag !== TAG_SYNC) { return; }

  event.waitUntil(
    ejecutarSincronizacion('background-sync').then(function (resumen) {
      if (resumen.fallosRed === 0) { return null; }

      if (event.lastChance) {
        // Último intento del navegador: los registros siguen 'pendiente' en IndexedDB
        return avisarClientes({ tipo: 'SYNC_AGOTADO', resumen: resumen });
      }
      throw new Error('Quedan ' + resumen.fallosRed + ' registros sin red: el navegador reintentará');
    })
  );
});

// Página → SW. Se responde por el MessageChannel (ports[0]) o directo al cliente que preguntó
self.addEventListener('message', function (event) {
  const datos = event.data || {};

  function responder(respuesta) {
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage(respuesta);
    } else if (event.source) {
      event.source.postMessage(respuesta);
    }
  }

  if (datos.tipo === 'OBTENER_VERSION') {
    responder({ tipo: 'VERSION', version: VERSION });
  } else if (datos.tipo === 'SINCRONIZAR_AHORA') {
    event.waitUntil(
      ejecutarSincronizacion('mensaje')
        .then(function (resumen) {
          responder({ tipo: 'SYNC_COMPLETADO', resumen: resumen });
        })
        .catch(function (err) {
          responder({ tipo: 'SYNC_ERROR', mensaje: err.message });
        })
    );
  }
});
