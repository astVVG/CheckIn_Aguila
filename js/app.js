/*
 * Orquestación general de la aplicación: interfaz del rondín.
 * Responsable: Integrante 4 (lógica de negocio).
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * Usa: Geocerca (geocerca.js), Rondin (rondin.js), Tablero (tablero.js),
 *      DB / Outbox (Integrante 2) y GeoHelper / CameraHelper (Integrante 3).
 */
(function () {
  'use strict';

  var URL_INSPECTORES = './data/inspectores.json';
  var CLAVE_INSPECTORES = 'checkin-aguila:inspectores';
  var CLAVE_ULTIMO_INSPECTOR = 'checkin-aguila:ultimo-inspector';

  var contenedor = null;
  var catalogo = { rutas: [], inspectores: [] };
  var sesion = null;
  var borradores = {};          // idPunto → { respuestas, prioridad, prioridadManual, notas, foto }
  var omitiendo = null;         // idPunto con el formulario de omisión abierto
  var turnoElegido = null;
  var ultimoAviso = null;

  // ---------------------------------------------------------------------------
  // Módulos de hardware (Integrante 3)
  // ---------------------------------------------------------------------------

  /*
   * GeoHelper.obtenerPosicion(): muestra el pre-permiso y lee el GPS.
   * Resuelve con { lat, lng, precisionMetros, timestamp } y rechaza con error.codigo
   * (TIMEOUT, NO_DISPONIBLE, PERMISO_DENEGADO, CANCELADO, NO_SOPORTADO).
   * La decisión de la geocerca (Haversine, RN-01 y RN-02) la toma Geocerca.
   */
  function obtenerPosicion() {
    if (window.GeoHelper && typeof window.GeoHelper.obtenerPosicion === 'function') {
      return window.GeoHelper.obtenerPosicion();
    }
    var error = new Error('El módulo de GPS (geo-helper.js) no está disponible');
    error.codigo = 'NO_SOPORTADO';
    return Promise.reject(error);
  }

  /*
   * CameraHelper.capturarEvidencia(): pre-permiso → cámara → foto comprimida (RN-06)
   * y track.stop(). Resuelve con { base64, ancho, alto, bytes }; base64 es un data URL JPEG.
   * Rechaza con error.codigo === 'CANCELADO' si el inspector no toma la foto.
   */
  function capturarEvidencia(punto) {
    if (!window.CameraHelper || typeof window.CameraHelper.capturarEvidencia !== 'function') {
      return Promise.reject(new Error('El módulo de cámara (camera-helper.js) no está disponible.'));
    }
    return window.CameraHelper.capturarEvidencia({ titulo: punto.nombrePunto })
      .then(function (foto) {
        if (!foto || !foto.base64) { throw new Error('No se recibió ninguna fotografía'); }
        return foto.base64;
      })
      .catch(function (err) {
        if (err && err.codigo === 'CANCELADO') {
          throw new Error('La foto es obligatoria para cerrar un punto con falla (RN-05).');
        }
        throw err;
      });
  }

  // ---------------------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------------------

  function el(etiqueta, clase, texto) {
    var nodo = document.createElement(etiqueta);
    if (clase) { nodo.className = clase; }
    if (texto !== undefined && texto !== null) { nodo.textContent = texto; }
    return nodo;
  }

  function boton(texto, clase, alHacerClic) {
    var b = el('button', 'boton' + (clase ? ' ' + clase : ''), texto);
    b.type = 'button';
    b.addEventListener('click', alHacerClic);
    return b;
  }

  function hora(ts) {
    var d = new Date(ts);
    var h = d.getHours();
    var m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function capitalizar(texto) {
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }

  function leerLocal(clave) {
    try { return JSON.parse(localStorage.getItem(clave)); } catch (err) { return null; }
  }

  function guardarLocal(clave, valor) {
    try { localStorage.setItem(clave, JSON.stringify(valor)); } catch (err) { /* sin espacio o modo privado */ }
  }

  // Mensaje persistente arriba de la vista (sobrevive al repintado)
  function aviso(texto, tipo) {
    ultimoAviso = texto ? { texto: texto, tipo: tipo || 'info' } : null;
    pintarAviso();
  }

  function pintarAviso() {
    var caja = document.getElementById('aviso-rondin');
    if (!caja) { return; }
    caja.className = 'aviso' + (ultimoAviso ? ' aviso-' + ultimoAviso.tipo : ' oculto');
    caja.setAttribute('role', ultimoAviso && ultimoAviso.tipo === 'error' ? 'alert' : 'status');
    caja.textContent = ultimoAviso ? ultimoAviso.texto : '';
  }

  function rutaActual() {
    if (!sesion) { return null; }
    for (var i = 0; i < catalogo.rutas.length; i++) {
      if (catalogo.rutas[i].idRuta === sesion.idRuta) { return catalogo.rutas[i]; }
    }
    return null;
  }

  function borrador(idPunto) {
    if (!borradores[idPunto]) {
      borradores[idPunto] = { respuestas: {}, prioridad: null, prioridadManual: false, notas: '', foto: null };
    }
    return borradores[idPunto];
  }

  // ---------------------------------------------------------------------------
  // Carga de catálogos
  // ---------------------------------------------------------------------------

  function cargarInspectores() {
    return fetch(URL_INSPECTORES)
      .then(function (resp) {
        if (!resp.ok) { throw new Error('HTTP ' + resp.status); }
        return resp.json();
      })
      .then(function (lista) {
        guardarLocal(CLAVE_INSPECTORES, lista);
        return lista;
      })
      .catch(function (err) {
        console.warn('[app] inspectores desde la copia local:', err);
        return leerLocal(CLAVE_INSPECTORES) || [];
      });
  }

  // outbox.js ya descarga los catálogos al abrir; solo se repite si IndexedDB sigue vacío
  function cargarRutas() {
    return DB.obtenerRutas().then(function (rutas) {
      if (rutas.length) { return rutas; }
      return Outbox.cargarCatalogos().then(function () {
        return DB.obtenerRutas();
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Vista sin rondín: elegir inspector y ruta
  // ---------------------------------------------------------------------------

  function campo(etiqueta, control) {
    var label = el('label', 'campo');
    label.appendChild(el('span', null, etiqueta));
    label.appendChild(control);
    return label;
  }

  function pintarInicioRondin() {
    var form = el('form', 'tarjeta form-rondin');
    form.appendChild(el('h3', null, 'Iniciar rondín'));

    var selInspector = el('select');
    selInspector.required = true;
    var ultimo = leerLocal(CLAVE_ULTIMO_INSPECTOR);
    catalogo.inspectores.forEach(function (ins) {
      var o = el('option', null, ins.nombreCompleto + ' · ' + ins.rol + ' · ' + ins.numeroEmpleado);
      o.value = ins.idInspector;
      o.selected = ins.idInspector === ultimo;
      selInspector.appendChild(o);
    });

    var selTurno = el('select');
    Object.keys(Rondin.TURNOS).forEach(function (t) {
      var o = el('option', null, capitalizar(t));
      o.value = t;
      o.selected = t === turnoElegido;
      selTurno.appendChild(o);
    });

    var selRuta = el('select');
    selRuta.required = true;

    function llenarRutas() {
      selRuta.textContent = '';
      catalogo.rutas.filter(function (r) {
        return r.turno === selTurno.value && r.activa !== false;
      }).forEach(function (r) {
        var o = el('option', null, r.nombreRuta + ' (' + r.puntosOrdenados.length + ' puntos)');
        o.value = r.idRuta;
        selRuta.appendChild(o);
      });
      if (!selRuta.options.length) {
        var vacia = el('option', null, 'Sin rutas activas en este turno');
        vacia.value = '';
        selRuta.appendChild(vacia);
      }
    }

    selTurno.addEventListener('change', function () {
      turnoElegido = selTurno.value;
      llenarRutas();
    });
    llenarRutas();

    form.appendChild(campo('Inspector', selInspector));
    form.appendChild(campo('Turno (actual: ' + Rondin.turnoDeHora(new Date()) + ')', selTurno));
    form.appendChild(campo('Ruta', selRuta));

    var iniciar = el('button', 'boton boton-primario boton-ancho', 'Iniciar rondín');
    iniciar.type = 'submit';
    form.appendChild(iniciar);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var ruta = catalogo.rutas.filter(function (r) { return r.idRuta === selRuta.value; })[0];
      var inspector = catalogo.inspectores.filter(function (i) { return i.idInspector === selInspector.value; })[0];
      try {
        sesion = Rondin.crearSesion(ruta, inspector);
        guardarLocal(CLAVE_ULTIMO_INSPECTOR, inspector.idInspector);
        borradores = {};
        aviso('Rondín iniciado. Registra los puntos en el orden de la ruta.', 'ok');
        pintar();
      } catch (err) {
        aviso(err.message, 'error');
      }
    });

    if (!catalogo.inspectores.length) {
      form.appendChild(el('p', 'texto-error', 'No hay inspectores disponibles sin conexión.'));
    }
    contenedor.appendChild(form);
  }

  // ---------------------------------------------------------------------------
  // Vista con rondín en curso
  // ---------------------------------------------------------------------------

  function pintarEncabezado(ruta) {
    var a = Rondin.avance(sesion, ruta);
    var porcentaje = Math.round(((a.completados + a.omitidos) / a.total) * 100);

    var tarjeta = el('div', 'tarjeta encabezado-rondin');
    tarjeta.appendChild(el('h3', null, ruta.nombreRuta));
    tarjeta.appendChild(el('p', 'texto-suave', capitalizar(sesion.turno) + ' · ' + sesion.nombreInspector +
      ' · inicio ' + hora(sesion.iniciadaEn)));

    var barra = el('div', 'barra');
    barra.setAttribute('role', 'progressbar');
    barra.setAttribute('aria-valuemin', '0');
    barra.setAttribute('aria-valuemax', '100');
    barra.setAttribute('aria-valuenow', String(porcentaje));
    var relleno = el('div', 'barra-relleno' + (porcentaje >= 100 ? ' barra-completa' : ''));
    relleno.style.width = porcentaje + '%';
    barra.appendChild(relleno);
    tarjeta.appendChild(barra);

    tarjeta.appendChild(el('p', 'texto-suave', a.completados + ' de ' + a.total + ' registrados' +
      (a.omitidos ? ' · ' + a.omitidos + ' omitidos' : '')));
    contenedor.appendChild(tarjeta);
  }

  function pintarPunto(ruta, punto, indice) {
    var estado = Rondin.estadoPunto(sesion, punto.idPunto);
    var reg = sesion.puntos[punto.idPunto] || {};

    var li = el('li', 'tarjeta punto punto-' + estado);
    var linea = el('div', 'punto-linea');
    linea.appendChild(el('strong', 'punto-nombre', (indice + 1) + '. ' + punto.nombrePunto));
    linea.appendChild(el('span', 'chip chip-' + estado, estado.replace('_', ' ')));
    li.appendChild(linea);

    var meta = punto.codigoZona + ' · ' + (punto.esInteriorSinGPS
      ? 'interior sin GPS (código de zona)'
      : 'geocerca de ' + punto.radioGeocercaMetros + ' m');
    li.appendChild(el('p', 'texto-suave', meta));

    if (estado === Rondin.ESTADO_PUNTO.COMPLETADO) {
      var texto = hora(reg.timestampInicio) + '–' + hora(reg.timestampCierre) + ' · ' +
        (reg.metodoValidacion === Geocerca.METODO.GPS ? 'validado por GPS' : 'validado con código de zona') +
        ' · ' + reg.folioRondin;
      li.appendChild(el('p', null, texto));
      if (reg.folioTicket) {
        li.appendChild(el('p', 'texto-error', 'Ticket ' + reg.folioTicket + ' (prioridad ' + reg.prioridadTicket + ')'));
      }
    } else if (estado === Rondin.ESTADO_PUNTO.OMITIDO) {
      li.appendChild(el('p', null, 'Omitido a las ' + hora(reg.timestampCierre) + ': ' + reg.justificacion));
    } else if (estado === Rondin.ESTADO_PUNTO.EN_CURSO) {
      pintarEnCurso(li, ruta, punto, reg);
    } else if (omitiendo === punto.idPunto) {
      pintarFormOmision(li, ruta, punto);
    } else {
      var acciones = el('div', 'acciones');
      acciones.appendChild(boton('Iniciar punto', 'boton-primario', function () {
        iniciarPunto(ruta, punto);
      }));
      acciones.appendChild(boton('Omitir…', '', function () {
        omitiendo = punto.idPunto;
        pintar();
      }));
      li.appendChild(acciones);
    }
    return li;
  }

  function iniciarPunto(ruta, punto) {
    try {
      Rondin.iniciarPunto(sesion, ruta, punto.idPunto);
    } catch (err) {
      // RN-03: se explica qué puntos faltan
      aviso(err.message, 'error');
      return;
    }
    omitiendo = null;

    // RN-02: un punto interior no pide GPS, va directo al código de zona
    if (punto.esInteriorSinGPS) {
      Rondin.fijarValidacion(sesion, punto.idPunto, Geocerca.evaluarProximidad(punto, null, null));
    }
    aviso('Punto ' + punto.nombrePunto + ' iniciado a las ' + hora(Date.now()) + '.', 'info');
    pintar();
  }

  function pintarFormOmision(li, ruta, punto) {
    var form = el('form', 'form-omision');
    form.appendChild(el('p', null, 'Justifica por qué no se puede registrar este punto (RN-03):'));

    var motivo = el('select');
    Rondin.MOTIVOS_OMISION.forEach(function (m) {
      var o = el('option', null, m);
      o.value = m;
      motivo.appendChild(o);
    });
    var comentario = el('input');
    comentario.type = 'text';
    comentario.maxLength = 140;
    comentario.placeholder = 'Detalle (opcional)';

    form.appendChild(campo('Motivo', motivo));
    form.appendChild(campo('Comentario', comentario));

    var acciones = el('div', 'acciones');
    var confirmar = el('button', 'boton boton-primario', 'Registrar omisión');
    confirmar.type = 'submit';
    acciones.appendChild(confirmar);
    acciones.appendChild(boton('Cancelar', '', function () {
      omitiendo = null;
      pintar();
    }));
    form.appendChild(acciones);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      confirmar.disabled = true;
      Rondin.omitirPunto(sesion, ruta, punto.idPunto, motivo.value, comentario.value)
        .then(function (r) {
          omitiendo = null;
          aviso('Omisión registrada (' + r.folios.folioRondin + ').', 'ok');
          pintar();
        })
        .catch(function (err) {
          confirmar.disabled = false;
          aviso(err.message, 'error');
        });
    });
    li.appendChild(form);
  }

  // ---------------------------------------------------------------------------
  // Punto en curso: validación → checklist → ticket → cierre
  // ---------------------------------------------------------------------------

  function pintarEnCurso(li, ruta, punto, reg) {
    li.appendChild(el('p', 'texto-suave', 'Inicio registrado por el sistema: ' + hora(reg.timestampInicio)));

    var validacion = reg.validacion;
    if (!validacion || !validacion.permitido) {
      pintarValidacion(li, punto, validacion);
    } else {
      li.appendChild(el('p', 'mensaje-ok', validacion.mensaje));
      pintarChecklist(li, punto);
    }

    var acciones = el('div', 'acciones');
    acciones.appendChild(boton('Cancelar punto', 'boton-texto', function () {
      Rondin.cancelarPunto(sesion, punto.idPunto);
      delete borradores[punto.idPunto];
      aviso('Punto cancelado: vuelve a quedar pendiente.', 'info');
      pintar();
    }));
    li.appendChild(acciones);
  }

  function pintarValidacion(li, punto, validacion) {
    var caja = el('div', 'paso');
    var planB = validacion && validacion.resultado === Geocerca.RESULTADO.PLAN_B;

    if (validacion && validacion.mensaje) {
      caja.appendChild(el('p', planB ? 'mensaje-aviso' : 'mensaje-error', validacion.mensaje));
    }

    if (planB) {
      // RN-02: Plan B de verificación física
      var form = el('form', 'form-codigo');
      var input = el('input');
      input.type = 'text';
      input.autocomplete = 'off';
      input.autocapitalize = 'characters';
      input.spellcheck = false;
      input.placeholder = 'Ej. ZN-XXXX';
      form.appendChild(campo('Código de zona rotulado en el muro', input));
      var verificar = el('button', 'boton boton-primario', 'Verificar código');
      verificar.type = 'submit';
      form.appendChild(verificar);
      var error = el('p', 'mensaje-error oculto');
      error.setAttribute('role', 'alert');
      form.appendChild(error);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var r = Geocerca.validarCodigoZona(punto, input.value);
        if (!r.permitido) {
          error.textContent = r.mensaje;
          error.classList.remove('oculto');
          input.focus();
          return;
        }
        Rondin.fijarValidacion(sesion, punto.idPunto, {
          resultado: 'codigo_verificado',
          permitido: true,
          metodoValidacion: r.metodoValidacion,
          codigoZonaCapturado: r.codigoZonaCapturado,
          coordenadas: validacion.coordenadas || null,
          motivoPlanB: validacion.motivo,
          mensaje: r.mensaje
        });
        aviso('', null);
        pintar();
      });
      caja.appendChild(form);
    } else {
      caja.appendChild(el('p', null, 'Párate junto al punto de control y valida tu ubicación.'));
      var gps = boton(validacion ? 'Volver a intentar' : 'Validar ubicación (GPS)', 'boton-primario', function () {
        gps.disabled = true;
        gps.textContent = 'Obteniendo ubicación…';
        validarGps(punto);
      });
      caja.appendChild(gps);
    }
    li.appendChild(caja);
  }

  // RN-01 / RN-02: la decisión la toma Geocerca con la lectura de geo-helper.js
  function validarGps(punto) {
    obtenerPosicion()
      .then(
        function (posicion) { return Geocerca.evaluarProximidad(punto, posicion, null); },
        function (err) {
          console.warn('[app] GPS no disponible:', err);
          return Geocerca.evaluarProximidad(punto, null, err || { codigo: 'NO_DISPONIBLE' });
        }
      )
      .then(function (resultado) {
        Rondin.fijarValidacion(sesion, punto.idPunto, resultado);
        if (resultado.resultado === Geocerca.RESULTADO.FUERA) {
          aviso('Registro bloqueado: ' + resultado.mensaje, 'error');
        } else {
          aviso('', null);
        }
        pintar();
      })
      .catch(function (err) {
        aviso('No se pudo validar la ubicación: ' + err.message, 'error');
        pintar();
      });
  }

  function pintarChecklist(li, punto) {
    var datos = borrador(punto.idPunto);
    var form = el('form', 'checklist');
    form.appendChild(el('h4', null, 'Checklist técnico (todos los ítems son obligatorios)'));

    punto.checklistItems.forEach(function (item) {
      var grupo = el('fieldset', 'item-checklist');
      grupo.appendChild(el('legend', null, item.descripcion));
      var opciones = el('div', 'opciones');

      Rondin.RESPUESTAS.forEach(function (respuesta) {
        var etiqueta = el('label', 'opcion opcion-' + respuesta.toLowerCase().replace(' ', '-'));
        var radio = el('input');
        radio.type = 'radio';
        radio.name = 'chk-' + punto.idPunto + '-' + item.idItem;
        radio.value = respuesta;
        radio.checked = datos.respuestas[item.idItem] === respuesta;
        radio.addEventListener('change', function () {
          datos.respuestas[item.idItem] = respuesta;
          grupo.classList.remove('item-faltante');
          pintarTicket(zonaTicket, punto);
        });
        etiqueta.appendChild(radio);
        etiqueta.appendChild(document.createTextNode(' ' + respuesta));
        opciones.appendChild(etiqueta);
      });

      grupo.appendChild(opciones);
      form.appendChild(grupo);
    });

    var zonaTicket = el('div', 'zona-ticket');
    form.appendChild(zonaTicket);
    pintarTicket(zonaTicket, punto);

    var cerrar = el('button', 'boton boton-primario boton-ancho', 'Cerrar punto');
    cerrar.type = 'submit';
    form.appendChild(cerrar);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      cerrarPunto(form, cerrar, punto);
    });
    li.appendChild(form);
  }

  // RN-05: en cuanto aparece una 'Falla' se despliega el ticket obligatorio
  function pintarTicket(zona, punto) {
    var datos = borrador(punto.idPunto);
    var evaluacion = Rondin.validarChecklist(punto.checklistItems, datos.respuestas);
    zona.textContent = '';

    if (!Rondin.requiereTicket(evaluacion)) { return; }

    var b = Rondin.borradorTicket(punto, evaluacion.fallas);
    var niveles = ['baja', 'media', 'critica'];
    if (!datos.prioridadManual || niveles.indexOf(datos.prioridad) < niveles.indexOf(b.prioridadMinima)) {
      datos.prioridad = b.prioridad;
      datos.prioridadManual = false;
    }

    var caja = el('section', 'ticket-borrador');
    caja.setAttribute('role', 'region');
    caja.setAttribute('aria-label', 'Ticket de mantenimiento');
    caja.appendChild(el('h4', null, 'Ticket de mantenimiento obligatorio'));
    caja.appendChild(el('p', null, b.descripcionFalla));

    var selPrioridad = el('select');
    niveles.forEach(function (n) {
      var o = el('option', null, n === 'critica' ? 'Crítica' : capitalizar(n));
      o.value = n;
      o.selected = n === datos.prioridad;
      o.disabled = niveles.indexOf(n) < niveles.indexOf(b.prioridadMinima);
      selPrioridad.appendChild(o);
    });
    selPrioridad.addEventListener('change', function () {
      datos.prioridad = selPrioridad.value;
      datos.prioridadManual = true;
    });
    caja.appendChild(campo('Prioridad (sugerida: ' + b.prioridad + ')', selPrioridad));

    var notas = el('textarea');
    notas.rows = 2;
    notas.maxLength = 300;
    notas.placeholder = 'Observaciones para la cuadrilla (opcional)';
    notas.value = datos.notas;
    notas.addEventListener('input', function () { datos.notas = notas.value; });
    caja.appendChild(campo('Observaciones', notas));

    var zonaFoto = el('div', 'zona-foto');
    if (datos.foto) {
      var img = el('img', 'foto-previa');
      img.alt = 'Evidencia capturada';
      img.src = datos.foto;
      zonaFoto.appendChild(img);
    } else {
      zonaFoto.appendChild(el('p', 'mensaje-aviso', 'Falta la fotografía de evidencia.'));
    }
    var foto = boton(datos.foto ? 'Repetir fotografía' : 'Capturar evidencia', datos.foto ? '' : 'boton-primario', function () {
      foto.disabled = true;
      capturarEvidencia(punto)
        .then(function (dataUrl) {
          datos.foto = dataUrl;
          aviso('', null);
        })
        .catch(function (err) {
          aviso('No se capturó la evidencia: ' + err.message, 'error');
        })
        .then(function () {
          pintarTicket(zona, punto);
        });
    });
    zonaFoto.appendChild(foto);
    caja.appendChild(zonaFoto);

    zona.appendChild(caja);
  }

  function cerrarPunto(form, botonCerrar, punto) {
    var datos = borrador(punto.idPunto);
    var evaluacion = Rondin.validarChecklist(punto.checklistItems, datos.respuestas);

    // RN-04: se marcan los ítems sin responder
    if (!evaluacion.completo) {
      var grupos = form.querySelectorAll('.item-checklist');
      punto.checklistItems.forEach(function (item, i) {
        grupos[i].classList.toggle('item-faltante', !datos.respuestas[item.idItem]);
      });
    }

    botonCerrar.disabled = true;
    Rondin.cerrarPunto(sesion, punto, {
      respuestas: datos.respuestas,
      ticket: {
        prioridad: datos.prioridad,
        notas: datos.notas,
        evidenciaFotoBase64: datos.foto
      }
    })
      .then(function (r) {
        delete borradores[punto.idPunto];
        var texto = 'Punto cerrado · ' + r.folios.folioRondin;
        if (r.folios.folioTicket) { texto += ' · Ticket ' + r.folios.folioTicket; }
        texto += navigator.onLine
          ? '.'
          : '. Guardado sin conexión: se enviará al recuperar la red.';
        aviso(texto, 'ok');
        pintar();
      })
      .catch(function (err) {
        botonCerrar.disabled = false;
        aviso(err.message, 'error');
      });
  }

  // ---------------------------------------------------------------------------
  // Pintado general
  // ---------------------------------------------------------------------------

  function pintarRondinEnCurso(ruta) {
    pintarEncabezado(ruta);

    var lista = el('ol', 'lista-puntos');
    ruta.puntos.forEach(function (punto, i) {
      lista.appendChild(pintarPunto(ruta, punto, i));
    });
    contenedor.appendChild(lista);

    var pie = el('div', 'acciones acciones-pie');
    if (Rondin.rondinTerminado(sesion, ruta)) {
      pie.appendChild(boton('Finalizar rondín', 'boton-primario boton-ancho', function () {
        var a = Rondin.avance(sesion, ruta);
        Rondin.finalizarSesion(sesion);
        sesion = null;
        borradores = {};
        aviso('Rondín finalizado: ' + a.completados + ' de ' + a.total + ' puntos registrados' +
          (a.omitidos ? ', ' + a.omitidos + ' omitidos.' : '.'), 'ok');
        pintar();
      }));
    } else {
      pie.appendChild(boton('Abandonar rondín', 'boton-texto', function () {
        if (!window.confirm('¿Abandonar el rondín? Los puntos ya registrados se conservan en la bitácora.')) { return; }
        Rondin.descartarSesion();
        sesion = null;
        borradores = {};
        aviso('Rondín abandonado.', 'info');
        pintar();
      }));
    }
    contenedor.appendChild(pie);
  }

  function pintar() {
    if (!contenedor) { return; }
    contenedor.textContent = '';

    var caja = el('div', 'aviso oculto');
    caja.id = 'aviso-rondin';
    contenedor.appendChild(caja);
    pintarAviso();

    var ruta = rutaActual();
    if (sesion && !ruta) {
      // La ruta se dio de baja del catálogo
      Rondin.descartarSesion();
      sesion = null;
    }

    if (sesion) {
      pintarRondinEnCurso(ruta);
    } else {
      pintarInicioRondin();
    }
  }

  function iniciar() {
    contenedor = document.getElementById('vista-rondin-contenido');
    if (!contenedor) { return; }

    turnoElegido = Rondin.turnoDeHora(new Date());
    contenedor.textContent = 'Cargando rutas…';

    Promise.all([cargarRutas(), cargarInspectores()])
      .then(function (r) {
        catalogo.rutas = r[0];
        catalogo.inspectores = r[1];
        sesion = Rondin.leerSesion();
        pintar();
        // El tablero pudo pintarse antes de que llegaran los catálogos
        Tablero.refrescarVistaActual();
      })
      .catch(function (err) {
        console.error('[app] no se pudieron cargar los catálogos:', err);
        contenedor.textContent = 'No se pudieron cargar las rutas: ' + err.message;
      });
  }

  document.addEventListener('DOMContentLoaded', iniciar);
})();
