/**
 * Rutas de declaraciones tributarias y conversor contable - nuam exchange.
 * Protegidas por RBAC (`declaraciones:*`) y carga masiva con multer.
 */
const express = require('express');
const multer = require('multer');
const tributarioController = require('../controllers/tributarioController');
const { requireAuth } = require('../middlewares/requireAuth');
const requirePermission = require('../middlewares/requirePermission');
const asyncHandler = require('../utils/asyncHandler');
const { PERMISOS } = require('../config/roles');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Catálogo normativo público/autenticado para transparencia tributaria
router.get('/glosario-factores', asyncHandler(tributarioController.glosarioFactores));

router.use(requireAuth);

// Calculadora contable Montos ($) -> Factores (8 decimales)
router.post(
  '/calcular-factores',
  requirePermission(PERMISOS.DECLARACIONES_CONSULTAR),
  asyncHandler(tributarioController.calcularFactores)
);

// Consulta y exportación oficial
router.get('/', requirePermission(PERMISOS.DECLARACIONES_CONSULTAR), asyncHandler(tributarioController.listar));
router.get('/exportar', requirePermission(PERMISOS.DECLARACIONES_EXPORTAR), asyncHandler(tributarioController.exportar));
router.get('/plantilla', requirePermission(PERMISOS.DECLARACIONES_CARGA_MASIVA), asyncHandler(tributarioController.plantilla));
router.get(
  '/carga-masiva/rechazos/:batchId',
  requirePermission(PERMISOS.DECLARACIONES_CARGA_MASIVA),
  asyncHandler(tributarioController.rechazos)
);
router.get('/:id', requirePermission(PERMISOS.DECLARACIONES_CONSULTAR), asyncHandler(tributarioController.obtenerPorId));

// Escritura
router.post('/', requirePermission(PERMISOS.DECLARACIONES_CREAR), asyncHandler(tributarioController.crear));
router.post(
  '/carga-masiva',
  requirePermission(PERMISOS.DECLARACIONES_CARGA_MASIVA),
  upload.single('archivo'),
  asyncHandler(tributarioController.cargaMasiva)
);
router.put('/:id', requirePermission(PERMISOS.DECLARACIONES_ACTUALIZAR), asyncHandler(tributarioController.actualizar));
router.delete('/:id', requirePermission(PERMISOS.DECLARACIONES_ELIMINAR), asyncHandler(tributarioController.eliminar));

module.exports = router;
