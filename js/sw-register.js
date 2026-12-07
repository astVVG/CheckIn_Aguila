/*
 * Registro del service worker e indicador de conexión del header.
 * Sin async/await.
 */
(function () {
  'use strict';

  const badge = document.getElementById('estado-conexion');

  function actualizarEstado() {
    if (!badge) { return; }
    if (navigator.onLine) {
      badge.textContent = 'En línea';
      badge.className = 'badge-online';
    } else {
      badge.textContent = 'Sin conexión';
      badge.className = 'badge-offline';
    }
  }

  window.addEventListener('online', actualizarEstado);
  window.addEventListener('offline', actualizarEstado);
  actualizarEstado();

  if (!('serviceWorker' in navigator)) {
    console.warn('[sw] este navegador no soporta service workers');
    return;
  }

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .then(function (registro) {
        console.log('[sw] registrado, scope:', registro.scope);
      })
      .catch(function (err) {
        console.error('[sw] falló el registro:', err);
      });
  });

  navigator.serviceWorker.addEventListener('controllerchange', function () {
    console.log('[sw] nueva versión activa');
  });
})();
