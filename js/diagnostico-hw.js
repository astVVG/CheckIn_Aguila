/*
 * Panel de prueba de sensores y sincronización (vista Inicio).
 * Sirve para demostrar geo-helper.js, camera-helper.js y el Background Sync
 * mientras se integra el flujo completo del rondín (Integrante 4).
 * Responsable: Integrante 3.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 */
(function () {
  'use strict';

  var puntos = [];
  var rutas = [];
  var validacion = null;
  var foto = null;
  var timestampInicio = null;

  function $(id) {
    return document.getElementById(id);
  }

  function crear(etiqueta, atributos, texto) {
    var el = document.createElement(etiqueta);
    var nombre;
    for (nombre in (atributos || {})) {
      if (Object.prototype.hasOwnProperty.call(atributos, nombre)) {
        el.setAttribute(nombre, atributos[nombre]);
      }
    }
    if (texto) { el.textContent = texto; }
    return el;
  }

  function boton(id, texto, clase) {
    return crear('button', { id: id, type: 'button', 'class': 'boton ' + (clase || '') }, texto);
  }

  function escribir(id, texto, tipo) {
    var el = $(id);
    el.textContent = texto;
    el.className = 'diag-resultado' + (tipo ? ' diag-' + tipo : '');
  }

  function puntoSeleccionado() {
    var id = $('diag-punto').value;
    return puntos.filter(function (p) { return p.idPunto === id; })[0] || null;
  }

  function rutaDelPunto(idPunto) {
    var ruta = rutas.filter(function (r) {
      return (r.puntosOrdenados || []).indexOf(idPunto) !== -1;
    })[0];
    return ruta ? ruta.idRuta : 'RUTA-DEMO';
  }

  function pintarOpciones() {
    var select = $('diag-punto');
    var actual = select.value;
    select.textContent = '';
    puntos.forEach(function (p) {
      var texto = p.idPunto + ' · ' + p.nombrePunto + (p.esInteriorSinGPS ? ' (interior)' : '');
      select.appendChild(crear('option', { value: p.idPunto }, texto));
    });
    if (actual) { select.value = actual; }
  }

  function reiniciarPunto() {
    validacion = null;
    timestampInicio = null;
    $('diag-plan-b').classList.add('oculto');
    escribir('diag-geo', 'Elige un punto y toca "Validar ubicación".');
  }

  // ---------------------------------------------------------------------------
  // Acciones
  // ---------------------------------------------------------------------------

  function validarUbicacion() {
    var punto = puntoSeleccionado();
    if (!punto) { return; }

    timestampInicio = Date.now();   // RN-07: reloj del sistema, no editable
    escribir('diag-geo', 'Validando…');
    $('diag-validar').disabled = true;

    window.GeoHelper.verificarPunto(punto)
      .then(function (r) {
        validacion = r;
        var extra = r.calidad ? ' ' + r.calidad.texto + '.' : '';
        escribir('diag-geo', r.mensaje + extra, r.permitido ? 'ok' : (r.requierePlanB ? 'aviso' : 'error'));
        $('diag-plan-b').classList.toggle('oculto', !r.requierePlanB);
        if (r.requierePlanB) { $('diag-codigo').focus(); }
      })
      .then(function () {
        $('diag-validar').disabled = false;
      });
  }

  function validarCodigo() {
    var punto = puntoSeleccionado();
    if (!punto) { return; }
    var r = window.GeoHelper.validarCodigoZona(punto, $('diag-codigo').value);
    validacion = r;
    escribir('diag-geo', r.mensaje, r.permitido ? 'ok' : 'error');
    if (r.permitido) { $('diag-plan-b').classList.add('oculto'); }
  }

  // Crea un punto exterior en la posición actual para probar la geocerca en cualquier lugar
  function fijarPuntoAqui() {
    escribir('diag-geo', 'Leyendo tu ubicación para crear el punto de prueba…');
    window.GeoHelper.obtenerPosicion()
      .then(function (pos) {
        puntos = puntos.filter(function (p) { return p.idPunto !== 'PTO-DEMO'; });
        puntos.unshift({
          idPunto: 'PTO-DEMO',
          codigoZona: 'ZN-DEMO',
          nombrePunto: 'Punto de prueba aquí',
          latitudRef: pos.lat,
          longitudRef: pos.lng,
          radioGeocercaMetros: 50,
          esInteriorSinGPS: false,
          checklistItems: []
        });
        pintarOpciones();
        $('diag-punto').value = 'PTO-DEMO';
        reiniciarPunto();
        escribir('diag-geo', 'Punto de prueba creado (±' + pos.precisionMetros +
          ' m). Ahora toca "Validar ubicación".', 'ok');
      })
      .catch(function (err) {
        escribir('diag-geo', 'No se pudo leer la ubicación: ' + err.message, 'error');
      });
  }

  function tomarFoto() {
    window.CameraHelper.capturarEvidencia({ titulo: 'Evidencia de prueba' })
      .then(function (resultado) {
        foto = resultado;
        var img = $('diag-miniatura');
        img.src = resultado.base64;
        img.classList.remove('oculto');
        escribir('diag-camara', resultado.ancho + '×' + resultado.alto + ' px, ~' +
          Math.round(resultado.bytes / 1024) + ' KB. Cámara liberada.', 'ok');
      })
      .catch(function (err) {
        escribir('diag-camara', err.message, err.codigo === 'CANCELADO' ? 'aviso' : 'error');
      });
  }

  function encolarRondin() {
    var punto = puntoSeleccionado();
    if (!punto || !validacion || !validacion.permitido) {
      escribir('diag-sync', 'Primero valida el punto (GPS o código de zona).', 'aviso');
      return;
    }

    var rondin = {
      idRuta: rutaDelPunto(punto.idPunto),
      idPunto: punto.idPunto,
      idInspector: 'INS-001',
      timestampInicio: timestampInicio || Date.now(),
      timestampCierre: Date.now(),
      coordenadas: validacion.coordenadas,
      metodoValidacion: validacion.metodoValidacion,
      respuestasChecklist: (punto.checklistItems || []).map(function (item, i) {
        return { idItem: item.idItem, respuesta: (foto && i === 0) ? 'Falla' : 'OK' };
      })
    };

    var ticket = foto ? {
      prioridad: 'media',
      descripcionFalla: 'Falla de prueba registrada desde el panel de sensores',
      evidenciaFotoBase64: foto.base64
    } : null;

    window.Outbox.registrarRondin(rondin, ticket)
      .then(function (r) {
        escribir('diag-sync', 'Encolado ' + r.folios.folioRondin +
          (r.folios.folioTicket ? ' + ' + r.folios.folioTicket : '') +
          (navigator.onLine ? '.' : ' sin conexión: se enviará por Background Sync.'), 'ok');
        foto = null;
        $('diag-miniatura').classList.add('oculto');
        escribir('diag-camara', 'Sin foto.');
        reiniciarPunto();
      })
      .catch(function (err) {
        escribir('diag-sync', 'No se guardó: ' + err.message, 'error');
      });
  }

  function sincronizar() {
    escribir('diag-sync', 'Sincronizando…');
    window.SyncCliente.sincronizarAhora()
      .then(function (resumen) {
        if (!resumen) {
          escribir('diag-sync', 'Sin conexión: quedó programado para cuando vuelva la red.', 'aviso');
          return;
        }
        escribir('diag-sync', 'Enviados: ' + resumen.enviados + ' · Sin red: ' + resumen.fallosRed +
          ' · Rechazados: ' + resumen.fallosServidor + ' · Escalados: ' + resumen.escalados, 'ok');
      });
  }

  // ---------------------------------------------------------------------------
  // Construcción del panel
  // ---------------------------------------------------------------------------

  function construir(contenedor) {
    contenedor.appendChild(crear('h3', null, 'Prueba de sensores y sincronización'));
    contenedor.appendChild(crear('p', { 'class': 'diag-ayuda' },
      'Ningún sensor se activa solo: cada uno se enciende únicamente al tocar su botón.'));

    // Geocerca
    var geo = crear('fieldset', { 'class': 'diag-bloque' });
    geo.appendChild(crear('legend', null, 'Geocerca (geo-helper.js)'));
    geo.appendChild(crear('label', { 'for': 'diag-punto' }, 'Punto de control'));
    geo.appendChild(crear('select', { id: 'diag-punto' }));
    var accionesGeo = crear('div', { 'class': 'diag-acciones' });
    accionesGeo.appendChild(boton('diag-validar', 'Validar ubicación', 'boton-primario'));
    accionesGeo.appendChild(boton('diag-aqui', 'Crear punto de prueba aquí'));
    geo.appendChild(accionesGeo);

    var planB = crear('div', { id: 'diag-plan-b', 'class': 'diag-plan-b oculto' });
    planB.appendChild(crear('label', { 'for': 'diag-codigo' }, 'Plan B: código rotulado en el muro'));
    planB.appendChild(crear('input', {
      id: 'diag-codigo', type: 'text', autocomplete: 'off', autocapitalize: 'characters',
      placeholder: 'Ej. ZN-SOTANO'
    }));
    planB.appendChild(boton('diag-validar-codigo', 'Validar código', 'boton-primario'));
    geo.appendChild(planB);
    geo.appendChild(crear('p', { id: 'diag-geo', 'class': 'diag-resultado', role: 'status' }));
    contenedor.appendChild(geo);

    // Cámara
    var cam = crear('fieldset', { 'class': 'diag-bloque' });
    cam.appendChild(crear('legend', null, 'Evidencia (camera-helper.js)'));
    cam.appendChild(boton('diag-foto', 'Tomar foto de evidencia', 'boton-primario'));
    cam.appendChild(crear('img', { id: 'diag-miniatura', 'class': 'diag-miniatura oculto', alt: 'Foto comprimida' }));
    cam.appendChild(crear('p', { id: 'diag-camara', 'class': 'diag-resultado', role: 'status' }, 'Sin foto.'));
    contenedor.appendChild(cam);

    // Sincronización
    var sync = crear('fieldset', { 'class': 'diag-bloque' });
    sync.appendChild(crear('legend', null, 'Background Sync (sw.js)'));
    sync.appendChild(crear('p', { 'class': 'diag-ayuda' }, window.SyncCliente.tieneSyncManager
      ? 'Este navegador soporta Background Sync: se envía aunque cierres la app.'
      : 'Este navegador no tiene SyncManager (Safari/iOS): se envía con el evento online al abrir la app.'));
    var accionesSync = crear('div', { 'class': 'diag-acciones' });
    accionesSync.appendChild(boton('diag-encolar', 'Guardar rondín de prueba', 'boton-primario'));
    accionesSync.appendChild(boton('diag-sincronizar', 'Sincronizar ahora'));
    sync.appendChild(accionesSync);
    sync.appendChild(crear('p', { id: 'diag-sync', 'class': 'diag-resultado', role: 'status' }));
    contenedor.appendChild(sync);

    $('diag-punto').addEventListener('change', reiniciarPunto);
    $('diag-validar').addEventListener('click', validarUbicacion);
    $('diag-aqui').addEventListener('click', fijarPuntoAqui);
    $('diag-validar-codigo').addEventListener('click', validarCodigo);
    $('diag-foto').addEventListener('click', tomarFoto);
    $('diag-encolar').addEventListener('click', encolarRondin);
    $('diag-sincronizar').addEventListener('click', sincronizar);
  }

  function cargarDatos() {
    return Promise.all([
      fetch('./data/puntos.json').then(function (r) { return r.json(); }),
      fetch('./data/rutas.json').then(function (r) { return r.json(); })
    ]).then(function (datos) {
      puntos = datos[0];
      rutas = datos[1];
    }).catch(function () {
      // Sin red ni caché: se usan los puntos guardados por el Outbox en IndexedDB
      return window.DB.obtenerRutas().then(function (lista) {
        var vistos = {};
        rutas = lista;
        puntos = [];
        lista.forEach(function (ruta) {
          (ruta.puntos || []).forEach(function (p) {
            if (!vistos[p.idPunto]) { vistos[p.idPunto] = true; puntos.push(p); }
          });
        });
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var contenedor = $('diagnostico-hw');
    if (!contenedor || !window.GeoHelper || !window.CameraHelper || !window.SyncCliente) { return; }

    construir(contenedor);
    cargarDatos().then(function () {
      pintarOpciones();
      reiniciarPunto();
    });
  });
})();
