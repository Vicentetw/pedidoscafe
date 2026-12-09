const repo = require('./analytics.repository');
const branchRepo = require('../platform/branches.repository');
const { toCents, fromCents } = require('../catalog/pricing');
const { withTransaction } = require('../../withTransaction');
const { ValidationError } = require('../../errors');
const { logger } = require('../../logger');

async function assertBranch(tenantId, branchId) {
  const branch = await branchRepo.findById(tenantId, branchId);
  if (!branch) throw new ValidationError('Esa sucursal no existe.');
  return branch;
}

const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';

// Minutos que hay que sumarle a una hora UTC para tener la hora local de
// `tz` en el instante `at` (Argentina: -180). Si la zona es inválida, se
// usa la de Argentina.
function tzOffsetMinutes(tz, at) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz || DEFAULT_TZ, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch {
    logger.warn('analytics_invalid_timezone', { tz });
    return tzOffsetMinutes(DEFAULT_TZ, at);
  }
  const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

const sqlUtc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// Días LOCALES de la sucursal -> bordes en UTC para comparar created_at.
// Un solo desfase para todo el rango, medido al mediodía de `from`.
// Argentina no tiene horario de verano; en una zona que lo tenga, si el
// período cruza el cambio, los días posteriores quedan corridos una hora.
function localRange(branch, from, to) {
  const off = tzOffsetMinutes(branch.timezone, new Date(`${from}T12:00:00Z`));
  const fromMs = Date.parse(`${from}T00:00:00Z`) - off * 60000;
  const toMs = Date.parse(`${to}T00:00:00Z`) + 86400000 - off * 60000;
  return { from, to, fromUtc: sqlUtc(fromMs), toUtc: sqlUtc(toMs), off };
}

// GMV/Revenue/Average Ticket/Orders/Customers/Repeat Rate/Preparation Time
// del prompt.txt §51 — LTV/Conversion/Stock Turnover/Waste/Food Cost/Gross
// Margin quedan afuera: no hay un método de costeo definido para los
// ingredientes (purchase_items.unit_cost es por compra, no un "costo
// actual"), y LTV/Conversion necesitan datos que este sistema no registra
// (tráfico/visitas). Ver FASE12.md.
async function salesSummary(tenantId, { branchId, from, to }) {
  const range = localRange(await assertBranch(tenantId, branchId), from, to);
  const [summary, refunds, repeat] = await Promise.all([
    repo.salesSummary(tenantId, branchId, range),
    repo.refundsTotal(tenantId, branchId, range),
    repo.repeatCustomers(tenantId, branchId, range),
  ]);
  const ordersCount = Number(summary.orders_count);
  const netCents = toCents(summary.net);
  const avgTicketCents = ordersCount > 0 ? Math.round(netCents / ordersCount) : 0;
  return {
    from, to, ordersCount,
    gross: summary.gross, discounts: summary.discounts, net: summary.net, tips: summary.tips,
    refunds: fromCents(toCents(refunds)),
    avgTicket: fromCents(avgTicketCents),
    customers: Number(summary.customers),
    repeatCustomers: repeat.repeatCustomers,
    repeatRate: repeat.distinctCustomers > 0 ? Number((repeat.repeatCustomers / repeat.distinctCustomers).toFixed(4)) : 0,
    avgPrepMinutes: summary.avg_prep_minutes != null ? Number(Number(summary.avg_prep_minutes).toFixed(1)) : null,
  };
}

async function topProducts(tenantId, { branchId, from, to, limit }) {
  const range = localRange(await assertBranch(tenantId, branchId), from, to);
  const rows = await repo.topProducts(tenantId, branchId, range, { limit });
  return rows.map((r) => ({ productId: r.product_id, name: r.name, qty: r.qty, gross: r.gross }));
}

async function dailySeries(tenantId, { branchId, from, to }) {
  const range = localRange(await assertBranch(tenantId, branchId), from, to);
  const [sales, refunds] = await Promise.all([
    repo.dailySeries(tenantId, branchId, range),
    repo.dailyRefunds(tenantId, branchId, range),
  ]);
  const refundsByDate = new Map(refunds.map((r) => [r.date, r.refunds]));
  return sales.map((d) => ({
    date: d.date, ordersCount: Number(d.orders_count), gross: d.gross, discounts: d.discounts, net: d.net, tips: d.tips,
    refunds: refundsByDate.get(d.date) ?? '0.00',
    avgTicket: fromCents(Number(d.orders_count) > 0 ? Math.round(toCents(d.net) / Number(d.orders_count)) : 0),
  }));
}

