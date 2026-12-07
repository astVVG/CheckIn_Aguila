/*
 * Instalación de la PWA: Android (beforeinstallprompt) e iOS (guía manual).
 * Sin async/await.
 */
(function () {
  'use strict';

  const CLAVE_GUIA = 'guiaIosMostrada';

  const btnInstalar = document.getElementById('btn-instalar');
  const guia = document.getElementById('guia-ios');
  const btnCerrarGuia = document.getElementById('cerrar-guia-ios');

  let eventoInstalacion = null;
  let elementoPrevio = null;

  // iOS se detecta por capacidades: pantalla táctil (descarta Safari de Mac e incluye
  // al iPad) y además navigator.standalone o -webkit-touch-callout, propios de iOS.
  // Es una heurística: si iOS quita ambos, solo deja de mostrarse la guía.
  function esIOS() {
    const esTactil = navigator.maxTouchPoints > 1;
    const tieneStandalone = 'standalone' in navigator;
    const tieneCallout = !!(window.CSS && typeof CSS.supports === 'function' &&
      CSS.supports('-webkit-touch-callout', 'none'));
    return esTactil && (tieneStandalone || tieneCallout);
  }

  function esStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }

  function mostrarBoton() {
    if (btnInstalar) { btnInstalar.classList.remove('oculto'); }
  }

  function ocultarBoton() {
    if (btnInstalar) { btnInstalar.classList.add('oculto'); }
  }

  function guiaYaMostrada() {
    try {
      return sessionStorage.getItem(CLAVE_GUIA) === '1';
    } catch (err) {
      return false;
    }
  }

  function marcarGuiaMostrada() {
    try {
      sessionStorage.setItem(CLAVE_GUIA, '1');
    } catch (err) {
      // modo privado: se ignora, la guía solo puede repetirse
    }
  }

  function abrirGuia() {
    elementoPrevio = document.activeElement;
    guia.classList.remove('oculto');
    btnCerrarGuia.focus();
    marcarGuiaMostrada();
    document.addEventListener('keydown', teclaGuia);
  }

  function cerrarGuia() {
    guia.classList.add('oculto');
    document.removeEventListener('keydown', teclaGuia);
    if (elementoPrevio && typeof elementoPrevio.focus === 'function') {
      elementoPrevio.focus();
    }
  }

  function teclaGuia(e) {
    if (e.key === 'Escape') {
      cerrarGuia();
    } else if (e.key === 'Tab') {
      // el botón de cerrar es el único elemento enfocable de la guía
      e.preventDefault();
      btnCerrarGuia.focus();
    }
  }

  if (esStandalone()) {
    ocultarBoton();
    return;
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    eventoInstalacion = e;
    mostrarBoton();
  });

  window.addEventListener('appinstalled', function () {
    eventoInstalacion = null;
    ocultarBoton();
  });

  if (btnInstalar) {
    btnInstalar.addEventListener('click', function () {
      const evento = eventoInstalacion;
      if (!evento) { return; }

      Promise.resolve(evento.prompt())
        .then(function () {
          return evento.userChoice;
        })
        .then(function (eleccion) {
          console.log('[install] resultado:', eleccion.outcome);
        })
        .catch(function (err) {
          console.error('[install] no se pudo mostrar el aviso:', err);
        })
        .then(function () {
          eventoInstalacion = null;
          ocultarBoton();
        });
    });
  }

  if (esIOS() && guia && btnCerrarGuia) {
    btnCerrarGuia.addEventListener('click', cerrarGuia);
    guia.addEventListener('click', function (e) {
      if (e.target === guia) { cerrarGuia(); }
    });

    if (!guiaYaMostrada()) {
      abrirGuia();
    }
  }
})();
