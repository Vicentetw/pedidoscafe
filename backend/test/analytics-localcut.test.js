// Corte del día a la hora LOCAL de la sucursal (propuesto por QA,
// 2026-12-09): bordes exactos 00:00:00 / 23:59:59, devoluciones, ranking de
// productos y rollup con el mismo corte, otra zona horaria (Madrid), conteo
// de pedidos por categoría con dos líneas, y sucursal REAL de otra empresa.
// Datos cargados directo (pedidos marcados como cobrados, devoluciones
// insertadas): no se pasa por el motor de cobros ni el de reembolsos.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const orderSvc = require('../src/modules/orders/orders.service');
const an = require('../src/modules/analytics/analytics.service');
const { _localRange: lr, _tzOffsetMinutes: off } = require('../src/modules/analytics/analytics.service');
const { reportQuery } = require('../src/modules/analytics/analytics.schema');

const T = 998994;
const T2 = 998995;
const staff = { kind: 'staff', actorId: null, canAmendPaid: true, req: {} };
const ctx = {};
let pay = 0;
const day = (d) => ({ from: d, to: d });

// Pedido de mostrador cobrado, con su pago; `discount` se resta del total.
async function sale(branchId, items, utc, discount = 0) {
  const o = await orderSvc.createOrder(T, { branchId, channel: 'COUNTER' }, staff);
  for (const [productCode, qty] of items) await orderSvc.addItem(T, o.id, { productCode, qty }, staff);
  await db.query("UPDATE orders SET payment_status = 'PAID', status = 'DELIVERED', discount_total = ?, total = subtotal - ?, created_at = ? WHERE id = ?",
    [discount, discount, utc, o.id]);
  pay += 1;
  const [p] = await db.query(
    "INSERT INTO payments (public_id, tenant_id, branch_id, order_id, kind, provider, amount, status, external_reference) VALUES (?, ?, ?, ?, 'ORDER', 'CASH', 0, 'APPROVED', ?)",
    [`LC${String(pay).padStart(24, '0')}`, T, branchId, o.id, `lc-test-${pay}`]);
  return { orderId: o.id, paymentId: p.insertId };
}
const refund = (paymentId, amount, utc) =>
  db.query("INSERT INTO refunds (tenant_id, payment_id, amount, status, created_at) VALUES (?, ?, ?, 'APPROVED', ?)", [T, paymentId, amount, utc]);

before(async () => {
  for (const t of [T, T2]) await resetTenant(t);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?), (?, ?, ?)', [T, 'Corte local', 'lc-test', T2, 'Otra', 'lc-otra-test']);
  const [b1] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  const [b2] = await db.query('INSERT INTO branches (tenant_id, code, name, timezone) VALUES (?, ?, ?, ?)', [T, 'madrid', 'Madrid', 'Europe/Madrid']);
  const [b3] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T2, 'x', 'Ajena']);
  Object.assign(ctx, { centro: b1.insertId, madrid: b2.insertId, ajena: b3.insertId });
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c1] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'beb', 'Bebidas']);
  const [c2] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'com', 'Comidas']);
  for (const [c, code, name, price] of [[c1, 'cafe', 'Café', '1000.00'], [c1, 'te', 'Té', '600.00'], [c2, 'medialuna', 'Medialuna', '500.00']]) {
    await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, code, name, price]);
  }
  // Centro (UTC-3), bordes exactos:
  await sale(ctx.centro, [['cafe', 1]], '2026-03-10 02:59:59');                          // 23:59:59 del 09
  await sale(ctx.centro, [['cafe', 1]], '2026-03-10 03:00:00', 100);                     // 00:00:00 del 10, $900
  const o1 = await sale(ctx.centro, [['cafe', 2], ['te', 1]], '2026-03-11 02:59:59');    // 23:59:59 del 10, $2600, dos líneas Bebidas
  const o2 = await sale(ctx.centro, [['medialuna', 3]], '2026-03-11 03:00:00');          // 00:00:00 del 11, $1500
  await refund(o1.paymentId, '200.00', '2026-03-11 02:30:00');                           // 23:30 del 10
  await refund(o2.paymentId, '300.00', '2026-03-12 02:00:00');                           // 23:00 del 11
  // Madrid (UTC+1): 23:30 UTC del 10 = 00:30 del 11 allá.
  await sale(ctx.madrid, [['cafe', 1]], '2026-03-10 23:30:00');
});

after(async () => {
  for (const t of [T, T2]) await resetTenant(t);
  await db.end().catch(() => {});
});

const sum = (b, d) => an.salesSummary(T, { branchId: b, ...day(d) });

test('resumen: bordes 00:00:00 y 23:59:59 locales', async () => {
  const d10 = await sum(ctx.centro, '2026-03-10');
  assert.deepEqual([d10.ordersCount, d10.gross, d10.discounts, d10.net], [2, '3600.00', '100.00', '3500.00']);
  assert.equal((await sum(ctx.centro, '2026-03-09')).ordersCount, 1);
  assert.equal((await sum(ctx.centro, '2026-03-11')).ordersCount, 1);
});

test('devoluciones con corte local (resumen y Por día)', async () => {
  assert.equal((await sum(ctx.centro, '2026-03-10')).refunds, '200.00');
  assert.equal((await sum(ctx.centro, '2026-03-11')).refunds, '300.00');
  assert.equal((await sum(ctx.centro, '2026-03-12')).refunds, '0.00');
  const s = await an.dailySeries(T, { branchId: ctx.centro, from: '2026-03-09', to: '2026-03-11' });
  assert.deepEqual(s.map((x) => [x.date, x.ordersCount, x.net, x.refunds]),
    [['2026-03-09', 1, '1000.00', '0.00'], ['2026-03-10', 2, '3500.00', '200.00'], ['2026-03-11', 1, '1500.00', '300.00']]);
});

