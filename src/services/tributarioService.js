/**
 * SERVICIO DE NEGOCIO TRIBUTARIO - nuam exchange (v3.0 - Evaluación 3)
 * Implementa:
 * 1. Motor matemático de conversión automática Montos ($) -> Factores (8 decimales exactos).
 * 2. Validador estricto de Regla Fiscal SII (DJ 1948 / DJ 1922): 0 <= sum(F8..F19) <= 1.00000000.
 * 3. Catálogo normativo 3FN de factores tributarios (F08 a F19).
 * 4. Operaciones CRUD con aislamiento multi-tenant (corredoras) y trazabilidad de montos de origen.
 * 5. Carga masiva transaccional (Upsert por factores o por montos en pesos) con aislamiento de rechazos.
 * 6. Exportación oficial consolidada (.xlsx / .csv) y log de rechazos.
 */
const { v4: uuidv4 } = require('uuid');
const xlsx = require('xlsx');
const { getDb } = require('../database/connection');
const AppError = require('../utils/AppError');
const { esRutValido, formatearRut } = require('../utils/rut');
const auditService = require('./auditService');

const FACTOR_CAMPOS = ['f08', 'f09', 'f10', 'f11', 'f12', 'f13', 'f14', 'f15', 'f16', 'f17', 'f18', 'f19'];
const ESCALA_OCHO_DECIMALES = 100000000;
const NEMOTECNICO_REGEX = /^[A-Z0-9][A-Z0-9.\-]{1,19}$/;

// Rechazos de cada carga masiva, para descargarlos como CSV. Se guarda la corredora dueña del
// lote y se limita el tamaño (máximo de lotes y vencimiento) para que la memoria no crezca sin fin.
const lotesRechazosCache = new Map();
const MAX_LOTES_RECHAZOS = 200;
const VIGENCIA_LOTE_RECHAZOS_MS = 24 * 60 * 60 * 1000;

function guardarLoteRechazos(batchId, tenantId, lista) {
  const ahora = Date.now();
  for (const [id, lote] of lotesRechazosCache) {
    if (ahora - lote.creado > VIGENCIA_LOTE_RECHAZOS_MS) lotesRechazosCache.delete(id);
  }
  while (lotesRechazosCache.size >= MAX_LOTES_RECHAZOS) {
    lotesRechazosCache.delete(lotesRechazosCache.keys().next().value);
  }
  lotesRechazosCache.set(batchId, { tenantId, creado: ahora, lista });
}

/**
 * Neutraliza la inyección de fórmulas (CSV/Formula Injection): un texto que empieza con
 * = + - @ (o tabulador / retorno) se ejecutaría como fórmula al abrir el archivo en Excel.
 * Se antepone un apóstrofo, que Excel muestra como texto literal.
 */
