/*
 * Geolocalización con pre-permiso y validación de geocercas.
 * Responsable: Integrante 3.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * RN-01: punto exterior con precisión válida (<= 40 m) y fuera del radio → se bloquea
 *        indicando cuántos metros faltan.
 * RN-02: punto interior, TIMEOUT o precisión > 100 m → Plan B (código de zona rotulado).
 *
 * Uso típico (Integrante 4):
 *   GeoHelper.verificarPunto(punto).then(function (r) {
 *     if (r.permitido) { ... r.coordenadas, r.metodoValidacion ... }
 *     else if (r.requierePlanB) { ... pedir código y usar GeoHelper.validarCodigoZona(punto, codigo) }
 *     else { ... mostrar r.mensaje (fuera de rango o precisión insuficiente) }
 *   });
 */
(function (global) {
  'use strict';

  var PRECISION_VALIDA_M = 40;     // RN-01
  var PRECISION_PLAN_B_M = 100;    // RN-02
  var TIMEOUT_MS = 15000;
  var RADIO_TIERRA_M = 6371000;

  var METODO = {
    GPS: 'gps_geocerca',
    CODIGO: 'codigo_interior'
  };

  var TEXTO_PREPERMISO = {
    icono: '📍',
    titulo: 'Usar tu ubicación',
    mensaje: 'Para registrar este punto de control necesitamos confirmar que estás dentro de su geocerca.',
    detalles: [
      'La ubicación se lee solo cuando tocas "Validar ubicación", nunca en segundo plano.',
      'Las coordenadas se guardan únicamente en el registro de este rondín.',
      'Si no hay señal podrás validar con el código rotulado en el muro.'
    ],
    textoAceptar: 'Permitir ubicación',
    textoCancelar: 'Ahora no'
  };

  var TEXTO_BLOQUEADO = {
    icono: '📍',
    titulo: 'La ubicación está bloqueada',
    mensaje: 'Activa el permiso de ubicación para esta app en los ajustes del navegador. ' +
      'Mientras tanto puedes validar el punto con su código de zona.',
    soloInformativo: true
  };

  function crearError(codigo, mensaje) {
    var error = new Error(mensaje);
    error.codigo = codigo;
    return error;
  }

  function soportado() {
    return 'geolocation' in global.navigator;
  }

  // ---------------------------------------------------------------------------
  // Pre-permiso y lectura del GPS
  // ---------------------------------------------------------------------------

  // Resuelve true si se puede llamar a getCurrentPosition
  function pedirPermiso() {
    return global.PrePermiso.estado('geolocation').then(function (estado) {
      if (estado === 'granted') { return true; }
      if (estado === 'denied') {
        return global.PrePermiso.solicitar(TEXTO_BLOQUEADO).then(function () {
          throw crearError('PERMISO_DENEGADO', 'El permiso de ubicación está bloqueado');
        });
      }
      return global.PrePermiso.solicitar(TEXTO_PREPERMISO);
    });
  }

  function leerPosicion(opciones) {
    return new Promise(function (resolve, reject) {
      global.navigator.geolocation.getCurrentPosition(
        function (posicion) {
          resolve({
            lat: posicion.coords.latitude,
            lng: posicion.coords.longitude,
            precisionMetros: Math.round(posicion.coords.accuracy),
            timestamp: posicion.timestamp
          });
        },
        function (err) {
          var codigos = { 1: 'PERMISO_DENEGADO', 2: 'NO_DISPONIBLE', 3: 'TIMEOUT' };
          reject(crearError(codigos[err.code] || 'DESCONOCIDO', err.message || 'Error de GPS'));
        },
        {
          enableHighAccuracy: true,
          timeout: (opciones && opciones.timeoutMs) || TIMEOUT_MS,
          maximumAge: 0    // siempre una lectura nueva: no se aceptan posiciones viejas
        }
      );
    });
  }

  /*
   * Pre-permiso → getCurrentPosition.
   * Resuelve con { lat, lng, precisionMetros, timestamp }.
   * Rechaza con error.codigo: NO_SOPORTADO | CANCELADO | PERMISO_DENEGADO | NO_DISPONIBLE | TIMEOUT
   */
  function obtenerPosicion(opciones) {
    if (!soportado()) {
      return Promise.reject(crearError('NO_SOPORTADO', 'Este dispositivo no tiene geolocalización'));
    }
    return pedirPermiso().then(function (aceptado) {
      if (!aceptado) {
        throw crearError('CANCELADO', 'El inspector no autorizó la ubicación');
      }
      return leerPosicion(opciones);
    });
  }

  // ---------------------------------------------------------------------------
  // Cálculos (funciones puras, no tocan sensores)
  // ---------------------------------------------------------------------------

  function aRadianes(grados) {
    return grados * Math.PI / 180;
  }

  /*
   * Fórmula de Haversine: distancia en metros entre dos coordenadas sobre la esfera terrestre.
   * a = sin²(Δφ/2) + cos φ1 · cos φ2 · sin²(Δλ/2)
   * c = 2 · atan2(√a, √(1−a))
   * d = R · c
   */
  function distanciaMetros(lat1, lng1, lat2, lng2) {
    var dLat = aRadianes(lat2 - lat1);
    var dLng = aRadianes(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(aRadianes(lat1)) * Math.cos(aRadianes(lat2)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return RADIO_TIERRA_M * c;
  }

  // Calidad de señal según coords.accuracy (radio de error en metros)
  function calidadSenal(precisionMetros) {
    if (precisionMetros <= PRECISION_VALIDA_M) {
      return { nivel: 'buena', texto: 'Señal buena (±' + precisionMetros + ' m)' };
    }
    if (precisionMetros <= PRECISION_PLAN_B_M) {
      return { nivel: 'regular', texto: 'Señal regular (±' + precisionMetros + ' m)' };
    }
    return { nivel: 'mala', texto: 'Señal mala (±' + precisionMetros + ' m)' };
  }

  function resultado(datos) {
    return {
      permitido: !!datos.permitido,
      requierePlanB: !!datos.requierePlanB,
      metodoValidacion: datos.metodoValidacion || null,
      motivo: datos.motivo,
      mensaje: datos.mensaje,
      distanciaMetros: datos.distanciaMetros === undefined ? null : datos.distanciaMetros,
      fueraPorMetros: datos.fueraPorMetros || 0,
      coordenadas: datos.coordenadas || null,
      calidad: datos.calidad || null
    };
  }

  /*
   * Decide si la posición sirve para registrar el punto (RN-01 y RN-02).
   * No usa sensores: recibe la posición ya leída.
   */
  function validarGeocerca(punto, posicion) {
    if (punto.esInteriorSinGPS) {
      return resultado({
        requierePlanB: true,
        metodoValidacion: METODO.CODIGO,
        motivo: 'punto_interior',
        mensaje: 'Punto interior sin GPS: captura el código rotulado en el muro.'
      });
    }

    var coordenadas = {
      lat: posicion.lat,
      lng: posicion.lng,
      precisionMetros: posicion.precisionMetros
    };
    var calidad = calidadSenal(posicion.precisionMetros);

    if (calidad.nivel === 'mala') {
      return resultado({
        requierePlanB: true,
        metodoValidacion: METODO.CODIGO,
        motivo: 'precision_baja',
        mensaje: calidad.texto + ': se activa el Plan B con el código de zona.',
        coordenadas: coordenadas,
        calidad: calidad
      });
    }

    var distancia = Math.round(distanciaMetros(
      posicion.lat, posicion.lng, punto.latitudRef, punto.longitudRef));

    if (calidad.nivel === 'regular') {
      return resultado({
        motivo: 'precision_insuficiente',
        mensaje: calidad.texto + '. Se necesita ±' + PRECISION_VALIDA_M +
          ' m o menos: sal a un área abierta y vuelve a intentar.',
        distanciaMetros: distancia,
        coordenadas: coordenadas,
        calidad: calidad
      });
    }

    if (distancia > punto.radioGeocercaMetros) {
      var fuera = distancia - punto.radioGeocercaMetros;
      return resultado({
        motivo: 'fuera_de_rango',
        mensaje: 'Estás a ' + distancia + ' m del punto: ' + fuera +
          ' m fuera de la geocerca de ' + punto.radioGeocercaMetros + ' m.',
        distanciaMetros: distancia,
        fueraPorMetros: fuera,
        coordenadas: coordenadas,
        calidad: calidad
      });
    }

    return resultado({
      permitido: true,
      metodoValidacion: METODO.GPS,
      motivo: 'dentro_de_geocerca',
      mensaje: 'Ubicación válida: estás a ' + distancia + ' m del punto.',
      distanciaMetros: distancia,
      coordenadas: coordenadas,
      calidad: calidad
    });
  }

  var MENSAJES_ERROR = {
    TIMEOUT: 'El GPS tardó demasiado (TIMEOUT).',
    NO_DISPONIBLE: 'El GPS no pudo obtener la posición.',
    PERMISO_DENEGADO: 'No hay permiso de ubicación.',
    CANCELADO: 'No se autorizó la ubicación.',
    NO_SOPORTADO: 'El dispositivo no tiene GPS.'
  };

  /*
   * Flujo completo para un punto. Siempre resuelve (nunca rechaza) con el objeto de resultado.
   * - Punto interior: NO enciende el GPS, va directo al Plan B.
   * - Cualquier error del GPS (TIMEOUT, sin señal, permiso negado): Plan B.
   */
  function verificarPunto(punto, opciones) {
    if (!punto) {
      return Promise.reject(new Error('verificarPunto necesita un punto de control'));
    }

    if (punto.esInteriorSinGPS) {
      return Promise.resolve(validarGeocerca(punto, null));
    }

    return obtenerPosicion(opciones)
      .then(function (posicion) {
        return validarGeocerca(punto, posicion);
      })
      .catch(function (err) {
        return resultado({
          requierePlanB: true,
          metodoValidacion: METODO.CODIGO,
          motivo: 'error_gps_' + (err.codigo || 'DESCONOCIDO').toLowerCase(),
          mensaje: (MENSAJES_ERROR[err.codigo] || 'Error de GPS.') +
            ' Captura el código rotulado en el muro.'
        });
      });
  }

  function normalizarCodigo(codigo) {
    return String(codigo || '').trim().toUpperCase().replace(/\s+/g, '');
  }

  // Plan B (RN-02): compara el código capturado con el codigoZona del punto
  function validarCodigoZona(punto, codigoCapturado) {
    var coincide = normalizarCodigo(codigoCapturado) !== '' &&
      normalizarCodigo(codigoCapturado) === normalizarCodigo(punto.codigoZona);

    return resultado({
      permitido: coincide,
      metodoValidacion: METODO.CODIGO,
      motivo: coincide ? 'codigo_correcto' : 'codigo_incorrecto',
      mensaje: coincide
        ? 'Código de zona correcto: punto verificado físicamente.'
        : 'El código no coincide con el rotulado en este punto.'
    });
  }

  global.GeoHelper = {
    PRECISION_VALIDA_M: PRECISION_VALIDA_M,
    PRECISION_PLAN_B_M: PRECISION_PLAN_B_M,
    METODO: METODO,
    soportado: soportado,
    obtenerPosicion: obtenerPosicion,
    distanciaMetros: distanciaMetros,
    calidadSenal: calidadSenal,
    validarGeocerca: validarGeocerca,
    verificarPunto: verificarPunto,
    validarCodigoZona: validarCodigoZona
  };
})(window);
