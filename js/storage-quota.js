/*
 * Muestra el uso de almacenamiento y pide almacenamiento persistente.
 * Sin async/await.
 */
(function () {
  'use strict';

  const UMBRAL_ADVERTENCIA = 0.8;
  const BYTES_POR_MB = 1024 * 1024;

  function aMB(bytes) {
    return (bytes / BYTES_POR_MB).toFixed(1);
  }

  function elemento() {
    return document.getElementById('estado-almacenamiento');
  }

  function pintar(texto, advertencia) {
    const el = elemento();
    if (!el) { return; }
    el.textContent = texto;
    el.classList.toggle('almacenamiento-advertencia', !!advertencia);
  }

  function pedirPersistencia() {
    if (!navigator.storage || !navigator.storage.persisted) {
      return Promise.resolve(null);
    }
    return navigator.storage.persisted().then(function (persistente) {
      if (persistente || !navigator.storage.persist) { return persistente; }
      return navigator.storage.persist();
    });
  }

  function actualizar() {
    const el = elemento();
    if (!el) { return; }

    if (!navigator.storage || !navigator.storage.estimate) {
      pintar('Información de almacenamiento no disponible en este navegador', false);
      return;
    }

    navigator.storage.estimate().then(function (estimado) {
      const uso = estimado.usage || 0;
      const cuota = estimado.quota || 0;
      const porcentaje = cuota > 0 ? (uso / cuota) * 100 : 0;
      const excedido = cuota > 0 && uso / cuota > UMBRAL_ADVERTENCIA;
      let texto = 'Almacenamiento: ' + aMB(uso) + ' MB de ' + aMB(cuota) +
        ' MB (' + porcentaje.toFixed(1) + ' %)';

      if (excedido) {
        texto += '. Poco espacio disponible, libera datos.';
      }

      return pedirPersistencia().then(function (persistente) {
        if (persistente !== null) {
          texto += '. Almacenamiento persistente: ' + (persistente ? 'sí' : 'no');
        }
        pintar(texto, excedido);
      });
    }).catch(function (err) {
      console.error('[quota] no se pudo leer el almacenamiento:', err);
      pintar('Información de almacenamiento no disponible en este navegador', false);
    });
  }

  window.addEventListener('hashchange', function () {
    if (window.location.hash === '#inicio') { actualizar(); }
  });

  actualizar();
})();
