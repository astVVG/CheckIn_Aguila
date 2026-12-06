/*
 * Motor de geocercas: distancia Haversine y reglas RN-01 / RN-02.
 * Responsable: Integrante 4.
 * Sin async/await. Lógica pura: no usa window ni document, así que también
 * puede cargarse en el service worker o desde geo-helper.js (self.Geocerca).
 */
(function (global) {
  'use strict';

  // Radio medio de la Tierra en metros (el mismo que usa geo-helper.js)
  var RADIO_TIERRA_M = 6371000;

  // RN-01: la lectura solo se usa para la geocerca si su precisión es de 40 m o menos
  var PRECISION_VALIDA_M = 40;

  // RN-02: con una precisión peor que 100 m (típico en interiores) se activa el Plan B
  var PRECISION_PLAN_B_M = 100;

  // Códigos numéricos de GeolocationPositionError → códigos de geo-helper.js
  var ERROR_GPS = {
    1: 'PERMISO_DENEGADO',
    2: 'NO_DISPONIBLE',
    3: 'TIMEOUT'
  };

  var RESULTADO = {
    DENTRO: 'dentro',             // se puede registrar el punto
    FUERA: 'fuera',               // RN-01: bloqueado, está lejos del punto
    REINTENTAR: 'reintentar',     // precisión entre 40 y 100 m: no alcanza para decidir
    PLAN_B: 'plan_b'              // RN-02: se exige el código de zona rotulado en el muro
  };

  var METODO = {
    GPS: 'gps_geocerca',
    CODIGO: 'codigo_interior'
  };

  function aRadianes(grados) {
    return grados * Math.PI / 180;
  }

  function esNumero(valor) {
    return typeof valor === 'number' && isFinite(valor);
  }

  /*
   * Distancia sobre la superficie de la Tierra entre dos coordenadas, en metros.
   *
   *   a = sin²(Δφ/2) + cos φ1 · cos φ2 · sin²(Δλ/2)
   *   c = 2 · atan2(√a, √(1 − a))
   *   d = R · c
   *
   * φ = latitud y λ = longitud, ambas en radianes; R = radio de la Tierra.
   */
  function haversine(lat1, lng1, lat2, lng2) {
    if (!esNumero(lat1) || !esNumero(lng1) || !esNumero(lat2) || !esNumero(lng2)) {
      throw new TypeError('haversine necesita cuatro coordenadas numéricas');
    }

    var phi1 = aRadianes(lat1);
    var phi2 = aRadianes(lat2);
    var deltaPhi = aRadianes(lat2 - lat1);
    var deltaLambda = aRadianes(lng2 - lng1);

    var senoLat = Math.sin(deltaPhi / 2);
    var senoLng = Math.sin(deltaLambda / 2);

    var a = senoLat * senoLat + Math.cos(phi1) * Math.cos(phi2) * senoLng * senoLng;
    // max() evita NaN si el redondeo deja a un poco por encima de 1
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

    return RADIO_TIERRA_M * c;
  }

  /*
   * Acepta lo que devuelva geo-helper.js: un GeolocationPosition ({ coords })
   * o un objeto plano { lat, lng, accuracy }.
   */
  function normalizarPosicion(posicion) {
    if (!posicion) { return null; }
    var c = posicion.coords || posicion;
    var lat = esNumero(c.latitude) ? c.latitude : c.lat;
    var lng = esNumero(c.longitude) ? c.longitude : c.lng;
    var precision = esNumero(c.accuracy) ? c.accuracy : c.precisionMetros;

    if (!esNumero(lat) || !esNumero(lng)) { return null; }

    return {
      lat: lat,
      lng: lng,
      precisionMetros: esNumero(precision) ? precision : Infinity
    };
  }

  function redondear(metros) {
    return Math.round(metros);
  }

  function planB(motivo, mensaje, extra) {
    var r = {
      resultado: RESULTADO.PLAN_B,
      permitido: false,
      metodoValidacion: METODO.CODIGO,
      motivo: motivo,
      mensaje: mensaje
    };
    var campo;
    for (campo in (extra || {})) {
      if (Object.prototype.hasOwnProperty.call(extra, campo)) { r[campo] = extra[campo]; }
    }
    return r;
  }

  /*
   * Aplica RN-01 y RN-02 a un punto de control.
   *   punto:    { latitudRef, longitudRef, radioGeocercaMetros, esInteriorSinGPS }
   *   posicion: lectura del GPS (o null si hubo error)
   *   errorGps: el error de getCurrentPosition, si lo hubo
   *
   * Devuelve { resultado, permitido, metodoValidacion, distanciaMetros,
   *            excedenteMetros, coordenadas, mensaje }.
   */
  function evaluarProximidad(punto, posicion, errorGps) {
    if (!punto) {
      throw new TypeError('evaluarProximidad necesita el punto de control');
    }

    // RN-02: punto interior marcado en el catálogo → directo al Plan B, sin pedir GPS
    if (punto.esInteriorSinGPS) {
      return planB('punto_interior',
        'Punto interior sin GPS: captura el código de zona rotulado en el muro.');
    }

    // RN-02: el GPS falló (TIMEOUT, sin señal, permiso negado o pre-permiso cancelado).
    // geo-helper.js rechaza con error.codigo (texto); el navegador, con error.code (número).
    if (errorGps) {
      var nombre = errorGps.codigo || ERROR_GPS[errorGps.code] || 'ERROR_GPS';
      return planB(nombre.toLowerCase(),
        'No se obtuvo ubicación (' + nombre + '). Captura el código de zona rotulado en el muro.');
    }

    var pos = normalizarPosicion(posicion);
    if (!pos) {
      return planB('sin_lectura',
        'El GPS no devolvió coordenadas. Captura el código de zona rotulado en el muro.');
    }

    var coordenadas = {
      lat: pos.lat,
      lng: pos.lng,
      precisionMetros: redondear(pos.precisionMetros)
    };

    // RN-02: precisión peor que 100 m → la lectura no sirve, Plan B
    if (pos.precisionMetros > PRECISION_PLAN_B_M) {
      return planB('baja_precision',
        'Precisión de ±' + coordenadas.precisionMetros + ' m (más de ' + PRECISION_PLAN_B_M +
        ' m). Captura el código de zona rotulado en el muro.',
        { coordenadas: coordenadas });
    }

    var distancia = haversine(pos.lat, pos.lng, punto.latitudRef, punto.longitudRef);
    var radio = punto.radioGeocercaMetros;

    // Entre 40 y 100 m de precisión no se puede afirmar ni negar que esté dentro
    if (pos.precisionMetros > PRECISION_VALIDA_M) {
      return {
        resultado: RESULTADO.REINTENTAR,
        permitido: false,
        metodoValidacion: null,
        distanciaMetros: redondear(distancia),
        coordenadas: coordenadas,
        mensaje: 'Señal débil (±' + coordenadas.precisionMetros + ' m; se necesita ±' +
          PRECISION_VALIDA_M + ' m o menos). Muévete a un área abierta y vuelve a intentar.'
      };
    }

    // RN-01: precisión válida y fuera del radio → bloqueado
    if (distancia > radio) {
      var excedente = redondear(distancia - radio);
      return {
        resultado: RESULTADO.FUERA,
        permitido: false,
        metodoValidacion: null,
        distanciaMetros: redondear(distancia),
        excedenteMetros: excedente,
        coordenadas: coordenadas,
        mensaje: 'Estás a ' + redondear(distancia) + ' m del punto: ' + excedente +
          ' m fuera del rango permitido de ' + radio + ' m.'
      };
    }

    return {
      resultado: RESULTADO.DENTRO,
      permitido: true,
      metodoValidacion: METODO.GPS,
      distanciaMetros: redondear(distancia),
      excedenteMetros: 0,
      coordenadas: coordenadas,
      mensaje: 'Ubicación validada: ' + redondear(distancia) + ' m del punto (radio ' + radio + ' m).'
    };
  }

  function normalizarCodigo(texto) {
    return String(texto || '').trim().toUpperCase().replace(/\s+/g, '');
  }

  // RN-02: el código capturado debe coincidir con el codigoZona del punto
  function validarCodigoZona(punto, codigoCapturado) {
    var esperado = normalizarCodigo(punto && punto.codigoZona);
    var capturado = normalizarCodigo(codigoCapturado);

    if (!capturado) {
      return { permitido: false, mensaje: 'Escribe el código rotulado en el muro.' };
    }
    if (capturado !== esperado) {
      return { permitido: false, mensaje: 'El código no corresponde a este punto de control.' };
    }
    return {
      permitido: true,
      metodoValidacion: METODO.CODIGO,
      codigoZonaCapturado: capturado,
      mensaje: 'Código de zona verificado.'
    };
  }

  global.Geocerca = {
    RADIO_TIERRA_M: RADIO_TIERRA_M,
    PRECISION_VALIDA_M: PRECISION_VALIDA_M,
    PRECISION_PLAN_B_M: PRECISION_PLAN_B_M,
    RESULTADO: RESULTADO,
    METODO: METODO,
    haversine: haversine,
    normalizarPosicion: normalizarPosicion,
    evaluarProximidad: evaluarProximidad,
    validarCodigoZona: validarCodigoZona
  };
})(self);
