const express = require('express');
const asyncHandler = require('../../http/asyncHandler');
const { tableSessionMiddleware } = require('../../auth/sessionToken');
const { handleGuestStream } = require('../../http/sse');
const s = require('./tables.schema');
const svc = require('./tables.service');

// Endpoints del comensal YA en una sesión de mesa. Bajo /api/session,
// gateados por el table_session_token (JWT) — NO por Firebase. El scope
// (tenant/branch/table/session/participant) sale del token, nunca del body.
const router = express.Router();

// El stream se engancha antes del parser de errores para poder escribir SSE.
router.get('/stream', tableSessionMiddleware, handleGuestStream);

router.use(tableSessionMiddleware);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await svc.getGuestSession(req.tableSession));
  })
);

router.post(
  '/participants',
  asyncHandler(async (req, res) => {
    const input = s.addParticipant.parse(req.body);
    res.status(201).json(await svc.addGuestParticipant(req.tableSession, input));
  })
);

// «No lo conozco»: avisa al personal que alguien que se sumó no es del grupo.
router.post('/participants/:publicId/report', asyncHandler(async (req, res) => {
  if (String(req.params.publicId).length > 40) return res.status(404).json({ error: 'Esa persona no está en la mesa.', code: 'NOT_FOUND' });
  res.json(await svc.reportUnknownGuest(req.tableSession, req.params.publicId));
}));

// Cambiarse el nombre (p. ej. quien entró como "Ana 2").
router.patch('/me', asyncHandler(async (req, res) => {
  const { displayName } = s.renameSelf.parse(req.body);
  res.json(await svc.renameSelf(req.tableSession, displayName));
}));

router.delete(
  '/participants/:publicId',
  asyncHandler(async (req, res) => {
    res.json(await svc.removeGuestParticipant(req.tableSession, req.params.publicId));
  })
);

router.post(
  '/invite',
  asyncHandler(async (req, res) => {
    res.status(201).json(await svc.createInvite(req.tableSession));
  })
);

// "🙋 Llamar al mozo": sin body; el scope sale del token.
router.post(
  '/call-waiter',
  asyncHandler(async (req, res) => {
    res.json(await svc.callWaiter(req.tableSession));
  })
);

// «🧾 Pedir la cuenta»: sin body; el alcance sale del token.
router.post('/request-bill', asyncHandler(async (req, res) => {
  res.json(await svc.requestBill(req.tableSession));
}));
// "Ya no, gracias" (sólo quien la pidió).
router.delete('/request-bill', asyncHandler(async (req, res) => {
  res.json(await svc.cancelBillRequest(req.tableSession));
}));

router.put(
  '/order-mode',
  asyncHandler(async (req, res) => {
    const { orderMode } = s.setOrderMode.parse(req.body);
    res.json(await svc.setOrderMode(req.tableSession, orderMode));
  })
);

module.exports = router;
