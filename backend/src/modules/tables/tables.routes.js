const express = require('express');
const asyncHandler = require('../../http/asyncHandler');
const { requireTenantId, requirePermission } = require('../../auth/appUserMiddleware');
const s = require('./tables.schema');
const svc = require('./tables.service');

// Mesas y sesiones — back-office / salón. Bajo /api/tables, tenant obligatorio.
const router = express.Router();
router.use(requireTenantId);

const view = requirePermission('tables:view');
const manage = requirePermission('tables:manage');
const openSess = requirePermission('tables:open_session');

// -------- mesas
router.get('/', view, asyncHandler(async (req, res) =>
  res.json({ data: await svc.listTables(req.tenantId, req.query.branchId ? +req.query.branchId : null) })));
// Personal activo de la empresa (para elegir mozo y filtrar «Para entregar»).
router.get('/staff', view, asyncHandler(async (req, res) => res.json({ data: await svc.listStaff(req.tenantId) })));
// QR de la mesa para que el mozo lo muestre desde su celular (2026-12-11).
// mode: 'print' (impreso, por defecto: el mozo sólo lo muestra) | 'show' (lo
// muestra el mozo: también puede cambiarlo). Setting tables.qr_mode.
router.get('/:id/qr', view, asyncHandler(async (req, res) => {
  const t = await svc.getTable(req.tenantId, +req.params.id);
  const [[q]] = await require('../../db').query(`SELECT token FROM qr_tokens WHERE tenant_id = :tid AND table_id = :id AND status = 'ACTIVE' LIMIT 1`, { tid: req.tenantId, id: t.id });
  const mode = (await require('../platform/settings.repository').get(req.tenantId, 'tables.qr_mode', t.branch_id)) === 'show' ? 'show' : 'print';
  res.json({ tableId: t.id, code: t.code, qr_token: q?.token ?? null, mode });
}));
router.get('/:id', view, asyncHandler(async (req, res) => res.json(await svc.getTable(req.tenantId, +req.params.id))));
router.post('/', manage, asyncHandler(async (req, res) =>
  res.status(201).json(await svc.createTable(req.tenantId, s.createTable.parse(req.body), req))));
router.patch('/:id', manage, asyncHandler(async (req, res) =>
  res.json(await svc.updateTable(req.tenantId, +req.params.id, s.updateTable.parse(req.body), req))));
router.delete('/:id', manage, asyncHandler(async (req, res) => {
  await svc.deleteTable(req.tenantId, +req.params.id, req);
  res.status(204).end();
}));
// Cambiar QR: quien configura mesas; el mozo también si el local eligió que el
// QR lo muestra el mozo (tables.qr_mode = 'show').
const canRotate = asyncHandler(async (req, res, next) => {
  const u = req.appUser;
  if (!u) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  if (u.isSuperadmin || u.permissions.has('tables:manage')) return next();
  if (u.permissions.has('tables:open_session')) {
    const t = await require('./tables.repository').findTable(req.tenantId, +req.params.id);
    if (t && (await require('../platform/settings.repository').get(req.tenantId, 'tables.qr_mode', t.branch_id)) === 'show') return next();
  }
  return res.status(403).json({ error: 'Te falta el permiso "tables:manage".', code: 'FORBIDDEN', details: { permission: 'tables:manage' } });
});
router.post('/:id/qr/rotate', canRotate, asyncHandler(async (req, res) =>
  res.json(await svc.rotateQr(req.tenantId, +req.params.id, req))));

// -------- sesiones desde el salón
router.get('/sessions/open', view, asyncHandler(async (req, res) =>
  res.json({ data: await svc.listOpenSessions(req.tenantId, req.query.branchId ? +req.query.branchId : null) })));
router.get('/sessions/:id', view, asyncHandler(async (req, res) =>
  res.json(await svc.staffSessionView(req.tenantId, +req.params.id))));
router.post('/sessions', openSess, asyncHandler(async (req, res) => {
  const input = s.openSession.parse(req.body);
  res.status(201).json(await svc.openSessionFromSalon(req.tenantId, input, req));
}));
// «Tomo yo»: el que atiende se pone como mozo de la mesa.
router.post('/sessions/:id/claim', openSess, asyncHandler(async (req, res) =>
  res.json(await svc.claimSession(req.tenantId, +req.params.id, req))));
