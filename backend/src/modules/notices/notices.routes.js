const express = require('express');
const asyncHandler = require('../../http/asyncHandler');
const { requireTenantId } = require('../../auth/appUserMiddleware');
const svc = require('./notices.service');

// Bajo /api/notices, tenant obligatorio. Sólo lectura; cada número exige el
// mismo permiso que su pantalla (ver notices.service).
const router = express.Router();
router.use(requireTenantId);

router.get('/summary', asyncHandler(async (req, res) => {
  if (!req.appUser) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  const branchId = Number(req.query.branchId);
  res.json(await svc.summary(req.tenantId, Number.isInteger(branchId) && branchId > 0 ? branchId : null, req.appUser));
}));

module.exports = router;
