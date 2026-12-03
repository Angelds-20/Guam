/**
 * Servicio de auditoría inmutable - nuam exchange.
 * Registra eventos en `auditoria_eventos` encadenados criptográficamente con SHA-256
 * (`hash_integridad`) para garantizar no-repudio e integridad ante fiscalización CMF.
 */
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../database/connection');

function calcularHashEvento({ prevHash, id, usuarioEmail, accion, entidad, entidadId, tenantId, detalle }) {
  const payload = [
    prevHash || 'GENESIS_NUAM_2026',
    id || '',
    usuarioEmail || '',
    accion || '',
    entidad || '',
    entidadId || '',
    tenantId || '',
    detalle || '',
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function registrar({ usuario, accion, entidad, entidadId, tenant, detalle, ip }) {
  const db = getDb();
  const id = uuidv4();
  const usuarioEmail = (usuario && usuario.email) || null;
  const entidadIdVal = entidadId || null;
  const tenantVal = tenant || null;
  const detalleVal = detalle || null;

  const ultimo = db
    .prepare('SELECT hash_integridad FROM auditoria_eventos ORDER BY rowid DESC LIMIT 1')
    .get();
  const prevHash = (ultimo && ultimo.hash_integridad) || 'GENESIS_NUAM_2026';
  const hashIntegridad = calcularHashEvento({
    prevHash,
    id,
    usuarioEmail,
    accion,
    entidad,
    entidadId: entidadIdVal,
    tenantId: tenantVal,
    detalle: detalleVal,
  });

  db.prepare(
    `INSERT INTO auditoria_eventos
       (id, usuario_id, usuario_email, accion, entidad, entidad_id, tenant_id, detalle, ip, hash_integridad)
     VALUES
       (@id, @usuario_id, @usuario_email, @accion, @entidad, @entidad_id, @tenant_id, @detalle, @ip, @hash_integridad)`
  ).run({
    id,
    usuario_id: (usuario && usuario.id) || null,
    usuario_email: usuarioEmail,
    accion,
    entidad,
    entidad_id: entidadIdVal,
    tenant_id: tenantVal,
    detalle: detalleVal,
    ip: ip || null,
    hash_integridad: hashIntegridad,
  });
}

function listar({ desde, hasta, accion, entidad, usuario, limite = 200 } = {}) {
  const db = getDb();
  const condiciones = [];
  const params = {};

  if (desde) {
    condiciones.push('created_at >= @desde');
    params.desde = desde;
  }
  if (hasta) {
    condiciones.push('created_at <= @hasta');
    params.hasta = hasta;
  }
  if (accion) {
    condiciones.push('accion = @accion');
    params.accion = accion;
  }
  if (entidad) {
    condiciones.push('entidad = @entidad');
    params.entidad = entidad;
  }
  if (usuario) {
    condiciones.push('usuario_email = @usuario');
    params.usuario = usuario;
  }

  const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
  const limiteSeguro = Math.min(Math.max(parseInt(limite, 10) || 200, 1), 1000);

  return db
    .prepare(
      `SELECT id, usuario_id, usuario_email, accion, entidad, entidad_id, tenant_id, detalle, ip, hash_integridad, created_at
       FROM auditoria_eventos ${where}
       ORDER BY created_at DESC, rowid DESC
       LIMIT @limite`
    )
    .all({ ...params, limite: limiteSeguro });
}

function verificarIntegridadCadena() {
  const db = getDb();
  const filas = db
    .prepare(
      `SELECT id, usuario_email, accion, entidad, entidad_id, tenant_id, detalle, hash_integridad
       FROM auditoria_eventos
       ORDER BY rowid ASC`
    )
    .all();

  let prevHash = 'GENESIS_NUAM_2026';
  let eventosConHash = 0;
  for (const fila of filas) {
    if (!fila.hash_integridad) continue;
    const esperado = calcularHashEvento({
      prevHash,
      id: fila.id,
      usuarioEmail: fila.usuario_email,
      accion: fila.accion,
      entidad: fila.entidad,
      entidadId: fila.entidad_id,
      tenantId: fila.tenant_id,
      detalle: fila.detalle,
    });
    if (esperado !== fila.hash_integridad) {
      return { integra: false, totalEventos: filas.length, eventoAlteradoId: fila.id };
    }
    prevHash = fila.hash_integridad;
    eventosConHash += 1;
  }

  return {
    integra: true,
    algoritmo: 'SHA-256 Chain',
    totalEventos: filas.length,
    eventosVerificados: eventosConHash,
    ultimoHash: prevHash,
  };
}

module.exports = { registrar, listar, verificarIntegridadCadena };
