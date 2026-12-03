/**
 * Rutas de autenticación y verificación de cuenta por correo - nuam exchange.
 */
const express = require('express');
const authController = require('../controllers/authController');
const { requireAuth } = require('../middlewares/requireAuth');
const asyncHandler = require('../utils/asyncHandler');
const { fail } = require('../utils/response');

const router = express.Router();

const metodoNoPermitido = (req, res) =>
  fail(res, { status: 405, code: 'METODO_NO_PERMITIDO', message: `Use POST para ${req.originalUrl}.` });

router.post('/login', asyncHandler(authController.login));
router.get('/login', metodoNoPermitido);

router.post('/registro', asyncHandler(authController.registro));
router.get('/registro', metodoNoPermitido);

router.post('/verificar-email', asyncHandler(authController.verificarEmail));
router.get('/verificar-email', metodoNoPermitido);

router.post('/reenviar-token', asyncHandler(authController.reenviarToken));
router.get('/reenviar-token', metodoNoPermitido);

router.get('/bandeja-demo', asyncHandler(authController.bandejaDemo));
router.post('/logout', requireAuth, asyncHandler(authController.logout));
router.get('/me', requireAuth, asyncHandler(authController.me));

module.exports = router;
