const express = require('express');
const { z } = require('zod');
const asyncHandler = require('../../http/asyncHandler');
const { requireTenantId, requirePermission } = require('../../auth/appUserMiddleware');
const { ValidationError } = require('../../errors');
const { writeAudit } = require('../../audit/audit');
const repo = require('./settings.repository');

// Configuración por negocio (prompt.txt §70). Claves conocidas con su
// validación; el resto se rechaza para no llenar la tabla de basura.
// Todas opcionales — si no hay fila, el módulo que la consume usa su default.
const KEYS = {
  'orders.reservation_ttl_minutes': z.number().int().min(1).max(240),
  'orders.abandon_timeout_minutes': z.number().int().min(1).max(240),
  'tips.mode': z.enum(['off', 'fixed', 'percent', 'free']),
  'tips.percent_options': z.array(z.number().min(0).max(100)).max(6),
  'loyalty.points_per_amount': z.number().min(0),
  'loyalty.points_expire_days': z.number().int().min(0),
  'alcohol.min_age': z.number().int().min(0).max(30),
  'cancellation.free_window_minutes': z.number().int().min(0).max(120),
  'currency': z.string().length(3),
  // Modo de pedido "cada uno lo suyo" — oculto por defecto (Fase post-roadmap,
  // pedido en la aceptación): sin esta fila (o en false), la mesa sólo
  // ofrece un pedido único para todos. tables.service.js lo lee para
  // decidir si mostrar la opción al comensal Y para rechazarla server-side
  // si alguien la manda igual sin tenerla habilitada.
  'orders.allow_individual_payment': z.boolean(),
  // "Cada empresa configura si el mozo puede cobrar" (pedido en la
  // aceptación) — oculto/en false por defecto. Lo lee
  // appUserRepository.findByFirebaseUid para sumarle payments:view/
  // payments:charge a cualquier usuario con el rol "mozo", sin tocar el
  // rol de sistema (que es compartido por todas las empresas).
  'staff.mozo_can_charge': z.boolean(),
  // Mantenimiento automático de mesas (falla 8, parte 2A — ver
  // tables.housekeeping.js). Una mesa CON SALDO nunca se cierra sola.
  'tables.housekeeping_enabled': z.boolean(),             // default true
  'tables.auto_release_minutes': z.number().int().min(5).max(720),   // sin consumo → se libera (default 60)
  'tables.paid_autoclose_minutes': z.number().int().min(5).max(720), // saldada → se cierra (default 30)
  'payments.mp_pending_expire_minutes': z.number().int().min(5).max(1440), // pago de MP a medias → vence (default 30)
  'payments.mp_refunds_enabled': z.boolean(),             // devolver por MP desde el sistema (default false: sólo anotar la hecha por fuera; F0-pre)
  'tables.close_when_paid': z.boolean(),                  // true = se cierra apenas queda paga; default false (sigue abierta)
  'tables.guest_remove_only_without_orders': z.boolean(), // el comensal sólo saca a quien no pidió (default true; 5.14)
  'orders.guest_send_scope': z.enum(['own', 'table']),     // "Ya pedimos todo": sólo lo propio (default 'own') o toda la mesa
  'kitchen.counter_deliver_staff': z.boolean(),            // mostrador: mozos/caja/cocina marcan entregado (default true)
  'tables.waiters_can_reassign': z.boolean(),              // los mozos pueden pasarse mesas (default false: sólo encargado/dueño)
  'tables.qr_mode': z.enum(['print', 'show']),             // QR impreso (default) o lo muestra el mozo (puede cambiarlo)
  'tables.join_notice': z.boolean(),                       // aviso «Se sumó X» a la mesa (default true; 5.14)
  'tables.qr_confirm_each_person': z.boolean(),          // además, el primer pedido de cada persona que se suma después (default false; 5.31 #3)
  'tables.confirm_first_qr_order': z.boolean(),           // el mozo confirma el primer pedido de una mesa abierta por QR (default true; 5.31 #3)
  'tables.claim_same_device': z.boolean(),                // "soy yo" sólo desde el mismo celular (default true; 5.15)
  'tables.stale_hours': z.number().int().min(1).max(48),            // con saldo → "colgada" (default 3)
  'tables.day_close_hour': z.number().int().min(0).max(23).nullable(), // hora local de cierre del día (default 4; null = sin cierre del día)
  'tables.invite_minutes': z.number().int().min(10).max(1440),
  'tables.guest_idle_minutes': z.number().int().min(10).max(360),   // sin movimiento → el comensal vuelve a escanear para pedir (default 45)       // cuánto dura el link de 📤 Invitar (default 60); igual vence al cerrarse la mesa
};

const router = express.Router();
router.use(requireTenantId);

router.get(
  '/',
  requirePermission('settings:view'),
  asyncHandler(async (req, res) => {
    const branchId = req.query.branchId ? Number(req.query.branchId) : null;
    res.json({ data: await repo.getAll(req.tenantId, branchId), knownKeys: Object.keys(KEYS) });
  })
);

router.put(
  '/:key',
  requirePermission('settings:manage'),
  asyncHandler(async (req, res) => {
    const key = req.params.key;
    const validator = KEYS[key];
    if (!validator) throw new ValidationError(`"${key}" no es una clave de configuración conocida.`);
    const branchId = req.query.branchId ? Number(req.query.branchId) : null;

    const parsed = z.object({ value: validator }).parse(req.body);
    const before = await repo.get(req.tenantId, key, branchId);
    await repo.set(req.tenantId, key, parsed.value, { branchId, updatedBy: req.appUser?.id });
    await writeAudit({
      req,
      tenantId: req.tenantId,
      branchId,
      entityType: 'setting',
      entityId: key,
      action: 'update',
      before: { value: before },
      after: { value: parsed.value },
    });
    res.json({ key, value: parsed.value, branchId });
  })
);

module.exports = router;
