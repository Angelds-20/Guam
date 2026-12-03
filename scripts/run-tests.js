/**
 * PROTOCOLO INTEGRAL DE PRUEBAS AUTOMATIZADAS - nuam exchange (Evaluación 3 - Unidad 3)
 *
 * Cubre el 100% de los Casos de Uso (CU-01 a CU-10), incluyendo:
 *  - Pruebas Unitarias y Reglas de Negocio Tributario (precisión 8 decimales, Montos -> Factores).
 *  - Pruebas de Borde Matemático y Dominio (1.00000000 vs 1.00000001, div/0, tercios periódicos).
 *  - Pruebas de Seguridad OWASP (RBAC, Multitenant, Token Email OTP 6 dígitos, Anti-SQLi/XSS, Anti-DoS 429, SHA-256).
 *  - Pruebas de Estructura 3FN, Índices y Desacoplamiento de Bolsa Central.
 *  - Pruebas de Estrés y Concurrencia (Lote masivo de 500 declaraciones ACID + 60 requests concurrentes).
 *
 * Opera sobre una instancia SQLite efímera aislada para no alterar datos productivos.
 */

'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'nuam-test-secret';
process.env.SEED_DEFAULT_PASSWORD = 'Nuam2026!';
process.env.API_RATE_LIMIT_MAX = '2000';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { performance } = require('perf_hooks');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuam-tests-'));
process.env.SQLITE_FILE = path.join(tmpDir, 'nuam_test.sqlite');

const { start } = require('../src/server');
const { closeDb } = require('../src/database/connection');
const tributarioService = require('../src/services/tributarioService');
const { digitoVerificador, formatearRut } = require('../src/utils/rut');

const USUARIO_QA = { id: 'usr-qa', email: 'qa@nuam.exchange' };

let aprobadas = 0;
let fallidas = 0;
const bitacoraResultados = [];
const metricasEspeciales = {};

async function ejecutar(meta, fn) {
  const info = typeof meta === 'string'
    ? { id: meta.split(':')[0].trim(), nombre: meta, categoria: 'Funcional / Integración', esperado: 'Cumplimiento nominal sin errores' }
    : meta;

  const t0 = performance.now();
  try {
    const obtenidoDetalle = await fn();
    const duracionMs = Number((performance.now() - t0).toFixed(2));
    console.log(`  ✅ [PASS] ${info.nombre} (${duracionMs} ms)`);
    aprobadas++;
    bitacoraResultados.push({
      id: info.id,
      nombre: info.nombre,
      categoria: info.categoria,
      casoUso: info.casoUso || 'Transversal',
      esperado: info.esperado,
      obtenido: obtenidoDetalle || 'Conforme al criterio esperado',
      duracionMs,
      estado: 'APROBADO',
    });
  } catch (err) {
    const duracionMs = Number((performance.now() - t0).toFixed(2));
    const msg = err && err.message ? err.message : String(err);
    console.error(`  ❌ [FAIL] ${info.nombre}:`, msg);
    fallidas++;
    bitacoraResultados.push({
      id: info.id,
      nombre: info.nombre,
      categoria: info.categoria,
      casoUso: info.casoUso || 'Transversal',
      esperado: info.esperado,
      obtenido: `ERROR: ${msg}`,
      duracionMs,
      estado: 'FALLIDO',
    });
  }
}

function generarRutValido(correlativoBase) {
  const cuerpo = String(70000000 + correlativoBase);
  const dv = digitoVerificador(cuerpo);
  return formatearRut(`${cuerpo}${dv}`);
}

