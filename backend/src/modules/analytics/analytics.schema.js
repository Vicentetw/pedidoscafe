const { z } = require('zod');

// La fecha tiene que existir (2026-02-31 o el mes 13 dan 422, no un 500).
const realDate = (v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
const dateStr = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha: YYYY-MM-DD.').refine(realDate, 'Esa fecha no existe.');

const dateRange = z.object({
  branchId: z.coerce.number().int().positive(),
  from: dateStr,
  to: dateStr,
}).refine((v) => v.from <= v.to, { message: '"from" no puede ser posterior a "to".' });

const topProductsQuery = z.object({
  branchId: z.coerce.number().int().positive(),
  from: dateStr,
  to: dateStr,
  limit: z.coerce.number().int().positive().max(100).optional(),
}).refine((v) => v.from <= v.to, { message: '"from" no puede ser posterior a "to".' });

// Reporte agrupado: hasta un año por consulta (acota el costo en la base).
const REPORT_BY = ['product', 'category', 'waiter', 'table', 'hour', 'weekday', 'day'];
const MAX_DAYS = 366;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const reportQuery = z.object({
  branchId: z.coerce.number().int().positive(),
  from: dateStr,
  to: dateStr,
  by: z.enum(REPORT_BY, { message: 'Elegí cómo agrupar: producto, categoría, mozo, mesa, horario, día de la semana o día.' }),
})
  .refine((v) => v.from <= v.to, { message: '"from" no puede ser posterior a "to".' })
  .refine((v) => daysBetween(v.from, v.to) < MAX_DAYS, { message: 'Elegí hasta un año.' });

module.exports = { dateRange, topProductsQuery, reportQuery, REPORT_BY };
