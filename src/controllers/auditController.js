/**
 * Controlador del Registro Oficial de Auditoría - nuam exchange.
 * Consulta de eventos de negocio y verificación criptográfica de integridad SHA-256.
 */
const auditService = require('../services/auditService');
const { ok } = require('../utils/response');

/**
 * GET /api/auditoria?desde=&hasta=&accion=&entidad=&usuario=&limite=
 */
async function listar(req, res) {
  const { desde, hasta, accion, entidad, usuario, limite } = req.query;
  const data = auditService.listar({ desde, hasta, accion, entidad, usuario, limite });
  return ok(res, data, { meta: { total: data.length } });
}

/**
 * GET /api/auditoria/integridad
 */
async function verificarIntegridad(req, res) {
  const resultado = auditService.verificarIntegridadCadena();
  return ok(res, resultado);
}

module.exports = { listar, verificarIntegridad };
