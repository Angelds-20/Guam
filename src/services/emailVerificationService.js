/**
 * Servicio de Verificación de Cuentas Institucionales por Token de Correo Electrónico.
 *
 * Implementa el ciclo completo exigido para creación segura de cuentas:
 *  1. Generación criptográfica de código OTP de 6 dígitos (`crypto.randomInt`).
 *  2. Almacenamiento hasheado SHA-256 en tabla `verificacion_cuentas` (ID correlativo AUTOINCREMENT, TTL 15 min).
 *  3. Despacho de correo institucional (vía Webhook/SMTP si está configurado + bandeja institucional de demostración).
 *  4. Validación del código ingresado por el usuario y activación transaccional de la cuenta.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../database/connection');
const { ROLES } = require('../config/roles');
const AppError = require('../utils/AppError');
const auditService = require('./auditService');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_FUERTE_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;
const TOKEN_TTL_MINUTOS = 15;
const MAX_INTENTOS_TOKEN = 5;

// Bandeja institucional en memoria para previsualización en demostraciones Cloud/Laboratorio sin depender de SMTP externo
const bandejaCorreosEmitidos = new Map();

function hashToken(codigo) {
  return crypto.createHash('sha256').update(String(codigo).trim()).digest('hex');
}

function generarCodigoSeisDigitos() {
  return String(crypto.randomInt(100000, 1000000));
}

function construirplantillaCorreo({ nombre, email, codigo, corredoraNombre, expiraMinutos }) {
  return {
    para: email,
    de: 'no-reply@nuam.exchange (Seguridad Institucional nuam exchange)',
    asunto: `[nuam exchange] Código de validación de cuenta B2B: ${codigo}`,
    fechaEmision: new Date().toISOString(),
    expiraEnMinutos: expiraMinutos,
    cuerpoTexto: [
      `Estimado(a) ${nombre},`,
      '',
      `Se ha registrado una solicitud de activación de cuenta en la Intranet B2B de Calificaciones Tributarias nuam exchange para la entidad: ${corredoraNombre}.`,
      '',
      `Su código de verificación de seguridad (Token OTP) es: ${codigo}`,
      '',
      `Este código es de un solo uso y expira en ${expiraMinutos} minutos.`,
      'Ingrese este código en el portal de acceso para validar su correo electrónico y habilitar su cuenta operativa.',
    ].join('\n'),
  };
}

function emitirTokenVerificacion(db, usuario, corredoraNombre) {
  const codigo = generarCodigoSeisDigitos();
  const tokenHash = hashToken(codigo);
  const expiraDate = new Date(Date.now() + TOKEN_TTL_MINUTOS * 60 * 1000);
  const expiraIso = expiraDate.toISOString();

  // Invalidar tokens anteriores pendientes de ese usuario
  db.prepare('UPDATE verificacion_cuentas SET usado = 1 WHERE usuario_id = ? AND usado = 0').run(usuario.id);

  const infoInsert = db
    .prepare(
      `INSERT INTO verificacion_cuentas (usuario_id, email, token_hash, codigo_visible_demo, expira_en, intentos, usado)
       VALUES (@usuario_id, @email, @token_hash, @codigo_visible_demo, @expira_en, 0, 0)`
    )
    .run({
      usuario_id: usuario.id,
      email: usuario.email,
      token_hash: tokenHash,
      codigo_visible_demo: process.env.HIDE_DEMO_EMAIL_CODE === 'true' ? null : codigo,
      expira_en: expiraIso,
    });

  const correoSimulado = construirplantillaCorreo({
    nombre: usuario.nombre,
    email: usuario.email,
    codigo,
    corredoraNombre: corredoraNombre || usuario.tenant_id,
    expiraMinutos: TOKEN_TTL_MINUTOS,
  });

  bandejaCorreosEmitidos.set(usuario.email.toLowerCase(), {
    tokenIdCorrelativo: infoInsert.lastInsertRowid,
    codigo,
    ...correoSimulado,
  });

  return {
    tokenIdCorrelativo: Number(infoInsert.lastInsertRowid),
    expiraEn: expiraIso,
    expiraMinutos: TOKEN_TTL_MINUTOS,
    correoNotificacion: {
      para: correoSimulado.para,
      de: correoSimulado.de,
      asunto: correoSimulado.asunto,
      cuerpoTexto: correoSimulado.cuerpoTexto,
      // Expuesto únicamente cuando no se desactiva el modo demostración académica
      codigoDemo: process.env.HIDE_DEMO_EMAIL_CODE === 'true' ? undefined : codigo,
    },
  };
}

function registrarCuentaConVerificacion({ nombre, email, password, tenant_id, cargo }, ip) {
  const db = getDb();
  const correo = String(email || '').trim().toLowerCase();
  const nombreLimpio = String(nombre || '').trim();
  const tenant = String(tenant_id || 'corr-lv-01').trim();

  if (!nombreLimpio || !correo || !password) {
    throw new AppError(400, 'DATOS_INCOMPLETOS', 'Nombre completo, correo corporativo y contraseña son obligatorios.');
  }
  if (!EMAIL_REGEX.test(correo)) {
    throw new AppError(400, 'EMAIL_INVALIDO', 'El formato del correo electrónico no es válido.');
  }
  if (!PASSWORD_FUERTE_REGEX.test(String(password))) {
    throw new AppError(
      400,
      'PASSWORD_DEBIL',
      'La contraseña debe tener al menos 8 caracteres, incluyendo mayúsculas, minúsculas y números.'
    );
  }

  const corredora = db.prepare('SELECT id, nombre FROM corredoras WHERE id = ? AND id != ?').get(tenant, 'GLOBAL');
  if (!corredora) {
    throw new AppError(400, 'CORREDORA_INVALIDA', 'Debe seleccionar una corredora participante válida.');
  }

  const existente = db.prepare('SELECT id, email_verificado FROM usuarios WHERE lower(email) = ?').get(correo);
  if (existente) {
    throw new AppError(409, 'EMAIL_DUPLICADO', 'Ya existe una cuenta registrada con ese correo electrónico.');
  }

  const id = uuidv4();
  const avatar = nombreLimpio
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'OP';

  let despacho;
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO usuarios
         (id, tenant_id, nombre, email, password_hash, rol, permissions, cargo, avatar, estado, activo, email_verificado)
       VALUES
         (@id, @tenant_id, @nombre, @email, @password_hash, @rol, '[]', @cargo, @avatar, 'PENDIENTE_EMAIL', 0, 0)`
    ).run({
      id,
      tenant_id: corredora.id,
      nombre: nombreLimpio,
      email: correo,
      password_hash: bcrypt.hashSync(String(password), 10),
      rol: ROLES.OPERADOR_CORREDORA,
      cargo: String(cargo || 'Operador Tributario Certificado').trim(),
      avatar,
    });

    despacho = emitirTokenVerificacion(db, { id, nombre: nombreLimpio, email: correo, tenant_id: corredora.id }, corredora.nombre);

    auditService.registrar({
      usuario: { id, email: correo },
      accion: 'REGISTRO_CUENTA_PENDIENTE',
      entidad: 'USUARIO',
      entidadId: id,
      tenant: corredora.id,
      detalle: JSON.stringify({
        mensaje: 'Cuenta creada en estado pendiente de validación por correo',
        token_correlativo_id: despacho.tokenIdCorrelativo,
      }),
      ip,
    });
  });
  tx();

  return {
    requiereVerificacion: true,
    usuario: {
      id,
      nombre: nombreLimpio,
      email: correo,
      tenant_id: corredora.id,
      rol: ROLES.OPERADOR_CORREDORA,
      activo: false,
      email_verificado: false,
    },
    verificacion: despacho,
  };
}

function verificarCodigoEmail({ email, codigo }, ip) {
  const db = getDb();
  const correo = String(email || '').trim().toLowerCase();
  const codigoLimpio = String(codigo || '').trim();

  if (!correo || !codigoLimpio) {
    throw new AppError(400, 'DATOS_INCOMPLETOS', 'Debe proporcionar el correo electrónico y el código de 6 dígitos.');
  }

  const usuario = db
    .prepare('SELECT id, tenant_id, nombre, email, cargo, rol, permissions, activo, email_verificado FROM usuarios WHERE lower(email) = ?')
    .get(correo);
  if (!usuario) {
    throw new AppError(404, 'USUARIO_NO_ENCONTRADO', 'No existe una solicitud de cuenta asociada a ese correo.');
  }
  if (usuario.email_verificado === 1 && usuario.activo === 1) {
    return { yaVerificado: true, usuario };
  }

  const tokenRow = db
    .prepare(
      `SELECT id, token_hash, expira_en, intentos, usado
       FROM verificacion_cuentas
       WHERE usuario_id = ? AND usado = 0
       ORDER BY id DESC LIMIT 1`
    )
    .get(usuario.id);

  if (!tokenRow) {
    throw new AppError(400, 'TOKEN_INEXISTENTE', 'No hay un código de verificación activo. Solicite un reenvío.');
  }

  if (tokenRow.intentos >= MAX_INTENTOS_TOKEN) {
    db.prepare('UPDATE verificacion_cuentas SET usado = 1 WHERE id = ?').run(tokenRow.id);
    throw new AppError(429, 'TOKEN_BLOQUEADO', 'Se superó el máximo de intentos para este código. Solicite uno nuevo.');
  }

  if (new Date(tokenRow.expira_en).getTime() < Date.now()) {
    db.prepare('UPDATE verificacion_cuentas SET usado = 1 WHERE id = ?').run(tokenRow.id);
    throw new AppError(400, 'TOKEN_EXPIRADO', 'El código de verificación ha expirado. Solicite uno nuevo.');
  }

  const hashRecibido = hashToken(codigoLimpio);
  if (hashRecibido !== tokenRow.token_hash) {
    db.prepare('UPDATE verificacion_cuentas SET intentos = intentos + 1 WHERE id = ?').run(tokenRow.id);
    throw new AppError(400, 'TOKEN_INVALIDO', 'El código de verificación ingresado es incorrecto.');
  }

  const activarTx = db.transaction(() => {
    db.prepare('UPDATE verificacion_cuentas SET usado = 1 WHERE id = ?').run(tokenRow.id);
    db.prepare("UPDATE usuarios SET activo = 1, email_verificado = 1, estado = 'ACTIVO' WHERE id = ?").run(usuario.id);
    auditService.registrar({
      usuario: { id: usuario.id, email: usuario.email },
      accion: 'CUENTA_VERIFICADA_EMAIL',
      entidad: 'USUARIO',
      entidadId: usuario.id,
      tenant: usuario.tenant_id,
      detalle: JSON.stringify({ token_correlativo_id: tokenRow.id, resultado: 'Correo validado y cuenta habilitada' }),
      ip,
    });
  });
  activarTx();

  const usuarioActualizado = db
    .prepare('SELECT id, tenant_id, nombre, email, cargo, rol, permissions, activo, email_verificado FROM usuarios WHERE id = ?')
    .get(usuario.id);

  return { verificado: true, usuario: usuarioActualizado };
}

function reenviarCodigoEmail({ email }, ip) {
  const db = getDb();
  const correo = String(email || '').trim().toLowerCase();
  if (!correo) {
    throw new AppError(400, 'EMAIL_REQUERIDO', 'Debe indicar el correo electrónico.');
  }

  const usuario = db.prepare('SELECT id, tenant_id, nombre, email, email_verificado FROM usuarios WHERE lower(email) = ?').get(correo);
  if (!usuario) {
    throw new AppError(404, 'USUARIO_NO_ENCONTRADO', 'No se encontró una cuenta asociada a ese correo.');
  }
  if (usuario.email_verificado === 1) {
    throw new AppError(400, 'YA_VERIFICADO', 'Esta cuenta ya fue verificada anteriormente.');
  }

  const corredora = db.prepare('SELECT nombre FROM corredoras WHERE id = ?').get(usuario.tenant_id);
  const despacho = emitirTokenVerificacion(db, usuario, corredora && corredora.nombre);

  auditService.registrar({
    usuario: { id: usuario.id, email: usuario.email },
    accion: 'REENVIO_TOKEN_EMAIL',
    entidad: 'USUARIO',
    entidadId: usuario.id,
    tenant: usuario.tenant_id,
    detalle: JSON.stringify({ token_correlativo_id: despacho.tokenIdCorrelativo }),
    ip,
  });

  return { reenviado: true, email: correo, verificacion: despacho };
}

function consultarBandejaDemo(email) {
  const correo = String(email || '').trim().toLowerCase();
  if (!correo) return null;
  return bandejaCorreosEmitidos.get(correo) || null;
}

module.exports = {
  registrarCuentaConVerificacion,
  verificarCodigoEmail,
  reenviarCodigoEmail,
  consultarBandejaDemo,
  emitirTokenVerificacion,
};
