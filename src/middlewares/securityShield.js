/**
 * Escudo de Seguridad Multicapa (OWASP Top 10) - nuam exchange
 * 1. Cabeceras HTTP endurecidas (CSP, HSTS, X-Frame-Options, Permissions-Policy).
 * 2. Limitador global de tasa por ventana deslizante contra ataques de inundación / DoS (HTTP 429).
 * 3. Inspector WAF / Sanitizador preventivo contra SQL Injection y Cross-Site Scripting (XSS).
 */
const { getClientIp } = require('../utils/ip');
const AppError = require('../utils/AppError');
const auditService = require('../services/auditService');

const traficoIp = new Map();

const PATRONES_MALICIOSOS = [
  /(\bUNION\b\s+\bALL\b\s+\bSELECT\b|\bUNION\b\s+\bSELECT\b)/i,
  /;\s*(\bDROP\b|\bALTER\b|\bTRUNCATE\b)\s+\bTABLE\b/i,
  /(['"`])\s*\bOR\b\s*\1?[0-9a-zA-Z]+\1?\s*=\s*\1?[0-9a-zA-Z]+/i,
  /<\s*script\b[^>]*>/i,
  /\bjavascript\s*:/i,
  /\bon(error|load|mouseover|focus)\s*=/i,
];

function securityHeaders(req, res, next) {
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com data:; connect-src 'self'; frame-ancestors 'self';"
  );
  if (process.env.NODE_ENV === 'production' && req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
}

function apiRateLimiter(req, res, next) {
  const ip = getClientIp(req) || '127.0.0.1';
  const ahora = Date.now();
  const ventanaMs = Number(process.env.API_RATE_LIMIT_WINDOW_MS) || 60000;
  let limiteMax = Number(process.env.API_RATE_LIMIT_MAX) || 300;

  // Permite probar el bloqueo DoS determinísticamente en batería de pruebas con cabecera dedicada
  const limiteSimulado = Number(req.headers['x-test-rate-limit']);
  if (limiteSimulado > 0 && limiteSimulado <= 50 && process.env.NODE_ENV !== 'production') {
    limiteMax = limiteSimulado;
  }

  const clave = limiteSimulado > 0 ? `${ip}:sim:${limiteSimulado}` : ip;
  let registro = traficoIp.get(clave);
  if (!registro || ahora - registro.inicio > ventanaMs) {
    registro = { inicio: ahora, conteo: 0 };
    traficoIp.set(clave, registro);
  }

  registro.conteo += 1;
  const restantes = Math.max(0, limiteMax - registro.conteo);
  const resetSegundos = Math.max(1, Math.ceil((registro.inicio + ventanaMs - ahora) / 1000));

  res.setHeader('X-RateLimit-Limit', String(limiteMax));
  res.setHeader('X-RateLimit-Remaining', String(restantes));
  res.setHeader('X-RateLimit-Reset', String(resetSegundos));

  if (registro.conteo > limiteMax) {
    res.setHeader('Retry-After', String(resetSegundos));
    return next(
      new AppError(
        429,
        'FLOOD_PROTECTION_TRIGGERED',
        `Protección anti-inundación (DoS) activada: límite de ${limiteMax} peticiones por minuto excedido. Reintente en ${resetSegundos}s.`
      )
    );
  }

  return next();
}

function limpiarBytesNulos(valor) {
  if (typeof valor === 'string') return valor.replace(/\0/g, '');
  if (Array.isArray(valor)) return valor.map(limpiarBytesNulos);
  if (valor && typeof valor === 'object') {
    const limpio = {};
    for (const [k, v] of Object.entries(valor)) {
      limpio[k] = limpiarBytesNulos(v);
    }
    return limpio;
  }
  return valor;
}

function contienePatronMalicioso(texto) {
  if (typeof texto !== 'string' || texto.length < 4) return null;
  for (const regex of PATRONES_MALICIOSOS) {
    if (regex.test(texto)) return regex.toString();
  }
  return null;
}

function inspeccionarObjeto(obj, ruta = '') {
  if (!obj || typeof obj !== 'object') return null;
  for (const [clave, valor] of Object.entries(obj)) {
    const campoRuta = ruta ? `${ruta}.${clave}` : clave;
    if (clave === 'password') continue;
    if (typeof valor === 'string') {
      const hallazgo = contienePatronMalicioso(valor);
      if (hallazgo) return { campo: campoRuta, patron: hallazgo, muestra: valor.slice(0, 80) };
    } else if (valor && typeof valor === 'object' && !Buffer.isBuffer(valor)) {
      const sub = inspeccionarObjeto(valor, campoRuta);
      if (sub) return sub;
    }
  }
  return null;
}

function wafInspector(req, res, next) {
  if (req.query) req.query = limpiarBytesNulos(req.query);
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    req.body = limpiarBytesNulos(req.body);
  }

  const amenaza = inspeccionarObjeto(req.query, 'query') || inspeccionarObjeto(req.body, 'body');
  if (amenaza) {
    try {
      auditService.registrar({
        usuario: req.user || { email: 'anonimo@waf' },
        accion: 'SEGURIDAD_BLOQUEO_WAF',
        entidad: 'SEGURIDAD_PERIMETRAL',
        tenant: (req.user && req.user.tenant_id) || 'GLOBAL',
        detalle: JSON.stringify({ campo: amenaza.campo, muestra: amenaza.muestra, ruta: req.originalUrl }),
        ip: getClientIp(req),
      });
    } catch (_) { /* no interrumpir bloqueo si BD aún no inicia */ }

    return next(
      new AppError(
        400,
        'ENTRADA_MALICIOSA_BLOQUEADA',
        `Patrón potencialmente malicioso (SQLi/XSS) interceptado y bloqueado en '${amenaza.campo}'.`
      )
    );
  }

  return next();
}

function limpiarEstadoRateLimit() {
  traficoIp.clear();
}

module.exports = {
  securityHeaders,
  apiRateLimiter,
  wafInspector,
  limpiarEstadoRateLimit,
};