function textoSeguroHojaCalculo(valor) {
  const s = valor === null || valor === undefined ? '' : String(valor);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

// Celda CSV: neutraliza fórmulas y siempre va entre comillas (escapa comillas internas).
function celdaCsv(valor) {
  return `"${textoSeguroHojaCalculo(valor).replace(/"/g, '""')}"`;
}

function redondear8(valor) {
  return Math.round((Number(valor) || 0) * ESCALA_OCHO_DECIMALES) / ESCALA_OCHO_DECIMALES;
}

/**
 * Parsea números considerando formato latinoamericano (coma decimal y punto de miles) e internacional.
 */
function parsearNumero(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let str = val.toString().trim();
  if (str.includes(',') && !str.includes('.')) {
    str = str.replace(',', '.');
  } else if (str.includes('.') && str.includes(',')) {
    if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
      str = str.replace(/\./g, '').replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (str.includes('.') && (str.match(/\./g) || []).length > 1) {
    str = str.replace(/\./g, '');
  }
  const n = parseFloat(str);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Convierte montos contables en pesos ($ CLP/PEN/COP) a factores tributarios de 8 decimales:
 *   F_i = round(Monto_i / Monto_Total_Distribuido, 8)
 */
/**
 * Parsea un MONTO en pesos. A diferencia de los factores, en un monto chileno el punto es
 * separador de miles: '500.000' = 500000 y '1.234.567,89' = 1234567.89. Sin esta regla,
 * parsearNumero('500.000') devolvería 500 (error de mil veces en la carga masiva).
 */
function parsearMonto(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const str = val.toString().trim().replace(/^\$\s*/, '').replace(/\s/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(str)) {
    return parsearNumero(str.replace(/\./g, '').replace(',', '.'));
  }
  return parsearNumero(str);
}

/**
 * Convierte montos en factores de 8 decimales con el método del resto mayor (Hamilton).
 * Redondear cada factor por separado puede hacer que montos que suman exactamente el total
 * den una suma de 1.00000001 (y se rechacen), o que tres tercios den 0.99999999. Aquí se trunca
 * cada factor a 8 decimales y las unidades de 1e-8 que faltan se asignan a los factores con mayor
 * resto, de modo que la suma de factores es exactamente el cociente total redondeado (1.00000000
 * cuando los montos cubren el 100% del dividendo). Se usa BigInt para que no haya error de coma
 * flotante con montos grandes.
 */
function repartirFactoresRestoMayor(montosLimpios, baseTotal) {
  const ESCALA = BigInt(ESCALA_OCHO_DECIMALES);
  const total4 = BigInt(Math.round(baseTotal * 10000));
  const partes = FACTOR_CAMPOS.map((campo, orden) => {
    const monto4 = BigInt(Math.round(montosLimpios[campo] * 10000));
    const numerador = monto4 * ESCALA;
    return { campo, orden, monto4, unidades: numerador / total4, resto: numerador % total4 };
  });
  const sumaMontos4 = partes.reduce((acc, p) => acc + p.monto4, 0n);
  // Unidades objetivo = round(sumaMontos / total * 1e8), en aritmética entera.
  const objetivo = (sumaMontos4 * ESCALA * 2n + total4) / (2n * total4);
  let faltantes = objetivo - partes.reduce((acc, p) => acc + p.unidades, 0n);
  const porResto = partes
    .filter((p) => p.monto4 > 0n)
    .sort((a, b) => (b.resto > a.resto ? 1 : b.resto < a.resto ? -1 : a.orden - b.orden));
  for (const p of porResto) {
    if (faltantes <= 0n) break;
    p.unidades += 1n;
    faltantes -= 1n;
  }
  const factores = {};
  for (const p of partes) factores[p.campo] = redondear8(Number(p.unidades) / ESCALA_OCHO_DECIMALES);
  return factores;
}

function calcularFactoresDesdeMontos({ montoTotal, montos = {} } = {}) {
  const baseTotal = parsearMonto(montoTotal);
  if (baseTotal <= 0) {
    throw new AppError(
      400,
      'MONTO_TOTAL_INVALIDO',
      'El monto total distribuido (valor nominal) debe ser mayor a cero para calcular los factores proporcionales.'
    );
  }

  const factores = {};
  const montosLimpios = {};
  const desglose = [];
  let sumaMontosImputados = 0;

  for (const campo of FACTOR_CAMPOS) {
    const claveAlterna = campo.replace('f', 'm');
    const montoBruto = montos[campo] !== undefined ? parsearMonto(montos[campo]) : parsearMonto(montos[claveAlterna]);
    if (montoBruto < 0) {
      throw new AppError(400, 'MONTO_NEGATIVO', `El monto asociado a ${campo.toUpperCase()} no puede ser negativo.`);
    }
    montosLimpios[campo] = Math.round(montoBruto * 10000) / 10000;
    sumaMontosImputados += montosLimpios[campo];
  }

  Object.assign(factores, repartirFactoresRestoMayor(montosLimpios, baseTotal));
  for (const campo of FACTOR_CAMPOS) {
    const factorCalculado = factores[campo];
    if (montosLimpios[campo] > 0) {
      desglose.push({
        codigo: campo.toUpperCase(),
        monto: montosLimpios[campo],
        montoBase: baseTotal,
        formula: `${montosLimpios[campo]} / ${baseTotal}`,
        factor: factorCalculado,
        factorFormateado: factorCalculado.toFixed(8),
        porcentaje: `${(factorCalculado * 100).toFixed(6)}%`,
      });
    }
  }

  if (sumaMontosImputados > baseTotal + 0.0001) {
    return {
      valida: false,
      error: `Violación contable: la suma de montos imputados ($${sumaMontosImputados}) supera el Monto Total Distribuido ($${baseTotal}).`,
      montoTotal: baseTotal,
      montoImputado: Math.round(sumaMontosImputados * 10000) / 10000,
      remanenteNoImputable: Math.round((baseTotal - sumaMontosImputados) * 10000) / 10000,
      sumaFactores: redondear8(sumaMontosImputados / baseTotal),
      sumaFactoresFormateada: redondear8(sumaMontosImputados / baseTotal).toFixed(8),
      factores,
      montos: montosLimpios,
      desglose,
    };
  }

  const validacion = validarReglaFiscal(factores);
  return {
    valida: validacion.valida,
    error: validacion.error || null,
    montoTotal: baseTotal,
    montoImputado: Math.round(sumaMontosImputados * 10000) / 10000,
    remanenteNoImputable: Math.round((baseTotal - sumaMontosImputados) * 10000) / 10000,
    sumaFactores: validacion.sumaTotal,
    sumaFactoresFormateada: validacion.sumaTotal.toFixed(8),
    factores,
    montos: montosLimpios,
    desglose,
  };
}

/**
 * Valida la regla fiscal: la sumatoria de factores F8 a F19 (con precisión de 8 decimales)
 * no puede ser negativa ni superar 1.00000000.
 */
function validarReglaFiscal(factores = {}) {
  let suma = 0;
  for (const campo of FACTOR_CAMPOS) {
    const raw = factores[campo];
    const val = raw === undefined || raw === null || raw === '' ? 0 : parsearNumero(raw);
    if (val < 0) {
      return { valida: false, sumaTotal: 0, error: `El factor ${campo.toUpperCase()} no puede ser negativo.` };
    }
    if (val > 1) {
      return {
        valida: false,
        sumaTotal: redondear8(val),
        error: `Violación de regla fiscal: el factor individual ${campo.toUpperCase()} (${redondear8(val).toFixed(8)}) supera 1.00000000.`,
      };
    }
    suma += redondear8(val);
  }
  suma = redondear8(suma);
  if (suma > 1.0) {
    return {
      valida: false,
      sumaTotal: suma,
      error: `Violación de regla fiscal: la suma de factores F8 a F19 es ${suma.toFixed(8)}, superando el límite legal máximo de 1.00000000.`,
    };
  }
  return { valida: true, sumaTotal: suma };
}

function obtenerGlosarioFactores() {
  const db = getDb();
  return db.prepare('SELECT * FROM catalogo_factores_sii ORDER BY numero_columna ASC').all();
}

function obtenerValorFila(row, patrones) {
  const keys = Object.keys(row);
  let hayColumnaExacta = false;
  for (const patron of patrones) {
    const key = keys.find((k) => k.trim().toLowerCase() === patron.trim().toLowerCase());
    if (key) hayColumnaExacta = true;
    if (key && row[key] !== undefined && row[key] !== '') return row[key];
  }
  // Si la columna existe pero viene vacía, el valor es vacío: no se busca una columna "parecida"
  // (antes una razón social vacía tomaba el valor de 'rut_cliente' por contener 'cliente').
  if (hayColumnaExacta) return '';
  for (const patron of patrones) {
    if (patron.length < 4) continue;
    const pLower = patron.toLowerCase();
    const key = keys.find((k) => {
      const kLower = k.trim().toLowerCase();
      return kLower.includes(pLower) || pLower.includes(kLower);
    });
    if (key && row[key] !== undefined && row[key] !== '') return row[key];
  }
  return '';
}

function extraerFactoresFila(row) {
  const factores = {};
  const keys = Object.keys(row);
  for (let i = 8; i <= 19; i++) {
    const numPadded = i < 10 ? '0' + i : String(i);
    const keyCanonico = 'f' + numPadded;
    const regex = new RegExp(`^f0?${i}(\\b|_|\\s|$)`, 'i');
    const matchedKey = keys.find((k) => regex.test(k.trim()));
    const raw = matchedKey ? row[matchedKey] : (row[keyCanonico] || row[keyCanonico.toUpperCase()] || 0);
    factores[keyCanonico] = redondear8(parsearNumero(raw));
  }
  return factores;
}

function extraerMontosFila(row) {
  const montos = {};
  const keys = Object.keys(row);
  let tieneAlgunMonto = false;
  for (let i = 8; i <= 19; i++) {
    const numPadded = i < 10 ? '0' + i : String(i);
    const keyCanonico = 'f' + numPadded;
    const regex = new RegExp(`^(m|monto_?)0?${i}(\\b|_|\\s|$)`, 'i');
    const matchedKey = keys.find((k) => regex.test(k.trim()));
    if (matchedKey && row[matchedKey] !== '' && row[matchedKey] !== undefined) {
      montos[keyCanonico] = parsearMonto(row[matchedKey]);
      tieneAlgunMonto = true;
    }
  }
  return tieneAlgunMonto ? montos : null;
}

function normalizarFactores(factores = {}) {
  const out = {};
  for (const c of FACTOR_CAMPOS) out[c] = redondear8(parsearNumero(factores[c]));
  return out;
}

function registrarAuditoria(usuario, ip, accion, tenant, entidadId, detalle) {
  auditService.registrar({
    usuario,
    accion,
    entidad: 'DECLARACION_TRIBUTARIA',
    entidadId,
    tenant,
    detalle: detalle ? JSON.stringify(detalle) : null,
    ip,
  });
}

function leerFactores(db, calificacionId) {
  const fila = db.prepare('SELECT * FROM factores_detalle WHERE calificacion_id = ?').get(calificacionId);
  if (!fila) return normalizarFactores({});
  const factores = {};
  for (const c of FACTOR_CAMPOS) factores[c] = redondear8(fila[c] || 0);
  return factores;
}

function mapearCalificacion(db, fila) {
  let montosOrigen = null;
  if (fila.montos_origen_json) {
    try {
      montosOrigen = JSON.parse(fila.montos_origen_json);
    } catch {
      montosOrigen = null;
    }
  }
  return {
    ...fila,
    no_inscrito: !!fila.no_inscrito,
    factores: leerFactores(db, fila.id),
    montos_origen: montosOrigen,
  };
}

function obtenerCalificaciones(tenantId, filtro = '') {
  const db = getDb();
  const condiciones = [];
  const params = [];
  if (tenantId) {
    condiciones.push('tenant_id = ?');
    params.push(tenantId);
  }
  if (filtro && filtro.trim() !== '') {
    const q = `%${filtro.toLowerCase().trim()}%`;
    condiciones.push('(lower(rut_cliente) LIKE ? OR lower(nemotecnico) LIKE ? OR lower(razon_social) LIKE ?)');
    params.push(q, q, q);
  }
  const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
  const sql = `SELECT * FROM calificaciones_tributarias ${where} ORDER BY updated_at DESC, created_at DESC`;
  const filas = db.prepare(sql).all(...params);
  return filas.map((f) => mapearCalificacion(db, f));
}

function obtenerPorId(id, tenantId = null) {
  const db = getDb();
  let query = 'SELECT * FROM calificaciones_tributarias WHERE id = ?';
  const params = [id];
  if (tenantId) {
    query += ' AND tenant_id = ?';
    params.push(tenantId);
  }
  const fila = db.prepare(query).get(...params);
  return fila ? mapearCalificacion(db, fila) : null;
}

function validarRut(rutCrudo) {
  const rut = String(rutCrudo || '').trim().toUpperCase();
  if (!rut) throw new AppError(400, 'RUT_REQUERIDO', 'El RUT del cliente es obligatorio.');
  if (!esRutValido(rut)) {
    throw new AppError(400, 'RUT_INVALIDO', `El RUT '${rut}' no es válido (dígito verificador incorrecto).`);
  }
  return formatearRut(rut);
}

function validarNemotecnico(nem) {
  const nemotecnico = String(nem || '').trim().toUpperCase();
  if (!nemotecnico) throw new AppError(400, 'NEMOTECNICO_REQUERIDO', 'El nemotécnico bursátil es obligatorio.');
  if (!NEMOTECNICO_REGEX.test(nemotecnico)) {
    throw new AppError(400, 'NEMOTECNICO_INVALIDO', `El nemotécnico '${nemotecnico}' no tiene un formato válido.`);
  }
  return nemotecnico;
}

function validarPeriodo(periodo) {
  const anio = parseInt(periodo, 10);
  if (!anio || anio < 2000 || anio > 2100) {
    throw new AppError(400, 'PERIODO_INVALIDO', `El período fiscal '${periodo}' no es válido.`);
  }
  return anio;
}

function resolverFactoresYMontos(payload, factoresPrevios = null) {
  const modalidad = payload.modalidad === 'MONTO' ? 'MONTO' : 'FACTOR';
  const valorNominal = parsearMonto(payload.valor_nominal);
  if (valorNominal < 0) {
    throw new AppError(400, 'VALOR_NOMINAL_NEGATIVO', 'El valor nominal no puede ser negativo.');
  }

  if (payload.montos && typeof payload.montos === 'object' && Object.keys(payload.montos).length > 0) {
    const calc = calcularFactoresDesdeMontos({ montoTotal: valorNominal, montos: payload.montos });
    if (!calc.valida) {
      throw new AppError(400, 'REGLA_FISCAL_VIOLADA', calc.error);
    }
    return {
      modalidad: 'MONTO',
      valorNominal,
      factores: calc.factores,
      sumaTotal: calc.sumaFactores,
      montosOrigenJson: JSON.stringify(calc.montos),
    };
  }

  const factores = normalizarFactores(payload.factores !== undefined ? payload.factores : (factoresPrevios || {}));
  const validacion = validarReglaFiscal(factores);
  if (!validacion.valida) {
    throw new AppError(400, 'REGLA_FISCAL_VIOLADA', validacion.error);
  }

  return {
    modalidad,
    valorNominal,
    factores,
    sumaTotal: validacion.sumaTotal,
    montosOrigenJson: payload.montos_origen ? JSON.stringify(payload.montos_origen) : null,
  };
}

function crearCalificacion(tenantId, payload, usuario, ip) {
  const db = getDb();
  const rut = validarRut(payload.rut_cliente);
  const nemotecnico = validarNemotecnico(payload.nemotecnico);
  const periodo = validarPeriodo(payload.periodo_fiscal);

  const resuelto = resolverFactoresYMontos(payload);

  const existente = db
    .prepare('SELECT id FROM calificaciones_tributarias WHERE tenant_id = ? AND rut_cliente = ? AND nemotecnico = ? AND periodo_fiscal = ?')
    .get(tenantId, rut, nemotecnico, periodo);
  if (existente) {
    throw new AppError(409, 'DECLARACION_DUPLICADA', `Ya existe una declaración para ${rut} en ${nemotecnico} del período ${periodo}.`);
  }

  const id = uuidv4();
  const razonSocial = String(payload.razon_social || '').trim() || 'Cliente Inversionista';
  const noInscrito = payload.no_inscrito ? 1 : 0;

  const crear = db.transaction(() => {
    db.prepare(
      `INSERT INTO calificaciones_tributarias
         (id, tenant_id, rut_cliente, razon_social, nemotecnico, periodo_fiscal, modalidad, valor_nominal, no_inscrito, suma_factores, montos_origen_json)
       VALUES (@id, @tenant_id, @rut_cliente, @razon_social, @nemotecnico, @periodo_fiscal, @modalidad, @valor_nominal, @no_inscrito, @suma_factores, @montos_origen_json)`
    ).run({
      id,
      tenant_id: tenantId,
      rut_cliente: rut,
      razon_social: razonSocial,
      nemotecnico,
      periodo_fiscal: periodo,
      modalidad: resuelto.modalidad,
      valor_nominal: resuelto.valorNominal,
      no_inscrito: noInscrito,
      suma_factores: resuelto.sumaTotal,
      montos_origen_json: resuelto.montosOrigenJson,
    });
    db.prepare(
      `INSERT INTO factores_detalle (id, calificacion_id, f08, f09, f10, f11, f12, f13, f14, f15, f16, f17, f18, f19, suma_total)
       VALUES (@id, @calificacion_id, @f08, @f09, @f10, @f11, @f12, @f13, @f14, @f15, @f16, @f17, @f18, @f19, @suma_total)`
    ).run({ id: `fac-${id}`, calificacion_id: id, ...resuelto.factores, suma_total: resuelto.sumaTotal });

    registrarAuditoria(usuario, ip, 'DECLARACION_CREAR', tenantId, id, {
      rut_cliente: rut,
      nemotecnico,
      periodo_fiscal: periodo,
      modalidad: resuelto.modalidad,
      suma_factores: resuelto.sumaTotal,
    });
  });
  crear();

  return mapearCalificacion(db, db.prepare('SELECT * FROM calificaciones_tributarias WHERE id = ?').get(id));
}

function actualizarCalificacion(tenantId, id, payload, usuario, ip) {
  const db = getDb();
  const fila = db.prepare('SELECT * FROM calificaciones_tributarias WHERE id = ? AND tenant_id = ?').get(id, tenantId);
  if (!fila) {
    throw new AppError(404, 'DECLARACION_NO_ENCONTRADA', 'La declaración no existe o no pertenece a la corredora seleccionada.');
  }

  const payloadEfectivo = {
    ...payload,
    modalidad: payload.modalidad !== undefined ? payload.modalidad : fila.modalidad,
    valor_nominal: payload.valor_nominal !== undefined ? payload.valor_nominal : fila.valor_nominal,
  };
  const resuelto = resolverFactoresYMontos(payloadEfectivo, leerFactores(db, id));

  const razonSocial = payload.razon_social !== undefined ? String(payload.razon_social || '').trim() : fila.razon_social;
  const noInscrito = payload.no_inscrito !== undefined ? (payload.no_inscrito ? 1 : 0) : fila.no_inscrito;
  const montosJson = resuelto.montosOrigenJson !== null ? resuelto.montosOrigenJson : fila.montos_origen_json;

  const antes = { suma_factores: fila.suma_factores, valor_nominal: fila.valor_nominal, modalidad: fila.modalidad };

  const actualizar = db.transaction(() => {
    db.prepare(
      `UPDATE calificaciones_tributarias
       SET razon_social = @razon_social, modalidad = @modalidad, valor_nominal = @valor_nominal,
           no_inscrito = @no_inscrito, suma_factores = @suma_factores, montos_origen_json = @montos_origen_json,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = @id`
    ).run({
      razon_social: razonSocial,
      modalidad: resuelto.modalidad,
      valor_nominal: resuelto.valorNominal,
      no_inscrito: noInscrito,
      suma_factores: resuelto.sumaTotal,
      montos_origen_json: montosJson,
      id,
    });
    db.prepare(
      `UPDATE factores_detalle SET f08 = @f08, f09 = @f09, f10 = @f10, f11 = @f11, f12 = @f12,
         f13 = @f13, f14 = @f14, f15 = @f15, f16 = @f16, f17 = @f17, f18 = @f18, f19 = @f19, suma_total = @suma_total
       WHERE calificacion_id = @calificacion_id`
    ).run({ ...resuelto.factores, suma_total: resuelto.sumaTotal, calificacion_id: id });

    registrarAuditoria(usuario, ip, 'DECLARACION_ACTUALIZAR', tenantId, id, {
      rut_cliente: fila.rut_cliente,
      nemotecnico: fila.nemotecnico,
      antes,
      despues: { suma_factores: resuelto.sumaTotal, valor_nominal: resuelto.valorNominal, modalidad: resuelto.modalidad },
    });
  });
  actualizar();

  return mapearCalificacion(db, db.prepare('SELECT * FROM calificaciones_tributarias WHERE id = ?').get(id));
}

function eliminarCalificacion(tenantId, id, usuario, ip) {
  const db = getDb();
  const fila = db.prepare('SELECT * FROM calificaciones_tributarias WHERE id = ? AND tenant_id = ?').get(id, tenantId);
  if (!fila) {
    throw new AppError(404, 'DECLARACION_NO_ENCONTRADA', 'La declaración no existe o no pertenece a la corredora seleccionada.');
  }

  const eliminar = db.transaction(() => {
    db.prepare('DELETE FROM calificaciones_tributarias WHERE id = ?').run(id);
    registrarAuditoria(usuario, ip, 'DECLARACION_ELIMINAR', tenantId, id, {
      rut_cliente: fila.rut_cliente,
      nemotecnico: fila.nemotecnico,
      periodo_fiscal: fila.periodo_fiscal,
    });
  });
  eliminar();

  return { success: true, id };
}

/**
 * Carga masiva de declaraciones: soporta tanto factores directos (f08..f19)
 * como conversión automática desde columnas de montos en pesos (m08..m19).
 */
function procesarCargaMasiva(tenantId, fileBuffer, filename, usuario, ip) {
  let rows = [];
  try {
    // raw: true -> en CSV los valores llegan como texto y los interpreta nuestro parser.
    // Sin esto la librería convierte "500.000" en 500 y "=1+1" en una fórmula.
    const workbook = xlsx.read(fileBuffer, { type: 'buffer', raw: true });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    rows = xlsx.utils.sheet_to_json(worksheet, { defval: '' });
  } catch {
    throw new AppError(400, 'ARCHIVO_ILEGIBLE', 'No se pudo leer el archivo. Asegúrese de que sea un formato CSV o XLSX válido.');
  }

  if (!rows || rows.length === 0) {
    throw new AppError(400, 'ARCHIVO_VACIO', 'El archivo cargado se encuentra vacío.');
  }

  const rechazadosList = [];
  const validos = [];

  rows.forEach((row, idx) => {
    const numeroFila = idx + 2;

    const rawRut = obtenerValorFila(row, ['rut_cliente', 'RUT_CLIENTE', 'RUT', 'rut', 'Rut', 'RUT Cliente', 'rut cliente', 'rut titular', 'identificacion']);
    const rawNemo = obtenerValorFila(row, ['nemotecnico', 'NEMOTECNICO', 'nemotécnico', 'Nemotécnico', 'instrumento', 'Instrumento', 'nemo', 'Nemo', 'ticker', 'Ticker', 'accion', 'Accion']);
    const rawPeriodo = obtenerValorFila(row, ['periodo_fiscal', 'PERIODO_FISCAL', 'periodo', 'Periodo', 'período', 'Período', 'año', 'Año', 'ano', 'ejercicio']);
    const rawModalidad = obtenerValorFila(row, ['modalidad', 'MODALIDAD', 'Modalidad', 'tipo', 'Tipo']);
    const rawValor = obtenerValorFila(row, ['valor_nominal', 'VALOR_NOMINAL', 'Valor Nominal', 'Valor Nominal (CLP)', 'valor nominal clp', 'monto_total', 'monto', 'Monto', 'total', 'Total', 'nominal', 'patrimonio']);
    const rawRazon = obtenerValorFila(row, ['razon_social', 'RAZON_SOCIAL', 'Razón Social', 'razon social', 'Razón Social Inversionista', 'razon social inversionista', 'inversionista', 'Inversionista', 'cliente', 'Cliente', 'Nombre', 'nombre']);
    const rawNoInscrito = obtenerValorFila(row, ['no_inscrito', 'NO_INSCRITO', 'No Inscrito', 'no inscrito']);

    const rutCrudo = String(rawRut).trim().toUpperCase();
    const nemCrudo = String(rawNemo).trim().toUpperCase();

    if (!rutCrudo || !nemCrudo) {
      rechazadosList.push({
        fila: numeroFila,
        rut: rutCrudo || 'SIN RUT',
        nemotecnico: nemCrudo || 'SIN NEMOTECNICO',
        motivo: 'Campos obligatorios faltantes: RUT o nemotécnico no informados.',
      });
      return;
    }

    if (!esRutValido(rutCrudo)) {
      rechazadosList.push({ fila: numeroFila, rut: rutCrudo, nemotecnico: nemCrudo, motivo: `RUT '${rutCrudo}' no válido (dígito verificador incorrecto).` });
      return;
    }
    const rut = formatearRut(rutCrudo);

    if (!NEMOTECNICO_REGEX.test(nemCrudo)) {
      rechazadosList.push({ fila: numeroFila, rut, nemotecnico: nemCrudo, motivo: `Nemotécnico '${nemCrudo}' no tiene un formato válido.` });
      return;
    }

    const periodo = parseInt(rawPeriodo, 10);
    if (!periodo || periodo < 2000 || periodo > 2100) {
      rechazadosList.push({ fila: numeroFila, rut, nemotecnico: nemCrudo, motivo: `Período fiscal '${rawPeriodo}' no válido.` });
      return;
    }

    let modalidad = String(rawModalidad).trim().toUpperCase() === 'MONTO' ? 'MONTO' : 'FACTOR';
    const valorNominal = parsearMonto(rawValor);
    const razonSocial = rawRazon ? String(rawRazon).trim() : 'Cliente Inversionista';
    const noInscrito = Boolean(rawNoInscrito === 'true' || rawNoInscrito === true || rawNoInscrito === 1 || rawNoInscrito === '1' || rawNoInscrito === 'SI');

    const montosFila = extraerMontosFila(row);
    let factores;
    let suma;
    let montosOrigenJson = null;

    if (montosFila) {
      try {
        const calc = calcularFactoresDesdeMontos({ montoTotal: valorNominal, montos: montosFila });
        if (!calc.valida) {
          rechazadosList.push({ fila: numeroFila, rut, nemotecnico: nemCrudo, motivo: calc.error });
          return;
        }
        modalidad = 'MONTO';
        factores = calc.factores;
        suma = calc.sumaFactores;
        montosOrigenJson = JSON.stringify(calc.montos);
      } catch (err) {
        rechazadosList.push({ fila: numeroFila, rut, nemotecnico: nemCrudo, motivo: err.message });
        return;
      }
    } else {
      factores = extraerFactoresFila(row);
      const validacion = validarReglaFiscal(factores);
      if (!validacion.valida) {
        rechazadosList.push({ fila: numeroFila, rut, nemotecnico: nemCrudo, motivo: validacion.error });
        return;
      }
      suma = validacion.sumaTotal;
    }

    validos.push({
      numeroFila,
      rut,
      nemotecnico: nemCrudo,
      periodo,
      modalidad,
      valorNominal,
      razonSocial,
      noInscrito,
      factores,
      suma,
      montosOrigenJson,
    });
  });

  const db = getDb();
  let insertados = 0;
  let actualizados = 0;

  const upsert = db.transaction(() => {
    const selectExistente = db.prepare(
      'SELECT id FROM calificaciones_tributarias WHERE tenant_id = ? AND rut_cliente = ? AND nemotecnico = ? AND periodo_fiscal = ?'
    );
    const insertCal = db.prepare(
      `INSERT INTO calificaciones_tributarias
         (id, tenant_id, rut_cliente, razon_social, nemotecnico, periodo_fiscal, modalidad, valor_nominal, no_inscrito, suma_factores, montos_origen_json)
       VALUES (@id, @tenant_id, @rut_cliente, @razon_social, @nemotecnico, @periodo_fiscal, @modalidad, @valor_nominal, @no_inscrito, @suma_factores, @montos_origen_json)`
    );
    const updateCal = db.prepare(
      `UPDATE calificaciones_tributarias
       SET razon_social = @razon_social, modalidad = @modalidad, valor_nominal = @valor_nominal,
           no_inscrito = @no_inscrito, suma_factores = @suma_factores, montos_origen_json = @montos_origen_json,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = @id`
    );
    const insertFac = db.prepare(
      `INSERT INTO factores_detalle (id, calificacion_id, f08, f09, f10, f11, f12, f13, f14, f15, f16, f17, f18, f19, suma_total)
       VALUES (@id, @calificacion_id, @f08, @f09, @f10, @f11, @f12, @f13, @f14, @f15, @f16, @f17, @f18, @f19, @suma_total)`
    );
    const updateFac = db.prepare(
      `UPDATE factores_detalle SET f08 = @f08, f09 = @f09, f10 = @f10, f11 = @f11, f12 = @f12,
         f13 = @f13, f14 = @f14, f15 = @f15, f16 = @f16, f17 = @f17, f18 = @f18, f19 = @f19, suma_total = @suma_total
       WHERE calificacion_id = @calificacion_id`
    );

    for (const v of validos) {
      const existente = selectExistente.get(tenantId, v.rut, v.nemotecnico, v.periodo);
      if (existente) {
        updateCal.run({
          id: existente.id,
          razon_social: v.razonSocial,
          modalidad: v.modalidad,
          valor_nominal: v.valorNominal,
          no_inscrito: v.noInscrito ? 1 : 0,
          suma_factores: v.suma,
          montos_origen_json: v.montosOrigenJson,
        });
        updateFac.run({ ...v.factores, suma_total: v.suma, calificacion_id: existente.id });
        actualizados++;
        registrarAuditoria(usuario, ip, 'CARGA_MASIVA_ACTUALIZAR', tenantId, existente.id, {
          rut_cliente: v.rut,
          nemotecnico: v.nemotecnico,
          fila: v.numeroFila,
          suma: v.suma,
        });
      } else {
        const id = uuidv4();
        insertCal.run({
          id,
          tenant_id: tenantId,
          rut_cliente: v.rut,
          razon_social: v.razonSocial,
          nemotecnico: v.nemotecnico,
          periodo_fiscal: v.periodo,
          modalidad: v.modalidad,
          valor_nominal: v.valorNominal,
          no_inscrito: v.noInscrito ? 1 : 0,
          suma_factores: v.suma,
          montos_origen_json: v.montosOrigenJson,
        });
        insertFac.run({ id: `fac-${id}`, calificacion_id: id, ...v.factores, suma_total: v.suma });
        insertados++;
        registrarAuditoria(usuario, ip, 'CARGA_MASIVA_INSERTAR', tenantId, id, {
          rut_cliente: v.rut,
          nemotecnico: v.nemotecnico,
          fila: v.numeroFila,
          suma: v.suma,
        });
      }
    }
  });
  upsert();

  const batchId = uuidv4();
  if (rechazadosList.length > 0) {
    guardarLoteRechazos(batchId, tenantId, rechazadosList);
  }

  return {
    batchId,
    archivo: filename,
    totalLeidos: rows.length,
    insertados,
    actualizados,
    rechazados: rechazadosList.length,
    rechazadosList,
  };
}

/**
 * CSV de rechazos de un lote. Si se indica `tenantSolicitante` (usuarios de corredora), el lote
 * debe pertenecer a esa corredora: una corredora no puede bajar los rechazos de otra.
 */
function generarCsvRechazos(batchId, { tenantSolicitante } = {}) {
  const lote = lotesRechazosCache.get(batchId);
  if (lote && tenantSolicitante && lote.tenantId !== tenantSolicitante) {
    throw new AppError(404, 'LOTE_NO_ENCONTRADO', 'El lote de rechazos no existe o ya expiró.');
  }
  const rechazados = lote ? lote.lista : [];
  let csv = 'sep=,\r\nfila,rut_cliente,nemotecnico,motivo_rechazo\r\n';
  for (const r of rechazados) {
    csv += `${Number(r.fila) || 0},${celdaCsv(r.rut)},${celdaCsv(r.nemotecnico)},${celdaCsv(r.motivo)}\r\n`;
  }
  return csv;
}

function exportarDeclaracionOficial(tenantId) {
  const data = obtenerCalificaciones(tenantId);
  let csv = '\uFEFFsep=,\r\nRUT_CLIENTE,RAZON_SOCIAL,NEMOTECNICO,PERIODO_FISCAL,MODALIDAD,VALOR_NOMINAL,SUMA_FACTORES,F08,F09,F10,F11,F12,F13,F14,F15,F16,F17,F18,F19,NO_INSCRITO,FECHA_REGISTRO\r\n';
  for (const c of data) {
    const f = c.factores || {};
    csv += `${celdaCsv(c.rut_cliente)},${celdaCsv(c.razon_social)},${celdaCsv(c.nemotecnico)},${c.periodo_fiscal},${c.modalidad},${c.valor_nominal},${Number(c.suma_factores || 0).toFixed(8)},${Number(f.f08 || 0).toFixed(8)},${Number(f.f09 || 0).toFixed(8)},${Number(f.f10 || 0).toFixed(8)},${Number(f.f11 || 0).toFixed(8)},${Number(f.f12 || 0).toFixed(8)},${Number(f.f13 || 0).toFixed(8)},${Number(f.f14 || 0).toFixed(8)},${Number(f.f15 || 0).toFixed(8)},${Number(f.f16 || 0).toFixed(8)},${Number(f.f17 || 0).toFixed(8)},${Number(f.f18 || 0).toFixed(8)},${Number(f.f19 || 0).toFixed(8)},${c.no_inscrito ? 'SI' : 'NO'},${c.created_at}\r\n`;
  }
  return csv;
}

function exportarDeclaracionExcel(tenantId) {
  const data = obtenerCalificaciones(tenantId);
  const rows = [
    ['RUT_CLIENTE', 'RAZON_SOCIAL', 'NEMOTECNICO', 'PERIODO_FISCAL', 'MODALIDAD', 'VALOR_NOMINAL', 'SUMA_FACTORES', 'F08', 'F09', 'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'NO_INSCRITO', 'FECHA_REGISTRO'],
  ];
  for (const c of data) {
    const f = c.factores || {};
    rows.push([
      textoSeguroHojaCalculo(c.rut_cliente), textoSeguroHojaCalculo(c.razon_social || ''), textoSeguroHojaCalculo(c.nemotecnico), c.periodo_fiscal, c.modalidad,
      c.valor_nominal || 0, c.suma_factores || 0,
      f.f08 || 0, f.f09 || 0, f.f10 || 0, f.f11 || 0, f.f12 || 0,
      f.f13 || 0, f.f14 || 0, f.f15 || 0, f.f16 || 0, f.f17 || 0, f.f18 || 0, f.f19 || 0,
      c.no_inscrito ? 'SI' : 'NO', c.created_at || '',
    ]);
  }
  const wb = xlsx.utils.book_new();
  const ws = xlsx.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 14 }, { wch: 30 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 16 }, { wch: 14 },
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
    { wch: 12 }, { wch: 22 },
  ];
  xlsx.utils.book_append_sheet(wb, ws, 'Declaracion_Consolidada');
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function generarPlantillaExcel() {
  const rows = [
    ['rut_cliente', 'razon_social', 'nemotecnico', 'periodo_fiscal', 'modalidad', 'valor_nominal', 'no_inscrito', 'f08', 'f09', 'f10', 'f11', 'f12', 'f13', 'f14', 'f15', 'f16', 'f17', 'f18', 'f19'],
    ['76.123.456-0', 'Inversiones Los Andes SpA', 'CHILE', 2026, 'FACTOR', 15400000, false, 0.35, 0.15, 0.10, 0.05, 0.00, 0.12, 0.00, 0.00, 0.00, 0.00, 0.00, 0.03],
    ['88.999.000-7', 'Renta Global Fondos Mutuos', 'SQM-B', 2026, 'FACTOR', 35000000, false, 0.30, 0.20, 0.10, 0.10, 0.00, 0.10, 0.00, 0.00, 0.00, 0.00, 0.00, 0.05],
    ['99.111.222-7', 'Inmobiliaria El Roble Ltda', 'FALABELLA', 2026, 'MONTO', 12000000, false, 0.35, 0.15, 0.10, 0.10, 0.00, 0.10, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00],
    ['11.222.333-9', 'Empresas Delta S.A.', 'CENCOSUD', 2026, 'FACTOR', 18000000, false, 0.30, 0.25, 0.15, 0.10, 0.00, 0.10, 0.00, 0.00, 0.00, 0.00, 0.00, 0.10],
  ];
  const wb = xlsx.utils.book_new();
  const ws = xlsx.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 15 }, { wch: 30 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 15 }, { wch: 12 },
    { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 },
    { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 },
  ];
  xlsx.utils.book_append_sheet(wb, ws, 'Plantilla_Declaraciones');

  // Segunda hoja para carga masiva directa por Montos Contables en Pesos ($)
  const rowsMontos = [
    ['rut_cliente', 'razon_social', 'nemotecnico', 'periodo_fiscal', 'modalidad', 'valor_nominal', 'no_inscrito', 'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19'],
    ['77.102.340-1', 'Rentas y Valores El Golf SpA', 'SQM-B', 2026, 'MONTO', 120000000, false, 54000000, 18000000, 12000000, 6000000, 0, 14400000, 0, 0, 0, 0, 0, 0],
  ];
  const wsMontos = xlsx.utils.aoa_to_sheet(rowsMontos);
  xlsx.utils.book_append_sheet(wb, wsMontos, 'Plantilla_Por_Montos_CLP');

  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = {
  redondear8,
  calcularFactoresDesdeMontos,
  validarReglaFiscal,
  obtenerGlosarioFactores,
  parsearNumero,
  parsearMonto,
  obtenerValorFila,
  extraerFactoresFila,
  extraerMontosFila,
  obtenerCalificaciones,
  obtenerPorId,
  crearCalificacion,
  actualizarCalificacion,
  eliminarCalificacion,
  procesarCargaMasiva,
  generarCsvRechazos,
  exportarDeclaracionOficial,
  exportarDeclaracionExcel,
  generarPlantillaExcel,
};
