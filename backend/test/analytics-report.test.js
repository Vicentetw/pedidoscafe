// Reportes agrupados (GET /api/analytics/report) y corte del día a la hora
// LOCAL de la sucursal. Sólo lectura. Verifica:
// - cada agrupación (producto, categoría, mozo, mesa, horario, día de la
//   semana, día) suma lo correcto y por pedido da igual que el resumen;
// - no cuenta pedidos sin cobrar ni cobrados y después cancelados;
// - un pedido de las 22:30 argentinas (01:30 UTC del día siguiente) cuenta
//   para su día local, también en el resumen y en "Por día".
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const analytics = require('../src/modules/analytics/analytics.service');

const T = 998992;
const UID = 'test-report-ana';
const UID_OTHER = 'test-report-otro';
const analyticsRepo = require('../src/modules/analytics/analytics.repository');
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null, canAmendPaid: true, req: {} };
const DAY = { from: '2026-03-10', to: '2026-03-10' }; // martes
let ctx = {};
let n = 0;

async function tableOrder(productCode, qty) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `V${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode, qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return { sessionId: sess.id, orderId: o.id, code: `V${n}` };
}
const at = (orderId, utc) => db.query('UPDATE orders SET created_at = ? WHERE id = ?', [utc, orderId]);

before(async () => {
  await resetTenant(T);
  await db.query("DELETE FROM app_users WHERE firebase_uid IN (?, ?)", [UID, UID_OTHER]).catch(() => {});
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Reportes', 'reportes-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, ctx.branchId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c1] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'beb', 'Bebidas']);
  const [c2] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'com', 'Comidas']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c1.insertId, 'cafe', 'Café', '1000.00']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c2.insertId, 'medialuna', 'Medialuna', '500.00']);
  const [u] = await db.query(
    "INSERT INTO app_users (firebase_uid, email, display_name, tenant_id, status) VALUES (?, 'ana-rep@test.local', 'Ana', ?, 'active')", [UID, T]);

  // A: mesa con moza Ana, 2 cafés ($2000), cobrada, 12 h locales.
  const a = await tableOrder('cafe', 2);
  await db.query('UPDATE table_sessions SET waiter_user_id = ? WHERE id = ?', [u.insertId, a.sessionId]);
  await paySvc.chargeSession(T, a.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await at(a.orderId, '2026-03-10 15:00:00');
  ctx.a = a;
  // B: mesa sin mozo, 1 medialuna ($500), cobrada, 12 h locales.
  const b2 = await tableOrder('medialuna', 1);
  await paySvc.chargeSession(T, b2.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await at(b2.orderId, '2026-03-10 15:00:00');
  ctx.b = b2;
  // C: mostrador, 1 café con $100 de descuento ($900), 22:30 locales
  // = 01:30 UTC del 11. Se marca cobrado directo: acá sólo importa leerlo.
  const cOrder = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, cOrder.id, { productCode: 'cafe', qty: 1 }, staff);
  await db.query("UPDATE orders SET payment_status = 'PAID', status = 'DELIVERED', discount_total = 100, total = subtotal - 100 WHERE id = ?", [cOrder.id]);
  await at(cOrder.id, '2026-03-11 01:30:00');
  // D: sin cobrar -> no es venta.
  const d = await tableOrder('cafe', 1);
  await at(d.orderId, '2026-03-10 15:00:00');
  // E: cobrado y después cancelado -> no es venta.
  const e = await tableOrder('cafe', 1);
  await paySvc.chargeSession(T, e.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await orderSvc.cancelOrder(T, e.orderId, { reason: 'se fue' }, staff);
  await at(e.orderId, '2026-03-10 15:00:00');

  // 12/03: F, mesa con un "mozo" que no es de esta empresa (usuario sin
  // empresa, como el soporte) -> no se muestra su nombre. G, para llevar.
  const [o] = await db.query(
    "INSERT INTO app_users (firebase_uid, email, display_name, tenant_id, status) VALUES (?, 'otro-rep@test.local', 'Nombre Ajeno', NULL, 'active')", [UID_OTHER]);
  const f = await tableOrder('cafe', 1);
  await db.query('UPDATE table_sessions SET waiter_user_id = ? WHERE id = ?', [o.insertId, f.sessionId]);
  await paySvc.chargeSession(T, f.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await at(f.orderId, '2026-03-12 15:00:00');
  const g = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'TAKEAWAY' }, staff);
  await orderSvc.addItem(T, g.id, { productCode: 'medialuna', qty: 2 }, staff);
  await db.query("UPDATE orders SET payment_status = 'PAID', status = 'DELIVERED' WHERE id = ?", [g.id]);
  await at(g.id, '2026-03-12 15:00:00');
});

after(async () => {
  await resetTenant(T);
  await db.query("DELETE FROM app_users WHERE firebase_uid IN (?, ?)", [UID, UID_OTHER]).catch(() => {});
  await db.end().catch(() => {});
});

const report = (by, range = DAY) => analytics.salesReport(T, { branchId: ctx.branchId, ...range, by });
const cents = (s) => Math.round(Number(s) * 100);
const sumNet = (rows) => rows.reduce((a, r) => a + cents(r.net), 0);

test('totales: sólo lo cobrado y no cancelado del día local, igual que el resumen', async () => {
  const r = await report('day');
  assert.equal(r.totals.ordersCount, 3);
  assert.equal(r.totals.net, '3400.00');
  assert.equal(r.totals.gross, '3500.00');
  assert.equal(r.totals.discounts, '100.00');
  assert.deepEqual(r.branch, { id: ctx.branchId, name: 'Centro' });
  const s = await analytics.salesSummary(T, { branchId: ctx.branchId, ...DAY });
  assert.equal(s.net, r.totals.net);
  assert.equal(s.ordersCount, r.totals.ordersCount);
});

test('por producto y por categoría: cantidades e importe de las líneas', async () => {
  const p = await report('product');
  assert.deepEqual(p.rows.map((x) => [x.label, x.qty, x.gross, x.share]), [['Café', 3, '3000.00', 85.7], ['Medialuna', 1, '500.00', 14.3]]);
  const c = await report('category');
  assert.deepEqual(c.rows.map((x) => [x.label, x.qty, x.gross]), [['Bebidas', 3, '3000.00'], ['Comidas', 1, '500.00']]);
});

test('por mozo y por mesa: mostrador aparte y la suma da el neto', async () => {
  const w = await report('waiter');
  assert.deepEqual(w.rows.map((x) => [x.label, x.ordersCount, x.net]), [['Ana', 1, '2000.00'], ['Mostrador', 1, '900.00'], ['Sin mozo', 1, '500.00']]);
  assert.equal(sumNet(w.rows), cents(w.totals.net));
  const t = await report('table');
  assert.deepEqual(t.rows.map((x) => [x.label, x.net]), [[`Mesa ${ctx.a.code}`, '2000.00'], ['Mostrador', '900.00'], [`Mesa ${ctx.b.code}`, '500.00']]);
  assert.equal(sumNet(t.rows), cents(t.totals.net));
});

test('por horario, día de la semana y día: hora argentina', async () => {
  const h = await report('hour');
  assert.deepEqual(h.rows.map((x) => [x.key, x.label, x.ordersCount, x.net]), [['12', '12 a 13 h', 2, '2500.00'], ['22', '22 a 23 h', 1, '900.00']]);
  const wd = await report('weekday');
  assert.deepEqual(wd.rows.map((x) => [x.label, x.ordersCount, x.net]), [['Martes', 3, '3400.00']]);
  const d = await report('day');
  assert.deepEqual(d.rows.map((x) => [x.key, x.net]), [['2026-03-10', '3400.00']]);
});

test('el pedido de las 22:30 no cae en el día siguiente (tampoco en el resumen ni en "Por día")', async () => {
  const next = { from: '2026-03-11', to: '2026-03-11' };
  assert.equal((await report('day', next)).totals.ordersCount, 0);
  assert.equal((await analytics.salesSummary(T, { branchId: ctx.branchId, ...next })).ordersCount, 0);
  const series = await analytics.dailySeries(T, { branchId: ctx.branchId, from: '2026-03-09', to: '2026-03-11' });
  assert.deepEqual(series.map((x) => [x.date, x.ordersCount, x.net]), [['2026-03-10', 3, '3400.00']]);
});

test('sin ventas en el período: filas vacías y total en cero', async () => {
  const r = await report('product', { from: '2025-01-01', to: '2025-01-31' });
  assert.deepEqual(r.rows, []);
  assert.equal(r.totals.ordersCount, 0);
});

test('sucursal de otra empresa: rechazada', async () => {
  await assert.rejects(() => analytics.salesReport(T, { branchId: 999999, ...DAY, by: 'day' }), /sucursal/);
});

const D12 = { from: '2026-03-12', to: '2026-03-12' };

test('mozo de otra empresa: "Otro usuario", sin su nombre; para llevar aparte de mostrador', async () => {
  const w = await report('waiter', D12);
  assert.deepEqual(w.rows.map((x) => [x.key, x.label, x.net]).sort(), [['ch-TAKEAWAY', 'Para llevar', '1000.00'], ['other', 'Otro usuario', '1000.00']]);
  assert.ok(!JSON.stringify(w).includes('Ajeno'));
  const t = await report('table', D12);
  assert.ok(t.rows.some((x) => x.label === 'Para llevar'));
});

test('mismo resultado aunque la sesión de la base no esté en UTC', async () => {
  const range = analytics._localRange({ timezone: 'America/Argentina/Buenos_Aires' }, '2026-03-10', '2026-03-10');
  const conn = await db.getConnection();
  try {
    await conn.query("SET time_zone = '-03:00'");
    const days = await analyticsRepo.groupedReport(T, ctx.branchId, range, 'day', conn);
    assert.deepEqual(days.map((x) => [x.k, String(x.net)]), [['2026-03-10', '3400.00']]);
    const hours = await analyticsRepo.groupedReport(T, ctx.branchId, range, 'hour', conn);
    assert.deepEqual(hours.map((x) => [Number(x.k), Number(x.orders_count)]), [[12, 2], [22, 1]]);
    const sum = await analyticsRepo.salesSummary(T, ctx.branchId, range, conn);
    assert.equal(Number(sum.orders_count), 3);
    await conn.query("SET time_zone = '+05:30'");
    const sum2 = await analyticsRepo.salesSummary(T, ctx.branchId, range, conn);
    assert.equal(Number(sum2.orders_count), 3);
  } finally {
    await conn.query("SET time_zone = '+00:00'").catch(() => {});
    conn.release();
  }
});

test('recalcular el rollup borra filas viejas del rango (p. ej. cortadas en UTC)', async () => {
  await db.query('INSERT INTO daily_sales_rollup (tenant_id, branch_id, date, orders_count, gross, discounts, net, tips, refunds, avg_ticket) VALUES (?, ?, ?, 1, 900, 0, 900, 0, 0, 900)',
    [T, ctx.branchId, '2026-03-11']);
  await analytics.recomputeRollup(T, { branchId: ctx.branchId, from: '2026-03-09', to: '2026-03-11' });
  const rows = await analytics.getDailyRollup(T, { branchId: ctx.branchId, from: '2026-03-09', to: '2026-03-11' });
  assert.deepEqual(rows.map((r) => [r.date, Number(r.orders_count), String(r.net)]), [['2026-03-10', 3, '3400.00']]);
});
