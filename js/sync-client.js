/*
 * Lado de la página de la sincronización en segundo plano.
 * - Registra la etiqueta 'sync-checkin' de Background Sync cuando algo queda en la cola.
 * - Escucha los postMessage del service worker y actualiza la interfaz.
 * - Fallback 'online' SOLO para navegadores sin SyncManager (Safari / iOS, Firefox).
 * Responsable: Integrante 3.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * Necesita db-helper.js y outbox.js cargados antes.
 */
(function () {
  'use strict';

  var TAG_SYNC = 'sync-checkin';
  var ESPERA_ONLINE_MS = 2000;
  var TIMEOUT_MENSAJE_MS = 15000;

  var tieneSW = 'serviceWorker' in navigator;
  var tieneSyncManager = tieneSW && 'SyncManager' in window;

  var fallbackActivo = false;
  var temporizadorOnline = null;
  var temporizadorAviso = null;
  var aviso = null;

  // ---------------------------------------------------------------------------
  // Aviso flotante
  // ---------------------------------------------------------------------------

  function mostrarAviso(texto, tipo) {
    if (!aviso) {
      aviso = document.createElement('div');
      aviso.className = 'aviso-sync oculto';
      aviso.setAttribute('role', 'status');
      aviso.setAttribute('aria-live', 'polite');
      document.body.appendChild(aviso);
    }
    aviso.textContent = texto;
    aviso.className = 'aviso-sync aviso-sync-' + (tipo || 'info');
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(function () {
      aviso.classList.add('oculto');
    }, 4500);
  }

  function informarResumen(resumen) {
    if (!resumen || !resumen.total) { return; }

    if (resumen.enviados > 0) {
      mostrarAviso(resumen.enviados + ' registro(s) sincronizado(s) con el servidor', 'ok');
    } else if (resumen.fallosRed > 0) {
      mostrarAviso('Sin red: ' + resumen.fallosRed + ' registro(s) siguen en la bandeja', 'pendiente');
    }

    if (resumen.escalados > 0) {
      mostrarAviso(resumen.escalados + ' registro(s) escalados al supervisor tras varios rechazos', 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // Background Sync (Chrome / Edge / Android)
  // ---------------------------------------------------------------------------

  function registrarSync() {
    if (!tieneSyncManager) { return Promise.resolve(false); }

    return navigator.serviceWorker.ready
      .then(function (registro) {
        return registro.sync.register(TAG_SYNC);
      })
      .then(function () {
        console.log('[sync] etiqueta registrada:', TAG_SYNC);
        return true;
      })
      .catch(function (err) {
        // Puede fallar si el usuario desactivó la sincronización en segundo plano
        console.warn('[sync] no se pudo registrar Background Sync, se usa el fallback online:', err);
        activarFallbackOnline();
        return false;
      });
  }

  // ---------------------------------------------------------------------------
  // Fallback 'online' (Safari / iOS y navegadores sin SyncManager)
  // ---------------------------------------------------------------------------

  function sincronizarEnPagina() {
    if (!window.Outbox || !navigator.onLine) { return Promise.resolve(null); }

    return window.Outbox.sincronizarPendientes()
      .then(function (resumen) {
        informarResumen(resumen);
        return resumen;
      })
      .catch(function (err) {
        console.error('[sync] falló la sincronización en la página:', err);
        return null;
      });
  }

  function alVolverLaRed() {
    clearTimeout(temporizadorOnline);
    // Se espera un poco: la red recién recuperada suele estar inestable
    temporizadorOnline = setTimeout(sincronizarEnPagina, ESPERA_ONLINE_MS);
  }

  function activarFallbackOnline() {
    if (fallbackActivo) { return; }
    fallbackActivo = true;
    window.addEventListener('online', alVolverLaRed);
    console.log('[sync] fallback activo: se sincroniza con el evento online');
  }

  // Pide que se envíe la cola en cuanto haya red, con el mecanismo disponible
  function pedirSincronizacion() {
    if (tieneSyncManager) { return registrarSync(); }
    activarFallbackOnline();
    return Promise.resolve(false);
  }

  // ---------------------------------------------------------------------------
  // Comunicación con el service worker (postMessage en ambos sentidos)
  // ---------------------------------------------------------------------------

  /*
   * Página → SW. Usa un MessageChannel para recibir la respuesta en una promesa.
   * Mensajes soportados por sw.js: { tipo: 'SINCRONIZAR_AHORA' }, { tipo: 'OBTENER_VERSION' }
   */
  function enviarAlSW(mensaje) {
    if (!tieneSW) { return Promise.reject(new Error('Sin service worker')); }

    return navigator.serviceWorker.ready.then(function (registro) {
      var destino = navigator.serviceWorker.controller || registro.active;

      return new Promise(function (resolve, reject) {
        if (!destino) {
          reject(new Error('El service worker aún no está activo'));
          return;
        }
        var canal = new MessageChannel();
        var temporizador = setTimeout(function () {
          reject(new Error('El service worker no respondió'));
        }, TIMEOUT_MENSAJE_MS);

        canal.port1.onmessage = function (evento) {
          clearTimeout(temporizador);
          resolve(evento.data);
        };
        destino.postMessage(mensaje, [canal.port2]);
      });
    });
  }

  // SW → página
  function alRecibirMensaje(evento) {
    var datos = evento.data || {};

    if (datos.tipo === 'SYNC_COMPLETADO') {
      // origen 'service-worker' evita volver a registrar el sync desde aquí (no hay ciclo)
      var detalle = {};
      var campo;
      for (campo in (datos.resumen || {})) {
        if (Object.prototype.hasOwnProperty.call(datos.resumen, campo)) {
          detalle[campo] = datos.resumen[campo];
        }
      }
      detalle.origen = 'service-worker';
      window.dispatchEvent(new CustomEvent('outbox:actualizado', { detail: detalle }));
      informarResumen(datos.resumen);
    } else if (datos.tipo === 'SYNC_AGOTADO') {
      mostrarAviso('El navegador dejó de reintentar. Se volverá a intentar al abrir la app con red.', 'error');
    }
  }

  function sincronizarAhora() {
    if (!navigator.onLine) {
      return pedirSincronizacion().then(function () {
        mostrarAviso('Sin conexión: se enviará al volver la red', 'pendiente');
        return null;
      });
    }
    return enviarAlSW({ tipo: 'SINCRONIZAR_AHORA' })
      .then(function (respuesta) {
        return respuesta && respuesta.resumen ? respuesta.resumen : null;
      })
      .catch(function (err) {
        console.warn('[sync] el SW no respondió, se sincroniza desde la página:', err);
        return sincronizarEnPagina();
      });
  }

  // ---------------------------------------------------------------------------
  // Enlace con el Outbox (Integrante 2)
  // ---------------------------------------------------------------------------

  window.addEventListener('outbox:encolado', function () {
    if (!navigator.onLine) {
      pedirSincronizacion();
      mostrarAviso('Guardado sin conexión. Se enviará automáticamente al volver la red.', 'pendiente');
    }
  });

  window.addEventListener('outbox:actualizado', function (evento) {
    var resumen = evento.detail || {};
    if (resumen.origen === 'service-worker') { return; }
    // La página intentó enviar y no hubo red: se delega al Background Sync
    if (resumen.fallosRed > 0) { pedirSincronizacion(); }
  });

  // Al abrir la app se revisa si quedó algo pendiente de un turno anterior
  function revisarPendientes() {
    if (!window.DB) { return Promise.resolve(); }

    return window.DB.obtenerPendientes()
      .then(function (pendientes) {
        var total = pendientes.rondines.length + pendientes.tickets.length;
        if (!total) { return null; }
        console.log('[sync] pendientes al iniciar:', total);

        if (tieneSyncManager) { return registrarSync(); }
        return navigator.onLine ? sincronizarEnPagina() : null;
      })
      .catch(function (err) {
        console.warn('[sync] no se pudo revisar la bandeja:', err);
      });
  }

  if (tieneSW) {
    navigator.serviceWorker.addEventListener('message', alRecibirMensaje);
  }

  if (!tieneSyncManager) {
    activarFallbackOnline();
  }

  window.addEventListener('load', revisarPendientes);

  window.SyncCliente = {
    TAG_SYNC: TAG_SYNC,
    tieneSyncManager: tieneSyncManager,
    registrarSync: registrarSync,
    pedirSincronizacion: pedirSincronizacion,
    sincronizarAhora: sincronizarAhora,
    enviarAlSW: enviarAlSW,
    mostrarAviso: mostrarAviso
  };
})();
