/*
 * Tarjeta de Pre-Permiso reutilizable.
 * Explica para qué se usa un sensor ANTES de que el navegador muestre su diálogo nativo.
 * La usan geo-helper.js y camera-helper.js.
 * Responsable: Integrante 3.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 */
(function (global) {
  'use strict';

  var abierta = null;
  var contador = 0;

  /*
   * Consulta el estado del permiso sin disparar el diálogo del navegador.
   * Resuelve con 'granted' | 'denied' | 'prompt' | 'desconocido'.
   * Safari y Firefox no soportan algunos nombres (ej. 'camera'): en ese caso 'desconocido'.
   */
  function estado(nombre) {
    var permisos = global.navigator.permissions;
    if (!permisos || typeof permisos.query !== 'function') {
      return Promise.resolve('desconocido');
    }
    return permisos.query({ name: nombre })
      .then(function (resultado) { return resultado.state; })
      .catch(function () { return 'desconocido'; });
  }

  function crear(etiqueta, clase, texto) {
    var el = document.createElement(etiqueta);
    if (clase) { el.className = clase; }
    if (texto) { el.textContent = texto; }
    return el;
  }

  /*
   * Muestra la tarjeta y resuelve con true (aceptó) o false (no aceptó).
   * opciones: { icono, titulo, mensaje, detalles[], textoAceptar, textoCancelar, soloInformativo }
   * Con soloInformativo se muestra un único botón y siempre resuelve false
   * (sirve para explicar cómo reactivar un permiso bloqueado).
   */
  function solicitar(opciones) {
    if (abierta) { return abierta; }

    opciones = opciones || {};

    abierta = new Promise(function (resolve) {
      contador += 1;
      var idTitulo = 'prepermiso-titulo-' + contador;
      var focoAnterior = document.activeElement;

      var fondo = crear('div', 'prepermiso');
      var caja = crear('div', 'tarjeta prepermiso-caja');
      caja.setAttribute('role', 'dialog');
      caja.setAttribute('aria-modal', 'true');
      caja.setAttribute('aria-labelledby', idTitulo);

      if (opciones.icono) {
        var icono = crear('div', 'prepermiso-icono', opciones.icono);
        icono.setAttribute('aria-hidden', 'true');
        caja.appendChild(icono);
      }

      var titulo = crear('h2', null, opciones.titulo || 'Permiso necesario');
      titulo.id = idTitulo;
      caja.appendChild(titulo);

      if (opciones.mensaje) {
        caja.appendChild(crear('p', null, opciones.mensaje));
      }

      if (opciones.detalles && opciones.detalles.length) {
        var lista = crear('ul', 'prepermiso-detalles');
        opciones.detalles.forEach(function (detalle) {
          lista.appendChild(crear('li', null, detalle));
        });
        caja.appendChild(lista);
      }

      var acciones = crear('div', 'prepermiso-acciones');
      var botonAceptar = crear('button', 'boton boton-primario',
        opciones.textoAceptar || (opciones.soloInformativo ? 'Entendido' : 'Continuar'));
      botonAceptar.type = 'button';
      acciones.appendChild(botonAceptar);

      var botonCancelar = null;
      if (!opciones.soloInformativo) {
        botonCancelar = crear('button', 'boton', opciones.textoCancelar || 'Ahora no');
        botonCancelar.type = 'button';
        acciones.appendChild(botonCancelar);
      }
      caja.appendChild(acciones);

      if (!opciones.soloInformativo) {
        caja.appendChild(crear('p', 'prepermiso-nota',
          'Después tu navegador te pedirá confirmar. Puedes retirar el permiso cuando quieras desde sus ajustes.'));
      }

      fondo.appendChild(caja);

      function cerrar(valor) {
        document.removeEventListener('keydown', alTeclear);
        if (fondo.parentNode) { fondo.parentNode.removeChild(fondo); }
        if (focoAnterior && typeof focoAnterior.focus === 'function') { focoAnterior.focus(); }
        resolve(valor);
      }

      function alTeclear(evento) {
        if (evento.key === 'Escape') { cerrar(false); }
      }

      botonAceptar.addEventListener('click', function () {
        cerrar(!opciones.soloInformativo);
      });
      if (botonCancelar) {
        botonCancelar.addEventListener('click', function () { cerrar(false); });
      }
      document.addEventListener('keydown', alTeclear);

      document.body.appendChild(fondo);
      botonAceptar.focus();
    });

    abierta.then(liberar, liberar);
    return abierta;
  }

  function liberar() {
    abierta = null;
  }

  global.PrePermiso = {
    estado: estado,
    solicitar: solicitar
  };
})(window);
