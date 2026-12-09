const { z } = require('zod');

const money = z.coerce.number().nonnegative().max(1e8).multipleOf(0.01);

const createRegister = z.object({
  // Opcional desde 2026-12-09: si no viene, se arma del nombre ("Caja 1" → "caja-1").
  code: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v),
    z.string().max(40).regex(/^[a-z0-9][a-z0-9_-]*$/, 'El código sólo puede tener minúsculas sin tilde, números, guión (-) y guión bajo (_).').optional()),
  name: z.string().trim().min(2).max(80),
});

const openRegister = z.object({ openingAmount: money.default(0) });
const closeSession = z.object({ closingAmount: money });
const addMovement = z.object({
  type: z.enum(['PAYOUT', 'DEPOSIT', 'ADJUST']), // SALE/REFUND los genera el sistema, no se cargan a mano
  amount: z.coerce.number().max(1e8).multipleOf(0.01), // ADJUST puede ser negativo
  reason: z.string().trim().min(2).max(300),
});

module.exports = { createRegister, openRegister, closeSession, addMovement };