// Cambiar mozo: encargado/dueño (tables:assign_waiter); los mozos también si el
// local lo habilitó (tables.waiters_can_reassign).
const canAssignWaiter = asyncHandler(async (req, res, next) => {
  const u = req.appUser;
  if (!u) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  if (u.isSuperadmin || u.permissions.has('tables:assign_waiter')) return next();
  if (u.permissions.has('tables:open_session')) {
    // El setting se lee en la sucursal de LA MESA (no la del usuario).
    const ses = await require('./tables.repository').findSessionById(req.tenantId, +req.params.id);
    if (ses && (await require('../platform/settings.repository').get(req.tenantId, 'tables.waiters_can_reassign', ses.branch_id)) === true) return next();
  }
  return res.status(403).json({ error: 'Te falta el permiso "tables:assign_waiter".', code: 'FORBIDDEN', details: { permission: 'tables:assign_waiter' } });
});
router.put('/sessions/:id/waiter', canAssignWaiter, asyncHandler(async (req, res) => {
  const { waiterUserId } = s.assignWaiter.parse(req.body);
  res.json(await svc.assignWaiter(req.tenantId, +req.params.id, waiterUserId, req));
}));
// «Primer pedido por QR» (5.31 #3): el mozo confirma («Sí, están») o rechaza.
router.post('/sessions/:id/qr-opening', openSess, asyncHandler(async (req, res) => {
  const input = s.qrOpening.parse(req.body);
  res.json(await svc.decideQrOpening(req.tenantId, +req.params.id, input, req));
}));
// «🔗 Juntar con mesa…» / «Separar» (juntar mesas, 2026-12-21).
router.post('/sessions/:id/join', openSess, asyncHandler(async (req, res) => {
  const input = s.joinTable.parse(req.body);
  res.json(await svc.joinTable(req.tenantId, +req.params.id, input, req));
}));
router.post('/sessions/:id/unjoin', openSess, asyncHandler(async (req, res) => {
  const input = s.joinTable.parse(req.body);
  res.json(await svc.unjoinTable(req.tenantId, +req.params.id, input, req));
}));
// Qué pidió cada uno de lo que espera al mozo (para el aviso en cualquier pantalla).
router.get('/sessions/:id/held', view, asyncHandler(async (req, res) =>
  res.json(await svc.heldSummary(req.tenantId, +req.params.id))));
// «👥 Personas para hoy» / «+ Sumar 1 lugar» (5.31 #1): lo hace el mozo.
router.put('/sessions/:id/people', openSess, asyncHandler(async (req, res) => {
  const input = s.setSessionPeople.parse(req.body);
  res.json(await svc.setSessionPeople(req.tenantId, +req.params.id, input, req));
}));
router.post('/sessions/:id/close', openSess, asyncHandler(async (req, res) =>
  res.json(await svc.closeSession(req.tenantId, +req.params.id, req))));
// "Cambiar de mesa" (les da el sol, hace frío afuera): pasa la cuenta entera a una mesa libre.
router.post('/sessions/:id/move', openSess, asyncHandler(async (req, res) => {
  const { tableId } = s.moveSession.parse(req.body);
  res.json(await svc.moveSession(req.tenantId, +req.params.id, tableId, req));
}));
// "🙋 Llamar al mozo": el mozo toca "Ya voy" y el aviso se apaga. Alcanza
// con ver el salón (cualquier mozo puede atender el llamado).
router.post('/sessions/:id/waiter-call/clear', view, asyncHandler(async (req, res) =>
  res.json(await svc.clearWaiterCall(req.tenantId, +req.params.id, req))));
// Sacar a alguien de la mesa (5.14): el comensal sólo puede con quien no pidió;
// con quien ya pidió lo hace el personal. Sus pedidos quedan.
router.post('/sessions/:id/participants/:publicId/remove', openSess, asyncHandler(async (req, res) =>
  res.json(await svc.staffRemoveParticipant(req.tenantId, +req.params.id, req.params.publicId, req))));
// «🧾 Pedir la cuenta»: el personal la atiende ("Voy a cobrar"/"Ya voy").
// Ver el salón NO alcanza (lo tiene el rol de sólo lectura): hace falta poder
// abrir mesas (mozo) o cobrar (caja).
const canAttendBill = (req, res, next) => {
  if (!req.appUser) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  const p = req.appUser.permissions;
  if (req.appUser.isSuperadmin || p.has('tables:open_session') || p.has('payments:charge')) return next();
  return res.status(403).json({ error: 'Te falta el permiso "tables:open_session" o "payments:charge".', code: 'FORBIDDEN', details: { permission: 'tables:open_session' } });
};
router.post('/sessions/:id/bill-request/ack', canAttendBill, asyncHandler(async (req, res) =>
  res.json(await svc.ackBillRequest(req.tenantId, +req.params.id, req))));
// "Sigue ocupada": saca la marca de mesa colgada (ver tables.housekeeping.js).
router.post('/sessions/:id/reactivate', openSess, asyncHandler(async (req, res) =>
  res.json(await svc.reactivateSession(req.tenantId, +req.params.id, req))));
router.post('/sessions/:id/force-close', requirePermission('tables:force_close'), asyncHandler(async (req, res) => {
  const { reason } = s.closeSession.parse(req.body);
  res.json(await svc.forceCloseSession(req.tenantId, +req.params.id, reason, req));
}));

module.exports = router;
