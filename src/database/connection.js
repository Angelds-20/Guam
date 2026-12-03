/**
 * Conexión SQLite (better-sqlite3) con configuración avanzada de integridad y rendimiento:
 * - journal_mode = WAL: concurrencia real de lecturas sin bloquear escrituras.
 * - synchronous = NORMAL: balance óptimo durabilidad/latencia sobre WAL.
 * - temp_store = MEMORY: ordenamientos e índices temporales en RAM.
 * - cache_size = -16000: 16 MB de caché de páginas B-Tree en memoria.
 * - foreign_keys = ON: integridad referencial estricta 3FN.
 * - busy_timeout = 5000: tolerancia ante ráfagas concurrentes de escritura.
 */
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const SQLITE_FILE = process.env.SQLITE_FILE || path.join(__dirname, '..', 'data', 'nuam_tributario.sqlite');

let db = null;

function getDb() {
  if (db) return db;

  const dir = path.dirname(SQLITE_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  db = new Database(SQLITE_FILE);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  db.pragma('cache_size = -16000');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

function closeDb() {
  if (db) {
    try {
      db.pragma('optimize');
      db.close();
    } finally {
      db = null;
    }
  }
}

module.exports = { getDb, closeDb, SQLITE_FILE };