// Puebla daily_sales_rollup/product_sales_rollup a partir de las mismas
// consultas directas — no es el camino que usa el dashboard de esta fase
// (ver la migración), pero deja el esquema de ARQUITECTURA_V1 realmente
// funcional, no vacío.
async function recomputeRollup(tenantId, { branchId, from, to }) {
  const range = localRange(await assertBranch(tenantId, branchId), from, to);
  const [daily, dailyProducts] = await Promise.all([
    repo.dailySeries(tenantId, branchId, range),
    repo.dailyProductSeries(tenantId, branchId, range),
  ]);
  const refunds = await repo.dailyRefunds(tenantId, branchId, range);
  const refundsByDate = new Map(refunds.map((r) => [r.date, r.refunds]));

  await withTransaction(async (conn) => {
    await repo.clearRollupRange(tenantId, branchId, range, conn);
    for (const d of daily) {
      const ordersCount = Number(d.orders_count);
      const avgTicketCents = ordersCount > 0 ? Math.round(toCents(d.net) / ordersCount) : 0;
      await repo.upsertDailyRollup(tenantId, branchId, {
        date: d.date, ordersCount, gross: d.gross, discounts: d.discounts, net: d.net, tips: d.tips,
        refunds: refundsByDate.get(d.date) ?? '0.00', avgTicket: fromCents(avgTicketCents),
      }, conn);
    }
    for (const p of dailyProducts) {
      await repo.upsertProductRollup(tenantId, branchId, { date: p.date, productId: p.product_id, qty: p.qty, gross: p.gross }, conn);
    }
  });
  return { daysRecomputed: daily.length, productDaysRecomputed: dailyProducts.length };
}

async function getDailyRollup(tenantId, { branchId, from, to }) {
  await assertBranch(tenantId, branchId);
  return repo.listDailyRollup(tenantId, branchId, { from, to });
}

const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const LINE_LEVEL = new Set(['product', 'category']);

// Reporte agrupado (sólo lectura). Totales = mismo criterio que el resumen
// (pedido cobrado y no cancelado, días locales). share = porcentaje sobre
// el total de la columna que se muestra (neto por pedido; bruto de líneas
// para producto/categoría), calculado en centavos.
async function salesReport(tenantId, { branchId, from, to, by }) {
  const branch = await assertBranch(tenantId, branchId);
  const range = localRange(branch, from, to);
  const summary = await repo.salesSummary(tenantId, branchId, range);
  const rows = await repo.groupedReport(tenantId, branchId, range, by);
  const lineLevel = LINE_LEVEL.has(by);
  const base = rows.reduce((acc, r) => acc + toCents(lineLevel ? r.gross : r.net), 0);
  const label = (r) => {
    if (by === 'hour') return `${String(r.k).padStart(2, '0')} a ${String((Number(r.k) + 1) % 24).padStart(2, '0')} h`;
    if (by === 'weekday') return WEEKDAYS[Number(r.k)] ?? String(r.k);
    return r.label == null ? '' : String(r.label);
  };
  return {
    branch: { id: branch.id, name: branch.name },
    from, to, by,
    totals: { ordersCount: Number(summary.orders_count), gross: summary.gross, discounts: summary.discounts, net: summary.net },
    rows: rows.map((r) => {
      const amountCents = toCents(lineLevel ? r.gross : r.net);
      const row = { key: String(r.k), label: label(r), ordersCount: Number(r.orders_count), gross: fromCents(toCents(r.gross)) };
      if (lineLevel) row.qty = Number(r.qty);
      else { row.discounts = fromCents(toCents(r.discounts)); row.net = fromCents(toCents(r.net)); }
      row.share = base > 0 ? Number(((amountCents * 100) / base).toFixed(1)) : 0;
      return row;
    }),
  };
}

module.exports = { salesSummary, topProducts, dailySeries, recomputeRollup, getDailyRollup, salesReport, _localRange: localRange, _tzOffsetMinutes: tzOffsetMinutes };
