/*
 * Panel de supervisión: tablero de cumplimiento por turno y bandeja de tickets.
 * Responsable: Integrante 4.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * Fuentes:
 *  - rutas_control (IndexedDB): rutas del turno con sus puntos.
 *  - outbox_rondines y ordenes_mantenimiento (IndexedDB): lo registrado en este dispositivo.
 *  - ./data/tickets.json (Network First con caché FIFO del SW): tickets del servidor.
 */
(function (global) {
  'use strict';

  var URL_TICKETS = './data/tickets.json';
  var ORDEN_PRIORIDAD = { critica: 0, media: 1, baja: 2 };
  var ORDEN_ATENCION = { abierto: 0, en_proceso: 1, resuelto: 2 };
  var ETIQUETA_ATENCION = { abierto: 'Abierto', en_proceso: 'En proceso', resuelto: 'Resuelto' };
  var ETIQUETA_PRIORIDAD = { critica: 'Crítica', media: 'Media', baja: 'Baja' };

  var filtros = { jornada: null, turno: null, prioridad: '', atencion: '' };

  // ---------------------------------------------------------------------------
  // Datos
  // ---------------------------------------------------------------------------

  // Los tickets del servidor son opcionales: sin red ni caché se trabaja con los locales
  function ticketsRemotos() {
    return fetch(URL_TICKETS)
      .then(function (resp) {
        if (!resp.ok) { throw new Error('HTTP ' + resp.status); }
        return resp.json();
      })
      .then(function (lista) {
        return { lista: Array.isArray(lista) ? lista : [], origen: 'servidor' };
      })
      .catch(function (err) {
        console.warn('[tablero] tickets del servidor no disponibles:', err);
        return { lista: [], origen: 'sin_conexion' };
      });
  }

  function cargarDatos() {
    return Promise.all([
      DB.obtenerRutas(),
      DB.obtenerTodos(DB.STORES.RONDINES),
      DB.obtenerTodos(DB.STORES.TICKETS),
      ticketsRemotos()
    ]).then(function (r) {
      return { rutas: r[0], rondines: r[1], ticketsLocales: r[2], remotos: r[3] };
    });
  }

  // Une tickets locales y remotos por folio; el local manda porque es el más reciente
  function unirTickets(locales, remotos) {
    var porFolio = {};
    remotos.forEach(function (t) {
      porFolio[t.folioTicket] = { ticket: t, origen: 'servidor' };
    });
    locales.forEach(function (t) {
      porFolio[t.folioTicket] = { ticket: t, origen: 'dispositivo' };
    });
    return Object.keys(porFolio).map(function (folio) { return porFolio[folio]; });
  }

  function ordenarTickets(lista) {
    return lista.sort(function (a, b) {
      var pa = ORDEN_PRIORIDAD[a.ticket.prioridad];
      var pb = ORDEN_PRIORIDAD[b.ticket.prioridad];
      if (pa !== pb) { return pa - pb; }
      var aa = ORDEN_ATENCION[a.ticket.estatusAtencion];
      var ab = ORDEN_ATENCION[b.ticket.estatusAtencion];
      if (aa !== ab) { return aa - ab; }
      return (b.ticket.creadoEn || 0) - (a.ticket.creadoEn || 0);
    });
  }

  // ---------------------------------------------------------------------------
  // Cálculo de cumplimiento
  // ---------------------------------------------------------------------------

  /*
   * De todas las ejecuciones de la ruta dentro del turno se toma la última sesión.
   * Cada punto queda como completado, omitido o pendiente (no visitado).
   */
  function cumplimientoRuta(ruta, registrosTurno) {
    var propios = registrosTurno.filter(function (r) { return r.idRuta === ruta.idRuta; });

    var sesiones = {};
    propios.forEach(function (r) {
      var id = r.idSesion || 'sin-sesion';
      if (!sesiones[id]) { sesiones[id] = { id: id, ultimo: 0, registros: [] }; }
      sesiones[id].registros.push(r);
      sesiones[id].ultimo = Math.max(sesiones[id].ultimo, r.timestampCierre || 0);
    });

    var listaSesiones = Object.keys(sesiones).map(function (k) { return sesiones[k]; })
      .sort(function (a, b) { return b.ultimo - a.ultimo; });
    var sesion = listaSesiones[0] || { registros: [] };

    var porPunto = {};
    sesion.registros.forEach(function (r) { porPunto[r.idPunto] = r; });

    var anterior = null;
    var puntos = (ruta.puntos || []).map(function (punto) {
      var r = porPunto[punto.idPunto];
      var estado = !r ? 'pendiente' : (r.omitido ? 'omitido' : 'completado');
      var retrasoMin = null;

      // Tolerancia: minutos máximos entre el cierre de un punto y el inicio del siguiente
      if (r && !r.omitido && anterior) {
        var minutos = Math.round((r.timestampInicio - anterior.timestampCierre) / 60000);
        if (minutos > ruta.toleranciaMinutos) { retrasoMin = minutos; }
      }
      if (r && !r.omitido) { anterior = r; }

      var fallas = r ? (r.respuestasChecklist || []).filter(function (x) { return x.respuesta === 'Falla'; }).length : 0;

      return {
        punto: punto,
        estado: estado,
        registro: r || null,
        fallas: fallas,
        retrasoMin: retrasoMin
      };
    });

    var completados = puntos.filter(function (p) { return p.estado === 'completado'; }).length;
    var omitidos = puntos.filter(function (p) { return p.estado === 'omitido'; }).length;

    return {
      ruta: ruta,
      ejecuciones: listaSesiones.length,
      puntos: puntos,
      esperados: puntos.length,
      completados: completados,
      omitidos: omitidos,
      pendientes: puntos.length - completados - omitidos,
      porcentaje: puntos.length ? Math.round((completados / puntos.length) * 100) : 0,
      retrasos: puntos.filter(function (p) { return p.retrasoMin !== null; }).length,
      fallas: puntos.reduce(function (s, p) { return s + p.fallas; }, 0)
    };
  }

  function calcularTablero(datos, jornada, turno) {
    var ventana = Rondin.ventanaTurno(jornada, turno);
    var dentro = function (ts) { return ts >= ventana.inicio && ts < ventana.fin; };

    var registrosTurno = datos.rondines.filter(function (r) { return dentro(r.timestampCierre); });
    var rutasTurno = datos.rutas.filter(function (r) { return r.turno === turno && r.activa !== false; });
    var rutas = rutasTurno.map(function (ruta) { return cumplimientoRuta(ruta, registrosTurno); });

    var ticketsTurno = datos.ticketsLocales.filter(function (t) { return dentro(t.creadoEn); });
    var todos = unirTickets(datos.ticketsLocales, datos.remotos.lista);

    var esperados = rutas.reduce(function (s, r) { return s + r.esperados; }, 0);
    var completados = rutas.reduce(function (s, r) { return s + r.completados; }, 0);

    return {
      jornada: jornada,
      turno: turno,
      ventana: ventana,
      rutas: rutas,
      indicadores: {
        porcentaje: esperados ? Math.round((completados / esperados) * 100) : 0,
        esperados: esperados,
        completados: completados,
        omitidos: rutas.reduce(function (s, r) { return s + r.omitidos; }, 0),
        retrasos: rutas.reduce(function (s, r) { return s + r.retrasos; }, 0),
        fallas: rutas.reduce(function (s, r) { return s + r.fallas; }, 0),
        ticketsTurno: ticketsTurno.length,
        pendientesSync: registrosTurno.filter(function (r) { return r.estatusSync !== DB.ESTATUS.SINCRONIZADO; }).length +
          ticketsTurno.filter(function (t) { return t.estatusSync !== DB.ESTATUS.SINCRONIZADO; }).length
      },
      criticosAbiertos: ordenarTickets(todos.filter(function (x) {
        return x.ticket.prioridad === 'critica' && x.ticket.estatusAtencion !== 'resuelto';
      })),
      origenRemoto: datos.remotos.origen
    };
  }

  // ---------------------------------------------------------------------------
  // Utilidades de DOM (todo con textContent: nunca se inserta HTML con datos)
  // ---------------------------------------------------------------------------

  function el(etiqueta, clase, texto) {
    var nodo = document.createElement(etiqueta);
    if (clase) { nodo.className = clase; }
    if (texto !== undefined && texto !== null) { nodo.textContent = texto; }
    return nodo;
  }

  function hora(ts) {
    if (!ts) { return '—'; }
    var d = new Date(ts);
    var h = d.getHours();
    var m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function etiquetaSync(estatus) {
    return el('span', 'chip chip-sync-' + (estatus || 'pendiente'), estatus || 'pendiente');
  }

  function indicador(valor, etiqueta, clase) {
    var caja = el('div', 'kpi' + (clase ? ' ' + clase : ''));
    caja.appendChild(el('strong', 'kpi-valor', String(valor)));
    caja.appendChild(el('span', 'kpi-etiqueta', etiqueta));
    return caja;
  }

  function barra(porcentaje) {
    var contenedor = el('div', 'barra');
    contenedor.setAttribute('role', 'progressbar');
    contenedor.setAttribute('aria-valuemin', '0');
    contenedor.setAttribute('aria-valuemax', '100');
    contenedor.setAttribute('aria-valuenow', String(porcentaje));
    var relleno = el('div', 'barra-relleno' + (porcentaje >= 100 ? ' barra-completa' : porcentaje < 50 ? ' barra-baja' : ''));
    relleno.style.width = porcentaje + '%';
    contenedor.appendChild(relleno);
    return contenedor;
  }

  // ---------------------------------------------------------------------------
  // Tablero de cumplimiento
  // ---------------------------------------------------------------------------

  function pintarFiltrosTablero(contenedor) {
    var form = el('form', 'filtros');
    form.addEventListener('submit', function (e) { e.preventDefault(); });

    var etiquetaFecha = el('label', 'campo');
    etiquetaFecha.appendChild(el('span', null, 'Jornada'));
    var fecha = document.createElement('input');
    fecha.type = 'date';
    fecha.value = filtros.jornada;
    fecha.addEventListener('change', function () {
      if (fecha.value) { filtros.jornada = fecha.value; refrescarTablero(); }
    });
    etiquetaFecha.appendChild(fecha);

    var etiquetaTurno = el('label', 'campo');
    etiquetaTurno.appendChild(el('span', null, 'Turno'));
    var turno = document.createElement('select');
    Object.keys(Rondin.TURNOS).forEach(function (nombre) {
      var h = Rondin.TURNOS[nombre];
      var opcion = el('option', null, nombre.charAt(0).toUpperCase() + nombre.slice(1) +
        ' (' + h.inicio + ':00–' + h.fin + ':00)');
      opcion.value = nombre;
      opcion.selected = nombre === filtros.turno;
      turno.appendChild(opcion);
    });
    turno.addEventListener('change', function () {
      filtros.turno = turno.value;
      refrescarTablero();
    });
    etiquetaTurno.appendChild(turno);

    form.appendChild(etiquetaFecha);
    form.appendChild(etiquetaTurno);
    contenedor.appendChild(form);
  }

  function pintarRuta(resumen) {
    var tarjeta = el('article', 'tarjeta ruta-tablero');
    var encabezado = el('div', 'ruta-encabezado');
    encabezado.appendChild(el('h3', null, resumen.ruta.nombreRuta));
    encabezado.appendChild(el('span', 'ruta-porcentaje', resumen.porcentaje + ' %'));
    tarjeta.appendChild(encabezado);
    tarjeta.appendChild(barra(resumen.porcentaje));

    var detalle = resumen.completados + ' de ' + resumen.esperados + ' puntos';
    if (resumen.omitidos) { detalle += ' · ' + resumen.omitidos + ' omitidos con justificación'; }
    if (resumen.ejecuciones > 1) { detalle += ' · ' + resumen.ejecuciones + ' ejecuciones (se muestra la última)'; }
    if (!resumen.ejecuciones) { detalle += ' · sin iniciar'; }
    detalle += ' · tolerancia ' + resumen.ruta.toleranciaMinutos + ' min';
    tarjeta.appendChild(el('p', 'texto-suave', detalle));

    var lista = el('ol', 'lista-puntos-tablero');
    resumen.puntos.forEach(function (p) {
      var item = el('li', 'punto-tablero punto-' + p.estado);
      var linea = el('div', 'punto-linea');
      linea.appendChild(el('span', 'punto-nombre', p.punto.nombrePunto));
      linea.appendChild(el('span', 'chip chip-' + p.estado, p.estado));
      item.appendChild(linea);

      var info = [];
      if (p.registro) {
        info.push(hora(p.registro.timestampInicio) + '–' + hora(p.registro.timestampCierre));
        if (p.estado === 'completado') {
          info.push(p.registro.metodoValidacion === 'gps_geocerca'
            ? 'GPS a ' + p.registro.distanciaMetros + ' m'
            : 'código de zona');
        }
        if (p.registro.justificacionOmision) { info.push(p.registro.justificacionOmision); }
        if (p.fallas) { info.push(p.fallas + (p.fallas === 1 ? ' falla' : ' fallas')); }
        if (p.retrasoMin !== null) { info.push('retraso de ' + p.retrasoMin + ' min'); }
      }
      if (info.length) {
        var meta = el('div', 'punto-meta', info.join(' · '));
        item.appendChild(meta);
        if (p.registro) { item.appendChild(etiquetaSync(p.registro.estatusSync)); }
      }
      lista.appendChild(item);
    });
    tarjeta.appendChild(lista);
    return tarjeta;
  }

  function pintarTablero(tablero) {
    var contenedor = document.getElementById('vista-tablero-contenido');
    if (!contenedor) { return; }
    contenedor.textContent = '';

    pintarFiltrosTablero(contenedor);

    var k = tablero.indicadores;
    var kpis = el('div', 'kpis');
    kpis.appendChild(indicador(k.porcentaje + ' %', 'Cumplimiento', k.porcentaje >= 100 ? 'kpi-ok' : k.porcentaje < 50 ? 'kpi-alerta' : ''));
    kpis.appendChild(indicador(k.completados + '/' + k.esperados, 'Puntos registrados'));
    kpis.appendChild(indicador(k.omitidos, 'Omitidos'));
    kpis.appendChild(indicador(k.fallas, 'Fallas detectadas', k.fallas ? 'kpi-alerta' : ''));
    kpis.appendChild(indicador(k.ticketsTurno, 'Tickets del turno'));
    kpis.appendChild(indicador(k.retrasos, 'Fuera de tolerancia', k.retrasos ? 'kpi-alerta' : ''));
    kpis.appendChild(indicador(k.pendientesSync, 'Sin sincronizar', k.pendientesSync ? 'kpi-aviso' : ''));
    contenedor.appendChild(kpis);

    if (tablero.criticosAbiertos.length) {
      var alerta = el('section', 'tarjeta alerta-critica');
      alerta.setAttribute('role', 'alert');
      alerta.appendChild(el('h3', null, tablero.criticosAbiertos.length +
        (tablero.criticosAbiertos.length === 1 ? ' ticket crítico sin resolver' : ' tickets críticos sin resolver')));
      var ul = el('ul');
      tablero.criticosAbiertos.forEach(function (x) {
        ul.appendChild(el('li', null, x.ticket.folioTicket + ' · ' + x.ticket.idPunto + ' · ' +
          x.ticket.descripcionFalla + ' (' + (ETIQUETA_ATENCION[x.ticket.estatusAtencion] || x.ticket.estatusAtencion) + ')'));
      });
      alerta.appendChild(ul);
      var ir = el('a', 'boton', 'Ver tickets');
      ir.href = '#tickets';
      alerta.appendChild(ir);
      contenedor.appendChild(alerta);
    }

    if (!tablero.rutas.length) {
      contenedor.appendChild(el('p', 'tarjeta', 'No hay rutas activas para el turno ' + tablero.turno + '.'));
    }
    tablero.rutas.forEach(function (r) { contenedor.appendChild(pintarRuta(r)); });

    var pie = 'Ventana del turno: ' + new Date(tablero.ventana.inicio).toLocaleString() + ' a ' +
      new Date(tablero.ventana.fin).toLocaleString() + '.';
    if (tablero.origenRemoto !== 'servidor') { pie += ' Tickets del servidor no disponibles: se muestran solo los del dispositivo.'; }
    contenedor.appendChild(el('p', 'texto-suave', pie));
  }

  function refrescarTablero() {
    if (!filtros.jornada) { filtros.jornada = Rondin.jornadaDe(new Date()); }
    if (!filtros.turno) { filtros.turno = Rondin.turnoDeHora(new Date()); }

    return cargarDatos()
      .then(function (datos) {
        var tablero = calcularTablero(datos, filtros.jornada, filtros.turno);
        pintarTablero(tablero);
        return tablero;
      })
      .catch(function (err) {
        console.error('[tablero] no se pudo calcular el tablero:', err);
        var c = document.getElementById('vista-tablero-contenido');
        if (c) { c.textContent = 'No se pudo cargar el tablero: ' + err.message; }
        return null;
      });
  }

  // ---------------------------------------------------------------------------
  // Bandeja de tickets
  // ---------------------------------------------------------------------------

  function selectFiltro(etiqueta, valores, actual, alCambiar) {
    var label = el('label', 'campo');
    label.appendChild(el('span', null, etiqueta));
    var select = document.createElement('select');
    var todas = el('option', null, 'Todas');
    todas.value = '';
    select.appendChild(todas);
    Object.keys(valores).forEach(function (clave) {
      var opcion = el('option', null, valores[clave]);
      opcion.value = clave;
      opcion.selected = clave === actual;
      select.appendChild(opcion);
    });
    select.addEventListener('change', function () { alCambiar(select.value); });
    label.appendChild(select);
    return label;
  }

  function pintarTicket(x) {
    var t = x.ticket;
    var tarjeta = el('article', 'tarjeta ticket ticket-' + t.prioridad);
    var linea = el('div', 'punto-linea');
    linea.appendChild(el('strong', null, t.folioTicket));
    linea.appendChild(el('span', 'chip chip-prioridad-' + t.prioridad, ETIQUETA_PRIORIDAD[t.prioridad] || t.prioridad));
    tarjeta.appendChild(linea);
    tarjeta.appendChild(el('p', 'ticket-descripcion', t.descripcionFalla));

    var meta = [t.idPunto, ETIQUETA_ATENCION[t.estatusAtencion] || t.estatusAtencion, 'rondín ' + t.folioRondinOrigen];
    if (t.creadoEn) { meta.push(new Date(t.creadoEn).toLocaleString()); }
    meta.push(x.origen === 'dispositivo' ? 'registrado en este dispositivo' : 'servidor');
    tarjeta.appendChild(el('p', 'texto-suave', meta.join(' · ')));
    tarjeta.appendChild(etiquetaSync(t.estatusSync));

    // Solo se muestran imágenes en data URL generadas por camera-helper.js
    if (typeof t.evidenciaFotoBase64 === 'string' && t.evidenciaFotoBase64.indexOf('data:image/') === 0) {
      var img = document.createElement('img');
      img.className = 'ticket-foto';
      img.alt = 'Evidencia de ' + t.folioTicket;
      img.loading = 'lazy';
      img.src = t.evidenciaFotoBase64;
      tarjeta.appendChild(img);
    }
    return tarjeta;
  }

  function refrescarTickets() {
    var contenedor = document.getElementById('vista-tickets-contenido');
    if (!contenedor) { return Promise.resolve(null); }

    return Promise.all([DB.obtenerTodos(DB.STORES.TICKETS), ticketsRemotos()])
      .then(function (r) {
        var todos = ordenarTickets(unirTickets(r[0], r[1].lista));
        var visibles = todos.filter(function (x) {
          return (!filtros.prioridad || x.ticket.prioridad === filtros.prioridad) &&
            (!filtros.atencion || x.ticket.estatusAtencion === filtros.atencion);
        });

        contenedor.textContent = '';
        var form = el('form', 'filtros');
        form.addEventListener('submit', function (e) { e.preventDefault(); });
        form.appendChild(selectFiltro('Prioridad', ETIQUETA_PRIORIDAD, filtros.prioridad, function (v) {
          filtros.prioridad = v; refrescarTickets();
        }));
        form.appendChild(selectFiltro('Atención', ETIQUETA_ATENCION, filtros.atencion, function (v) {
          filtros.atencion = v; refrescarTickets();
        }));
        contenedor.appendChild(form);

        contenedor.appendChild(el('p', 'texto-suave', visibles.length + ' de ' + todos.length + ' tickets' +
          (r[1].origen === 'servidor' ? '' : ' (sin conexión: solo los del dispositivo y la última copia)')));
        visibles.forEach(function (x) { contenedor.appendChild(pintarTicket(x)); });
        return visibles;
      })
      .catch(function (err) {
        console.error('[tablero] no se pudieron leer los tickets:', err);
        contenedor.textContent = 'No se pudieron cargar los tickets: ' + err.message;
        return null;
      });
  }

  // ---------------------------------------------------------------------------
  // Refresco automático
  // ---------------------------------------------------------------------------

  function refrescarVistaActual() {
    var hash = global.location.hash;
    if (hash === '#tablero') { refrescarTablero(); }
    if (hash === '#tickets') { refrescarTickets(); }
  }

  if (typeof document !== 'undefined') {
    global.addEventListener('hashchange', refrescarVistaActual);
    global.addEventListener('outbox:encolado', refrescarVistaActual);
    global.addEventListener('outbox:actualizado', refrescarVistaActual);
    document.addEventListener('DOMContentLoaded', refrescarVistaActual);
  }

  global.Tablero = {
    calcularTablero: calcularTablero,
    cumplimientoRuta: cumplimientoRuta,
    refrescarTablero: refrescarTablero,
    refrescarTickets: refrescarTickets,
    refrescarVistaActual: refrescarVistaActual
  };
})(self);