test('ranking de productos con corte local', async () => {
  const top = await an.topProducts(T, { branchId: ctx.centro, ...day('2026-03-10'), limit: 10 });
  assert.deepEqual(top.map((x) => [x.name, Number(x.qty), x.gross]), [['Café', 3, '3000.00'], ['Té', 1, '600.00']]);
});

test('producto/categoría: cantidad >1, dos líneas de la misma categoría cuentan un pedido', async () => {
  const r = (by) => an.salesReport(T, { branchId: ctx.centro, ...day('2026-03-10'), by });
  assert.deepEqual((await r('product')).rows.map((x) => [x.label, x.qty, x.ordersCount, x.gross]),
    [['Café', 3, 2, '3000.00'], ['Té', 1, 1, '600.00']]);
  const c = await r('category');
  assert.deepEqual(c.rows.map((x) => [x.label, x.qty, x.ordersCount, x.gross, x.share]), [['Bebidas', 4, 2, '3600.00', 100]]);
  assert.equal(c.totals.net, '3500.00');
});

test('por horario: 00 y 23 h locales', async () => {
  const h = await an.salesReport(T, { branchId: ctx.centro, ...day('2026-03-10'), by: 'hour' });
  assert.deepEqual(h.rows.map((x) => [x.key, x.label, x.net]), [['0', '00 a 01 h', '900.00'], ['23', '23 a 00 h', '2600.00']]);
});

test('sucursal en otra zona horaria (Madrid) usa su propia hora', async () => {
  assert.equal((await sum(ctx.madrid, '2026-03-10')).ordersCount, 0);
  assert.equal((await sum(ctx.madrid, '2026-03-11')).ordersCount, 1);
  const h = await an.salesReport(T, { branchId: ctx.madrid, ...day('2026-03-11'), by: 'hour' });
  assert.deepEqual(h.rows.map((x) => x.key), ['0']);
});

test('rollup diario y por producto con corte local', async () => {
  await an.recomputeRollup(T, { branchId: ctx.centro, from: '2026-03-09', to: '2026-03-11' });
  const roll = await an.getDailyRollup(T, { branchId: ctx.centro, from: '2026-03-09', to: '2026-03-11' });
  assert.deepEqual(roll.map((x) => [x.date, Number(x.orders_count), String(x.net), String(x.refunds)]),
    [['2026-03-09', 1, '1000.00', '0.00'], ['2026-03-10', 2, '3500.00', '200.00'], ['2026-03-11', 1, '1500.00', '300.00']]);
  const [p] = await db.query(`SELECT r.date, p.code, r.qty FROM product_sales_rollup r JOIN products p ON p.id = r.product_id
     WHERE r.tenant_id = ? AND r.branch_id = ? ORDER BY r.date, p.code`, [T, ctx.centro]);
  assert.deepEqual(p.map((x) => [x.date, x.code, Number(x.qty)]),
    [['2026-03-09', 'cafe', 1], ['2026-03-10', 'cafe', 3], ['2026-03-10', 'te', 1], ['2026-03-11', 'medialuna', 3]]);
});

test('sucursal REAL de otra empresa: rechazada en el reporte y en el resumen', async () => {
  for (const by of ['day', 'product', 'waiter']) {
    await assert.rejects(() => an.salesReport(T, { branchId: ctx.ajena, ...day('2026-03-10'), by }), /sucursal/);
  }
  await assert.rejects(() => sum(ctx.ajena, '2026-03-10'), /sucursal/);
});

// ---- cálculo de bordes, sin base
const noon = (d) => new Date(`${d}T12:00:00Z`);

test('desfase por zona horaria (zona inválida o vacía: Argentina)', () => {
  for (const [tz, d, exp] of [['America/Argentina/Buenos_Aires', '2026-03-10', -180], [null, '2026-03-10', -180],
    ['Mars/Olympus', '2026-03-10', -180], ['Europe/Madrid', '2026-03-10', 60], ['Europe/Madrid', '2026-07-10', 120],
    ['America/New_York', '2026-03-10', -240], ['Asia/Kolkata', '2026-03-10', 330], ['UTC', '2026-03-10', 0]]) {
    assert.equal(off(tz, noon(d)), exp, `${tz} ${d}`);
  }
});

test('bordes UTC: "hasta" inclusive, cota final exclusiva', () => {
  assert.deepEqual(lr({ timezone: 'America/Argentina/Buenos_Aires' }, '2026-03-10', '2026-03-10'),
    { from: '2026-03-10', to: '2026-03-10', fromUtc: '2026-03-10 03:00:00', toUtc: '2026-03-11 03:00:00', off: -180 });
  assert.equal(lr({ timezone: 'America/Argentina/Buenos_Aires' }, '2026-02-01', '2026-02-28').toUtc, '2026-03-01 03:00:00');
  assert.equal(lr({ timezone: 'Asia/Kolkata' }, '2026-03-10', '2026-03-10').fromUtc, '2026-03-09 18:30:00');
  assert.equal(lr({ timezone: 'UTC' }, '2025-12-31', '2025-12-31').toUtc, '2026-01-01 00:00:00');
});

test('tope del reporte: un año (366 días contando los dos extremos)', () => {
  const ok = (from, to, by = 'day') => reportQuery.safeParse({ branchId: '1', from, to, by }).success;
  assert.equal(ok('2025-01-01', '2025-12-31'), true);
  assert.equal(ok('2025-01-01', '2026-01-01'), true);
  assert.equal(ok('2025-01-01', '2026-01-02'), false);
  assert.equal(ok('2024-01-01', '2024-12-31'), true); // bisiesto
  assert.equal(ok('2026-03-10', '2026-03-10', 'DAY'), false);
});
