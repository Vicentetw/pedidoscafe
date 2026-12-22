// F0-pre (2026-12-22): devoluciones por MercadoPago APAGADAS de fábrica,
// habilitables por empresa/sucursal (`payments.mp_refunds_enabled`).
// Apagadas: un pago de MP sólo se ANOTA como «devolución hecha por fuera»
// (manual: true) — misma contabilidad, sin llamar a MercadoPago. El
// efectivo no cambia. Archivo nuevo: no se tocó ninguna prueba existente.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const paySvc = require('../src/modules/payments/payments.service');
const mpProvider = require('../src/modules/payments/providers/mercadopago.provider');
const analyticsRepo = require('../src/modules/analytics/analytics.repository');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998990;
const T2 = 998991;
const UID_CAJA = 'test-refmp-cajero';
const staff = { actorId: null, req: {} };
let srv;
let cajaH;
let ctx = {};
let refundCalls;
let origRefund;

async function mkTenant(id, slug) {
  await resetTenant(id);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [id, 'Devol MP ' + id, slug]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [id, 'centro', 'Centro']);
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [id, b.insertId, 'M1']);
  return { branchId: b.insertId, tableId: t.insertId };
}

let seq = 0;
// Mesa abierta con total y lo pagado ya acreditado por un pago (MP o efectivo).
async function paidSession(tenantId, branchId, tableId, { provider = 'MERCADOPAGO', amount = '1000.00', status = 'APPROVED', providerRef = 'mp-' + ++seq } = {}) {
  const pub = (s) => (s + String(Date.now()) + String(++seq)).padEnd(26, '0').slice(0, 26);
  // Una mesa nueva por caso: una mesa admite una sola sesión activa.
  const [tb] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [tenantId, branchId, 'R' + ++seq]);
  tableId = tb.insertId;
  const [s] = await db.query(
    "INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status, total_amount, paid_amount) VALUES (?, ?, ?, ?, 'OPEN', ?, ?)",
    [pub('S'), tenantId, branchId, tableId, amount, amount]
  );
  const [p] = await db.query(
    `INSERT INTO payments (public_id, tenant_id, branch_id, session_id, kind, provider, amount, status, external_reference, provider_ref)
     VALUES (?, ?, ?, ?, 'SESSION_GROUP', ?, ?, ?, ?, ?)`,
    [pub('P'), tenantId, branchId, s.insertId, provider, amount, status, 'ext-' + pub('E'), provider === 'CASH' ? null : providerRef]
  );
  return { sessionId: s.insertId, paymentId: p.insertId };
}
const snap = async (paymentId, sessionId) => {
  const [[p]] = await db.query('SELECT status FROM payments WHERE id = ?', [paymentId]);
  const [[s]] = await db.query('SELECT paid_amount FROM table_sessions WHERE id = ?', [sessionId]);
  const [[r]] = await db.query('SELECT COUNT(*) n, COALESCE(SUM(amount),0) total FROM refunds WHERE payment_id = ?', [paymentId]);
  const [[t]] = await db.query("SELECT COUNT(*) n FROM payment_transactions WHERE payment_id = ? AND type = 'REFUND'", [paymentId]);
  return { status: p.status, paid: s.paid_amount, refunds: Number(r.n), refundTotal: r.total, txns: Number(t.n) };
};
const setFlag = (tenantId, value, branchId = null) =>
  db.query(
    "INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, ?, 'payments.mp_refunds_enabled', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)",
    [tenantId, branchId, JSON.stringify(value)]
  );

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  ctx.a = await mkTenant(T, 'devol-mp-a');
  ctx.b = await mkTenant(T2, 'devol-mp-b');
  await openCash(T, ctx.a.branchId);
  cajaH = await getTestAuthHeaders(UID_CAJA, { isSuperadmin: false, tenantId: T, roleCodes: ['cajero'] });
  origRefund = mpProvider.refund;
});
beforeEach(() => {
  refundCalls = 0;
  mpProvider.refund = async () => { refundCalls++; return { id: 'r1', status: 'approved' }; };
});
after(async () => {
  if (!RUN) return;
  mpProvider.refund = origRefund;
  await deleteTestUser(UID_CAJA).catch(() => {});
  await resetTenant(T);
  await resetTenant(T2);
  if (srv) await srv.close();
  await closeDb();
});

const req = (m, p, h, body) =>
  fetch(`${srv.baseUrl}${p}`, { method: m, headers: { ...h, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

test('apagado de fábrica: devolver un pago de MP da 409 y no toca nada ni llama a MP', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  const before = await snap(paymentId, sessionId);
  const res = await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { reason: 'se arrepintió' });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'MP_REFUNDS_DISABLED');
  assert.equal(refundCalls, 0);
  assert.deepEqual(await snap(paymentId, sessionId), before);
});

