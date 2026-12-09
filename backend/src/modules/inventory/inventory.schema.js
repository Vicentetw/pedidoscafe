const { z } = require('zod');

// Se pasa solo a minúsculas (2026-12-09, igual que en el Menú). Al crear un
// ingrediente es opcional: si falta, se arma desde el nombre.
const code = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
  z.string().min(1, 'Falta el código.').max(48, 'El código puede tener hasta 48 caracteres.')
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'El código sólo puede tener minúsculas sin tilde, números, guión (-) y guión bajo (_).')
);
const optCode = z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), code.optional());
const qty = z.coerce.number().positive().max(1e9).multipleOf(0.001, 'Máximo 3 decimales.');
const money = z.coerce.number().nonnegative().max(1e8).multipleOf(0.01);

const createIngredient = z.object({
  code: optCode,
  name: z.string().trim().min(2).max(120),
  unit: z.enum(['g', 'kg', 'ml', 'l', 'unit']).default('unit'),
  isTracked: z.boolean().default(true),
});
const updateIngredient = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  unit: z.enum(['g', 'kg', 'ml', 'l', 'unit']).optional(),
  isTracked: z.boolean().optional(),
});

const setRecipe = z.object({
  yieldQty: z.coerce.number().positive().max(1e6).default(1),
  items: z.array(z.object({ ingredientCode: code, qty })).min(1).max(60),
});

const adjustStock = z.object({
  ingredientCode: code,
  newOnHand: z.coerce.number().nonnegative().max(1e9).multipleOf(0.001),
  waste: z.boolean().default(false),
  reason: z.string().trim().max(300).optional(),
});
const setReorderPoint = z.object({ ingredientCode: code, value: z.coerce.number().nonnegative().max(1e9).nullable() });

const createPurchase = z.object({
  supplierId: z.coerce.number().int().positive().nullable().optional(),
  note: z.string().trim().max(300).optional(),
  items: z.array(z.object({ ingredientCode: code, qty, unitCost: money.default(0) })).min(1).max(200),
});
const createSupplier = z.object({ code, name: z.string().trim().min(2).max(160) });

// Stock de un producto (stock simple, migración 0015): el nuevo total.
const productStock = z.object({ qty: z.coerce.number().int('Sin decimales.').min(0, 'No puede ser negativo.').max(999999) });

module.exports = {
  productStock, createIngredient, updateIngredient, setRecipe, adjustStock, setReorderPoint, createPurchase, createSupplier };
