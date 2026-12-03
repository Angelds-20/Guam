/**
 * Punto de entrada de la API REST - nuam exchange (v3.0 - Evaluación 3).
 * Intranet B2B para el Mantenedor de Calificaciones Tributarias, Conversor Contable
 * Montos -> Factores (8 decimales) y Carga Masiva Transaccional.
 */
const express = require('express');
const cors = require('cors');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config();

const { inicializarBaseDeDatos } = require('./database');
const apiRoutes = require('./routes');
const requestContext = require('./middlewares/requestContext');
const { securityHeaders, apiRateLimiter, wafInspector } = require('./middlewares/securityShield');
const errorHandler = require('./middlewares/errorHandler');
const { fail } = require('./utils/response');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Middlewares globales y blindaje perimetral OWASP
app.disable('x-powered-by');
app.use(securityHeaders);
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(requestContext);

// Endpoints API protegidos contra caché, inundación DoS e inyecciones SQLi/XSS
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api', apiRateLimiter);
app.use('/api', wafInspector);

// Frontend estático (desacoplado de la API)
app.use(express.static(path.join(__dirname, '..', 'public'), { etag: false, maxAge: 0 }));

// API REST
app.use('/api', apiRoutes);

// Recurso no encontrado
app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return fail(res, { status: 404, code: 'NO_ENCONTRADO', message: 'Recurso no encontrado.' });
  }
  return res.status(404).send('Recurso no encontrado.');
});

// Manejador global de errores
app.use(errorHandler);

function start(port = PORT) {
  inicializarBaseDeDatos();
  const server = app.listen(port, () => {
    const direccion = server.address();
    const puerto = typeof direccion === 'object' && direccion ? direccion.port : port;
    // eslint-disable-next-line no-console
    console.log(`[nuam-exchange] API v3.0 activa en http://localhost:${puerto} y http://127.0.0.1:${puerto}`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      // eslint-disable-next-line no-console
      console.warn(`[nuam-exchange] Puerto ${port} en uso. Intentando ${port + 1}...`);
      start(port + 1);
    } else {
      // eslint-disable-next-line no-console
      console.error('[nuam-exchange] Error al iniciar el servidor:', err);
      process.exit(1);
    }
  });

  return server;
}

if (require.main === module) {
  start(PORT);
}

module.exports = { app, start };
