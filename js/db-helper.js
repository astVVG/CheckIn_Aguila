/*
 * Motor de persistencia: wrapper promisificado de IndexedDB con varios Object Stores.
 * Object Stores: rutas_control, checklists_zona, outbox_rondines, ordenes_mantenimiento.
 * Responsable: Integrante 2.
 * Sin async/await: usar new Promise, then, catch y Promise.all.
 *
 * Funciona en la página (<script>) y en el service worker (importScripts),
 * por eso no usa window ni document: todo se publica en self.DB.
 */
(function (global) {
  'use strict';

  var DB_NAME = 'checkin-aguila-db';
  var DB_VERSION = 1;

  var STORES = {
    RUTAS: 'rutas_control',
    CHECKLISTS: 'checklists_zona',
    RONDINES: 'outbox_rondines',
    TICKETS: 'ordenes_mantenimiento'
  };

  // Estados de sincronización de la bandeja de salida
  var ESTATUS = {
    PENDIENTE: 'pendiente',
    SINCRONIZADO: 'sincronizado',
    ESCALADO: 'escalado'
  };

  // Tras este número de rechazos del servidor el registro deja de reintentarse solo
  var MAX_INTENTOS_SYNC = 3;

  var PRIORIDADES = ['baja', 'media', 'critica'];
  var ESTATUS_ATENCION = ['abierto', 'en_proceso', 'resuelto'];

  // RN-07: estos campos no se pueden cambiar después de guardar el registro
  var CAMPOS_INMUTABLES = [
    'folioRondin', 'folioTicket', 'folioRondinOrigen',
    'timestampInicio', 'timestampCierre', 'creadoEn', 'estatusSync'
  ];

  var conexion = null;

  // ---------------------------------------------------------------------------
  // Apertura y esquema
  // ---------------------------------------------------------------------------

  function crearEsquema(db) {
    var store;

    if (!db.objectStoreNames.contains(STORES.RUTAS)) {
      store = db.createObjectStore(STORES.RUTAS, { keyPath: 'idRuta' });
      store.createIndex('turno', 'turno', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.CHECKLISTS)) {
      db.createObjectStore(STORES.CHECKLISTS, { keyPath: 'codigoZona' });
    }

    if (!db.objectStoreNames.contains(STORES.RONDINES)) {
      store = db.createObjectStore(STORES.RONDINES, { keyPath: 'folioRondin' });
      store.createIndex('estatusSync', 'estatusSync', { unique: false });
      store.createIndex('idRuta', 'idRuta', { unique: false });
      store.createIndex('idInspector', 'idInspector', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.TICKETS)) {
      store = db.createObjectStore(STORES.TICKETS, { keyPath: 'folioTicket' });
      store.createIndex('estatusSync', 'estatusSync', { unique: false });
      store.createIndex('folioRondinOrigen', 'folioRondinOrigen', { unique: false });
      store.createIndex('prioridad', 'prioridad', { unique: false });
    }
  }

  // Se reutiliza una sola conexión para no abrir la base en cada operación
  function abrirDB() {
    if (conexion) { return conexion; }

    conexion = new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('Este navegador no soporta IndexedDB'));
        return;
      }

      var request = global.indexedDB.open(DB_NAME, DB_VERSION);

      // Solo corre si la base es nueva o si sube DB_VERSION
      request.onupgradeneeded = function (event) {
        crearEsquema(event.target.result);
      };

      request.onsuccess = function (event) {
        var db = event.target.result;

        // Otra pestaña (o el service worker) quiere subir la versión: cerramos para no bloquearla
        db.onversionchange = function () {
          db.close();
          conexion = null;
        };
        db.onclose = function () {
          conexion = null;
        };

        resolve(db);
      };

      request.onerror = function (event) {
        conexion = null;
        reject(event.target.error);
      };

      request.onblocked = function () {
        console.warn('[db] la actualización espera a que se cierren otras pestañas de la app');
      };
    });

    return conexion;
  }

  // ---------------------------------------------------------------------------
  // Transacción genérica
  // ---------------------------------------------------------------------------

  /*
   * Abre una transacción sobre uno o varios stores y resuelve hasta tx.oncomplete,
   * que es cuando los datos ya quedaron guardados.
   * operacion(tx, fijarResultado, abortar) hace el trabajo dentro de la transacción.
   */
  function transaccion(nombresStores, modo, operacion) {
    return abrirDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        var resultado;
        var errorPropio = null;

        try {
          tx = db.transaction(nombresStores, modo);
        } catch (err) {
          reject(err);
          return;
        }

        tx.oncomplete = function () {
          resolve(resultado);
        };
        tx.onerror = function (event) {
          reject(errorPropio || event.target.error);
        };
        tx.onabort = function () {
          reject(errorPropio || tx.error || new Error('Transacción cancelada'));
        };

        function fijarResultado(valor) {
          resultado = valor;
        }

        // Cancela la transacción completa: nada de lo escrito en ella se guarda
        function abortar(error) {
          errorPropio = error;
          try {
            tx.abort();
          } catch (err) {
            reject(error);
          }
        }

        try {
          operacion(tx, fijarResultado, abortar);
        } catch (err) {
          abortar(err);
        }
      });
    });
  }

  function crearError(nombre, mensaje) {
    var error = new Error(mensaje);
    error.name = nombre;
    return error;
  }

  // ---------------------------------------------------------------------------
  // CRUD genérico (sirve para cualquiera de los 4 stores)
  // ---------------------------------------------------------------------------

  // CREATE: falla si la llave ya existe
  function agregar(nombreStore, valor) {
    return transaccion([nombreStore], 'readwrite', function (tx, fijar) {
      tx.objectStore(nombreStore).add(valor).onsuccess = function (e) {
        fijar(e.target.result);
      };
    });
  }

  // CREATE o reemplazo completo (para catálogos)
  function guardar(nombreStore, valor) {
    return transaccion([nombreStore], 'readwrite', function (tx, fijar) {
      tx.objectStore(nombreStore).put(valor).onsuccess = function (e) {
        fijar(e.target.result);
      };
    });
  }

  // READ por llave primaria
  function obtener(nombreStore, clave) {
    return transaccion([nombreStore], 'readonly', function (tx, fijar) {
      tx.objectStore(nombreStore).get(clave).onsuccess = function (e) {
        fijar(e.target.result);
      };
    });
  }

  // READ de todo el store
  function obtenerTodos(nombreStore) {
    return transaccion([nombreStore], 'readonly', function (tx, fijar) {
      tx.objectStore(nombreStore).getAll().onsuccess = function (e) {
        fijar(e.target.result);
      };
    });
  }

  // READ filtrado por un índice, por ejemplo estatusSync = 'pendiente'
  function obtenerPorIndice(nombreStore, nombreIndice, valor) {
    return transaccion([nombreStore], 'readonly', function (tx, fijar) {
      tx.objectStore(nombreStore).index(nombreIndice).getAll(valor).onsuccess = function (e) {
        fijar(e.target.result);
      };
    });
  }

  function contarPorIndice(nombreStore, nombreIndice, valor) {
    return transaccion([nombreStore], 'readonly', function (tx, fijar) {
      tx.objectStore(nombreStore).index(nombreIndice).count(valor).onsuccess = function (e) {
        fijar(e.target.result);
      };
    });
  }

  // DELETE por llave primaria
  function eliminar(nombreStore, clave) {
    return transaccion([nombreStore], 'readwrite', function (tx, fijar) {
      tx.objectStore(nombreStore).delete(clave);
      fijar(true);
    });
  }

  /*
   * UPDATE: get + put dentro de la MISMA transacción readwrite.
   * RN-07: un registro sincronizado queda bloqueado y los campos inmutables no se tocan.
   */
  function actualizar(nombreStore, clave, cambios) {
    return transaccion([nombreStore], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(nombreStore);

      store.get(clave).onsuccess = function (e) {
        var registro = e.target.result;

        if (!registro) {
          abortar(crearError('NotFoundError', 'No existe el registro ' + clave + ' en ' + nombreStore));
          return;
        }
        if (registro.estatusSync === ESTATUS.SINCRONIZADO) {
          abortar(crearError('RegistroBloqueadoError',
            'El registro ' + clave + ' ya está sincronizado y no se puede modificar'));
          return;
        }

        var campo;
        for (campo in cambios) {
          if (Object.prototype.hasOwnProperty.call(cambios, campo)) {
            if (CAMPOS_INMUTABLES.indexOf(campo) !== -1) {
              abortar(crearError('CampoInmutableError', 'El campo ' + campo + ' no se puede modificar'));
              return;
            }
            registro[campo] = cambios[campo];
          }
        }

        registro.actualizadoEn = Date.now();
        store.put(registro);
        fijar(registro);
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Estados de sincronización (pendiente → sincronizado | escalado)
  // ---------------------------------------------------------------------------

  // Transiciones permitidas: un registro sincronizado ya no cambia (RN-07)
  var TRANSICIONES = {
    pendiente: ['sincronizado', 'escalado'],
    escalado: ['pendiente', 'sincronizado'],
    sincronizado: []
  };

  function cambiarEstatusSync(nombreStore, clave, nuevoEstatus, extras) {
    return transaccion([nombreStore], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(nombreStore);

      store.get(clave).onsuccess = function (e) {
        var registro = e.target.result;

        if (!registro) {
          abortar(crearError('NotFoundError', 'No existe el registro ' + clave + ' en ' + nombreStore));
          return;
        }

        var permitidos = TRANSICIONES[registro.estatusSync] || [];
        if (permitidos.indexOf(nuevoEstatus) === -1) {
          abortar(crearError('TransicionInvalidaError',
            'No se puede pasar de ' + registro.estatusSync + ' a ' + nuevoEstatus));
          return;
        }

        var campo;
        for (campo in (extras || {})) {
          if (Object.prototype.hasOwnProperty.call(extras, campo)) {
            registro[campo] = extras[campo];
          }
        }
        registro.estatusSync = nuevoEstatus;
        registro.actualizadoEn = Date.now();

        store.put(registro);
        fijar(registro);
      };
    });
  }

  function marcarSincronizado(nombreStore, clave) {
    return cambiarEstatusSync(nombreStore, clave, ESTATUS.SINCRONIZADO, {
      fechaSincronizacion: Date.now(),
      ultimoError: null
    });
  }

  // El supervisor puede devolver un registro escalado a la cola para reintentarlo
  function reintentarEscalado(nombreStore, clave) {
    return cambiarEstatusSync(nombreStore, clave, ESTATUS.PENDIENTE, {
      intentosSync: 0,
      ultimoError: null
    });
  }

  /*
   * El servidor rechazó el envío: suma un intento y, al llegar a MAX_INTENTOS_SYNC,
   * lo pasa a 'escalado' para que no se reintente en un ciclo infinito.
   * Las fallas de red NO cuentan: el registro sigue pendiente.
   */
  function registrarFalloSync(nombreStore, clave, motivo) {
    return transaccion([nombreStore], 'readwrite', function (tx, fijar, abortar) {
      var store = tx.objectStore(nombreStore);

      store.get(clave).onsuccess = function (e) {
        var registro = e.target.result;

        if (!registro) {
          abortar(crearError('NotFoundError', 'No existe el registro ' + clave + ' en ' + nombreStore));
          return;
        }
        if (registro.estatusSync !== ESTATUS.PENDIENTE) {
          fijar(registro);
          return;
        }

        registro.intentosSync = (registro.intentosSync || 0) + 1;
        registro.ultimoError = motivo || 'Error desconocido';
        registro.actualizadoEn = Date.now();

        if (registro.intentosSync >= MAX_INTENTOS_SYNC) {
          registro.estatusSync = ESTATUS.ESCALADO;
        }

        store.put(registro);
        fijar(registro);
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Outbox multi-store: rondín + ticket
  // ---------------------------------------------------------------------------

  // Folio único aunque se generen varios sin red en el mismo dispositivo
  function crearFolio(prefijo) {
    var aleatorio = Math.random().toString(36).slice(2, 6).toUpperCase();
    return prefijo + '-' + Date.now().toString(36).toUpperCase() + '-' + aleatorio;
  }

  function esNumero(valor) {
    return typeof valor === 'number' && isFinite(valor);
  }

  function validarRondin(rondin) {
    var faltantes = ['idRuta', 'idPunto', 'idInspector', 'metodoValidacion'].filter(function (campo) {
      return !rondin[campo];
    });
    if (faltantes.length) {
      return 'Faltan datos del rondín: ' + faltantes.join(', ');
    }
    // RN-07: las marcas de tiempo las pone la app con el reloj del sistema
    if (!esNumero(rondin.timestampInicio) || !esNumero(rondin.timestampCierre)) {
      return 'timestampInicio y timestampCierre deben ser números (Date.now())';
    }
    if (rondin.timestampCierre < rondin.timestampInicio) {
      return 'timestampCierre no puede ser anterior a timestampInicio';
    }
    return null;
  }

  function validarTicket(ticket) {
    if (PRIORIDADES.indexOf(ticket.prioridad) === -1) {
      return 'La prioridad debe ser: ' + PRIORIDADES.join(', ');
    }
    if (!ticket.descripcionFalla) {
      return 'Falta la descripción de la falla';
    }
    // RN-05: la evidencia fotográfica es obligatoria
    if (!ticket.evidenciaFotoBase64) {
      return 'El ticket necesita la fotografía de evidencia';
    }
    if (ticket.estatusAtencion && ESTATUS_ATENCION.indexOf(ticket.estatusAtencion) === -1) {
      return 'estatusAtencion debe ser: ' + ESTATUS_ATENCION.join(', ');
    }
    return null;
  }

  function copiar(objeto) {
    var copia = {};
    var campo;
    for (campo in objeto) {
      if (Object.prototype.hasOwnProperty.call(objeto, campo)) {
        copia[campo] = objeto[campo];
      }
    }
    return copia;
  }

  /*
   * Encola un rondín y, si hubo falla, su ticket en UNA sola transacción sobre los dos stores.
   * Si algo falla se cancela todo: nunca queda un ticket sin su rondín ni al revés.
   * Resuelve con { folioRondin, folioTicket }.
   */
  function guardarRondinConTicket(rondin, ticket) {
    var errorRondin = validarRondin(rondin || {});
    if (errorRondin) {
      return Promise.reject(crearError('ValidacionError', errorRondin));
    }

    var errorTicket = ticket ? validarTicket(ticket) : null;
    if (errorTicket) {
      return Promise.reject(crearError('ValidacionError', errorTicket));
    }

    var ahora = Date.now();

    var registroRondin = copiar(rondin);
    registroRondin.folioRondin = registroRondin.folioRondin || crearFolio('RND');
    registroRondin.respuestasChecklist = registroRondin.respuestasChecklist || [];
    registroRondin.estatusSync = ESTATUS.PENDIENTE;
    registroRondin.intentosSync = 0;
    registroRondin.creadoEn = ahora;

    var registroTicket = null;
    if (ticket) {
      registroTicket = copiar(ticket);
      registroTicket.folioTicket = registroTicket.folioTicket || crearFolio('TCK');
      registroTicket.folioRondinOrigen = registroRondin.folioRondin;
      registroTicket.idPunto = registroTicket.idPunto || registroRondin.idPunto;
      registroTicket.estatusAtencion = registroTicket.estatusAtencion || 'abierto';
      registroTicket.estatusSync = ESTATUS.PENDIENTE;
      registroTicket.intentosSync = 0;
      registroTicket.creadoEn = ahora;
    }

    var stores = registroTicket ? [STORES.RONDINES, STORES.TICKETS] : [STORES.RONDINES];

    return transaccion(stores, 'readwrite', function (tx, fijar) {
      // add y no put: si el folio ya existe la transacción falla en lugar de sobrescribir
      tx.objectStore(STORES.RONDINES).add(registroRondin);
      if (registroTicket) {
        tx.objectStore(STORES.TICKETS).add(registroTicket);
      }
      fijar({
        folioRondin: registroRondin.folioRondin,
        folioTicket: registroTicket ? registroTicket.folioTicket : null
      });
    });
  }

  // Lee los pendientes de los DOS stores en paralelo
  function obtenerPendientes() {
    return Promise.all([
      obtenerPorIndice(STORES.RONDINES, 'estatusSync', ESTATUS.PENDIENTE),
      obtenerPorIndice(STORES.TICKETS, 'estatusSync', ESTATUS.PENDIENTE)
    ]).then(function (resultados) {
      return { rondines: resultados[0], tickets: resultados[1] };
    });
  }

  function obtenerTicketsDeRondin(folioRondin) {
    return obtenerPorIndice(STORES.TICKETS, 'folioRondinOrigen', folioRondin);
  }

  // Cuántos registros hay en cada estado, para el tablero y la vista de Inicio
  function resumenOutbox() {
    var estados = [ESTATUS.PENDIENTE, ESTATUS.SINCRONIZADO, ESTATUS.ESCALADO];
    var stores = [STORES.RONDINES, STORES.TICKETS];
    var consultas = [];

    stores.forEach(function (store) {
      estados.forEach(function (estado) {
        consultas.push(contarPorIndice(store, 'estatusSync', estado));
      });
    });

    return Promise.all(consultas).then(function (conteos) {
      return {
        rondines: { pendiente: conteos[0], sincronizado: conteos[1], escalado: conteos[2] },
        tickets: { pendiente: conteos[3], sincronizado: conteos[4], escalado: conteos[5] }
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Catálogos del turno: rutas_control y checklists_zona
  // ---------------------------------------------------------------------------

  /*
   * Guarda rutas y checklists en una sola transacción.
   * Cada ruta se guarda con sus puntos completos y en orden, para que el rondín
   * tenga coordenadas, geocerca y checklist aunque no haya red.
   */
  function guardarCatalogos(datos) {
    var rutas = datos.rutas || [];
    var puntos = datos.puntos || [];
    var checklists = datos.checklists || [];
    var ahora = Date.now();

    var puntosPorId = {};
    puntos.forEach(function (punto) {
      puntosPorId[punto.idPunto] = punto;
    });

    return transaccion([STORES.RUTAS, STORES.CHECKLISTS], 'readwrite', function (tx, fijar, abortar) {
      var storeRutas = tx.objectStore(STORES.RUTAS);
      var storeChecklists = tx.objectStore(STORES.CHECKLISTS);
      var i;

      // Se reemplaza el catálogo completo para no dejar rutas o zonas dadas de baja
      storeRutas.clear();
      storeChecklists.clear();

      for (i = 0; i < rutas.length; i++) {
        var ruta = copiar(rutas[i]);
        var faltante = (ruta.puntosOrdenados || []).filter(function (id) {
          return !puntosPorId[id];
        });

        if (faltante.length) {
          abortar(crearError('ValidacionError',
            'La ruta ' + ruta.idRuta + ' usa puntos que no existen: ' + faltante.join(', ')));
          return;
        }

        ruta.puntos = (ruta.puntosOrdenados || []).map(function (id) {
          return puntosPorId[id];
        });
        ruta.actualizadoEn = ahora;
        storeRutas.put(ruta);
      }

      for (i = 0; i < checklists.length; i++) {
        var checklist = copiar(checklists[i]);
        checklist.actualizadoEn = ahora;
        storeChecklists.put(checklist);
      }

      fijar({ rutas: rutas.length, checklists: checklists.length });
    });
  }

  function obtenerRutas() {
    return obtenerTodos(STORES.RUTAS);
  }

  function obtenerRuta(idRuta) {
    return obtener(STORES.RUTAS, idRuta);
  }

  function obtenerRutasPorTurno(turno) {
    return obtenerPorIndice(STORES.RUTAS, 'turno', turno);
  }

  function obtenerChecklist(codigoZona) {
    return obtener(STORES.CHECKLISTS, codigoZona);
  }

  // ---------------------------------------------------------------------------
  // API pública
  // ---------------------------------------------------------------------------

  global.DB = {
    NOMBRE: DB_NAME,
    VERSION: DB_VERSION,
    STORES: STORES,
    ESTATUS: ESTATUS,
    MAX_INTENTOS_SYNC: MAX_INTENTOS_SYNC,

    abrirDB: abrirDB,

    // CRUD genérico
    agregar: agregar,
    guardar: guardar,
    obtener: obtener,
    obtenerTodos: obtenerTodos,
    obtenerPorIndice: obtenerPorIndice,
    contarPorIndice: contarPorIndice,
    actualizar: actualizar,
    eliminar: eliminar,

    // Outbox multi-store
    crearFolio: crearFolio,
    guardarRondinConTicket: guardarRondinConTicket,
    obtenerPendientes: obtenerPendientes,
    obtenerTicketsDeRondin: obtenerTicketsDeRondin,
    marcarSincronizado: marcarSincronizado,
    registrarFalloSync: registrarFalloSync,
    reintentarEscalado: reintentarEscalado,
    resumenOutbox: resumenOutbox,

    // Catálogos del turno
    guardarCatalogos: guardarCatalogos,
    obtenerRutas: obtenerRutas,
    obtenerRuta: obtenerRuta,
    obtenerRutasPorTurno: obtenerRutasPorTurno,
    obtenerChecklist: obtenerChecklist
  };
})(self);