(async () => {
  const inicioSuite = new Date().toISOString();
  console.log('\n================================================================================');
  console.log(' PROTOCOLO DE PRUEBAS AUTOMATIZADAS - nuam exchange v3.0 (Unidad 3 - Eva 3)');
  console.log(' Cobertura: Casos de Uso (100%) + Pruebas de Borde + Seguridad OWASP + Estrés');
  console.log('================================================================================\n');

  const server = start(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  async function http(pathname, opts = {}) {
    const headers = { ...(opts.extraHeaders || {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.ip) headers['x-forwarded-for'] = opts.ip;
    let body;
    if (opts.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) {
      body = opts.form;
    }
    const res = await fetch(base + pathname, { method: opts.method || 'GET', headers, body });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* binario o CSV */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  // =========================================================================
  // BLOQUE 1: REGLAS DE NEGOCIO Y PARSING BASE (PRU-01 a PRU-09)
  // =========================================================================
  await ejecutar({
    id: 'PRU-01',
    nombre: 'PRU-01: Regla fiscal válida (suma 0.80000000)',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-03 Registro Calificación',
    esperado: 'valida=true y sumaTotal=0.80000000',
  }, () => {
    const r = tributarioService.validarReglaFiscal({ f08: 0.5, f09: 0.2, f13: 0.1 });
    assert.strictEqual(r.valida, true);
    assert.strictEqual(r.sumaTotal, 0.8);
    return `valida=${r.valida}, sumaTotal=${r.sumaTotal.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-02',
    nombre: 'PRU-02: Regla fiscal en el límite (suma 1.00000000)',
    categoria: 'Casos de Borde',
    casoUso: 'CU-03 Registro Calificación',
    esperado: 'valida=true con suma exacta 1.00000000',
  }, () => {
    const r = tributarioService.validarReglaFiscal({ f08: 0.5, f09: 0.5 });
    assert.strictEqual(r.valida, true);
    assert.strictEqual(r.sumaTotal, 1);
    return `valida=${r.valida}, sumaTotal=${r.sumaTotal.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-03',
    nombre: 'PRU-03: Regla fiscal violada (suma 1.05000000)',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-03 Registro Calificación',
    esperado: 'valida=false y mensaje de violación de regla fiscal (> 1.0)',
  }, () => {
    const r = tributarioService.validarReglaFiscal({ f08: 0.6, f09: 0.3, f10: 0.15 });
    assert.strictEqual(r.valida, false);
    assert.ok(r.error.includes('Violación de regla fiscal'));
    return `Rechazado correctamente: suma=${r.sumaTotal.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-04',
    nombre: 'PRU-04: Factor negativo rechazado',
    categoria: 'Casos de Borde',
    casoUso: 'CU-03 Registro Calificación',
    esperado: 'valida=false ante factor f08=-0.1',
  }, () => {
    const r = tributarioService.validarReglaFiscal({ f08: -0.1, f09: 0.5 });
    assert.strictEqual(r.valida, false);
    assert.ok(r.error.includes('no puede ser negativo'));
    return `Rechazado: "${r.error}"`;
  });

  await ejecutar({
    id: 'PRU-05',
    nombre: 'PRU-05: parsearNumero tolera formato latinoamericano e internacional',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-05 Carga Masiva',
    esperado: 'Conversión exacta de comas decimales y separadores de miles',
  }, () => {
    assert.strictEqual(tributarioService.parsearNumero('0,35'), 0.35);
    assert.strictEqual(tributarioService.parsearNumero('15.400.000'), 15400000);
    assert.strictEqual(tributarioService.parsearNumero('15.400.000,50'), 15400000.5);
    assert.strictEqual(tributarioService.parsearNumero('15,400,000.50'), 15400000.5);
    return '4 variantes regionales parseadas sin pérdida de precisión';
  });

  await ejecutar({
    id: 'PRU-06',
    nombre: 'PRU-06: RUT inválido (Módulo 11) es rechazado en creación individual',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-03 Registro Calificación',
    esperado: 'Excepción RUT_INVALIDO ante dígito verificador erróneo',
  }, () => {
    assert.throws(
      () => tributarioService.crearCalificacion(
        'corr-lv-01',
        { rut_cliente: '96.555.120-5', nemotecnico: 'CMPC', periodo_fiscal: 2026 },
        USUARIO_QA,
        '127.0.0.1'
      ),
      /no es válido/
    );
    return 'RUT 96.555.120-5 bloqueado por módulo 11';
  });

  await ejecutar({
    id: 'PRU-07',
    nombre: 'PRU-07: Aislamiento estricto por corredora (Multi-Tenant)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-02 Consulta Segregada',
    esperado: 'LarraínVial y Banchile solo acceden a sus propios registros',
  }, () => {
    const lv = tributarioService.obtenerCalificaciones('corr-lv-01');
    const bc = tributarioService.obtenerCalificaciones('corr-bc-02');
    assert.ok(lv.length > 0 && bc.length > 0);
    assert.ok(lv.every((c) => c.tenant_id === 'corr-lv-01'));
    assert.ok(bc.every((c) => c.tenant_id === 'corr-bc-02'));
    return `LV=${lv.length} filas propias, BC=${bc.length} filas propias (0 fugas)`;
  });

  await ejecutar({
    id: 'PRU-08',
    nombre: 'PRU-08: Rol global consolida todas las corredoras',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-02 Consulta Segregada',
    esperado: 'Consulta sin filtro tenant retorna la unión de las 3 corredoras',
  }, () => {
    const todas = tributarioService.obtenerCalificaciones(null);
    const lv = tributarioService.obtenerCalificaciones('corr-lv-01');
    assert.ok(todas.length > lv.length);
    return `Total consolidado=${todas.length} > LV=${lv.length}`;
  });

  await ejecutar({
    id: 'PRU-09',
    nombre: 'PRU-09: Ingesta masiva aplica Upsert transaccional y aísla rechazos',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-05 Carga Masiva',
    esperado: '1 actualizado, 1 insertado, 1 rechazado con CSV de errores descargable',
  }, () => {
    const tenant = 'corr-bc-02';
    const antes = tributarioService.obtenerCalificaciones(tenant).length;
    const csv = [
      'rut_cliente,razon_social,nemotecnico,periodo_fiscal,modalidad,valor_nominal,no_inscrito,f08,f09,f10,f11,f12,f13,f14,f15,f16,f17,f18,f19',
      '96.888.777-7,"Banchile Administradora General de Fondos S.A.",FALABELLA,2026,FACTOR,820000000,false,0.50,0.20,0.10,0.05,0.00,0.10,0.00,0.00,0.00,0.00,0.00,0.00',
      '76.123.456-0,"Inversiones Los Andes SpA",CHILE,2026,FACTOR,15400000,false,0.35,0.15,0.10,0.05,0.00,0.12,0.00,0.00,0.00,0.00,0.00,0.03',
      '96.555.120-5,"Cliente Inválido",FALABELLA,2026,FACTOR,1000000,false,0.70,0.40,0.10,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00',
    ].join('\r\n');

    const resultado = tributarioService.procesarCargaMasiva(
      tenant,
      Buffer.from(csv, 'utf-8'),
      'carga_prueba.csv',
      USUARIO_QA,
      '127.0.0.1'
    );

    assert.strictEqual(resultado.totalLeidos, 3);
    assert.strictEqual(resultado.actualizados, 1);
    assert.strictEqual(resultado.insertados, 1);
    assert.strictEqual(resultado.rechazados, 1);
    assert.strictEqual(tributarioService.obtenerCalificaciones(tenant).length, antes + 1);
    const csvRechazos = tributarioService.generarCsvRechazos(resultado.batchId);
    assert.ok(csvRechazos.includes('96.555.120-5'));
    return `Leídos=3 | Insertados=${resultado.insertados} | Actualizados=${resultado.actualizados} | Rechazados=${resultado.rechazados}`;
  });

  // =========================================================================
  // BLOQUE 2: AUTENTICACIÓN JWT, RBAC Y CONTRATOS API (PRU-10 a PRU-27)
  // =========================================================================
  let tokenAdmin = null;
  let tokenOperador = null;

  await ejecutar({
    id: 'PRU-10',
    nombre: 'PRU-10: Estado del servicio y PRAGMAs activos (GET /api/health)',
    categoria: 'Arquitectura & BD 3FN',
    casoUso: 'CU-10 Monitoreo Cloud',
    esperado: 'HTTP 200, baseDeDatos=ok, WAL activo y precisión=8 decimales',
  }, async () => {
    const r = await http('/api/health');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.data.baseDeDatos, 'ok');
    assert.strictEqual(r.json.data.motorPersistencia.precisionFactoresDecimales, 8);
    return `HTTP 200 | journal=${r.json.data.motorPersistencia.journalMode} | FK=${r.json.data.motorPersistencia.foreignKeysActivas}`;
  });

  await ejecutar({
    id: 'PRU-11',
    nombre: 'PRU-11: Inicio de sesión válido (ADMIN_NUAM)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01 Autenticación JWT',
    esperado: 'HTTP 200 + emisión de JWT firmado HS256 y cookie HttpOnly',
  }, async () => {
    const r = await http('/api/auth/login', {
      method: 'POST',
      ip: '10.0.0.1',
      json: { email: 'admin@nuam.exchange', password: 'Nuam2026!' },
    });
    assert.strictEqual(r.status, 200);
    assert.ok(r.json.data.token);
    assert.strictEqual(r.json.data.usuario.rol, 'ADMIN_NUAM');
    tokenAdmin = r.json.data.token;
    return 'HTTP 200 | Token JWT emitido y rol ADMIN_NUAM verificado';
  });

  await ejecutar({
    id: 'PRU-12',
    nombre: 'PRU-12: Inicio de sesión inválido rechazado (HTTP 401)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01 Autenticación JWT',
    esperado: 'HTTP 401 CREDENCIALES_INVALIDAS sin filtrar existencia de correo',
  }, async () => {
    const r = await http('/api/auth/login', {
      method: 'POST',
      ip: '10.0.0.2',
      json: { email: 'admin@nuam.exchange', password: 'clave-incorrecta' },
    });
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.json.error.code, 'CREDENCIALES_INVALIDAS');
    return `HTTP ${r.status} (${r.json.error.code})`;
  });

  await ejecutar({
    id: 'PRU-13',
    nombre: 'PRU-13: Bloqueo anti-fuerza bruta en login tras 5 fallos (HTTP 429)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01 Autenticación JWT',
    esperado: '5 respuestas HTTP 401 seguidas de bloqueo HTTP 429 RATE_LIMITED',
  }, async () => {
    const ip = '10.0.0.3';
    for (let i = 0; i < 5; i++) {
      const r = await http('/api/auth/login', {
        method: 'POST',
        ip,
        json: { email: 'intruso@nuam.exchange', password: 'clave-incorrecta' },
      });
      assert.strictEqual(r.status, 401);
    }
    const bloqueado = await http('/api/auth/login', {
      method: 'POST',
      ip,
      json: { email: 'intruso@nuam.exchange', password: 'clave-incorrecta' },
    });
    assert.strictEqual(bloqueado.status, 429);
    assert.strictEqual(bloqueado.json.error.code, 'RATE_LIMITED');
    return `Intento #6 bloqueado con HTTP ${bloqueado.status} (${bloqueado.json.error.code})`;
  });

  await ejecutar({
    id: 'PRU-14',
    nombre: 'PRU-14: Ruta protegida exige token JWT válido (HTTP 401)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01 Autenticación JWT',
    esperado: 'HTTP 401 AUTH_REQUIRED ante petición anónima',
  }, async () => {
    const r = await http('/api/declaraciones');
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.json.error.code, 'AUTH_REQUIRED');
    return `HTTP ${r.status} (${r.json.error.code})`;
  });

  await ejecutar({
    id: 'PRU-15',
    nombre: 'PRU-15: Operador de corredora inicia sesión correctamente',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01 Autenticación JWT',
    esperado: 'HTTP 200 con rol OPERADOR_CORREDORA y tenant corr-bc-02',
  }, async () => {
    const r = await http('/api/auth/login', {
      method: 'POST',
      ip: '10.0.0.4',
      json: { email: 'operador.banchile@nuam.exchange', password: 'Nuam2026!' },
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.data.usuario.rol, 'OPERADOR_CORREDORA');
    tokenOperador = r.json.data.token;
    return `HTTP 200 | tenant=${r.json.data.usuario.tenant_id}`;
  });

  await ejecutar({
    id: 'PRU-16',
    nombre: 'PRU-16: Operador tiene denegado el acceso a auditoría (HTTP 403)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-08 Auditoría Fiscalizadora',
    esperado: 'HTTP 403 INSUFFICIENT_PERMISSIONS',
  }, async () => {
    const r = await http('/api/auditoria', { token: tokenOperador });
    assert.strictEqual(r.status, 403);
    return `HTTP ${r.status} (${r.json.error.code})`;
  });

  await ejecutar({
    id: 'PRU-17',
    nombre: 'PRU-17: Operador tiene denegada la administración de usuarios (HTTP 403)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-09 Gestión de Usuarios',
    esperado: 'HTTP 403 INSUFFICIENT_PERMISSIONS',
  }, async () => {
    const r = await http('/api/usuarios', { token: tokenOperador });
    assert.strictEqual(r.status, 403);
    return `HTTP ${r.status} (${r.json.error.code})`;
  });

  await ejecutar({
    id: 'PRU-18',
    nombre: 'PRU-18: Operador consulta únicamente declaraciones de su corredora',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-02 Consulta Segregada',
    esperado: '100% de registros devueltos pertenecen a corr-bc-02',
  }, async () => {
    const r = await http('/api/declaraciones', { token: tokenOperador });
    assert.strictEqual(r.status, 200);
    assert.ok(r.json.data.every((c) => c.tenant_id === 'corr-bc-02'));
    return `${r.json.data.length} registros exclusivos de corr-bc-02`;
  });

  await ejecutar({
    id: 'PRU-19',
    nombre: 'PRU-19: Administrador filtra carteras por tenant o consolida globalmente',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-02 Consulta Segregada',
    esperado: 'Filtro ?tenant=corr-lv-01 acota resultados frente a vista global',
  }, async () => {
    const todas = await http('/api/declaraciones', { token: tokenAdmin });
    const soloLv = await http('/api/declaraciones?tenant=corr-lv-01', { token: tokenAdmin });
    assert.strictEqual(todas.status, 200);
    assert.strictEqual(soloLv.status, 200);
    assert.ok(todas.json.data.length > soloLv.json.data.length);
    return `Global=${todas.json.data.length} registros | Filtro LV=${soloLv.json.data.length}`;
  });

  await ejecutar({
    id: 'PRU-20',
    nombre: 'PRU-20: Carga masiva vía HTTP multipart/form-data',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-05 Carga Masiva',
    esperado: 'HTTP 200 con procesamiento exitoso de archivo CSV',
  }, async () => {
    const csv = [
      'rut_cliente,razon_social,nemotecnico,periodo_fiscal,modalidad,valor_nominal,no_inscrito,f08,f09,f10,f11,f12,f13,f14,f15,f16,f17,f18,f19',
      '99.111.222-7,"Inmobiliaria El Roble Ltda",FALABELLA,2026,MONTO,12000000,false,0.35,0.15,0.10,0.10,0.00,0.10,0.00,0.00,0.00,0.00,0.00,0.00',
    ].join('\r\n');
    const form = new FormData();
    form.append('archivo', new Blob([csv], { type: 'text/csv' }), 'declaraciones.csv');
    const r = await http('/api/declaraciones/carga-masiva', { method: 'POST', token: tokenOperador, form });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.data.rechazados, 0);
    return `HTTP 200 | Leídos=${r.json.data.totalLeidos}, Rechazados=0`;
  });

  await ejecutar({
    id: 'PRU-21',
    nombre: 'PRU-21: Verificación estática de rutas cliente en public/app.js',
    categoria: 'Integración Frontend-Backend',
    casoUso: 'Transversal UI',
    esperado: '0 rutas obsoletas y 0 errores HTTP 404 en endpoints consumidos por SPA',
  }, async () => {
    const appJsContent = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const rutasProhibidas = ['/api/calificaciones', '/api/carga-masiva', '/api/bolsa-central', '/api/descargar-rechazos'];
    for (const ruta of rutasProhibidas) {
      assert.ok(!appJsContent.includes(`'${ruta}`) && !appJsContent.includes(`"${ruta}`));
    }
    const apiRegex = /['"`](\/api\/[a-zA-Z0-9_\-\/?=&${}]+)['"`]/g;
    let match;
    const endpointsDetectados = new Set();
    const dbTest = require('../src/database/connection').getDb();
    const realUsr = dbTest.prepare('SELECT id FROM usuarios LIMIT 1').get();
    while ((match = apiRegex.exec(appJsContent)) !== null) {
      let ep = match[1];
      if (ep.includes('/api/usuarios/${id}')) ep = `/api/usuarios/${realUsr.id}`;
      else {
        ep = ep.replace(/\$\{tenantActivo\}/g, 'corr-lv-01')
               .replace(/\$\{batchIdRechazosActivo\}/g, 'batch-test-01')
               .replace(/\$\{formato\}/g, 'csv')
               .replace(/\$\{id\}/g, 'cal-canon-lv-01')
               .replace(/\$\{encodeURIComponent\([^)]+\)\}/g, 'test')
               .replace(/\$\{token \? [^}]+\}/g, '');
      }
      if (ep.startsWith('/api/')) endpointsDetectados.add(ep.split('?')[0]);
    }
    for (const ep of endpointsDetectados) {
      const metodo = (ep.startsWith('/api/auth/login') || ep.startsWith('/api/auth/logout') || ep.startsWith('/api/declaraciones/carga-masiva')) ? 'POST' : 'GET';
      const res = await http(ep, { method: metodo, token: tokenAdmin });
      assert.notStrictEqual(res.status, 404, `Endpoint ${ep} respondió 404`);
    }
    return `${endpointsDetectados.size} endpoints verificados contra el router Express`;
  });

  await ejecutar({
    id: 'PRU-22',
    nombre: 'PRU-22: Matriz transversal completa de los 4 roles institucionales',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-08 / CU-09 Matriz RBAC',
    esperado: 'ADMIN_NUAM, OPERADOR_CORREDORA, OFICIAL_CUMPLIMIENTO y REGULADOR_CMF cumplen privilegios',
  }, async () => {
    const loginCump = await http('/api/auth/login', {
      method: 'POST', ip: '10.0.0.21', json: { email: 'cumplimiento@nuam.exchange', password: 'Nuam2026!' },
    });
    assert.strictEqual(loginCump.status, 200);
    const tokenCump = loginCump.json.data.token;
    assert.strictEqual((await http('/api/auditoria', { token: tokenCump })).status, 200);
    assert.strictEqual((await http('/api/usuarios', { token: tokenCump })).status, 403);

    const loginReg = await http('/api/auth/login', {
      method: 'POST', ip: '10.0.0.22', json: { email: 'regulador@cmfchile.cl', password: 'Nuam2026!' },
    });
    assert.strictEqual(loginReg.status, 200);
    const tokenReg = loginReg.json.data.token;
    assert.strictEqual((await http('/api/auditoria', { token: tokenReg })).status, 200);
    assert.strictEqual((await http('/api/usuarios', { token: tokenReg })).status, 403);
    // Regulador no puede crear ni eliminar declaraciones (Solo Lectura)
    const intentoEscrituraReg = await http('/api/declaraciones', {
      method: 'POST', token: tokenReg, json: { tenant_id: 'corr-lv-01', rut_cliente: '76.123.456-0', nemotecnico: 'CHILE', periodo_fiscal: 2026 },
    });
    assert.strictEqual(intentoEscrituraReg.status, 403);
    return '4 roles institucionales verificados (lectura/escritura/auditoría/usuarios)';
  });

  await ejecutar({
    id: 'PRU-23',
    nombre: 'PRU-23: Descarga autenticada de plantilla Excel y consolidado CSV (Bearer)',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-06 Exportación Consolidada',
    esperado: 'HTTP 200 en plantilla .xlsx y exportación CSV con cabeceras de 8 decimales',
  }, async () => {
    const rPlantilla = await http('/api/declaraciones/plantilla', { token: tokenAdmin });
    assert.strictEqual(rPlantilla.status, 200);
    const rExport = await http('/api/declaraciones/exportar?tenant=corr-lv-01&formato=csv', { token: tokenAdmin });
    assert.strictEqual(rExport.status, 200);
    assert.ok(rExport.text.includes('RUT_CLIENTE'));
    return 'Plantilla oficial (.xlsx) y consolidado (.csv) descargados correctamente';
  });

  await ejecutar({
    id: 'PRU-24',
    nombre: 'PRU-24: Integridad de esquema de datos en respuestas REST',
    categoria: 'Integración Frontend-Backend',
    casoUso: 'Transversal API',
    esperado: 'Estructura JSON canónica en /usuarios, /declaraciones e /instrumentos',
  }, async () => {
    const resUsr = await http('/api/usuarios', { token: tokenAdmin });
    assert.ok('rol' in resUsr.json.data[0] && 'tenant_id' in resUsr.json.data[0]);
    const resDec = await http('/api/declaraciones', { token: tokenAdmin });
    assert.ok('factores' in resDec.json.data[0] && 'suma_factores' in resDec.json.data[0]);
    const resInst = await http('/api/instrumentos', { token: tokenAdmin });
    assert.ok('nemotecnico' in resInst.json.data[0]);
    return 'Contratos JSON validados en los 3 recursos principales';
  });

  await ejecutar({
    id: 'PRU-25',
    nombre: 'PRU-25: Consistencia de catálogo de roles entre frontend e índice backend',
    categoria: 'Integración Frontend-Backend',
    casoUso: 'CU-09 Gestión de Usuarios',
    esperado: 'Los 4 roles canónicos existen en index.html y config/roles.js',
  }, async () => {
    const rolesConfig = require('../src/config/roles').ROLES;
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    for (const rolKey of Object.values(rolesConfig)) {
      assert.ok(indexHtml.includes(rolKey));
    }
    return 'Sincronía 100% de claves RBAC en UI y API';
  });

  await ejecutar({
    id: 'PRU-26',
    nombre: 'PRU-26: Exportación oficial por defecto en formato nativo Microsoft Excel (.xlsx)',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-06 Exportación Consolidada',
    esperado: 'Content-Type spreadsheetml.sheet con libro válido',
  }, async () => {
    const r = await http('/api/declaraciones/exportar', { token: tokenAdmin });
    assert.strictEqual(r.status, 200);
    const ct = r.headers.get('content-type') || '';
    assert.ok(ct.includes('spreadsheetml'));
    return `HTTP 200 | Content-Type=${ct}`;
  });

  await ejecutar({
    id: 'PRU-27',
    nombre: 'PRU-27: Ciclo CRUD completo (Crear, Actualizar y Eliminar declaración)',
    categoria: 'Negocio Tributario',
    casoUso: 'CU-03 / CU-04 Mantenedor CRUD',
    esperado: 'POST 201 -> PUT 200 -> DELETE 200 con auto-resolución de tenant',
  }, async () => {
    const rCrear = await http('/api/declaraciones', {
      method: 'POST',
      token: tokenAdmin,
      json: {
        tenant_id: 'corr-lv-01',
        rut_cliente: '76.123.456-0',
        razon_social: 'Inversiones Los Andes SpA',
        nemotecnico: 'BCI',
        periodo_fiscal: 2026,
        modalidad: 'FACTOR',
        valor_nominal: 1000000,
        no_inscrito: false,
        factores: { f08: 0.8 },
      },
    });
    assert.strictEqual(rCrear.status, 201);
    const id = rCrear.json.data.id;

    const rUpd = await http(`/api/declaraciones/${id}?tenant=corr-lv-01`, {
      method: 'PUT',
      token: tokenAdmin,
      json: { valor_nominal: 2500000, factores: { f08: 0.65, f09: 0.15 } },
    });
    assert.strictEqual(rUpd.status, 200);
    assert.strictEqual(rUpd.json.data.suma_factores, 0.8);

    const rDel = await http(`/api/declaraciones/${id}`, { method: 'DELETE', token: tokenAdmin });
    assert.strictEqual(rDel.status, 200);
    return 'Ciclo POST(201) -> PUT(200) -> DELETE(200) completado y auditado';
  });

  // =========================================================================
  // BLOQUE 3: NUEVAS PRUEBAS EVALUACIÓN 3 (CONVERSOR CONTABLE, BORDE, SEGURIDAD, ESTRÉS)
  // =========================================================================
  await ejecutar({
    id: 'PRU-28',
    nombre: 'PRU-28: Conversor automático Montos ($) -> Factores (8 decimales) vía API',
    categoria: 'Negocio Tributario (Core)',
    casoUso: 'CU-07 Calculadora Montos a Factores',
    esperado: 'Dividendo $250.000.000 genera F08=0.45000000, F13=0.12166667 y suma=0.89666667',
  }, async () => {
    const r = await http('/api/declaraciones/calcular-factores', {
      method: 'POST',
      token: tokenOperador,
      json: {
        montoTotal: 250000000,
        montos: { f08: 112500000, f09: 37500000, f10: 25000000, f11: 12500000, f13: 30416667, f14: 6250000 },
      },
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.data.valida, true);
    assert.strictEqual(r.json.data.factores.f08, 0.45);
    assert.strictEqual(r.json.data.factores.f13, 0.12166667);
    assert.strictEqual(r.json.data.sumaFactoresFormateada, '0.89666667');
    return `F08=${r.json.data.factores.f08.toFixed(8)} | F13=${r.json.data.factores.f13.toFixed(8)} | Suma=${r.json.data.sumaFactoresFormateada}`;
  });

  await ejecutar({
    id: 'PRU-29',
    nombre: 'PRU-29: Persistencia de calificación creada directamente desde montos en pesos ($)',
    categoria: 'Negocio Tributario (Core)',
    casoUso: 'CU-07 Calculadora Montos a Factores',
    esperado: 'HTTP 201 guardando factores a 8 decimales y trazabilidad montos_origen',
  }, async () => {
    const r = await http('/api/declaraciones', {
      method: 'POST',
      token: tokenOperador,
      json: {
        rut_cliente: '88.999.000-7',
        razon_social: 'Fondo Mutuo Andino Serie A',
        nemotecnico: 'LTM',
        periodo_fiscal: 2026,
        modalidad: 'MONTO',
        valor_nominal: 80000000,
        montos: { f08: 20000000, f09: 10000000, f13: 5000000 },
      },
    });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.json.data.factores.f08, 0.25);
    assert.strictEqual(r.json.data.factores.f09, 0.125);
    assert.strictEqual(r.json.data.factores.f13, 0.0625);
    assert.strictEqual(r.json.data.montos_origen.f08, 20000000);
    return `Persistido ID=${r.json.data.id.slice(0, 8)}... con suma=${r.json.data.suma_factores.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-30',
    nombre: 'PRU-30: Carga masiva CSV por columnas de montos en pesos (m08..m19)',
    categoria: 'Negocio Tributario (Core)',
    casoUso: 'CU-05 Carga Masiva',
    esperado: 'Conversión masiva automática de m08..m19 a factores f08..f19 con 8 decimales',
  }, async () => {
    const csvMontos = [
      'rut_cliente,razon_social,nemotecnico,periodo_fiscal,modalidad,valor_nominal,m08,m09,m10',
      '11.222.333-9,"Empresas Delta S.A.",IPSA,2026,MONTO,100000000,40000000,25000000,12500000',
    ].join('\r\n');
    const form = new FormData();
    form.append('archivo', new Blob([csvMontos], { type: 'text/csv' }), 'montos_sii.csv');
    const r = await http('/api/declaraciones/carga-masiva', { method: 'POST', token: tokenOperador, form });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.data.insertados, 1);

    const lista = await http('/api/declaraciones?q=11.222.333-9', { token: tokenOperador });
    const item = lista.json.data.find((x) => x.nemotecnico === 'IPSA');
    assert.strictEqual(item.suma_factores, 0.775);
    return `Insertado desde montos CSV -> suma_factores=${item.suma_factores.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-31',
    nombre: 'PRU-31: Catálogo normativo SII 3FN expone los 12 factores oficiales (F08 a F19)',
    categoria: 'Arquitectura & BD 3FN',
    casoUso: 'CU-07 Calculadora Montos a Factores',
    esperado: '12 definiciones tributarias oficiales (DJ 1948 / DJ 1922) desde tabla 3FN',
  }, async () => {
    const r = await http('/api/declaraciones/glosario-factores');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.data.length, 12);
    assert.strictEqual(r.json.data[0].codigo, 'f08');
    assert.strictEqual(r.json.data[11].codigo, 'f19');
    return '12 columnas SII (F08..F19) documentadas con fórmulas y sustento legal';
  });

  // --- CASOS DE BORDE MATEMÁTICO Y DE DOMINIO ---
  await ejecutar({
    id: 'PRU-32',
    nombre: 'PRU-32: [BORDE] Suma exacta al 8vo decimal (1.00000000) es ACEPTADA',
    categoria: 'Casos de Borde',
    casoUso: 'CU-03 / CU-07 Validación Fiscal',
    esperado: '0.33333333 + 0.33333333 + 0.33333334 = 1.00000000 -> valida=true',
  }, () => {
    const r = tributarioService.validarReglaFiscal({ f08: 0.33333333, f09: 0.33333333, f10: 0.33333334 });
    assert.strictEqual(r.valida, true);
    assert.strictEqual(r.sumaTotal, 1.0);
    return `Aceptado en frontera superior exacta: ${r.sumaTotal.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-33',
    nombre: 'PRU-33: [BORDE] Exceso mínimo de +0.00000001 (1.00000001) es RECHAZADO',
    categoria: 'Casos de Borde',
    casoUso: 'CU-03 / CU-07 Validación Fiscal',
    esperado: '0.50000000 + 0.50000001 = 1.00000001 -> valida=false',
  }, () => {
    const r = tributarioService.validarReglaFiscal({ f08: 0.50000000, f09: 0.50000001 });
    assert.strictEqual(r.valida, false);
    assert.strictEqual(r.sumaTotal, 1.00000001);
    return `Rechazado al superar por 1e-8: suma=${r.sumaTotal.toFixed(8)}`;
  });

  await ejecutar({
    id: 'PRU-34',
    nombre: 'PRU-34: [BORDE] Frontera inferior cero (0.00000000) válida y bloqueo de división por $0',
    categoria: 'Casos de Borde',
    casoUso: 'CU-07 Calculadora Montos a Factores',
    esperado: 'Suma 0.00000000 aceptada; montoTotal=0 rechazado con HTTP 400 MONTO_TOTAL_INVALIDO',
  }, async () => {
    const rCero = tributarioService.validarReglaFiscal({});
    assert.strictEqual(rCero.valida, true);
    assert.strictEqual(rCero.sumaTotal, 0);

    const rDivCero = await http('/api/declaraciones/calcular-factores', {
      method: 'POST',
      token: tokenOperador,
      json: { montoTotal: 0, montos: { f08: 1000 } },
    });
    assert.strictEqual(rDivCero.status, 400);
    assert.strictEqual(rDivCero.json.error.code, 'MONTO_TOTAL_INVALIDO');
    return 'Suma 0.00000000 válida y división por $0 interceptada con HTTP 400';
  });

  await ejecutar({
    id: 'PRU-35',
    nombre: 'PRU-35: [BORDE] Evaluación de residuo en tercios periódicos (1/3 + 1/3 + 1/3)',
    categoria: 'Casos de Borde',
    casoUso: 'CU-07 Calculadora Montos a Factores',
    esperado: 'Suma exacta 1.00000000 por método del resto mayor (antes 0.99999999 con redondeo independiente)',
  }, () => {
    const calc = tributarioService.calcularFactoresDesdeMontos({
      montoTotal: 300000000,
      montos: { f08: 100000000, f09: 100000000, f10: 100000000 },
    });
    assert.strictEqual(calc.valida, true);
    assert.strictEqual(calc.sumaFactores, 1);
    assert.strictEqual(calc.factores.f08, 0.33333334);
    assert.strictEqual(calc.factores.f09, 0.33333333);
    assert.strictEqual(calc.factores.f10, 0.33333333);
    metricasEspeciales.residuoTerciosPeriodicos = {
      esperadoContinuo: '1.00000000',
      obtenidoPuntoFijo8Dec: calc.sumaFactoresFormateada,
      diferenciaAbsoluta: '0.00000000',
      metodo: 'Resto mayor (Hamilton): la unidad de 1e-8 faltante se asigna al factor con mayor resto',
    };
    return `Suma=${calc.sumaFactoresFormateada} exacta | F08=0.33333334, F09=F10=0.33333333 (resto mayor)`;
  });

  // --- SEGURIDAD AVANZADA Y VERIFICACIÓN DE CUENTA POR TOKEN EMAIL ---
  await ejecutar({
    id: 'PRU-36',
    nombre: 'PRU-36: Ciclo completo de Registro de Cuenta y Activación por Token Email (OTP 6 dígitos)',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01B Registro con Validación Email',
    esperado: 'Registro 201 -> Login 403 -> OTP 200 sin sesión -> Login 403 pendiente -> Aprobación admin 200 -> Login 200',
  }, async () => {
    const emailNuevo = 'javiera.operadora@larrainvial.cl';
    const reg = await http('/api/auth/registro', {
      method: 'POST',
      ip: '10.0.0.50',
      json: {
        nombre: 'Javiera Sepúlveda',
        email: emailNuevo,
        password: 'NuamUser2026!',
        tenant_id: 'corr-lv-01',
      },
    });
    assert.strictEqual(reg.status, 201);
    assert.strictEqual(reg.json.data.requiereVerificacion, true);

    // Intentar login antes de validar el código enviado por correo -> debe ser rechazado con 403
    const loginAntes = await http('/api/auth/login', {
      method: 'POST',
      ip: '10.0.0.50',
      json: { email: emailNuevo, password: 'NuamUser2026!' },
    });
    assert.strictEqual(loginAntes.status, 403);
    assert.strictEqual(loginAntes.json.error.code, 'EMAIL_NO_VERIFICADO');

    // Consultar bandeja institucional y activar cuenta con el código de 6 dígitos
    const bandeja = await http(`/api/auth/bandeja-demo?email=${encodeURIComponent(emailNuevo)}`);
    assert.strictEqual(bandeja.status, 200);
    const codigoOtp = bandeja.json.data.codigo;
    assert.strictEqual(codigoOtp.length, 6);

    const verif = await http('/api/auth/verificar-email', {
      method: 'POST',
      ip: '10.0.0.50',
      json: { email: emailNuevo, codigo: codigoOtp },
    });
    assert.strictEqual(verif.status, 200);
    assert.strictEqual(verif.json.data.verificado, true);
    assert.strictEqual(verif.json.data.pendienteAprobacion, true);
    assert.ok(!verif.json.data.token, 'Verificar el correo no debe entregar sesión');

    // Correo verificado, pero la corredora elegida debe confirmarla un administrador
    const loginPendiente = await http('/api/auth/login', {
      method: 'POST',
      ip: '10.0.0.50',
      json: { email: emailNuevo, password: 'NuamUser2026!' },
    });
    assert.strictEqual(loginPendiente.status, 403);
    assert.strictEqual(loginPendiente.json.error.code, 'CUENTA_PENDIENTE_APROBACION');

    // Un operador no puede aprobar cuentas; el administrador sí
    const idNuevo = verif.json.data.usuario.id;
    const aprobOperador = await http(`/api/usuarios/${idNuevo}`, { method: 'PUT', token: tokenOperador, json: { activo: true } });
    assert.strictEqual(aprobOperador.status, 403);
    const aprob = await http(`/api/usuarios/${idNuevo}`, { method: 'PUT', token: tokenAdmin, json: { activo: true } });
    assert.strictEqual(aprob.status, 200);
    assert.strictEqual(aprob.json.data.estado, 'ACTIVO');

    const loginDespues = await http('/api/auth/login', {
      method: 'POST',
      ip: '10.0.0.50',
      json: { email: emailNuevo, password: 'NuamUser2026!' },
    });
    assert.strictEqual(loginDespues.status, 200);
    return `Registro -> 403 sin validar -> OTP #${bandeja.json.data.tokenIdCorrelativo} válido -> 403 pendiente -> aprobada por ADMIN -> Login 200`;
  });

  await ejecutar({
    id: 'PRU-37',
    nombre: 'PRU-37: Rechazo de código OTP inválido y política de contraseñas débiles',
    categoria: 'Seguridad & RBAC',
    casoUso: 'CU-01B Registro con Validación Email',
    esperado: 'HTTP 400 PASSWORD_DEBIL y HTTP 400 TOKEN_INVALIDO ante código falso',
  }, async () => {
    const passDebil = await http('/api/auth/registro', {
      method: 'POST',
      json: { nombre: 'Usuario Test', email: 'debil@test.cl', password: '123', tenant_id: 'corr-lv-01' },
    });
    assert.strictEqual(passDebil.status, 400);
    assert.strictEqual(passDebil.json.error.code, 'PASSWORD_DEBIL');

    const reg2 = await http('/api/auth/registro', {
      method: 'POST',
      json: { nombre: 'Operador Dos', email: 'op2@banchile.cl', password: 'NuamUser2026!', tenant_id: 'corr-bc-02' },
    });
    assert.strictEqual(reg2.status, 201);

    const otpFalso = await http('/api/auth/verificar-email', {
      method: 'POST',
      json: { email: 'op2@banchile.cl', codigo: '000000' },
    });
    assert.strictEqual(otpFalso.status, 400);
    assert.strictEqual(otpFalso.json.error.code, 'TOKEN_INVALIDO');

    // Blindaje anti-bypass: cuenta ya verificada no puede reemitir JWT vía verificar-email
    const bypassAdmin = await http('/api/auth/verificar-email', {
      method: 'POST',
      json: { email: 'admin@nuam.exchange', codigo: '123456' },
    });
    assert.strictEqual(bypassAdmin.status, 400);
    assert.strictEqual(bypassAdmin.json.error.code, 'CUENTA_YA_VERIFICADA');
    return 'Contraseña fuerte, rechazo de OTP falso (timingSafeEqual) y bloqueo anti-bypass (400) verificados';
  });

  await ejecutar({
    id: 'PRU-38',
    nombre: 'PRU-38: Escudo WAF bloquea ataques de SQL Injection y Cross-Site Scripting (XSS)',
    categoria: 'Seguridad OWASP',
    casoUso: 'Transversal Seguridad',
    esperado: 'HTTP 400 ENTRADA_MALICIOSA_BLOQUEADA + cabeceras CSP/X-Frame-Options presentes',
  }, async () => {
    const sqli = await http(`/api/declaraciones?q=${encodeURIComponent("' OR 1=1 UNION SELECT * FROM usuarios --")}`, {
      token: tokenOperador,
    });
    assert.strictEqual(sqli.status, 400);
    assert.strictEqual(sqli.json.error.code, 'ENTRADA_MALICIOSA_BLOQUEADA');

    const xss = await http('/api/declaraciones', {
      method: 'POST',
      token: tokenOperador,
      json: {
        rut_cliente: '76.123.456-0',
        razon_social: '<script>alert("xss")</script>',
        nemotecnico: 'CHILE',
        periodo_fiscal: 2026,
      },
    });
    assert.strictEqual(xss.status, 400);
    assert.strictEqual(xss.json.error.code, 'ENTRADA_MALICIOSA_BLOQUEADA');
    assert.ok((sqli.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    return 'Payloads SQLi (UNION SELECT) y XSS (<script>) neutralizados con HTTP 400 + evento WAF auditado';
  });

  await ejecutar({
    id: 'PRU-39',
    nombre: 'PRU-39: Protección Anti-Inundación / DoS por ventana deslizante (HTTP 429)',
    categoria: 'Seguridad OWASP',
    casoUso: 'Transversal Seguridad',
    esperado: 'Al superar umbral por IP devuelve HTTP 429 FLOOD_PROTECTION_TRIGGERED + Retry-After',
  }, async () => {
    const ipAtacante = '203.0.113.99';
    const hdrs = { 'x-test-rate-limit': '5' };
    for (let i = 0; i < 5; i++) {
      const okRes = await http('/api/health', { ip: ipAtacante, extraHeaders: hdrs });
      assert.strictEqual(okRes.status, 200);
    }
    const floodRes = await http('/api/health', { ip: ipAtacante, extraHeaders: hdrs });
    assert.strictEqual(floodRes.status, 429);
    assert.strictEqual(floodRes.json.error.code, 'FLOOD_PROTECTION_TRIGGERED');
    assert.ok(floodRes.headers.get('retry-after'));
    return `Petición #6 en ráfaga bloqueada con HTTP 429 y Retry-After=${floodRes.headers.get('retry-after')}s`;
  });

  await ejecutar({
    id: 'PRU-40',
    nombre: 'PRU-40: Verificación de Esquema 3FN, Índices B-Tree y Cadena Criptográfica SHA-256',
    categoria: 'Arquitectura & BD 3FN',
    casoUso: 'CU-08 / CU-10 Integridad Estructural',
    esperado: '8 tablas de negocio en 3FN, >= 9 índices B-Tree, vista analítica y cadena SHA-256 íntegra',
  }, async () => {
    const arqAnonimo = await http('/api/health/arquitectura');
    assert.strictEqual(arqAnonimo.status, 401);
    const arq = await http('/api/health/arquitectura', { token: tokenAdmin });
    assert.strictEqual(arq.status, 200);
    assert.ok(arq.json.data.tablas.length >= 8);
    assert.ok(arq.json.data.indices.length >= 9);
    assert.ok(arq.json.data.vistas.includes('vw_resumen_cartera_corredora'));

    const intSha = await http('/api/auditoria/integridad', { token: tokenAdmin });
    assert.strictEqual(intSha.status, 200);
    assert.strictEqual(intSha.json.data.integra, true);
    assert.ok(intSha.json.data.eventosVerificados > 0);

    // Operador no puede alterar el catálogo de Bolsa Central (HTTP 403)
    const modBolsa = await http('/api/instrumentos', {
      method: 'POST',
      token: tokenOperador,
      json: { nemotecnico: 'FAKE', razon_social: 'Intruso', mercado: 'Acciones' },
    });
    assert.strictEqual(modBolsa.status, 403);
    return `${arq.json.data.tablas.length} tablas 3FN | ${arq.json.data.indices.length} índices | ${intSha.json.data.eventosVerificados} hashes SHA-256 íntegros`;
  });

  // --- PRUEBAS DE ESTRÉS Y RENDIMIENTO ---
  await ejecutar({
    id: 'PRU-41',
    nombre: 'PRU-41: [ESTRÉS VOLUMEN] Ingesta masiva transaccional de 500 declaraciones bajo SLA (< 3000 ms)',
    categoria: 'Estrés & Concurrencia',
    casoUso: 'CU-05 Carga Masiva de Alto Volumen',
    esperado: '500 registros procesados atómicamente en < 3000 ms sin errores ni bloqueos SQLite',
  }, async () => {
    const lineas = ['rut_cliente,razon_social,nemotecnico,periodo_fiscal,modalidad,valor_nominal,m08,m09,m13'];
    for (let i = 1; i <= 500; i++) {
      const rut = generarRutValido(i);
      lineas.push(`${rut},"Inversionista Institucional #${i}",CHILE,2026,MONTO,100000000,45000000,20000000,12000000`);
    }
    const bufferCsv = Buffer.from(lineas.join('\r\n'), 'utf-8');

    const t0 = performance.now();
    const res = tributarioService.procesarCargaMasiva('corr-cc-03', bufferCsv, 'estres_500.csv', USUARIO_QA, '127.0.0.1');
    const ms = Number((performance.now() - t0).toFixed(2));

    assert.strictEqual(res.totalLeidos, 500);
    assert.strictEqual(res.insertados, 500);
    assert.strictEqual(res.rechazados, 0);
    assert.ok(ms < 3000, `El procesamiento tardó ${ms} ms, superando el SLA de 3000 ms`);

    metricasEspeciales.estresIngesta500 = {
      filasProcesadas: 500,
      tiempoTotalMs: ms,
      throughputFilasPorSegundo: Math.round((500 / ms) * 1000),
      slaMaximoMs: 3000,
    };
    return `500 declaraciones convertidas e insertadas en ${ms} ms (${metricasEspeciales.estresIngesta500.throughputFilasPorSegundo} filas/s)`;
  });

  await ejecutar({
    id: 'PRU-42',
    nombre: 'PRU-42: [ESTRÉS CONCURRENCIA] Ráfaga simultánea de 60 peticiones HTTP multi-tenant',
    categoria: 'Estrés & Concurrencia',
    casoUso: 'CU-02 / CU-07 Concurrencia B2B',
    esperado: '60/60 respuestas HTTP 200 sin pérdida de paquetes y latencia p95 < 3000 ms',
  }, async () => {
    const promesas = [];
    const latencias = [];

    for (let i = 0; i < 60; i++) {
      const ruta = i % 3 === 0
        ? '/api/declaraciones?tenant=corr-cc-03&q=Inversionista'
        : i % 3 === 1
          ? '/api/declaraciones/glosario-factores'
          : '/api/health';
      promesas.push((async () => {
        const inicioReq = performance.now();
        const r = await http(ruta, { token: tokenAdmin, ip: `10.20.0.${(i % 20) + 1}` });
        latencias.push(Number((performance.now() - inicioReq).toFixed(2)));
        return r.status;
      })());
    }

    const t0 = performance.now();
    const codigos = await Promise.all(promesas);
    const totalRafagaMs = Number((performance.now() - t0).toFixed(2));

    assert.ok(codigos.every((c) => c === 200), 'Alguna petición concurrente falló');
    latencias.sort((a, b) => a - b);
    const p50 = latencias[Math.floor(latencias.length * 0.50)];
    const p95 = latencias[Math.floor(latencias.length * 0.95)];
    const max = latencias[latencias.length - 1];
    assert.ok(p95 < 3000, `Latencia p95 (${p95} ms) excedió SLA`);

    metricasEspeciales.estresConcurrencia60 = {
      peticionesSimultaneas: 60,
      tasaExitoPorcentaje: 100,
      tiempoTotalRafagaMs: totalRafagaMs,
      latenciaP50Ms: p50,
      latenciaP95Ms: p95,
      latenciaMaxMs: max,
    };
    return `60/60 HTTP 200 en ${totalRafagaMs} ms | p50=${p50} ms | p95=${p95} ms | max=${max} ms`;
  });

  // --- HALLAZGOS DE AUDITORÍA DE SEGURIDAD Y LÓGICA (corregidos) ---
  const { getClientIp } = require('../src/utils/ip');
  const { execFileSync } = require('child_process');
  const rutValido = (cuerpo) => `${formatearRut(cuerpo + digitoVerificador(cuerpo))}`;

  await ejecutar({
    id: 'PRU-43',
    nombre: 'PRU-43: [AUDITORÍA] Producción no arranca con la clave JWT de ejemplo',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'CU-01 Autenticación',
    esperado: 'NODE_ENV=production sin JWT_SECRET propio -> error al iniciar; con clave de 96 hex -> inicia',
  }, () => {
    const cargarConfig = (envExtra) => {
      const env = { ...process.env, ...envExtra };
      if (!('JWT_SECRET' in envExtra)) delete env.JWT_SECRET;
      return execFileSync(process.execPath, ['-e', "require('./src/config/auth'); console.log('OK')"], {
        cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'],
      }).toString().trim();
    };
    assert.throws(() => cargarConfig({ NODE_ENV: 'production' }), /JWT_SECRET/);
    assert.throws(() => cargarConfig({ NODE_ENV: 'production', JWT_SECRET: 'cambiar-este-secreto-en-produccion-nuam' }), /JWT_SECRET/);
    assert.strictEqual(cargarConfig({ NODE_ENV: 'production', JWT_SECRET: 'a1'.repeat(48) }), 'OK');
    return 'Sin clave o con la clave pública del repositorio: el servidor se niega a iniciar (no se pueden falsificar JWT de admin)';
  });

  await ejecutar({
    id: 'PRU-44',
    nombre: 'PRU-44: [AUDITORÍA] IP real no falsificable con X-Forwarded-For',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'Transversal Anti-DoS / Auditoría',
    esperado: 'Se usa la IP agregada por Nginx (último salto), no la que escribe el cliente',
  }, () => {
    const req = (headers) => ({ headers, socket: { remoteAddress: '127.0.0.1' } });
    // El atacante envía "1.1.1.1"; Nginx agrega la IP real al final.
    assert.strictEqual(getClientIp(req({ 'x-forwarded-for': '1.1.1.1, 200.54.10.7' })), '200.54.10.7');
    assert.strictEqual(getClientIp(req({ 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '200.54.10.7' })), '200.54.10.7');
    const previo = process.env.TRUST_PROXY_HOPS;
    process.env.TRUST_PROXY_HOPS = '0';
    assert.strictEqual(getClientIp(req({ 'x-forwarded-for': '1.1.1.1' })), '127.0.0.1');
    if (previo === undefined) delete process.env.TRUST_PROXY_HOPS; else process.env.TRUST_PROXY_HOPS = previo;
    return 'X-Forwarded-For "1.1.1.1, 200.54.10.7" -> 200.54.10.7 | CF-Connecting-IP ignorada | sin proxy -> IP del socket';
  });

  await ejecutar({
    id: 'PRU-45',
    nombre: 'PRU-45: [AUDITORÍA] Montos en formato chileno (punto de miles) en carga masiva',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'CU-05 Carga Masiva',
    esperado: '"500.000" = 500000 (antes 500) y factores correctos en la fila cargada',
  }, () => {
    assert.strictEqual(tributarioService.parsearMonto('500.000'), 500000);
    assert.strictEqual(tributarioService.parsearMonto('1.234.567,89'), 1234567.89);
    assert.strictEqual(tributarioService.parsearMonto('$ 250.000.000'), 250000000);
    assert.strictEqual(tributarioService.parsearNumero('0.12345678'), 0.12345678);
    const rut = rutValido('77123456');
    const csv = `rut_cliente,razon_social,nemotecnico,periodo_fiscal,modalidad,valor_nominal,m08,m09\n${rut},Montos Chilenos SpA,CHILE,2026,MONTO,"500.000","225.000","125.000"\n`;
    const r = tributarioService.procesarCargaMasiva('corr-lv-01', Buffer.from(csv), 'montos.csv', USUARIO_QA, '127.0.0.1');
    assert.strictEqual(r.rechazados, 0, JSON.stringify(r.rechazadosList));
    const fila = tributarioService.obtenerCalificaciones('corr-lv-01').find((c) => c.rut_cliente === rut);
    assert.strictEqual(Number(fila.valor_nominal), 500000);
    assert.strictEqual(Number(fila.factores.f08), 0.45);
    assert.strictEqual(Number(fila.factores.f09), 0.25);
    return 'Valor nominal "500.000" -> $500.000 | F08=0.45000000, F09=0.25000000';
  });

  await ejecutar({
    id: 'PRU-46',
    nombre: 'PRU-46: [AUDITORÍA] Montos que cuadran exactos no se rechazan por redondeo',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'CU-07 Calculadora Montos a Factores',
    esperado: '199.999.998 + 1 + 1 de 200.000.000 -> válida con suma 1.00000000 (antes 1.00000001, rechazada)',
  }, () => {
    const calc = tributarioService.calcularFactoresDesdeMontos({
      montoTotal: 200000000,
      montos: { f08: 199999998, f09: 1, f10: 1 },
    });
    assert.strictEqual(calc.valida, true);
    assert.strictEqual(calc.sumaFactoresFormateada, '1.00000000');
    const ejemplo = tributarioService.calcularFactoresDesdeMontos({
      montoTotal: 250000000,
      montos: { f08: 112500000, f09: 62500000, f10: 24166667, f12: 25000000 },
    });
    assert.strictEqual(ejemplo.sumaFactoresFormateada, '0.89666667');
    return `Suma=${calc.sumaFactoresFormateada} válida | ejemplo DJ1948 $250M sin cambios (0.89666667)`;
  });

  await ejecutar({
    id: 'PRU-47',
    nombre: 'PRU-47: [AUDITORÍA] Exportación sin inyección de fórmulas y rechazos aislados por corredora',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'CU-05 / CU-06 Carga y Exportación',
    esperado: 'Razón social "=1+1" exportada como texto; operador de otra corredora recibe 404 en rechazos ajenos',
  }, async () => {
    const rut = rutValido('77654321');
    const csv = `rut_cliente,razon_social,nemotecnico,periodo_fiscal,f08\n${rut},=1+1,CHILE,2026,0.5\n11.111.111-2,Fila Mala,CHILE,2026,0.5\n`;
    const r = tributarioService.procesarCargaMasiva('corr-lv-01', Buffer.from(csv), 'formula.csv', USUARIO_QA, '127.0.0.1');
    assert.strictEqual(r.rechazados, 1);
    const exp = await http('/api/declaraciones/exportar?tenant=corr-lv-01&formato=csv', { token: tokenAdmin });
    assert.ok(exp.text.includes(`"'=1+1"`), 'La fórmula debe quedar neutralizada con apóstrofo');
    assert.ok(!/,=1\+1/.test(exp.text));
    const ajeno = await http(`/api/declaraciones/carga-masiva/rechazos/${r.batchId}`, { token: tokenOperador });
    assert.strictEqual(ajeno.status, 404);
    const propio = await http(`/api/declaraciones/carga-masiva/rechazos/${r.batchId}`, { token: tokenAdmin });
    assert.strictEqual(propio.status, 200);
    assert.ok(propio.text.includes('"11.111.111-2"'));
    return 'Fórmula exportada como texto (\'=1+1) | rechazos de LarraínVial: operador Banchile 404, admin 200';
  });

  await ejecutar({
    id: 'PRU-48',
    nombre: 'PRU-48: [AUDITORÍA] Token en la URL rechazado y endpoint de arquitectura privado',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'Transversal API',
    esperado: '?token= -> 401 | /health/arquitectura: anónimo 401, operador 403, admin 200',
  }, async () => {
    assert.strictEqual((await http(`/api/declaraciones/plantilla?token=${tokenAdmin}`)).status, 401);
    assert.strictEqual((await http('/api/health/arquitectura')).status, 401);
    assert.strictEqual((await http('/api/health/arquitectura', { token: tokenOperador })).status, 403);
    assert.strictEqual((await http('/api/health/arquitectura', { token: tokenAdmin })).status, 200);
    return 'Token solo por cabecera/cookie HttpOnly | esquema y carteras visibles solo con audit:view';
  });

  await ejecutar({
    id: 'PRU-49',
    nombre: 'PRU-49: [AUDITORÍA] Interfaz sin XSS almacenado ni contraseñas incrustadas',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'CU-02 / CU-09 Interfaz',
    esperado: 'escapeHtml neutraliza HTML; tabla escapa razón social; app.js no contiene contraseñas',
  }, () => {
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const ini = appJs.indexOf('function escapeHtml');
    const escapeHtml = new Function(`${appJs.slice(ini, appJs.indexOf('\n}\n', ini) + 3)}; return escapeHtml;`)();
    const ataque = '<img src=x onerror=alert(document.cookie)>';
    assert.strictEqual(escapeHtml(ataque), '&lt;img src=x onerror=alert(document.cookie)&gt;');
    assert.ok(appJs.includes("escapeHtml(c.razon_social || 'Cliente Inversionista')"));
    assert.ok(!appJs.includes('${c.razon_social'), 'Razón social insertada sin escapar');
    assert.ok(!appJs.includes('Nuam2026!'), 'Contraseña incrustada en el frontend');
    return 'Payload <img onerror> renderizado como texto | 0 contraseñas en el código público';
  });

  await ejecutar({
    id: 'PRU-50',
    nombre: 'PRU-50: [AUDITORÍA] Política de contraseña fuerte también al crear cuentas desde administración',
    categoria: 'Hallazgos de Auditoría',
    casoUso: 'CU-09 Gestión de Usuarios',
    esperado: 'POST /api/usuarios con contraseña "123" -> 400 PASSWORD_DEBIL',
  }, async () => {
    const r = await http('/api/usuarios', {
      method: 'POST',
      token: tokenAdmin,
      json: { nombre: 'Clave Débil', email: 'debil.admin@nuam.exchange', password: '123', rol: 'OPERADOR_CORREDORA', tenant_id: 'corr-lv-01' },
    });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.error.code, 'PASSWORD_DEBIL');
    return 'Cuenta con clave débil rechazada (400 PASSWORD_DEBIL)';
  });

  // Exportar evidencia estructurada hacia carpeta eva3 si existe
  const eva3Dir = path.resolve(__dirname, '..', '..', 'eva3');
  if (fs.existsSync(eva3Dir)) {
    const reporteJson = {
      proyecto: 'nuam exchange - Mantenedor de Calificaciones Tributarias y Carga Masiva',
      equipo: 'RedTech (César Ángel Contreras Noriega & Javiera Sepúlveda)',
      evaluacion: 'Evaluación 3 - Unidad 3 (Implementación de la Solución)',
      fechaEjecucion: inicioSuite,
      entorno: {
        nodeVersion: process.version,
        plataforma: `${os.platform()} ${os.arch()}`,
        motorBD: 'SQLite 3 (WAL + Foreign Keys ON + 8-decimal NUMERIC)',
      },
      resumen: {
        totalPruebas: aprobadas + fallidas,
        aprobadas,
        fallidas,
        tasaAprobacion: `${((aprobadas / (aprobadas + fallidas)) * 100).toFixed(2)}%`,
      },
      metricasEspeciales,
      resultados: bitacoraResultados,
    };
    fs.writeFileSync(
      path.join(eva3Dir, 'REPORTE_EJECUCION_PRUEBAS_EVA3.json'),
      JSON.stringify(reporteJson, null, 2),
      'utf8'
    );
  }

  console.log('\n  Liberando recursos de prueba...');
  server.close();
  closeDb();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch { /* limpieza best-effort */ }

  console.log(`\n================================================================================`);
  console.log(` RESULTADO FINAL PROTOCOLO QA: ${aprobadas} Aprobadas | ${fallidas} Fallidas (Total: ${aprobadas + fallidas})`);
  console.log(`================================================================================\n`);

  process.exit(fallidas > 0 ? 1 : 0);
})();
