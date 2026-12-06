/*
 * Lógica de negocio del rondín: sesión, secuencia de la ruta (RN-03),
 * checklist obligatorio (RN-04), ticket automático ante fallas (RN-05)
 * y marcas de tiempo del sistema (RN-07).
 * Responsable: Integrante 4.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * Necesita js/db-helper.js y js/outbox.js cargados antes. No toca el DOM:
 * la interfaz está en js/app.js.
 */
(function (global) {
  'use strict';

  var CLAVE_SESION = 'checkin-aguila:sesion-rondin';

  var RESPUESTAS = ['OK', 'Falla', 'No Aplica'];

  // RN-03: únicas justificaciones que permiten saltar un punto
  var MOTIVOS_OMISION = ['Acceso bloqueado', 'Área restringida'];

  var ESTADO_PUNTO = {
    PENDIENTE: 'pendiente',
    EN_CURSO: 'en_curso',
    COMPLETADO: 'completado',
    OMITIDO: 'omitido'
  };

  // Horario de cada turno (hora local). El nocturno cruza la medianoche.
  var TURNOS = {
    matutino: { inicio: 6, fin: 14 },
    vespertino: { inicio: 14, fin: 22 },
    nocturno: { inicio: 22, fin: 6 }
  };

  // Palabras que convierten una falla en prioridad crítica (seguridad de personas o instalaciones)
  var PALABRAS_CRITICAS = [
    'fuga', 'sobrecalent', 'cableado', 'extintor', 'evacuación', 'forzad',
    'candado', 'acceso restringido', 'barda', 'alambre', 'cámaras', 'agua'
  ];

  // ---------------------------------------------------------------------------
  // Turnos
  // ---------------------------------------------------------------------------

  function turnoDeHora(fecha) {
    var hora = (fecha || new Date()).getHours();
    if (hora >= TURNOS.matutino.inicio && hora < TURNOS.matutino.fin) { return 'matutino'; }
    if (hora >= TURNOS.vespertino.inicio && hora < TURNOS.vespertino.fin) { return 'vespertino'; }
    return 'nocturno';
  }

  function aFechaISO(fecha) {
    var m = fecha.getMonth() + 1;
    var d = fecha.getDate();
    return fecha.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
  }

  /*
   * Jornada operativa a la que pertenece una fecha: el turno nocturno de
   * 00:00 a 05:59 pertenece a la jornada del día anterior.
   */
  function jornadaDe(fecha) {
    var f = new Date((fecha || new Date()).getTime());
    if (f.getHours() < TURNOS.matutino.inicio) {
      f.setDate(f.getDate() - 1);
    }
    return aFechaISO(f);
  }

  // [inicio, fin) en milisegundos de un turno dentro de una jornada 'AAAA-MM-DD'
  function ventanaTurno(jornadaISO, turno) {
    var partes = jornadaISO.split('-');
    var horario = TURNOS[turno];
    var inicio = new Date(Number(partes[0]), Number(partes[1]) - 1, Number(partes[2]), horario.inicio, 0, 0, 0);
    var fin = new Date(inicio.getTime());

    if (horario.fin <= horario.inicio) {
      fin.setDate(fin.getDate() + 1);
    }
    fin.setHours(horario.fin, 0, 0, 0);

    return { inicio: inicio.getTime(), fin: fin.getTime() };
  }

  // ---------------------------------------------------------------------------
  // Sesión del rondín (se guarda en localStorage para sobrevivir a un cierre de la app)
  // ---------------------------------------------------------------------------

  function leerSesion() {
    try {
      var texto = global.localStorage.getItem(CLAVE_SESION);
      return texto ? JSON.parse(texto) : null;
    } catch (err) {
      console.warn('[rondin] no se pudo leer la sesión guardada:', err);
      return null;
    }
  }

  function guardarSesion(sesion) {
    try {
      global.localStorage.setItem(CLAVE_SESION, JSON.stringify(sesion));
    } catch (err) {
      console.warn('[rondin] no se pudo guardar la sesión:', err);
    }
    return sesion;
  }

  function descartarSesion() {
    try {
      global.localStorage.removeItem(CLAVE_SESION);
    } catch (err) {
      // modo privado: no hay nada que borrar
    }
  }

  function crearSesion(ruta, inspector) {
    if (!ruta || !ruta.puntos || !ruta.puntos.length) {
      throw new Error('La ruta no tiene puntos de control');
    }
    if (!inspector) {
      throw new Error('Selecciona al inspector que hace el rondín');
    }

    var puntos = {};
    ruta.puntos.forEach(function (punto) {
      puntos[punto.idPunto] = { estado: ESTADO_PUNTO.PENDIENTE };
    });

    return guardarSesion({
      idSesion: DB.crearFolio('SES'),
      idRuta: ruta.idRuta,
      nombreRuta: ruta.nombreRuta,
      turno: ruta.turno,
      idInspector: inspector.idInspector,
      nombreInspector: inspector.nombreCompleto,
      iniciadaEn: Date.now(),
      finalizadaEn: null,
      puntos: puntos
    });
  }

  function estadoPunto(sesion, idPunto) {
    return (sesion.puntos[idPunto] || {}).estado || ESTADO_PUNTO.PENDIENTE;
  }

  function puntoResuelto(sesion, idPunto) {
    var estado = estadoPunto(sesion, idPunto);
    return estado === ESTADO_PUNTO.COMPLETADO || estado === ESTADO_PUNTO.OMITIDO;
  }

  // ---------------------------------------------------------------------------
  // RN-03: cumplimiento secuencial
  // ---------------------------------------------------------------------------

  /*
   * Un punto solo puede iniciarse si todos los anteriores de la ruta ya están
   * completados u omitidos con justificación en esta sesión.
   */
  function puedeIniciarPunto(sesion, ruta, idPunto) {
    var orden = ruta.puntosOrdenados;
    var posicion = orden.indexOf(idPunto);

    if (posicion === -1) {
      return { permitido: false, mensaje: 'El punto no pertenece a la ruta.', bloqueadoPor: [] };
    }
    if (puntoResuelto(sesion, idPunto)) {
      return { permitido: false, mensaje: 'Este punto ya se registró.', bloqueadoPor: [] };
    }

    var enCurso = orden.filter(function (id) {
      return id !== idPunto && estadoPunto(sesion, id) === ESTADO_PUNTO.EN_CURSO;
    });
    if (enCurso.length) {
      return {
        permitido: false,
        mensaje: 'Termina primero el punto que ya está en curso.',
        bloqueadoPor: enCurso
      };
    }

    var faltantes = orden.slice(0, posicion).filter(function (id) {
      return !puntoResuelto(sesion, id);
    });

    if (faltantes.length) {
      return {
        permitido: false,
        bloqueadoPor: faltantes,
        mensaje: 'Antes debes registrar ' + (faltantes.length === 1 ? 'el punto ' : 'los puntos ') +
          faltantes.join(', ') + ' o justificar su omisión (acceso bloqueado / área restringida).'
      };
    }

    return { permitido: true, mensaje: '', bloqueadoPor: [] };
  }

  // RN-07: la hora de inicio la pone el reloj del sistema, no el usuario
  function iniciarPunto(sesion, ruta, idPunto) {
    var verificacion = puedeIniciarPunto(sesion, ruta, idPunto);
    if (!verificacion.permitido) {
      var error = new Error(verificacion.mensaje);
      error.name = 'SecuenciaError';
      error.bloqueadoPor = verificacion.bloqueadoPor;
      throw error;
    }

    sesion.puntos[idPunto] = {
      estado: ESTADO_PUNTO.EN_CURSO,
      timestampInicio: Date.now(),
      validacion: null
    };
    return guardarSesion(sesion);
  }

  // Guarda el resultado de la geocerca o del código de zona del punto en curso
  function fijarValidacion(sesion, idPunto, validacion) {
    var registro = sesion.puntos[idPunto];
    if (!registro || registro.estado !== ESTADO_PUNTO.EN_CURSO) {
      throw new Error('El punto no está en curso');
    }
    registro.validacion = validacion;
    return guardarSesion(sesion);
  }

  // Regresa un punto en curso a pendiente (el inspector se equivocó de punto)
  function cancelarPunto(sesion, idPunto) {
    if (estadoPunto(sesion, idPunto) === ESTADO_PUNTO.EN_CURSO) {
      sesion.puntos[idPunto] = { estado: ESTADO_PUNTO.PENDIENTE };
      guardarSesion(sesion);
    }
    return sesion;
  }

  // ---------------------------------------------------------------------------
  // RN-04: checklist técnico obligatorio
  // ---------------------------------------------------------------------------

  /*
   * respuestas: { idItem: 'OK' | 'Falla' | 'No Aplica' }
   * Devuelve { completo, faltantes[], fallas[], lista[] }.
   */
  function validarChecklist(items, respuestas) {
    var faltantes = [];
    var fallas = [];
    var lista = [];

    (items || []).forEach(function (item) {
      var respuesta = respuestas ? respuestas[item.idItem] : null;

      if (RESPUESTAS.indexOf(respuesta) === -1) {
        faltantes.push(item);
        return;
      }
      if (respuesta === 'Falla') {
        fallas.push(item);
      }
      lista.push({ idItem: item.idItem, descripcion: item.descripcion, respuesta: respuesta });
    });

    return {
      completo: faltantes.length === 0,
      faltantes: faltantes,
      fallas: fallas,
      lista: lista
    };
  }

  // ---------------------------------------------------------------------------
  // RN-05: ticket de mantenimiento automático
  // ---------------------------------------------------------------------------

  function requiereTicket(evaluacionChecklist) {
    return evaluacionChecklist.fallas.length > 0;
  }

  function esFallaCritica(item) {
    var texto = String(item.descripcion || '').toLowerCase();
    return PALABRAS_CRITICAS.some(function (palabra) {
      return texto.indexOf(palabra) !== -1;
    });
  }

  /*
   * Prioridad sugerida:
   *  - critica: la falla compromete seguridad (fugas, eléctrico, extintores, accesos, perímetro)
   *  - media:   dos o más fallas en el mismo punto
   *  - baja:    una sola falla menor
   * El inspector puede subirla, pero no bajarla de la sugerida si es crítica.
   */
  function sugerirPrioridad(fallas) {
    if (!fallas.length) { return null; }
    if (fallas.some(esFallaCritica)) { return 'critica'; }
    if (fallas.length >= 2) { return 'media'; }
    return 'baja';
  }

  function prioridadMinima(fallas) {
    return fallas.some(esFallaCritica) ? 'critica' : 'baja';
  }

  var NIVEL_PRIORIDAD = { baja: 0, media: 1, critica: 2 };

  function descripcionAutomatica(punto, fallas) {
    return '[' + punto.codigoZona + '] ' + punto.nombrePunto + ': falla en ' +
      fallas.map(function (item) { return item.descripcion.toLowerCase(); }).join('; ') + '.';
  }

  // Arma el borrador del ticket que la interfaz muestra en cuanto aparece una falla
  function borradorTicket(punto, fallas) {
    return {
      idPunto: punto.idPunto,
      prioridad: sugerirPrioridad(fallas),
      prioridadMinima: prioridadMinima(fallas),
      descripcionFalla: descripcionAutomatica(punto, fallas),
      itemsFalla: fallas.map(function (item) { return item.idItem; })
    };
  }

  function validarTicket(borrador, datos) {
    if (!datos.prioridad || NIVEL_PRIORIDAD[datos.prioridad] === undefined) {
      return 'Elige la prioridad del ticket.';
    }
    if (NIVEL_PRIORIDAD[datos.prioridad] < NIVEL_PRIORIDAD[borrador.prioridadMinima]) {
      return 'Esta falla compromete la seguridad: la prioridad debe ser crítica.';
    }
    if (!datos.evidenciaFotoBase64) {
      return 'Captura la fotografía de evidencia antes de cerrar el punto.';
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Cierre del punto → Outbox (encolado dual)
  // ---------------------------------------------------------------------------

  function errorNegocio(mensaje) {
    var error = new Error(mensaje);
    error.name = 'ReglaNegocioError';
    return error;
  }

  /*
   * Cierra el punto en curso y lo encola en IndexedDB (con su ticket si hubo falla).
   *   datos.respuestas: { idItem: 'OK' | 'Falla' | 'No Aplica' }
   *   datos.ticket:     { prioridad, notas, evidenciaFotoBase64 } (solo si hubo falla)
   * Resuelve con { sesion, folios, sincronizacion }.
   */
  function cerrarPunto(sesion, punto, datos) {
    var registro = sesion.puntos[punto.idPunto];

    if (!registro || registro.estado !== ESTADO_PUNTO.EN_CURSO) {
      return Promise.reject(errorNegocio('El punto no está en curso.'));
    }
    if (!registro.validacion || !registro.validacion.permitido) {
      return Promise.reject(errorNegocio('Primero valida tu presencia en el punto (GPS o código de zona).'));
    }

    var checklist = validarChecklist(punto.checklistItems, datos.respuestas);
    if (!checklist.completo) {
      return Promise.reject(errorNegocio('Faltan ' + checklist.faltantes.length +
        ' ítems del checklist por responder (RN-04).'));
    }

    var ticket = null;
    if (requiereTicket(checklist)) {
      var borrador = borradorTicket(punto, checklist.fallas);
      var datosTicket = datos.ticket || {};
      var errorTicket = validarTicket(borrador, datosTicket);
      if (errorTicket) {
        return Promise.reject(errorNegocio(errorTicket));
      }

      var notas = String(datosTicket.notas || '').trim();
      ticket = {
        idPunto: punto.idPunto,
        prioridad: datosTicket.prioridad,
        descripcionFalla: borrador.descripcionFalla + (notas ? ' Observaciones: ' + notas : ''),
        evidenciaFotoBase64: datosTicket.evidenciaFotoBase64,
        itemsFalla: borrador.itemsFalla,
        estatusAtencion: 'abierto'
      };
    }

    var validacion = registro.validacion;

    var rondin = {
      idSesion: sesion.idSesion,
      idRuta: sesion.idRuta,
      idPunto: punto.idPunto,
      idInspector: sesion.idInspector,
      turno: sesion.turno,
      timestampInicio: registro.timestampInicio,
      timestampCierre: Date.now(),                      // RN-07: reloj del sistema
      coordenadas: validacion.coordenadas || null,
      distanciaMetros: validacion.distanciaMetros !== undefined ? validacion.distanciaMetros : null,
      metodoValidacion: validacion.metodoValidacion,
      codigoZonaCapturado: validacion.codigoZonaCapturado || null,
      respuestasChecklist: checklist.lista,
      omitido: false
    };

    return Outbox.registrarRondin(rondin, ticket).then(function (resultado) {
      sesion.puntos[punto.idPunto] = {
        estado: ESTADO_PUNTO.COMPLETADO,
        timestampInicio: rondin.timestampInicio,
        timestampCierre: rondin.timestampCierre,
        metodoValidacion: rondin.metodoValidacion,
        folioRondin: resultado.folios.folioRondin,
        folioTicket: resultado.folios.folioTicket,
        prioridadTicket: ticket ? ticket.prioridad : null
      };
      guardarSesion(sesion);
      return { sesion: sesion, folios: resultado.folios, sincronizacion: resultado.sincronizacion };
    });
  }

  /*
   * RN-03: deja constancia de un punto que no se pudo visitar.
   * Se encola como registro de rondín con omitido: true para que el supervisor lo vea.
   */
  function omitirPunto(sesion, ruta, idPunto, motivo, comentario) {
    if (MOTIVOS_OMISION.indexOf(motivo) === -1) {
      return Promise.reject(errorNegocio('Elige una justificación: ' + MOTIVOS_OMISION.join(' o ') + '.'));
    }
    if (ruta.puntosOrdenados.indexOf(idPunto) === -1) {
      return Promise.reject(errorNegocio('El punto no pertenece a la ruta.'));
    }
    if (puntoResuelto(sesion, idPunto)) {
      return Promise.reject(errorNegocio('Este punto ya se registró.'));
    }

    var ahora = Date.now();
    var previo = sesion.puntos[idPunto] || {};
    var justificacion = motivo + (comentario ? ': ' + String(comentario).trim() : '');

    var rondin = {
      idSesion: sesion.idSesion,
      idRuta: sesion.idRuta,
      idPunto: idPunto,
      idInspector: sesion.idInspector,
      turno: sesion.turno,
      timestampInicio: previo.timestampInicio || ahora,
      timestampCierre: ahora,
      coordenadas: null,
      metodoValidacion: 'omitido',
      respuestasChecklist: [],
      omitido: true,
      justificacionOmision: justificacion
    };

    return Outbox.registrarRondin(rondin, null).then(function (resultado) {
      sesion.puntos[idPunto] = {
        estado: ESTADO_PUNTO.OMITIDO,
        timestampInicio: rondin.timestampInicio,
        timestampCierre: rondin.timestampCierre,
        justificacion: justificacion,
        folioRondin: resultado.folios.folioRondin
      };
      guardarSesion(sesion);
      return { sesion: sesion, folios: resultado.folios };
    });
  }

  function rondinTerminado(sesion, ruta) {
    return ruta.puntosOrdenados.every(function (id) {
      return puntoResuelto(sesion, id);
    });
  }

  function finalizarSesion(sesion) {
    sesion.finalizadaEn = Date.now();
    descartarSesion();
    return sesion;
  }

  function avance(sesion, ruta) {
    var total = ruta.puntosOrdenados.length;
    var completados = 0;
    var omitidos = 0;
    ruta.puntosOrdenados.forEach(function (id) {
      var estado = estadoPunto(sesion, id);
      if (estado === ESTADO_PUNTO.COMPLETADO) { completados++; }
      if (estado === ESTADO_PUNTO.OMITIDO) { omitidos++; }
    });
    return { total: total, completados: completados, omitidos: omitidos };
  }

  global.Rondin = {
    RESPUESTAS: RESPUESTAS,
    MOTIVOS_OMISION: MOTIVOS_OMISION,
    ESTADO_PUNTO: ESTADO_PUNTO,
    TURNOS: TURNOS,

    turnoDeHora: turnoDeHora,
    jornadaDe: jornadaDe,
    ventanaTurno: ventanaTurno,

    leerSesion: leerSesion,
    crearSesion: crearSesion,
    descartarSesion: descartarSesion,
    estadoPunto: estadoPunto,

    puedeIniciarPunto: puedeIniciarPunto,
    iniciarPunto: iniciarPunto,
    fijarValidacion: fijarValidacion,
    cancelarPunto: cancelarPunto,

    validarChecklist: validarChecklist,
    requiereTicket: requiereTicket,
    sugerirPrioridad: sugerirPrioridad,
    borradorTicket: borradorTicket,

    cerrarPunto: cerrarPunto,
    omitirPunto: omitirPunto,
    rondinTerminado: rondinTerminado,
    finalizarSesion: finalizarSesion,
    avance: avance
  };
})(self);
