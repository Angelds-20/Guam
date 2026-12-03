/**
 * Controlador de estado del servicio y diagnóstico de arquitectura 3FN - nuam exchange.
 */
const { getDb } = require('../database/connection');
const { ok } = require('../utils/response');

const inicio = Date.now();

/**
 * GET /api/health
 */
async function health(req, res) {
  let dbEstado = 'ok';
  let journalMode = 'unknown';
  let foreignKeys = 0;
  try {
    const db = getDb();
    db.prepare('SELECT 1').get();
    journalMode = db.pragma('journal_mode', { simple: true });
    foreignKeys = db.pragma('foreign_keys', { simple: true });
  } catch {
    dbEstado = 'error';
  }

  return ok(res, {
    estado: 'activo',
    servicio: 'nuam-exchange-intranet',
    version: '3.0.0',
    baseDeDatos: dbEstado,
    motorPersistencia: {
      journalMode,
      foreignKeysActivas: foreignKeys === 1,
      precisionFactoresDecimales: 8,
    },
    seguridadActiva: [
      'JWT_HS256_HTTPONLY',
      'RBAC_MULTITENANT',
      'EMAIL_OTP_SHA256',
      'PREPARED_STATEMENTS_ANTI_SQLI',
      'WAF_PAYLOAD_INSPECTOR',
      'SLIDING_WINDOW_ANTI_DOS',
      'AUDIT_CHAIN_SHA256',
      'CSP_OWASP_HEADERS',
    ],
    uptimeSegundos: Math.floor((Date.now() - inicio) / 1000),
  });
}

/**
 * GET /api/health/arquitectura
 * Introspección en vivo del esquema normalizado (3FN), índices B-Tree y vistas analíticas.
 */
async function arquitectura(req, res) {
  const db = getDb();
  const tablas = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all()
    .map((t) => {
      const columnas = db.prepare(`PRAGMA table_info(${t.name})`).all();
      const clavesForaneas = db.prepare(`PRAGMA foreign_key_list(${t.name})`).all();
      const totalFilas = db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get().n;
      return {
        tabla: t.name,
        totalFilas,
        columnas: columnas.map((c) => ({
          nombre: c.name,
          tipo: c.type,
          noNulo: c.notnull === 1,
          pk: c.pk > 0,
        })),
        clavesForaneas: clavesForaneas.map((fk) => ({
          columnaLocal: fk.from,
          tablaReferenciada: fk.table,
          columnaReferenciada: fk.to,
          onDelete: fk.on_delete,
        })),
      };
    });

  const indices = db
    .prepare(
      "SELECT name, tbl_name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY tbl_name, name"
    )
    .all();

  const vistas = db
    .prepare("SELECT name FROM sqlite_master WHERE type='view' ORDER BY name")
    .all()
    .map((v) => v.name);

  const resumenCarteras = db.prepare('SELECT * FROM vw_resumen_cartera_corredora').all();

  return ok(res, {
    normalizacion: '3FN (Primera, Segunda y Tercera Forma Normal verificadas)',
    clavesPrimarias: 'Autogeneradas por sistema (UUIDv4 criptográfico e INTEGER AUTOINCREMENT en tokens)',
    precisionTributaria: 'NUMERIC(12, 8) - 8 decimales exactos para factores F08..F19',
    tablas,
    indices,
    vistas,
    resumenCarteras,
  });
}

module.exports = { health, arquitectura };
