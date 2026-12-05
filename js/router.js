/*
 * Navegación por hash entre las vistas del App Shell.
 * Sin async/await.
 */
(function () {
  'use strict';

  var VISTAS = ['inicio', 'rondin', 'tickets', 'tablero'];
  var VISTA_POR_DEFECTO = 'inicio';

  function vistaDesdeHash() {
    var nombre = window.location.hash.replace('#', '');
    return VISTAS.indexOf(nombre) !== -1 ? nombre : VISTA_POR_DEFECTO;
  }

  function mostrar(vista) {
    var secciones = document.querySelectorAll('section[data-vista]');
    var tabs = document.querySelectorAll('.tab[data-vista]');
    var i;

    for (i = 0; i < secciones.length; i++) {
      secciones[i].classList.toggle('oculto', secciones[i].getAttribute('data-vista') !== vista);
    }

    for (i = 0; i < tabs.length; i++) {
      if (tabs[i].getAttribute('data-vista') === vista) {
        tabs[i].setAttribute('aria-current', 'page');
      } else {
        tabs[i].removeAttribute('aria-current');
      }
    }
  }

  function actualizar() {
    mostrar(vistaDesdeHash());
    window.scrollTo(0, 0);
  }

  function irA(vista) {
    if (VISTAS.indexOf(vista) === -1) {
      console.warn('[router] vista desconocida:', vista);
      return;
    }
    window.location.hash = '#' + vista;
  }

  window.addEventListener('hashchange', actualizar);
  document.addEventListener('DOMContentLoaded', actualizar);

  window.Router = { irA: irA };
})();
