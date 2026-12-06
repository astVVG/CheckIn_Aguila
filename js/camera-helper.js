/*
 * Captura de evidencia con pre-permiso, compresión en canvas (800 px, JPEG 0.7)
 * y liberación del stream.
 * Responsable: Integrante 3.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * RN-05: al marcar una 'Falla' se exige 1 foto de evidencia.
 * RN-06: toda foto se redimensiona en un <canvas> oculto a 800 px máx. en JPEG 0.7.
 *
 * Uso típico (Integrante 4):
 *   CameraHelper.capturarEvidencia({ titulo: 'Fuga en bomba' })
 *     .then(function (foto) { ticket.evidenciaFotoBase64 = foto.base64; })
 *     .catch(function (err) { if (err.codigo === 'CANCELADO') { ...la foto es obligatoria... } });
 */
(function (global) {
  'use strict';

  var ANCHO_MAXIMO = 800;     // RN-06
  var CALIDAD_JPEG = 0.7;     // RN-06

  var streamActivo = null;
  var videoActivo = null;
  var modalAbierto = null;

  var TEXTO_PREPERMISO = {
    icono: '📷',
    titulo: 'Usar la cámara',
    mensaje: 'Marcaste una falla: el ticket de mantenimiento necesita 1 fotografía de evidencia.',
    detalles: [
      'La cámara se enciende solo mientras tomas la foto y se apaga en cuanto la capturas.',
      'La foto se comprime (800 px, JPEG) y se guarda en el ticket dentro del dispositivo.',
      'No se graba audio ni video.'
    ],
    textoAceptar: 'Abrir cámara',
    textoCancelar: 'Ahora no'
  };

  var TEXTO_BLOQUEADO = {
    icono: '📷',
    titulo: 'La cámara está bloqueada',
    mensaje: 'Activa el permiso de cámara para esta app en los ajustes del navegador. ' +
      'También puedes tomar la foto con la cámara del sistema.',
    soloInformativo: true
  };

  function crearError(codigo, mensaje) {
    var error = new Error(mensaje);
    error.codigo = codigo;
    return error;
  }

  function soportado() {
    return !!(global.navigator.mediaDevices && global.navigator.mediaDevices.getUserMedia);
  }

  // ---------------------------------------------------------------------------
  // Pre-permiso
  // ---------------------------------------------------------------------------

  // Resuelve 'aceptado' | 'cancelado' | 'bloqueado'
  function pedirPermiso() {
    return global.PrePermiso.estado('camera').then(function (estado) {
      if (estado === 'granted') { return 'aceptado'; }
      if (estado === 'denied') {
        return global.PrePermiso.solicitar(TEXTO_BLOQUEADO).then(function () { return 'bloqueado'; });
      }
      return global.PrePermiso.solicitar(TEXTO_PREPERMISO).then(function (ok) {
        return ok ? 'aceptado' : 'cancelado';
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Stream de la cámara
  // ---------------------------------------------------------------------------

  // Apaga la cámara: track.stop() libera el hardware y se apaga el indicador
  function detener() {
    if (streamActivo) {
      streamActivo.getTracks().forEach(function (track) { track.stop(); });
      streamActivo = null;
    }
    if (videoActivo) {
      videoActivo.pause();
      videoActivo.srcObject = null;
      videoActivo = null;
    }
  }

  function traducirError(err) {
    if (err && err.codigo) { return err; }
    var nombre = err && err.name;
    if (nombre === 'NotAllowedError' || nombre === 'SecurityError') {
      return crearError('PERMISO_DENEGADO', 'No hay permiso para usar la cámara');
    }
    if (nombre === 'NotFoundError' || nombre === 'OverconstrainedError') {
      return crearError('SIN_CAMARA', 'No se encontró una cámara disponible');
    }
    if (nombre === 'NotReadableError' || nombre === 'AbortError') {
      return crearError('CAMARA_OCUPADA', 'Otra app está usando la cámara');
    }
    return crearError('DESCONOCIDO', (err && err.message) || 'Error de cámara');
  }

  function esperarVideo(video) {
    return new Promise(function (resolve, reject) {
      function listo() {
        video.removeEventListener('loadedmetadata', listo);
        var reproduccion = video.play();
        if (reproduccion && typeof reproduccion.then === 'function') {
          reproduccion.then(resolve, reject);
        } else {
          resolve();
        }
      }
      if (video.readyState >= 1) {
        listo();
      } else {
        video.addEventListener('loadedmetadata', listo);
      }
    });
  }

  /*
   * Enciende la cámara trasera y la muestra en el <video>.
   * playsinline + muted evitan que iOS abra el video en pantalla completa.
   * opciones.omitirPrePermiso: true si la tarjeta ya se mostró antes.
   */
  function abrir(video, opciones) {
    if (!soportado()) {
      return Promise.reject(crearError('NO_SOPORTADO', 'El navegador no permite usar la cámara'));
    }

    var permiso = (opciones && opciones.omitirPrePermiso)
      ? Promise.resolve('aceptado')
      : pedirPermiso();

    return permiso
      .then(function (estado) {
        if (estado === 'bloqueado') { throw crearError('PERMISO_DENEGADO', 'La cámara está bloqueada'); }
        if (estado !== 'aceptado') { throw crearError('CANCELADO', 'El inspector no autorizó la cámara'); }

        return global.navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          }
        });
      })
      .then(function (stream) {
        detener();
        streamActivo = stream;
        videoActivo = video;
        video.setAttribute('playsinline', '');
        video.setAttribute('autoplay', '');
        video.muted = true;
        video.srcObject = stream;
        return esperarVideo(video).then(function () { return stream; });
      })
      .catch(function (err) {
        detener();
        throw traducirError(err);
      });
  }

  // ---------------------------------------------------------------------------
  // Compresión (RN-06)
  // ---------------------------------------------------------------------------

  /*
   * Dibuja la imagen en un canvas que nunca se agrega al DOM (oculto),
   * escalada a 800 px de ancho máximo, y la exporta a JPEG con calidad 0.7.
   */
  function comprimir(fuente, anchoOriginal, altoOriginal) {
    var escala = Math.min(1, ANCHO_MAXIMO / anchoOriginal);
    var ancho = Math.round(anchoOriginal * escala);
    var alto = Math.round(altoOriginal * escala);

    var canvas = document.createElement('canvas');
    canvas.width = ancho;
    canvas.height = alto;
    canvas.getContext('2d').drawImage(fuente, 0, 0, ancho, alto);

    var base64 = canvas.toDataURL('image/jpeg', CALIDAD_JPEG);

    // Libera la memoria del canvas (importante en iOS)
    canvas.width = 0;
    canvas.height = 0;

    var datos = base64.length - base64.indexOf(',') - 1;
    return {
      base64: base64,
      ancho: ancho,
      alto: alto,
      bytes: Math.round(datos * 3 / 4),
      tipo: 'image/jpeg',
      capturadaEn: Date.now()
    };
  }

  // Toma la foto del <video>, la comprime y apaga la cámara de inmediato
  function capturar(video) {
    return new Promise(function (resolve, reject) {
      if (!video || !video.videoWidth) {
        reject(crearError('SIN_IMAGEN', 'La cámara todavía no muestra imagen'));
        return;
      }
      var foto = comprimir(video, video.videoWidth, video.videoHeight);
      detener();
      resolve(foto);
    });
  }

  // Respaldo: foto tomada con <input type="file" capture> (cámara del sistema)
  function comprimirArchivo(archivo) {
    return new Promise(function (resolve, reject) {
      if (!archivo || !/^image\//.test(archivo.type)) {
        reject(crearError('ARCHIVO_INVALIDO', 'El archivo no es una imagen'));
        return;
      }
      var url = URL.createObjectURL(archivo);
      var imagen = new Image();
      imagen.onload = function () {
        var foto = comprimir(imagen, imagen.naturalWidth, imagen.naturalHeight);
        URL.revokeObjectURL(url);
        resolve(foto);
      };
      imagen.onerror = function () {
        URL.revokeObjectURL(url);
        reject(crearError('ARCHIVO_INVALIDO', 'No se pudo leer la imagen'));
      };
      imagen.src = url;
    });
  }

  // ---------------------------------------------------------------------------
  // Modal completo de captura
  // ---------------------------------------------------------------------------

  function crear(etiqueta, clase, texto) {
    var el = document.createElement(etiqueta);
    if (clase) { el.className = clase; }
    if (texto) { el.textContent = texto; }
    return el;
  }

  function boton(texto, clase) {
    var b = crear('button', 'boton ' + (clase || ''), texto);
    b.type = 'button';
    return b;
  }

  function mostrar(el, visible) {
    el.classList.toggle('oculto', !visible);
  }

  function mostrarModal(opciones, permiso) {
    return new Promise(function (resolve, reject) {
      var resultado = null;
      var pausadaPorSegundoPlano = false;

      var fondo = crear('div', 'camara-modal');
      var caja = crear('div', 'tarjeta camara-caja');
      caja.setAttribute('role', 'dialog');
      caja.setAttribute('aria-modal', 'true');
      caja.setAttribute('aria-label', opciones.titulo || 'Evidencia de la falla');

      caja.appendChild(crear('h2', null, opciones.titulo || 'Evidencia de la falla'));

      var visor = crear('div', 'camara-visor');
      var video = crear('video', 'camara-video');
      video.setAttribute('playsinline', '');
      video.setAttribute('autoplay', '');
      video.muted = true;
      var vistaPrevia = crear('img', 'camara-foto oculto');
      vistaPrevia.alt = 'Foto de evidencia capturada';
      visor.appendChild(video);
      visor.appendChild(vistaPrevia);
      caja.appendChild(visor);

      var estado = crear('p', 'camara-estado');
      estado.setAttribute('role', 'status');
      estado.setAttribute('aria-live', 'polite');
      caja.appendChild(estado);

      var botonTomar = boton('Tomar foto', 'boton-primario');
      var botonUsar = boton('Usar esta foto', 'boton-primario oculto');
      var botonRepetir = boton('Repetir', 'oculto');
      var botonSistema = boton('Usar cámara del sistema', 'oculto');
      var botonCancelar = boton('Cancelar');

      var acciones = crear('div', 'camara-acciones');
      [botonTomar, botonUsar, botonRepetir, botonSistema, botonCancelar].forEach(function (b) {
        acciones.appendChild(b);
      });
      caja.appendChild(acciones);

      // Respaldo para navegadores sin getUserMedia o con la cámara bloqueada
      var entradaArchivo = crear('input', 'oculto');
      entradaArchivo.type = 'file';
      entradaArchivo.accept = 'image/*';
      entradaArchivo.setAttribute('capture', 'environment');
      caja.appendChild(entradaArchivo);

      fondo.appendChild(caja);
      document.body.appendChild(fondo);

      function aviso(texto) {
        estado.textContent = texto;
      }

      function modoRespaldo(texto) {
        mostrar(video, false);
        mostrar(botonTomar, false);
        mostrar(botonSistema, true);
        aviso(texto);
        botonSistema.focus();
      }

      function iniciarEnVivo() {
        mostrar(video, true);
        mostrar(vistaPrevia, false);
        mostrar(botonTomar, true);
        botonTomar.disabled = true;
        aviso('Encendiendo cámara…');

        abrir(video, { omitirPrePermiso: true })
          .then(function () {
            botonTomar.disabled = false;
            aviso('Apunta a la falla y toca "Tomar foto".');
            botonTomar.focus();
          })
          .catch(function (err) {
            modoRespaldo(err.message + '. Puedes usar la cámara del sistema.');
          });
      }

      function mostrarResultado(foto) {
        resultado = foto;
        vistaPrevia.src = foto.base64;
        mostrar(video, false);
        mostrar(vistaPrevia, true);
        mostrar(botonTomar, false);
        mostrar(botonSistema, false);
        mostrar(botonUsar, true);
        mostrar(botonRepetir, true);
        aviso('Foto comprimida: ' + foto.ancho + '×' + foto.alto + ' px, ~' +
          Math.round(foto.bytes / 1024) + ' KB (JPEG 0.7). La cámara ya se apagó.');
        botonUsar.focus();
      }

      function cerrar() {
        detener();
        document.removeEventListener('visibilitychange', alCambiarVisibilidad);
        if (fondo.parentNode) { fondo.parentNode.removeChild(fondo); }
      }

      // Si la app pasa a segundo plano se apaga la cámara; al volver se reenciende
      function alCambiarVisibilidad() {
        if (document.hidden) {
          if (streamActivo) {
            detener();
            pausadaPorSegundoPlano = true;
          }
        } else if (pausadaPorSegundoPlano && !resultado) {
          pausadaPorSegundoPlano = false;
          iniciarEnVivo();
        }
      }
      document.addEventListener('visibilitychange', alCambiarVisibilidad);

      botonTomar.addEventListener('click', function () {
        capturar(video).then(mostrarResultado).catch(function (err) { aviso(err.message); });
      });

      botonRepetir.addEventListener('click', function () {
        resultado = null;
        mostrar(botonUsar, false);
        mostrar(botonRepetir, false);
        if (soportado() && permiso === 'aceptado') {
          iniciarEnVivo();
        } else {
          mostrar(vistaPrevia, false);
          modoRespaldo('Toma otra foto con la cámara del sistema.');
        }
      });

      botonSistema.addEventListener('click', function () {
        entradaArchivo.click();
      });

      entradaArchivo.addEventListener('change', function () {
        var archivo = entradaArchivo.files && entradaArchivo.files[0];
        entradaArchivo.value = '';
        if (!archivo) { return; }
        detener();
        aviso('Comprimiendo foto…');
        comprimirArchivo(archivo).then(mostrarResultado).catch(function (err) { aviso(err.message); });
      });

      botonUsar.addEventListener('click', function () {
        cerrar();
        resolve(resultado);
      });

      botonCancelar.addEventListener('click', function () {
        cerrar();
        reject(crearError('CANCELADO', 'Se canceló la foto de evidencia'));
      });

      if (permiso === 'aceptado' && soportado()) {
        iniciarEnVivo();
      } else if (permiso === 'bloqueado') {
        modoRespaldo('La cámara está bloqueada para esta app. Usa la cámara del sistema.');
      } else {
        modoRespaldo('Este navegador no permite la cámara en vivo. Usa la cámara del sistema.');
      }
    });
  }

  /*
   * Flujo completo: tarjeta de pre-permiso → modal con cámara → foto comprimida.
   * Resuelve con { base64, ancho, alto, bytes, tipo, capturadaEn }.
   * Rechaza con error.codigo === 'CANCELADO' si el inspector no toma la foto.
   */
  function capturarEvidencia(opciones) {
    if (modalAbierto) { return modalAbierto; }
    opciones = opciones || {};

    var permiso = soportado() ? pedirPermiso() : Promise.resolve('no_soportado');

    modalAbierto = permiso.then(function (estado) {
      if (estado === 'cancelado') {
        throw crearError('CANCELADO', 'El inspector no autorizó la cámara');
      }
      return mostrarModal(opciones, estado);
    });

    modalAbierto.then(liberarModal, liberarModal);
    return modalAbierto;
  }

  function liberarModal() {
    modalAbierto = null;
  }

  // Nunca dejar la cámara encendida al salir de la página
  global.addEventListener('pagehide', detener);

  global.CameraHelper = {
    ANCHO_MAXIMO: ANCHO_MAXIMO,
    CALIDAD_JPEG: CALIDAD_JPEG,
    soportado: soportado,
    abrir: abrir,
    capturar: capturar,
    detener: detener,
    comprimirArchivo: comprimirArchivo,
    capturarEvidencia: capturarEvidencia
  };
})(window);
