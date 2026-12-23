// KNOWN_ISSUES 5.47: Conciliación tiene que decir de qué mesa o pedido es cada
// caso, no sólo cuántos hay. Es de lectura: no cambia ningún importe.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const paySvc = require('../src/modules/payments/payments.service');
const payRepo = require('../src/modules/payments/payments.repository');

const T = 998947;
let branchId; let sessionId; let orderId;

async function refund(fields, amount) {
  const { id } = await payRepo.createPayment(T, { branchId, provider: 'MERCADOPAGO', amount, ...fields });
  await payRepo.setPaymentStatus(T, id, 'APPROVED');
  await payRepo.createRefund(T, id, { amount, status: 'PENDING', reason: 'ya estaba saldada' });
}

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Detalle', 'concil-detalle-test']);
  [{ insertId: branchId }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  const [tb] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, branchId, 'M5']);
  [{ insertId: sessionId }] = await db.query(
    "INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status, total_amount, paid_amount, closed_at) VALUES ('01CONCILDETALLESESIONAAAA1', ?, ?, ?, 'FORCE_CLOSED', 300.00, 100.00, NOW())",
    [T, branchId, tb.insertId]);
  [{ insertId: orderId }] = await db.query(
    "INSERT INTO orders (public_id, tenant_id, branch_id, channel, status, payment_status, total) VALUES ('01CONCILDETALLEPEDIDOAAAA2', ?, ?, 'COUNTER', 'DELIVERED', 'PAID', 200.00)",
    [T, branchId]);
  await refund({ kind: 'SESSION_GROUP', sessionId }, '100.00');
  await refund({ kind: 'ORDER', orderId }, '200.00');
  const { id } = await payRepo.createPayment(T, { branchId, kind: 'SESSION_GROUP', sessionId, provider: 'MERCADOPAGO', amount: '50.00' });
  await payRepo.setPaymentStatus(T, id, 'PENDING');
  await db.query('UPDATE payments SET created_at = DATE_SUB(NOW(), INTERVAL 90 MINUTE) WHERE id = ?', [id]);
  await db.query(
    "INSERT INTO orders (public_id, tenant_id, branch_id, session_id, channel, status, payment_status, total, cancelled_at) VALUES ('01CONCILDETALLECANCELAAAA3', ?, ?, ?, 'TABLE', 'CANCELLED', 'PAID', 80.00, NOW())",
    [T, branchId, sessionId]);
});
after(async () => { await resetTenant(T); await db.end().catch(() => {}); });

test('cada devolución pendiente dice su mesa o su pedido, y no se duplica ni se pierde', async () => {
  const { pendingRefunds } = await paySvc.getReconciliation(T, branchId);
  assert.equal(pendingRefunds.length, 2);
  const mesa = pendingRefunds.find((r) => r.amount === '100.00');
  const pedido = pendingRefunds.find((r) => r.amount === '200.00');
  assert.equal(mesa.table_code, 'M5');
  assert.equal(mesa.reason, 'ya estaba saldada');
  assert.equal(pedido.table_code, null);
  assert.equal(pedido.order_public_id, '01CONCILDETALLEPEDIDOAAAA2');
});

test('los otros renglones también dicen la mesa', async () => {
  const r = await paySvc.getReconciliation(T, branchId);
  assert.deepEqual(r.stalePending.map((x) => [x.amount, x.table_code]), [['50.00', 'M5']]);
  assert.deepEqual(r.forceClosedWithBalance.map((x) => x.table_code), ['M5']);
  assert.deepEqual(r.cancelledPaidOrders.map((x) => [x.total, x.table_code]), [['80.00', 'M5']]);
});

test('otra empresa no ve nada de esto', async () => {
  const r = await paySvc.getReconciliation(T + 1000000, branchId);
  assert.equal(r.pendingRefunds.length + r.stalePending.length + r.forceClosedWithBalance.length + r.cancelledPaidOrders.length, 0);
});
