/*
 * Patrón Outbox multi-store: todo se guarda primero en IndexedDB como 'pendiente'
 * y después se intenta enviar a la API. Si no hay red, se queda en la cola.
 * Responsable: Integrante 2.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * Necesita js/db-helper.js cargado antes. Funciona en la página y en el
 * service worker (importScripts('./js/db-helper.js', './js/outbox.js')).
 */
(function (global) {
  'use strict';

  var DB = global.DB;

  // API REST simulada (la misma que usamos en las prácticas)
  var config = {
    ENDPOINT_RONDINES: 'https://jsonplaceholder.typicode.com/posts',
    ENDPOINT_TICKETS: 'https://jsonplaceholder.typicode.com/posts',
    CATALOGOS: {
      rutas: './data/rutas.json',
      puntos: './data/puntos.json',
      checklists: './data/checklists.json'
    }
  };

  // Campos internos de la cola que no viajan al servidor
  var CAMPOS_INTERNOS = ['estatusSync', 'intentosSync', 'ultimoError', 'actualizadoEn'];

  var sincronizacionEnCurso = null;

  var hayDocumento = typeof document !== 'undefined';

  // Avisa a la interfaz (solo en la página; en el SW se usa postMessage del Integrante 3)
  function notificar(nombre, detalle) {
    if (!hayDocumento || typeof CustomEvent !== 'function') { return; }
    global.dispatchEvent(new CustomEvent(nombre, { detail: detalle }));
  }

  // ---------------------------------------------------------------------------
  // Catálogos: red (pasa por el Cache First con TTL del SW) → IndexedDB
  // ---------------------------------------------------------------------------

  function pedirJSON(url) {
    return fetch(url).then(function (resp) {
      if (!resp.ok) { throw new Error('HTTP ' + resp.status + ' en ' + url); }
      return resp.json();
    });
  }

  /*
   * Descarga rutas, puntos y checklists y los guarda en IndexedDB.
   * Si no hay red ni caché, se trabaja con lo que ya estaba en IndexedDB.
   */
  function cargarCatalogos() {
    return Promise.all([
      pedirJSON(config.CATALOGOS.rutas),
      pedirJSON(config.CATALOGOS.puntos),
      pedirJSON(config.CATALOGOS.checklists)
    ])
      .then(function (datos) {
        return DB.guardarCatalogos({ rutas: datos[0], puntos: datos[1], checklists: datos[2] })
          .then(function (totales) {
            return { origen: 'red', rutas: totales.rutas, checklists: totales.checklists };
          });
      })
      .catch(function (err) {
        console.warn('[outbox] no se pudieron descargar los catálogos, se usa IndexedDB:', err);
        return DB.obtenerRutas().then(function (rutas) {
          return { origen: 'indexeddb', rutas: rutas.length, checklists: null };
        });
      });
  }

  // ---------------------------------------------------------------------------
  // Envío a la API
  // ---------------------------------------------------------------------------

  function cuerpoParaEnviar(registro) {
    var cuerpo = {};
    var campo;
    for (campo in registro) {
      if (Object.prototype.hasOwnProperty.call(registro, campo) &&
          CAMPOS_INTERNOS.indexOf(campo) === -1) {
        cuerpo[campo] = registro[campo];
      }
    }
    return cuerpo;
  }

  /*
   * Rechaza con error.tipo:
   *  'red'      → no hubo conexión: el registro sigue pendiente
   *  'servidor' → el servidor respondió con error: cuenta como intento fallido
   */
  function enviar(url, registro) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpoParaEnviar(registro))
    }).then(
      function (resp) {
        if (!resp.ok) {
          var errorServidor = new Error('El servidor respondió HTTP ' + resp.status);
          errorServidor.tipo = 'servidor';
          throw errorServidor;
        }
        return resp;
      },
      function (err) {
        var errorRed = new Error('Sin conexión: ' + err.message);
        errorRed.tipo = 'red';
        throw errorRed;
      }
    );
  }

  // Envía un registro y actualiza su estado; nunca rechaza para no detener a los demás
  function sincronizarRegistro(nombreStore, url, clave, registro) {
    return enviar(url, registro)
      .then(function () {
        return DB.marcarSincronizado(nombreStore, clave).then(function () {
          return 'sincronizado';
        });
      })
      .catch(function (err) {
        if (err.tipo === 'servidor') {
          return DB.registrarFalloSync(nombreStore, clave, err.message).then(function (actualizado) {
            return actualizado.estatusSync === DB.ESTATUS.ESCALADO ? 'escalado' : 'fallo_servidor';
          });
        }
        return err.tipo === 'red' ? 'fallo_red' : 'error';
      })
      .catch(function (err) {
        console.error('[outbox] no se pudo actualizar el estado de', clave, err);
        return 'error';
      });
  }

  function contar(resultados, valor) {
    return resultados.filter(function (r) { return r === valor; }).length;
  }

  /*
   * Lee los pendientes de outbox_rondines y ordenes_mantenimiento y los envía
   * EN PARALELO con Promise.all. Lo usa la página y el evento 'sync' del SW.
   *
   * Resuelve con { enviados, fallosRed, fallosServidor, escalados, errores }.
   * Si fallosRed > 0, el evento 'sync' puede lanzar un error para que el navegador reintente.
   */
  function sincronizarPendientes() {
    // Evita mandar dos veces lo mismo si se llama mientras ya está sincronizando
    if (sincronizacionEnCurso) { return sincronizacionEnCurso; }

    sincronizacionEnCurso = DB.obtenerPendientes()
      .then(function (pendientes) {
        var envios = [];

        pendientes.rondines.forEach(function (rondin) {
          envios.push(sincronizarRegistro(DB.STORES.RONDINES, config.ENDPOINT_RONDINES,
            rondin.folioRondin, rondin));
        });

        pendientes.tickets.forEach(function (ticket) {
          envios.push(sincronizarRegistro(DB.STORES.TICKETS, config.ENDPOINT_TICKETS,
            ticket.folioTicket, ticket));
        });

        return Promise.all(envios);
      })
      .then(function (resultados) {
        var resumen = {
          total: resultados.length,
          enviados: contar(resultados, 'sincronizado'),
          fallosRed: contar(resultados, 'fallo_red'),
          fallosServidor: contar(resultados, 'fallo_servidor'),
          escalados: contar(resultados, 'escalado'),
          errores: contar(resultados, 'error')
        };
        console.log('[outbox] sincronización terminada:', resumen);
        notificar('outbox:actualizado', resumen);
        return resumen;
      });

    // Se libera el candado tanto si sale bien como si falla
    sincronizacionEnCurso.then(liberar, liberar);

    return sincronizacionEnCurso;
  }

  function liberar() {
    sincronizacionEnCurso = null;
  }

  // ---------------------------------------------------------------------------
  // Punto de entrada para la lógica del rondín (Integrante 4)
  // ---------------------------------------------------------------------------

  /*
   * Guarda el rondín (y su ticket, si hubo falla) en IndexedDB como 'pendiente'
   * y luego intenta enviarlo. Aunque no haya red, la promesa se cumple:
   * el registro ya está seguro en la cola.
   */
  function registrarRondin(rondin, ticket) {
    return DB.guardarRondinConTicket(rondin, ticket || null).then(function (folios) {
      notificar('outbox:encolado', folios);

      // El evento 'outbox:encolado' es el aviso para registrar el Background Sync (Integrante 3)
      if (global.navigator && global.navigator.onLine === false) {
        return { folios: folios, sincronizacion: null };
      }

      return sincronizarPendientes()
        .catch(function (err) {
          console.warn('[outbox] queda en cola, se reintentará después:', err);
          return null;
        })
        .then(function (resumen) {
          return { folios: folios, sincronizacion: resumen };
        });
    });
  }

  // ---------------------------------------------------------------------------
  // Resumen de la bandeja en la vista de Inicio
  // ---------------------------------------------------------------------------

  function crearCelda(etiqueta, texto) {
    var celda = document.createElement(etiqueta);
    celda.textContent = texto;
    return celda;
  }

  function pintarResumen(resumen) {
    var contenedor = document.getElementById('resumen-outbox');
    if (!contenedor) { return; }

    var tabla = document.createElement('table');
    tabla.className = 'tabla-outbox';

    var encabezado = document.createElement('tr');
    ['Bandeja', 'Pendiente', 'Sincronizado', 'Escalado'].forEach(function (titulo) {
      encabezado.appendChild(crearCelda('th', titulo));
    });
    tabla.appendChild(encabezado);

    [['Rondines', resumen.rondines], ['Tickets', resumen.tickets]].forEach(function (fila) {
      var tr = document.createElement('tr');
      tr.appendChild(crearCelda('th', fila[0]));
      tr.appendChild(crearCelda('td', String(fila[1].pendiente)));
      tr.appendChild(crearCelda('td', String(fila[1].sincronizado)));
      tr.appendChild(crearCelda('td', String(fila[1].escalado)));
      tabla.appendChild(tr);
    });

    var titulo = crearCelda('h3', 'Bandeja de salida (IndexedDB)');

    contenedor.textContent = '';
    contenedor.appendChild(titulo);
    contenedor.appendChild(tabla);
  }

  function refrescarResumen() {
    if (!hayDocumento) { return Promise.resolve(null); }
    return DB.resumenOutbox()
      .then(function (resumen) {
        pintarResumen(resumen);
        return resumen;
      })
      .catch(function (err) {
        console.error('[outbox] no se pudo leer la bandeja:', err);
        return null;
      });
  }

  if (hayDocumento) {
    global.addEventListener('outbox:encolado', refrescarResumen);
    global.addEventListener('outbox:actualizado', refrescarResumen);
    global.addEventListener('hashchange', function () {
      if (global.location.hash === '#inicio') { refrescarResumen(); }
    });

    document.addEventListener('DOMContentLoaded', function () {
      cargarCatalogos()
        .then(function (estado) {
          console.log('[outbox] catálogos listos desde', estado.origen + ':', estado);
        })
        .then(refrescarResumen);
    });
  }

  global.Outbox = {
    config: config,
    cargarCatalogos: cargarCatalogos,
    registrarRondin: registrarRondin,
    sincronizarPendientes: sincronizarPendientes,
    refrescarResumen: refrescarResumen
  };
})(self);
