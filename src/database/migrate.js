/**
 * Migración evolutiva e idempotente del esquema SQLite vía PRAGMA user_version.
 *
 * Estrategia:
 *  - Migración idempotente de columnas para bases de datos preexistentes:
 *    - usuarios: password_hash, rol, permissions, activo, email_verificado
 *    - calificaciones_tributarias: montos_origen_json
 *    - auditoria_eventos: hash_integridad
 *  - v0 -> v1: depuración controlada del modelo heredado inicial.
 *  - v1 -> v2: activación de tablas/vistas Eva 3 (verificación por token email,
 *    catálogo SII F08..F19, cadena SHA-256 de auditoría e índices B-Tree).
 */
const { getDb } = require('./connection');

function tieneColumna(db, tabla, columna) {
  const cols = db.prepare(`PRAGMA table_info(${tabla})`).all();
  return cols.some((c) => c.name === columna);
}

function migrarColumnas(db) {
  const adiciones = [
    { tabla: 'usuarios', columna: 'password_hash', ddl: 'TEXT' },
    { tabla: 'usuarios', columna: 'rol', ddl: "VARCHAR(30) DEFAULT 'OPERADOR_CORREDORA'" },
    { tabla: 'usuarios', columna: 'permissions', ddl: "TEXT NOT NULL DEFAULT '[]'" },
    { tabla: 'usuarios', columna: 'activo', ddl: 'INTEGER NOT NULL DEFAULT 1' },
    { tabla: 'usuarios', columna: 'email_verificado', ddl: 'INTEGER NOT NULL DEFAULT 1' },
    { tabla: 'calificaciones_tributarias', columna: 'montos_origen_json', ddl: 'TEXT' },
    { tabla: 'auditoria_eventos', columna: 'hash_integridad', ddl: 'VARCHAR(64)' },
  ];

  for (const item of adiciones) {
    if (!tieneColumna(db, item.tabla, item.columna)) {
      db.exec(`ALTER TABLE ${item.tabla} ADD COLUMN ${item.columna} ${item.ddl}`);
    }
  }
}

function limpiarLegado(db) {
  const migrarTx = db.transaction(() => {
    db.prepare('DELETE FROM factores_detalle').run();
    db.prepare('DELETE FROM calificaciones_tributarias').run();
    db.prepare('DELETE FROM usuarios').run();
    db.prepare('DELETE FROM auditoria_eventos').run();
    db.prepare('PRAGMA user_version = 1').run();
  });
  migrarTx();
}

function migrarV2(db) {
  db.exec('PRAGMA user_version = 2');
  db.pragma('optimize');
}

function migrar() {
  const db = getDb();
  const { user_version: version } = db.prepare('PRAGMA user_version').get();

  migrarColumnas(db);
  if (version < 1) {
    limpiarLegado(db);
  }
  if (version < 2) {
    migrarV2(db);
  }
  return db.prepare('PRAGMA user_version').get().user_version;
}

module.exports = { migrar, tieneColumna };