test('registrar devolución hecha por fuera: misma contabilidad, sin llamar a MP', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  const res = await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { reason: 'devuelto desde el panel', manual: true, mpOperationId: 'OP-123' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'REFUNDED');
  assert.equal(refundCalls, 0);
  const s = await snap(paymentId, sessionId);
  assert.equal(s.paid, '0.00');
  assert.equal(s.refunds, 1);
  const [[r]] = await db.query('SELECT status, provider_ref FROM refunds WHERE payment_id = ?', [paymentId]);
  assert.equal(r.status, 'APPROVED');
  assert.equal(r.provider_ref, 'OP-123');
  const [[t]] = await db.query("SELECT status FROM payment_transactions WHERE payment_id = ? AND type = 'REFUND'", [paymentId]);
  assert.equal(t.status, 'refunded_manual');
  const [[a]] = await db.query("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_type = 'payment' AND entity_id = ? ORDER BY id DESC LIMIT 1", [T, String(paymentId)]);
  assert.equal(a.action, 'refund_manual');
});

test('anotar por más de lo devolvible: 422 sin cambios', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  const before = await snap(paymentId, sessionId);
  const res = await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { reason: 'mucho', manual: true, amount: '1500.00' });
  assert.equal(res.status, 422);
  assert.deepEqual(await snap(paymentId, sessionId), before);
});

test('dos anotaciones del total a la vez: una sola gana', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  const results = await Promise.allSettled([
    paySvc.refundPayment(T, paymentId, { reason: 'uno', manual: true }, staff),
    paySvc.refundPayment(T, paymentId, { reason: 'dos', manual: true }, staff),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const s = await snap(paymentId, sessionId);
  assert.equal(s.refunds, 1);
  assert.equal(s.refundTotal, '1000.00');
});

test('validación estricta: sin motivo, manual como texto o número de operación largo → 422', { skip: SKIP }, async () => {
  const { paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  assert.equal((await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { manual: true })).status, 422);
  assert.equal((await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { reason: 'ok', manual: 'false' })).status, 422);
  assert.equal((await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { reason: 'ok', manual: 'true' })).status, 422);
  assert.equal((await req('POST', `/api/payments/${paymentId}/refund`, cajaH, { reason: 'ok', manual: true, mpOperationId: 'x'.repeat(41) })).status, 422);
});

test('la devolución anotada cuenta en Analítica', { skip: SKIP }, async () => {
  const range = { fromUtc: '2000-01-01 00:00:00', toUtc: '2100-01-01 00:00:00' };
  const before = Number(await analyticsRepo.refundsTotal(T, ctx.a.branchId, range));
  const { paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId, { amount: '700.00' });
  await paySvc.refundPayment(T, paymentId, { reason: 'por fuera', manual: true }, staff);
  assert.equal(Number(await analyticsRepo.refundsTotal(T, ctx.a.branchId, range)), before + 700);
});

test('habilitado para la empresa: devuelve por MP como antes (llama a MP)', { skip: SKIP }, async () => {
  await setFlag(T2, true);
  const { sessionId, paymentId } = await paidSession(T2, ctx.b.branchId, ctx.b.tableId);
  const out = await paySvc.refundPayment(T2, paymentId, { reason: 'automática' }, staff);
  assert.equal(out.status, 'REFUNDED');
  assert.equal(refundCalls, 1);
  const [[t]] = await db.query("SELECT status FROM payment_transactions WHERE payment_id = ? AND type = 'REFUND'", [paymentId]);
  assert.equal(t.status, 'refunded');
  assert.equal((await snap(paymentId, sessionId)).paid, '0.00');
});

test('multiempresa: habilitar en una empresa no habilita a otra', { skip: SKIP }, async () => {
  await setFlag(T2, true);
  const { paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  await assert.rejects(paySvc.refundPayment(T, paymentId, { reason: 'x' }, staff), (e) => e.code === 'MP_REFUNDS_DISABLED');
  assert.equal(refundCalls, 0);
});

test('la sucursal pisa a la empresa: empresa habilitada, sucursal apagada → 409', { skip: SKIP }, async () => {
  await setFlag(T2, true);
  await setFlag(T2, false, ctx.b.branchId);
  const { paymentId } = await paidSession(T2, ctx.b.branchId, ctx.b.tableId);
  await assert.rejects(paySvc.refundPayment(T2, paymentId, { reason: 'x' }, staff), (e) => e.code === 'MP_REFUNDS_DISABLED');
  await db.query("DELETE FROM settings WHERE tenant_id = ? AND branch_id = ? AND `key` = 'payments.mp_refunds_enabled'", [T2, ctx.b.branchId]);
});

test('MP ya avisó la devolución (REFUNDED sin fila): se puede anotar y se descuenta una sola vez', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId, { status: 'REFUNDED' });
  const out = await paySvc.refundPayment(T, paymentId, { reason: 'devuelto desde el panel', manual: true }, staff);
  assert.equal(out.status, 'REFUNDED');
  let s = await snap(paymentId, sessionId);
  assert.equal(s.paid, '0.00');
  assert.equal(s.refunds, 1);
  await assert.rejects(paySvc.refundPayment(T, paymentId, { reason: 'otra vez', manual: true }, staff), (e) => e.code === 'VALIDATION_ERROR' || e.status === 422 || e.name === 'ValidationError');
  s = await snap(paymentId, sessionId);
  assert.equal(s.refunds, 1);
  assert.equal(refundCalls, 0);
});

