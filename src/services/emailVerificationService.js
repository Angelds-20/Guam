/**
 * Servicio de Verificación de Cuentas Institucionales por Token de Correo Electrónico.
 *
 * Soporta despacho real transaccional HTTPS (puerto 443, compatible con AWS EC2 / AWS Academy):
 *  1. Resend API (`RESEND_API_KEY` + `RESEND_FROM`)
 *  2. Brevo Transactional Email API (`BREVO_API_KEY` + `BREVO_SENDER_EMAIL`)
 *  3. Webhook HTTP personalizado (`EMAIL_WEBHOOK_URL`)
 * Y mantiene respaldo en memoria únicamente para pruebas automatizadas (`NODE_ENV=test`).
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

const bandejaCorreosEmitidos = new Map();

function hashToken(codigo) {
  return crypto.createHash('sha256').update(String(codigo).trim()).digest('hex');
}

function generarCodigoSeisDigitos() {
  return String(crypto.randomInt(100000, 1000000));
}

function construirCorreoHtml({ nombre, codigo, corredoraNombre, expiraMinutos }) {
  return `
  <div style="font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e4e6eb; border-radius: 20px; overflow: hidden;">
    <div style="background: #0D0E12; padding: 22px 28px; color: #ffffff;">
      <span style="font-size: 20px; font-weight: 800; letter-spacing: -0.02em;">nuam</span>
      <span style="font-size: 11px; font-weight: 700; color: #EC592D; margin-left: 6px; text-transform: uppercase;">exchange</span>
    </div>
    <div style="padding: 28px; color: #1A1C23; font-size: 14px; line-height: 1.6;">
      <p style="margin-top: 0;">Hola <strong>${nombre}</strong>,</p>
      <p>Se ha solicitado la activación de tu cuenta corporativa en el <strong>Mantenedor de Calificaciones Tributarias nuam exchange</strong> para <strong>${corredoraNombre}</strong>.</p>
      <div style="margin: 24px 0; padding: 18px; background: #F7F8FA; border: 1px solid #E4E6EB; border-radius: 14px; text-align: center;">
        <div style="font-size: 11px; text-transform: uppercase; color: #64748B; font-weight: 700; margin-bottom: 6px;">Código de Verificación</div>
        <div style="font-family: monospace; font-size: 30px; font-weight: 800; letter-spacing: 8px; color: #0D0E12;">${codigo}</div>
      </div>
      <p style="font-size: 12px; color: #64748B;">Este código es de uso único y expira en ${expiraMinutos} minutos. Si no solicitaste este acceso, ignora este mensaje.</p>
    </div>
  </div>`;
}

async function despacharCorreoTransaccional({ email, nombre, codigo, corredoraNombre, expiraMinutos }) {
  const asunto = `Código de verificación nuam exchange: ${codigo}`;
  const html = construirCorreoHtml({ nombre, codigo, corredoraNombre, expiraMinutos });
  const texto = `Hola ${nombre},\n\nTu código de verificación para activar tu cuenta en nuam exchange (${corredoraNombre}) es: ${codigo}\n\nExpira en ${expiraMinutos} minutos.`;

  // 1. Proveedor Resend HTTPS API (puerto 443)
  if (process.env.RESEND_API_KEY) {
    const remitente = process.env.RESEND_FROM || 'nuam exchange <onboarding@resend.dev>';
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: remitente,
        to: [email],
        subject: asunto,
        html,
        text: texto,
      }),
    });
    if (!resp.ok) {
      const detalleErr = await resp.text();
      // eslint-disable-next-line no-console
      console.error('[nuam-email] Error Resend API:', resp.status, detalleErr);
      throw new AppError(
        502,
        'EMAIL_PROVIDER_ERROR',
        `No se pudo entregar el correo vía Resend (${resp.status}). Verifique dominio remitente o destinatario autorizado.`
      );
    }
    return { proveedor: 'resend', enviado: true };
  }

  // 2. Proveedor Brevo HTTPS API (puerto 443 - permite enviar a cualquier destinatario sin dominio propio)
  if (process.env.BREVO_API_KEY && process.env.BREVO_SENDER_EMAIL) {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: { name: 'nuam exchange', email: process.env.BREVO_SENDER_EMAIL },
        to: [{ email, name: nombre }],
        subject: asunto,
        htmlContent: html,
        textContent: texto,
      }),
    });
    if (!resp.ok) {
      const detalleErr = await resp.text();
      // eslint-disable-next-line no-console
      console.error('[nuam-email] Error Brevo API:', resp.status, detalleErr);
      throw new AppError(502, 'EMAIL_PROVIDER_ERROR', `No se pudo entregar el correo vía Brevo (${resp.status}).`);
    }
    return { proveedor: 'brevo', enviado: true };
  }

  // 3. Webhook HTTPS genérico (ej. Google Apps Script / Make / n8n)
  if (process.env.EMAIL_WEBHOOK_URL) {
    const resp = await fetch(process.env.EMAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: email, subject: asunto, html, text: texto, code: codigo }),
    });
    if (!resp.ok) {
      throw new AppError(502, 'EMAIL_WEBHOOK_ERROR', 'Error al despachar correo mediante Webhook.');
    }
    return { proveedor: 'webhook', enviado: true };
  }

  // Modo sin proveedor configurado (tests automatizados / desarrollo local)
  // eslint-disable-next-line no-console
  console.log(`[nuam-email] Código OTP generado para ${email}: ${codigo}`);
  return { proveedor: 'local_log', enviado: false };
}

async function emitirTokenVerificacion(db, usuario, corredoraNombre) {
  const codigo = generarCodigoSeisDigitos();
  const tokenHash = hashToken(codigo);
  const expiraDate = new Date(Date.now() + TOKEN_TTL_MINUTOS * 60 * 1000);
  const expiraIso = expiraDate.toISOString();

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
      codigo_visible_demo: process.env.NODE_ENV === 'test' ? codigo : null,
      expira_en: expiraIso,
    });

  if (process.env.NODE_ENV === 'test') bandejaCorreosEmitidos.set(usuario.email.toLowerCase(), {
    tokenIdCorrelativo: Number(infoInsert.lastInsertRowid),
    codigo,
    para: usuario.email,
    asunto: `Código de verificación nuam exchange: ${codigo}`,
    expiraEnMinutos: TOKEN_TTL_MINUTOS,
  });

  const entrega = await despacharCorreoTransaccional({
    email: usuario.email,
    nombre: usuario.nombre,
    codigo,
    corredoraNombre: corredoraNombre || usuario.tenant_id,
    expiraMinutos: TOKEN_TTL_MINUTOS,
  });

  return {
    tokenIdCorrelativo: Number(infoInsert.lastInsertRowid),
    expiraEn: expiraIso,
    expiraMinutos: TOKEN_TTL_MINUTOS,
    proveedorCorreo: entrega.proveedor,
    enviadoReal: entrega.enviado,
  };
}

async function registrarCuentaConVerificacion({ nombre, email, password, tenant_id, cargo }, ip) {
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
    if (existente.email_verificado === 0) {
      throw new AppError(
        409,
        'EMAIL_PENDIENTE_VERIFICACION',
        'Esta cuenta ya fue registrada y está pendiente de activación. Ingrese el código enviado a su correo o solicite reenviarlo.'
      );
    }
    throw new AppError(409, 'EMAIL_DUPLICADO', 'Ya existe una cuenta activa registrada con ese correo electrónico.');
  }

  const id = uuidv4();
  const avatar = nombreLimpio
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'OP';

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

  let despacho;
  try {
    despacho = await emitirTokenVerificacion(db, { id, nombre: nombreLimpio, email: correo, tenant_id: corredora.id }, corredora.nombre);
  } catch (err) {
    // Si el proveedor de correo externo rechaza el envío, revertir usuario pendiente para no bloquear reintento
    db.prepare('DELETE FROM usuarios WHERE id = ?').run(id);
    throw err;
  }

  auditService.registrar({
    usuario: { id, email: correo },
    accion: 'REGISTRO_CUENTA_PENDIENTE',
    entidad: 'USUARIO',
    entidadId: id,
    tenant: corredora.id,
    detalle: JSON.stringify({
      mensaje: 'Cuenta creada en estado pendiente de validación por correo',
      token_correlativo_id: despacho.tokenIdCorrelativo,
      proveedor: despacho.proveedorCorreo,
    }),
    ip,
  });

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
  if (usuario.email_verificado === 1) {
    throw new AppError(
      400,
      'CUENTA_YA_VERIFICADA',
      'Esta cuenta ya se encuentra verificada. Inicie sesión con su correo y contraseña.'
    );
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
  const bufRecibido = Buffer.from(hashRecibido, 'hex');
  const bufEsperado = Buffer.from(tokenRow.token_hash, 'hex');
  const coincide = bufRecibido.length === bufEsperado.length && crypto.timingSafeEqual(bufRecibido, bufEsperado);
  if (!coincide) {
    db.prepare('UPDATE verificacion_cuentas SET intentos = intentos + 1 WHERE id = ?').run(tokenRow.id);
    throw new AppError(400, 'TOKEN_INVALIDO', 'El código de verificación ingresado es incorrecto.');
  }

  // El correo queda validado, pero la cuenta NO se habilita sola: quien se registra elige su
  // corredora, así que un administrador debe confirmar que pertenece a ella antes de darle
  // acceso a la cartera tributaria (evita que un tercero se autoasigne a una corredora ajena).
  const activarTx = db.transaction(() => {
    db.prepare('UPDATE verificacion_cuentas SET usado = 1 WHERE id = ?').run(tokenRow.id);
    db.prepare("UPDATE usuarios SET email_verificado = 1, activo = 0, estado = 'PENDIENTE_APROBACION' WHERE id = ?").run(usuario.id);
    auditService.registrar({
      usuario: { id: usuario.id, email: usuario.email },
      accion: 'CUENTA_VERIFICADA_EMAIL',
      entidad: 'USUARIO',
      entidadId: usuario.id,
      tenant: usuario.tenant_id,
      detalle: JSON.stringify({ token_correlativo_id: tokenRow.id, resultado: 'Correo validado; cuenta pendiente de aprobación del administrador' }),
      ip,
    });
  });
  activarTx();

  const usuarioActualizado = db
    .prepare('SELECT id, tenant_id, nombre, email, cargo, rol, permissions, activo, email_verificado FROM usuarios WHERE id = ?')
    .get(usuario.id);

  return { verificado: true, pendienteAprobacion: true, usuario: usuarioActualizado };
}

async function reenviarCodigoEmail({ email }, ip) {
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

  // Cooldown anti-abuso de cuota de correo (45s entre reenvíos en producción)
  if (process.env.NODE_ENV === 'production') {
    const ultimo = db
      .prepare('SELECT created_at FROM verificacion_cuentas WHERE usuario_id = ? ORDER BY id DESC LIMIT 1')
      .get(usuario.id);
    if (ultimo && ultimo.created_at) {
      const creadoMs = new Date(`${ultimo.created_at.replace(' ', 'T')}Z`).getTime();
      if (!Number.isNaN(creadoMs) && Date.now() - creadoMs < 45000) {
        throw new AppError(429, 'COOLDOWN_REENVIO', 'Por favor espere 45 segundos antes de solicitar otro código.');
      }
    }
  }

  const corredora = db.prepare('SELECT nombre FROM corredoras WHERE id = ?').get(usuario.tenant_id);
  const despacho = await emitirTokenVerificacion(db, usuario, corredora && corredora.nombre);

  auditService.registrar({
    usuario: { id: usuario.id, email: usuario.email },
    accion: 'REENVIO_TOKEN_EMAIL',
    entidad: 'USUARIO',
    entidadId: usuario.id,
    tenant: usuario.tenant_id,
    detalle: JSON.stringify({ token_correlativo_id: despacho.tokenIdCorrelativo, proveedor: despacho.proveedorCorreo }),
    ip,
  });

  return { reenviado: true, email: correo, verificacion: despacho };
}

function consultarBandejaDemo(email) {
  if (process.env.NODE_ENV !== 'test') return null;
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
