/**
 * Servicio de autenticación: inicio de sesión, emisión y verificación de JWT,
 * con control de cuentas pendientes de verificación por token de correo electrónico.
 */
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getDb } = require('../database/connection');
const configAuth = require('../config/auth');
const AppError = require('../utils/AppError');

function normalizarEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function sanearUsuario(usuario) {
  const permisos = (() => {
    try {
      return JSON.parse(usuario.permissions || '[]');
    } catch {
      return [];
    }
  })();
  return {
    id: usuario.id,
    nombre: usuario.nombre,
    email: usuario.email,
    rol: usuario.rol,
    cargo: usuario.cargo || '',
    permissions: permisos,
    tenant_id: usuario.tenant_id,
    activo: usuario.activo === 1,
    email_verificado: usuario.email_verificado !== 0,
  };
}

/**
 * Valida credenciales y devuelve un token JWT junto al perfil del usuario.
 */
// Hash de relleno: si el correo no existe se compara igual contra este hash, para que la
// respuesta tarde lo mismo y no se pueda averiguar qué correos están registrados midiendo el tiempo.
const HASH_RELLENO = bcrypt.hashSync('nuam-relleno-anti-enumeracion', 10);

function login({ email, password }) {
  const correo = normalizarEmail(email);
  const db = getDb();
  const usuario = db
    .prepare(
      `SELECT id, tenant_id, nombre, email, cargo, password_hash, rol, permissions, activo, email_verificado, estado
         FROM usuarios WHERE lower(email) = ?`
    )
    .get(correo);

  const passwordOk = bcrypt.compareSync(String(password || ''), usuario ? usuario.password_hash : HASH_RELLENO);
  if (!usuario || !passwordOk) {
    throw new AppError(401, 'CREDENCIALES_INVALIDAS', 'Correo o contraseña incorrectos.');
  }
  if (usuario.email_verificado === 0) {
    throw new AppError(
      403,
      'EMAIL_NO_VERIFICADO',
      'Debe validar su cuenta ingresando el código de 6 dígitos enviado a su correo electrónico antes de operar.'
    );
  }
  if (usuario.activo !== 1 && usuario.estado === 'PENDIENTE_APROBACION') {
    throw new AppError(
      403,
      'CUENTA_PENDIENTE_APROBACION',
      'Tu correo ya está verificado. Falta que un administrador de nuam apruebe tu acceso a la corredora.'
    );
  }
  if (usuario.activo !== 1) {
    throw new AppError(403, 'USUARIO_INACTIVO', 'La cuenta no se encuentra activa. Contacte al administrador.');
  }

  const token = crearToken(usuario);
  return { token, usuario: sanearUsuario(usuario) };
}

function crearToken(usuario) {
  return jwt.sign(
    { sub: usuario.id, email: usuario.email, rol: usuario.rol },
    configAuth.JWT_SECRET,
    { expiresIn: configAuth.JWT_EXPIRES_IN }
  );
}

function verificarToken(token) {
  return jwt.verify(token, configAuth.JWT_SECRET);
}

module.exports = { login, crearToken, verificarToken, sanearUsuario, normalizarEmail };
