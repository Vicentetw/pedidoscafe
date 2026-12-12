const express = require('express');
const asyncHandler = require('../../http/asyncHandler');
const { requireTenantId, requirePermission } = require('../../auth/appUserMiddleware');
const s = require('./orders.schema');
const svc = require('./kitchen.service');

// KDS + setup de estaciones. Bajo /api/kitchen, tenant obligatorio.
// Setup (estaciones/ruteo) -> tables:manage · tablero -> kitchen:view ·
// avanzar -> kitchen:advance_ticket.
const router = express.Router();
router.use(requireTenantId);

const setup = requirePermission('tables:manage');

router.get('/stations', requirePermission('kitchen:view'), asyncHandler(async (req, res) => {
  const branchId = req.query.branchId ? +req.query.branchId : null;
  if (!branchId) return res.status(400).json({ error: 'Indicá ?branchId=.', code: 'BRANCH_REQUIRED' });
  res.json({ data: await svc.listStations(req.tenantId, branchId) });
}));
router.post('/stations', setup, asyncHandler(async (req, res) =>
  res.status(201).json(await svc.createStation(req.tenantId, s.createStation.parse(req.body), req))));
router.delete('/stations/:id', setup, asyncHandler(async (req, res) => {
  await svc.deleteStation(req.tenantId, +req.params.id, req);
  res.status(204).end();
}));

router.get('/routing', setup, asyncHandler(async (req, res) => {
  const branchId = +req.query.branchId;
  res.json({ data: await svc.listRouting(req.tenantId, branchId) });
}));
router.put('/routing', setup, asyncHandler(async (req, res) => {
  const input = s.setRouting.parse(req.body);
  const branchId = +req.query.branchId;
  res.json({ data: await svc.setRouting(req.tenantId, branchId, input, req) });
}));
router.delete('/routing/:id', setup, asyncHandler(async (req, res) => {
  await svc.deleteRouting(req.tenantId, +req.params.id, req);
  res.status(204).end();
}));

// «Para entregar»: lo listo y no entregado (mesas y mostrador), con el mozo a
// cargo. Lo ve quien atiende el salón, la cocina o la administración.
const canSeeDeliveries = (req, res, next) => {
  const u = req.appUser;
  if (!u) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  if (u.isSuperadmin || ['kitchen:view', 'tables:view', 'orders:view'].some((p) => u.permissions.has(p))) return next();
  return res.status(403).json({ error: 'Te falta el permiso "tables:view".', code: 'FORBIDDEN', details: { permission: 'tables:view' } });
};
router.get('/to-deliver', canSeeDeliveries, asyncHandler(async (req, res) => {
  const branchId = req.query.branchId ? +req.query.branchId : (req.appUser?.defaultBranchId ?? null);
  if (!branchId) return res.status(400).json({ error: 'Indicá ?branchId=.', code: 'BRANCH_REQUIRED' });
  res.json({ data: await require('./kitchen.repository').listToDeliver(req.tenantId, branchId) });
}));

// Entregados (últimas 24 h) con quién lo entregó; ?sessionId= para una mesa.
router.get('/delivered', canSeeDeliveries, asyncHandler(async (req, res) => {
  if (req.query.sessionId !== undefined && !(Number.isInteger(+req.query.sessionId) && +req.query.sessionId > 0)) {
    return res.status(422).json({ error: 'Mesa inválida.', code: 'VALIDATION' });
  }
  let branchId = req.query.branchId ? +req.query.branchId : null;
  if (!branchId && req.query.sessionId) {
    const ses = await require('../tables/tables.repository').findSessionById(req.tenantId, +req.query.sessionId);
    branchId = ses?.branch_id ?? null;
  }
  branchId = branchId ?? req.appUser?.defaultBranchId ?? null;
  if (!branchId) return res.status(400).json({ error: 'Indicá ?branchId=.', code: 'BRANCH_REQUIRED' });
  res.json({ data: await require('./kitchen.repository').listDelivered(req.tenantId, branchId, { sessionId: req.query.sessionId ? +req.query.sessionId : null }) });
}));

// Mostrador: por defecto lo marcan entregado mozos, caja y cocina; si el local
// pone kitchen.counter_deliver_staff = false, sólo quien avanza tickets.
router.post('/tickets/:id/deliver-counter', asyncHandler(async (req, res, next) => {
  const u = req.appUser;
  if (!u) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  const open = (await require('../platform/settings.repository').get(req.tenantId, 'kitchen.counter_deliver_staff', u.defaultBranchId ?? null)) !== false;
  const allowed = u.isSuperadmin || u.permissions.has('kitchen:advance_ticket')
    || (open && ['orders:amend', 'payments:charge', 'kitchen:view', 'tables:view'].some((p) => u.permissions.has(p)));
  if (!allowed) return res.status(403).json({ error: 'Te falta el permiso "kitchen:advance_ticket".', code: 'FORBIDDEN', details: { permission: 'kitchen:advance_ticket' } });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Ese ticket no existe.', code: 'NOT_FOUND' });
  res.json(await svc.deliverCounterTicket(req.tenantId, id, req, u.id ?? null));
}));

router.get('/tickets', requirePermission('kitchen:view'), asyncHandler(async (req, res) => {
  const branchId = req.query.branchId ? +req.query.branchId : null;
  if (!branchId) return res.status(400).json({ error: 'Indicá ?branchId=.', code: 'BRANCH_REQUIRED' });
  res.json({ data: await svc.board(req.tenantId, branchId, {
    stationId: req.query.stationId ? +req.query.stationId : undefined,
    status: req.query.status || undefined,
  }) });
}));

// body opcional { from }: el estado que vio la pantalla (409 STALE_TICKET si ya cambió).
const TICKET_STATES = ['QUEUED', 'PREPARING', 'READY'];
router.post('/tickets/:id/advance', requirePermission('kitchen:advance_ticket'), asyncHandler(async (req, res) => {
  const from = req.body?.from;
  if (from !== undefined && !TICKET_STATES.includes(from)) return res.status(422).json({ error: 'Estado inválido.', code: 'VALIDATION' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Ese ticket no existe.', code: 'NOT_FOUND' });
  res.json(await svc.advanceTicket(req.tenantId, id, req, req.appUser?.id ?? null, { from }));
}));

// "👍 Ya lo llevo" del mozo: entrega un ticket LISTO de una mesa.
router.post('/tickets/:id/deliver', requirePermission('orders:amend'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Ese ticket no existe.', code: 'NOT_FOUND' });
  res.json(await svc.deliverReadyTicket(req.tenantId, id, req, req.appUser?.id ?? null));
}));

module.exports = router;
