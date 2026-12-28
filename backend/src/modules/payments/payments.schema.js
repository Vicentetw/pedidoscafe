const { z } = require('zod');

const money = z.coerce.number().positive().max(1e8).multipleOf(0.01);

const chargeSessionStaff = z.object({
  mode: z.enum(['GROUP', 'INDIVIDUAL', 'SPLIT']),
  participantId: z.string().trim().min(10).max(30).optional(), // public_id (ULID) — requerido si mode=INDIVIDUAL
  amount: money.optional(), // requerido si mode=SPLIT
  provider: z.enum(['CASH', 'MERCADOPAGO']),
  tipAmount: z.coerce.number().min(0).max(1e8).multipleOf(0.01).default(0),
  cashSessionId: z.coerce.number().int().positive().optional(), // caja abierta que cobra (opcional)
});
// El comensal sólo paga lo suyo o toda la mesa, y sólo online — el
// efectivo lo cobra el mostrador, no el propio comensal.
const chargeSessionGuest = z.object({
  mode: z.enum(['GROUP', 'INDIVIDUAL']),
  tipAmount: z.coerce.number().min(0).max(1e8).multipleOf(0.01).default(0),
});

const splitEqual = z.object({
  parts: z.coerce.number().int().min(2).max(20),
  cashSessionId: z.coerce.number().int().positive().optional(),
});

const chargeOrder = z.object({
  provider: z.enum(['CASH', 'MERCADOPAGO']),
  tipAmount: z.coerce.number().min(0).max(1e8).multipleOf(0.01).default(0),
  cashSessionId: z.coerce.number().int().positive().optional(),
});

const refund = z.object({
  amount: money.optional(), // sin monto = devolución total de lo que quede pendiente
  reason: z.string().trim().min(2).max(300),
  // «Registrar devolución hecha por fuera» (MP): literal true, nunca coerce
  // ("false" se volvería true). Ignorado en efectivo.
  manual: z.literal(true).optional(),
  mpOperationId: z.string().trim().max(40).optional(),
});

// Conciliación como lista de tareas: archivar casos (no mueve plata).
const reconciliationQuery = z.object({
  branchId: z.coerce.number().int().positive(),
  offset: z.coerce.number().int().min(0).max(1e6).default(0),
});
const resolveCases = z.object({
  branchId: z.coerce.number().int().positive(),
  resolution: z.enum(['TEST', 'LOSS', 'NOT_CLAIMED', 'EXCHANGED', 'RETURNED_BEFORE']),
  cases: z.array(z.object({
    type: z.enum(['EXCESS', 'UNPAID_ORDER', 'FORCED', 'CANCELLED', 'OVERPAID']),
    id: z.coerce.number().int().positive(),
    amount: z.string().regex(/^\d{1,10}\.\d{2}$/),
  })).min(1).max(200),
});
// «Ya devolví la plata»: anota una devolución que ya se hizo.
const returnCase = z.object({
  branchId: z.coerce.number().int().positive(),
  type: z.enum(['EXCESS', 'CANCELLED', 'OVERPAID']),
  id: z.coerce.number().int().positive(),
  amount: z.string().regex(/^\d{1,10}\.\d{2}$/),
  method: z.enum(['CASH', 'MERCADOPAGO', 'TRANSFER']),
  cashSessionId: z.coerce.number().int().positive().optional(),
  operationId: z.string().trim().max(40).optional(),
  receivedBy: z.string().trim().max(60).optional(),
  confirmRepeat: z.literal(true).optional(),
  confirmCovered: z.literal(true).optional(),
}).refine((v) => v.method !== 'CASH' || v.cashSessionId, { message: 'Elegí de qué caja salió la plata.', path: ['cashSessionId'] });

// «Usar para lo que falta»: `use` es el monto que la pantalla mostró.
const useCase = z.object({
  branchId: z.coerce.number().int().positive(),
  type: z.literal('EXCESS'),
  id: z.coerce.number().int().positive(),
  amount: z.string().regex(/^\d{1,10}\.\d{2}$/),
  use: z.string().regex(/^\d{1,10}\.\d{2}$/),
});

module.exports = { chargeSessionStaff, chargeSessionGuest, splitEqual, chargeOrder, refund, reconciliationQuery, resolveCases, returnCase, useCase };