test('orden inverso: anotada primero, el aviso «refunded» de MP no cuenta dos veces', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  await paySvc.refundPayment(T, paymentId, { reason: 'por fuera', manual: true }, staff);
  const before = await snap(paymentId, sessionId);
  const [[p]] = await db.query('SELECT provider_ref, external_reference FROM payments WHERE id = ?', [paymentId]);
  const origFetch = mpProvider.fetchPaymentStatus;
  mpProvider.fetchPaymentStatus = async (id) => ({ id, status: 'refunded', statusDetail: 'refunded', externalReference: p.external_reference });
  try {
    await paySvc.processMpWebhookNotification({ dataId: p.provider_ref, topic: 'payment', signatureOk: true });
  } finally {
    mpProvider.fetchPaymentStatus = origFetch;
    await db.query('DELETE FROM mp_webhook_events WHERE resource_id = ?', [p.provider_ref]);
  }
  assert.deepEqual(await snap(paymentId, sessionId), before);
});

test('parcial anotado y después MP avisa el total: el resto se puede anotar sin pasarse', { skip: SKIP }, async () => {
  const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId);
  await paySvc.refundPayment(T, paymentId, { reason: 'parte', manual: true, amount: '400.00' }, staff);
  await db.query("UPDATE payments SET status = 'REFUNDED' WHERE id = ?", [paymentId]); // lo que deja el aviso del total
  await assert.rejects(paySvc.refundPayment(T, paymentId, { reason: 'mucho', manual: true, amount: '700.00' }, staff), (e) => e.code === 'VALIDATION_ERROR' || e.status === 422 || e.name === 'ValidationError');
  await paySvc.refundPayment(T, paymentId, { reason: 'resto', manual: true }, staff);
  const s = await snap(paymentId, sessionId);
  assert.equal(s.refundTotal, '1000.00');
  assert.equal(s.paid, '0.00');
});

test('efectivo con el interruptor apagado (y con manual): igual que siempre, mueve la caja', { skip: SKIP }, async () => {
  const [[cash]] = await db.query("SELECT id FROM cash_sessions WHERE tenant_id = ? AND status = 'OPEN' LIMIT 1", [T]);
  for (const body of [{ reason: 'efectivo' }, { reason: 'efectivo', manual: true }]) {
    const { sessionId, paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId, { provider: 'CASH', amount: '300.00' });
    await db.query('UPDATE payments SET cash_session_id = ? WHERE id = ?', [cash.id, paymentId]);
    const res = await req('POST', `/api/payments/${paymentId}/refund`, cajaH, body);
    assert.equal(res.status, 200);
    const [[t]] = await db.query("SELECT status FROM payment_transactions WHERE payment_id = ? AND type = 'REFUND'", [paymentId]);
    assert.equal(t.status, 'refunded');
    const [[m]] = await db.query("SELECT COUNT(*) n FROM cash_movements WHERE payment_id = ? AND type = 'REFUND'", [paymentId]);
    assert.equal(Number(m.n), 1);
    assert.equal((await snap(paymentId, sessionId)).paid, '0.00');
  }
  assert.equal(refundCalls, 0);
});

test('pago de MP sin provider_ref: sin manual 409 (contrato aceptado); con manual se anota', { skip: SKIP }, async () => {
  const { paymentId } = await paidSession(T, ctx.a.branchId, ctx.a.tableId, { providerRef: null });
  await db.query('UPDATE payments SET provider_ref = NULL WHERE id = ?', [paymentId]);
  await assert.rejects(paySvc.refundPayment(T, paymentId, { reason: 'x' }, staff), (e) => e.code === 'MP_REFUNDS_DISABLED');
  const out = await paySvc.refundPayment(T, paymentId, { reason: 'por fuera', manual: true }, staff);
  assert.equal(out.status, 'REFUNDED');
});

test('un cajero (sin settings:manage) no puede habilitar las devoluciones por MP', { skip: SKIP }, async () => {
  const r = await req('PUT', '/api/platform/settings/payments.mp_refunds_enabled', cajaH, { value: true });
  assert.equal(r.status, 403);
  const [rows] = await db.query("SELECT 1 FROM settings WHERE tenant_id = ? AND `key` = 'payments.mp_refunds_enabled'", [T]);
  assert.equal(rows.length, 0);
});

test('refund-options con branchId inválido: 400', { skip: SKIP }, async () => {
  assert.equal((await req('GET', '/api/payments/refund-options?branchId=abc', cajaH)).status, 400);
});

test('refund-options informa el interruptor de la empresa de quien pregunta', { skip: SKIP }, async () => {
  const r = await req('GET', `/api/payments/refund-options?branchId=${ctx.a.branchId}`, cajaH);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { mpRefundsEnabled: false });
});
