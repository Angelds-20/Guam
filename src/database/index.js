/**
 * Punto de entrada de la capa de persistencia.
 * Orden de inicialización seguro: conexión -> migración previa si existe BD -> esquema -> migración final -> seed.
 */
const fs = require('fs');
const path = require('path');
const { getDb } = require('./connection');
const { migrar } = require('./migrate');
const { ejecutarSeed } = require('./seed');

let inicializada = false;

function inicializarBaseDeDatos() {
  if (inicializada) return getDb();

  const db = getDb();
  const tieneUsuarios = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='usuarios'")
    .get();
  if (tieneUsuarios) {
    migrar();
  }

  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schema);

  migrar();
  ejecutarSeed();
  inicializada = true;
  return db;
}

module.exports = { inicializarBaseDeDatos, getDb };
