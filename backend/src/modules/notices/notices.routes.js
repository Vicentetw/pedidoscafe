const express = require('express');
const asyncHandler = require('../../http/asyncHandler');
const { requireTenantId } = require('../../auth/appUserMiddleware');
const svc = require('./notices.service');

// Bajo /api/notices, tenant obligatorio. Sólo lectura; cada número exige el
// mismo permiso que su pantalla (ver notices.service).
const router = express.Router();
router.use(requireTenantId);

const answer = (fn) => asyncHandler(async (req, res) => {
  if (!req.appUser) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  const branchId = Number(req.query.branchId);
  res.json(await fn(req.tenantId, Number.isInteger(branchId) && branchId > 0 ? branchId : null, req.appUser));
});
router.get('/summary', answer(svc.summary)); // números del menú
router.get('/list', answer(svc.list)); // campanita: qué hay que hacer, por mesa

module.exports = router;
