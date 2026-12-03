/**
 * Controlador de autenticación y validación de cuentas por token email - nuam exchange.
 */
const authService = require('../services/authService');
const emailVerificationService = require('../services/emailVerificationService');
const auditService = require('../services/auditService');
const configAuth = require('../config/auth');
const AppError = require('../utils/AppError');
const { ok } = require('../utils/response');
const { getClientIp } = require('../utils/ip');
const { registrarFallo, estaBloqueado, reiniciar } = require('../middlewares/rateLimit');

/**
 * POST /api/auth/login
 */
async function login(req, res) {
  const { email, password } = req.body || {};

  if (estaBloqueado(req, email)) {
    throw new AppError(429, 'RATE_LIMITED', 'Demasiados intentos fallidos. Intente nuevamente en 15 minutos.');
  }

  let resultado;
  try {
    resultado = authService.login({ email, password });
  } catch (err) {
    if (err instanceof AppError && err.code === 'CREDENCIALES_INVALIDAS') {
      registrarFallo(req, email);
    }
    throw err;
  }

  const { token, usuario } = resultado;
  reiniciar(req, email);

  res.cookie(configAuth.COOKIE_NAME, token, {
    httpOnly: true,
    secure: configAuth.COOKIE_SECURE,
    sameSite: configAuth.COOKIE_SAME_SITE,
    maxAge: configAuth.JWT_EXPIRES_SECONDS * 1000,
  });

  auditService.registrar({
    usuario,
    accion: 'LOGIN',
    entidad: 'SESION',
    tenant: usuario.tenant_id,
    detalle: 'Inicio de sesión exitoso en terminal B2B',
    ip: getClientIp(req),
  });

  return ok(res, { token, usuario });
}

/**
 * POST /api/auth/registro
 * Crea una cuenta operativa pendiente y envía un código OTP de 6 dígitos al correo.
 */
async function registro(req, res) {
  const data = await emailVerificationService.registrarCuentaConVerificacion(req.body || {}, getClientIp(req));
  return ok(res, data, { status: 201 });
}

/**
 * POST /api/auth/verificar-email
 * Valida el token de 6 dígitos enviado al correo, activa la cuenta y emite sesión JWT.
 */
async function verificarEmail(req, res) {
  const { verificado, yaVerificado, usuario } = emailVerificationService.verificarCodigoEmail(
    req.body || {},
    getClientIp(req)
  );
  const token = authService.crearToken(usuario);
  const usuarioSaneado = authService.sanearUsuario(usuario);

  res.cookie(configAuth.COOKIE_NAME, token, {
    httpOnly: true,
    secure: configAuth.COOKIE_SECURE,
    sameSite: configAuth.COOKIE_SAME_SITE,
    maxAge: configAuth.JWT_EXPIRES_SECONDS * 1000,
  });

  return ok(res, {
    verificado: Boolean(verificado || yaVerificado),
    yaVerificado: Boolean(yaVerificado),
    token,
    usuario: usuarioSaneado,
  });
}

/**
 * POST /api/auth/reenviar-token
 */
async function reenviarToken(req, res) {
  const data = await emailVerificationService.reenviarCodigoEmail(req.body || {}, getClientIp(req));
  return ok(res, data);
}

/**
 * GET /api/auth/bandeja-demo?email=
 * Permite inspeccionar en vivo el correo institucional emitido durante la demostración en la nube.
 */
async function bandejaDemo(req, res) {
  const correo = emailVerificationService.consultarBandejaDemo(req.query.email);
  if (!correo) {
    throw new AppError(404, 'CORREO_NO_ENCONTRADO', 'No hay correos recientes emitidos para esa dirección.');
  }
  return ok(res, correo);
}

/**
 * POST /api/auth/logout
 */
async function logout(req, res) {
  if (req.user) {
    auditService.registrar({
      usuario: req.user,
      accion: 'LOGOUT',
      entidad: 'SESION',
      tenant: req.user.tenant_id,
      detalle: 'Cierre de sesión voluntario',
      ip: getClientIp(req),
    });
  }
  res.clearCookie(configAuth.COOKIE_NAME, {
    httpOnly: true,
    secure: configAuth.COOKIE_SECURE,
    sameSite: configAuth.COOKIE_SAME_SITE,
  });
  return ok(res, { mensaje: 'Sesión cerrada correctamente.' });
}

/**
 * GET /api/auth/me
 */
async function me(req, res) {
  return ok(res, { usuario: req.user });
}

module.exports = { login, registro, verificarEmail, reenviarToken, bandejaDemo, logout, me };
