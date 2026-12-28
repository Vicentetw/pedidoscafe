// «Ya devolví la plata» (Conciliación, etapa 2; KNOWN_ISSUES 5.58). Una
// devolución se anota UNA vez, por el monto exacto, y deja bien la mesa, el
// pago, la caja y los reportes. Nunca le manda nada a Mercado Pago.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const pay = require('../src/modules/payments/payments.service');
const payRepo = require('../src/modules/payments/payments.repository');
const recon = require('../src/modules/payments/reconciliation.service');
const mpProvider = require('../src/modules/payments/providers/mercadopago.provider');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998939;
const T2 = 998938;
const CAJ = 'test-devolver-caj';
const MOZ = 'test-devolver-moz';
let srv; let caj; let moz; let b; let b2; let tableId; let cash; let cash2; let cashOther; let seq = 0;
const pid = () => `01DV${String(++seq).padStart(22, '0')}`;

async function session({ status = 'PAID', total = '100.00', paid = '100.00' } = {}) {
  const [r] = await db.query(
    'INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status, total_amount, paid_amount, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [pid(), T, b, tableId, status, total, paid, status === 'CLOSED' ? new Date() : null]);
  return r.insertId;
}
async function payment(fields, amount = '100.00', status = 'APPROVED', extra = {}) {
  const { id } = await payRepo.createPayment(T, { branchId: b, kind: fields.orderId ? 'ORDER' : 'SESSION_GROUP', provider: 'MERCADOPAGO', amount, ...fields });
  await payRepo.setPaymentStatus(T, id, status, extra);
  await payRepo.addTransaction(T, id, { type: 'CAPTURE', amount, status: 'approved' });
  return id;
}
const excess = (paymentId, amount = '100.00') => payRepo.createRefund(T, paymentId, { amount, status: 'PENDING', reason: 'Pago duplicado.' });
async function order({ sessionId = null, total = '80.00', pay: p = 'PAID', status = 'CANCELLED' } = {}) {
  const [r] = await db.query(
    "INSERT INTO orders (public_id, tenant_id, branch_id, session_id, channel, status, payment_status, total, cancelled_at, cancel_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'no quedaba')",
    [pid(), T, b, sessionId, sessionId ? 'TABLE' : 'COUNTER', status, p, total]);
  return r.insertId;
}
const cases = async () => (await recon.listCases(T, b)).cases;
const back = (c, extra = {}) => recon.returnCase(T, { branchId: b, type: c.type, id: c.id, amount: c.amount, method: 'CASH', cashSessionId: cash, ...extra }, {});
const row = async (table, id) => (await db.query(`SELECT * FROM ${table} WHERE id = ?`, [id]))[0][0];
const moves = async () => (await db.query('SELECT cash_session_id, type, amount, payment_id, reason FROM cash_movements WHERE tenant_id = ? ORDER BY id', [T]))[0];
const refundsOf = async (id) => (await db.query('SELECT amount, status, provider_ref, reason FROM refunds WHERE payment_id = ? ORDER BY id', [id]))[0];
const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };
const wipe = () => db.query('DELETE FROM reconciliation_resolutions WHERE tenant_id IN (?, ?)', [T, T2]);

const realRefund = mpProvider.refund;
let mpCalls = 0;
before(async () => {
  if (!RUN) return;
  mpProvider.refund = async () => { mpCalls += 1; };
  srv = await startTestServer();
  await wipe();
  for (const [t, slug] of [[T, 'devolver-test'], [T2, 'devolver-test-2']]) {
    await resetTenant(t);
    await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [t, slug, slug]);
  }
  [{ insertId: b }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  [{ insertId: b2 }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'norte', 'Norte']);
  [{ insertId: tableId }] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, b, '5']);
  const open = async (branch, name) => {
    const [r] = await db.query('INSERT INTO cash_registers (tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?)', [T, branch, name, name]);
    const [s] = await db.query("INSERT INTO cash_sessions (tenant_id, branch_id, register_id, status, opening_amount) VALUES (?, ?, ?, 'OPEN', 1000)", [T, branch, r.insertId]);
    return s.insertId;
  };
  cash = await open(b, 'uno');
  cash2 = await open(b, 'dos');
  cashOther = await open(b2, 'norte');
  caj = await getTestAuthHeaders(CAJ, { isSuperadmin: false, tenantId: T, roleCodes: ['cajero'] });
  moz = await getTestAuthHeaders(MOZ, { isSuperadmin: false, tenantId: T, permissions: ['payments:view', 'payments:charge'] });
});
beforeEach(async () => {
  if (!RUN) return;
  await wipe();
  for (const t of ['cash_movements', 'refunds', 'payment_transactions', 'payment_allocations', 'payments', 'orders', 'table_sessions', 'audit_log']) {
    await db.query(`DELETE FROM ${t} WHERE tenant_id = ?`, [T]);
  }
  await db.query("UPDATE cash_sessions SET status = 'OPEN' WHERE tenant_id = ?", [T]);
});
after(async () => {
  mpProvider.refund = realRefund;
  if (!RUN) return;
  await wipe();
  await deleteTestUser(CAJ).catch(() => {});
  await deleteTestUser(MOZ).catch(() => {});
  await resetTenant(T);
  await resetTenant(T2);
  if (srv) await srv.close();
  await closeDb();
});

test('FALLA: devolver desde el pago lo que sobró ya no deja la mesa debiendo', { skip: SKIP }, async () => {
  const s = await session();
  await payment({ sessionId: s, provider: 'CASH' });
  const dup = await payment({ sessionId: s });
  await excess(dup);
  await assert.rejects(pay.refundPayment(T, dup, { reason: 'dup', manual: true }, {}), code('EXCESS_PENDING'));
  assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
  assert.equal((await refundsOf(dup)).length, 1);
});

test('devolver en efectivo lo que sobró: la mesa no cambia, la caja baja una vez y el caso sale de la lista', { skip: SKIP }, async () => {
  const s = await session();
  await payment({ sessionId: s, provider: 'CASH' });
  const dup = await payment({ sessionId: s });
  await excess(dup);
  const [c] = await cases();
  assert.deepEqual([c.canReturn, c.paidWith, c.returned, c.leavesDebt], [true, ['MERCADOPAGO'], null, false]);
  const r = await back(c, { receivedBy: 'Laura' });
  assert.match(r.detail, /^Devuelto en efectivo a Laura\./);
  const ses = await row('table_sessions', s);
  assert.deepEqual([ses.paid_amount, ses.status], ['100.00', 'PAID']);
  assert.equal((await row('payments', dup)).status, 'REFUNDED');
  assert.deepEqual((await refundsOf(dup)).map((x) => [x.amount, x.status]), [['100.00', 'APPROVED']]);
  const mv = await moves();
  assert.deepEqual(mv.map((m) => [m.cash_session_id, m.type, m.amount, m.payment_id]), [[cash, 'REFUND', '-100.00', dup]]);
  assert.match(mv[0].reason, /Mesa 5: devolución a Laura/);
  assert.equal((await cases()).length, 0);
  const { data: [done] } = await recon.listResolved(T, b);
  assert.deepEqual([done.resolution, done.amount, done.label], ['RETURNED', '100.00', 'Mesa 5']);
  assert.match(done.detail, /en efectivo a Laura/);
});

test('por Mercado Pago o transferencia sólo se anota: no toca la caja ni llama a Mercado Pago', { skip: SKIP }, async () => {
  for (const method of ['MERCADOPAGO', 'TRANSFER']) {
    const s = await session({ status: 'CLOSED' });
    const p = await payment({ sessionId: s });
    await excess(p);
    await back((await cases())[0], { method, cashSessionId: undefined, operationId: `op-${method}` });
    assert.equal((await refundsOf(p))[0].provider_ref, `op-${method}`);
  }
  assert.equal((await moves()).length, 0);
  assert.equal(mpCalls, 0);
});

test('cuatro toques a la vez: se devuelve una sola vez', { skip: SKIP }, async () => {
  const s = await session();
  await excess(await payment({ sessionId: s }));
  const [c] = await cases();
  const rs = await Promise.allSettled([1, 2, 3, 4].map(() => back(c)));
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
  rs.filter((r) => r.status === 'rejected').forEach((r) => assert.equal(r.reason.code, 'CASE_CHANGED'));
  assert.equal((await moves()).length, 1);
});

test('uno archiva mientras otro anota la devolución: gana uno solo, nunca los dos', { skip: SKIP }, async () => {
  for (let i = 0; i < 6; i += 1) {
    await wipe();
    await db.query('DELETE FROM cash_movements WHERE tenant_id = ?', [T]);
    await db.query('DELETE FROM refunds WHERE tenant_id = ?', [T]);
    await excess(await payment({ sessionId: await session({ status: 'CLOSED' }) }));
    const [c] = await cases();
    await Promise.allSettled([back(c), recon.resolveCases(T, { branchId: b, resolution: 'NOT_CLAIMED', cases: [c] }, {})]);
    const { data } = await recon.listResolved(T, b);
    assert.equal(data.length, 1);
    assert.equal((await moves()).length, data[0].resolution === 'RETURNED' ? 1 : 0);
  }
});

test('mesa cobrada de más, abierta o cerrada: baja sólo lo que sobraba y el pedido cancelado no vuelve a aparecer', { skip: SKIP }, async () => {
  for (const status of ['PAID', 'CLOSED']) {
    const s = await session({ status, total: '20.00', paid: '100.00' });
    const p = await payment({ sessionId: s, provider: 'CASH' });
    const o = await order({ sessionId: s });
    const [c] = await cases();
    assert.deepEqual([c.type, c.amount, c.canReturn], ['OVERPAID', '80.00', true]);
    await back(c);
    assert.equal((await row('table_sessions', s)).paid_amount, '20.00');
    assert.equal((await row('payments', p)).status, 'PARTIALLY_REFUNDED');
    assert.equal((await row('orders', o)).payment_status, 'REFUNDED');
    assert.equal((await cases()).length, 0);
  }
  assert.deepEqual((await moves()).map((m) => m.amount), ['-80.00', '-80.00']);
});

test('devolver desde el pago en una mesa cobrada de más también saca el caso (no invita a devolver dos veces)', { skip: SKIP }, async () => {
  for (const status of ['PAID', 'CLOSED']) {
    const s = await session({ status, total: '20.00', paid: '100.00' });
    const p = await payment({ sessionId: s, provider: 'CASH' });
    await order({ sessionId: s });
    await pay.refundPayment(T, p, { amount: '80.00', reason: 'cancelado' }, {});
    assert.equal((await row('table_sessions', s)).paid_amount, '20.00');
    assert.equal((await cases()).length, 0);
  }
});

test('devolver de más de un pago en una mesa cerrada nunca la deja debiendo', { skip: SKIP }, async () => {
  const s = await session({ status: 'CLOSED', total: '90.00', paid: '100.00' });
  const p = await payment({ sessionId: s, provider: 'CASH' });
  await pay.refundPayment(T, p, { amount: '50.00', reason: 'reclamo' }, {});
  assert.equal((await row('table_sessions', s)).paid_amount, '90.00');
});

test('cancelado cuya plata cubrió otros pedidos: avisa, y la mesa abierta queda debiendo eso', { skip: SKIP }, async () => {
  const s = await session({ status: 'PAID', total: '80.00', paid: '80.00' });
  await payment({ sessionId: s, provider: 'CASH' }, '80.00');
  await order({ sessionId: s });
  const [c] = await cases();
  assert.deepEqual([c.type, c.covered, c.leavesDebt, c.canReturn], ['CANCELLED', true, true, true]);
  await assert.rejects(back(c), code('RETURN_COVERED'));
  assert.equal((await moves()).length, 0);
  await back(c, { confirmCovered: true });
  assert.equal((await row('table_sessions', s)).status, 'PARTIALLY_PAID'); // ya no dice «pagada»
  assert.equal((await row('table_sessions', s)).paid_amount, '0.00');
  assert.equal((await cases()).length, 0);
});

test('mostrador con una parte ya devuelta: propone sólo lo que falta', { skip: SKIP }, async () => {
  const o = await order({ total: '80.00' });
  const p = await payment({ orderId: o, provider: 'CASH' }, '80.00');
  await pay.refundPayment(T, p, { amount: '30.00', reason: 'una parte' }, {});
  const [c] = await cases();
  assert.deepEqual([c.type, c.partial, c.amount], ['CANCELLED', true, '50.00']);
  await back(c);
  assert.deepEqual((await refundsOf(p)).map((x) => x.amount), ['30.00', '50.00']);
  assert.equal((await row('orders', o)).payment_status, 'REFUNDED');
  assert.equal((await row('payments', p)).status, 'REFUNDED');
  assert.equal((await cases()).length, 0);
});

test('mostrador pagado dos veces y cancelado: son dos devoluciones, cada una una vez', { skip: SKIP }, async () => {
  const o = await order({ total: '80.00' });
  await payment({ orderId: o, provider: 'CASH' }, '80.00');
  await excess(await payment({ orderId: o }, '80.00'), '80.00');
  for (let left = 2; left > 0; left -= 1) {
    const list = await cases();
    assert.equal(list.length, left);
    assert.equal(list[0].amount, '80.00');
    await back(list[0]);
  }
  assert.deepEqual((await moves()).map((m) => m.amount), ['-80.00', '-80.00']);
  assert.equal((await cases()).length, 0);
});

test('el mismo link pagado dos veces: devolver el repetido deja el bueno intacto y se puede devolver después', { skip: SKIP }, async () => {
  const s = await session();
  const p = await payment({ sessionId: s });
  await payRepo.addTransaction(T, p, { type: 'CAPTURE', amount: '100.00', status: 'approved_repeated' });
  await excess(p);
  await back((await cases())[0]);
  assert.equal((await row('payments', p)).status, 'PARTIALLY_REFUNDED');
  await pay.refundPayment(T, p, { reason: 'reclamo', manual: true }, {});
  assert.equal((await row('payments', p)).status, 'REFUNDED');
  assert.equal((await row('table_sessions', s)).paid_amount, '0.00');
  await assert.rejects(pay.refundPayment(T, p, { reason: 'otra', manual: true }, {}));
});

test('un pago en parte acreditado: desde el pago se devuelve sólo lo que cuenta', { skip: SKIP }, async () => {
  const s = await session();
  await payment({ sessionId: s, provider: 'CASH' }, '60.00');
  const p = await payment({ sessionId: s });
  await excess(p, '60.00');
  await assert.rejects(pay.refundPayment(T, p, { reason: 'todo', manual: true }, {}), code('EXCESS_PENDING'));
  await assert.rejects(pay.refundPayment(T, p, { amount: '41.00', reason: 'x', manual: true }, {}), code('EXCESS_PENDING'));
  await pay.refundPayment(T, p, { amount: '40.00', reason: 'x', manual: true }, {});
  assert.equal((await row('table_sessions', s)).paid_amount, '60.00');
});

test('pago retenido por otro monto: se anota la devolución, sigue sin contar y deja de trabar', { skip: SKIP }, async () => {
  const s = await session({ status: 'BILL_REQUESTED', paid: '0.00' });
  const p = await payment({ sessionId: s }, '100.00', 'CANCELLED', { statusDetail: 'Monto distinto en Mercado Pago, operación 77: revisar' });
  await excess(p, '9.00');
  assert.equal(await payRepo.heldRefundSettled(T, p), false);
  const [c] = await cases();
  assert.deepEqual([c.held, c.canReturn], [true, true]);
  await back(c);
  assert.equal(await payRepo.heldRefundSettled(T, p), true);
  assert.equal((await row('payments', p)).status, 'CANCELLED');
  assert.equal((await row('table_sessions', s)).paid_amount, '0.00');
});

test('ya había una devolución anotada por el camino viejo: pide confirmar que es otra, o dejarlo como ya devuelto', { skip: SKIP }, async () => {
  const s = await session({ status: 'CLOSED' });
  const p = await payment({ sessionId: s });
  await excess(p);
  await payRepo.createRefund(T, p, { amount: '100.00', reason: 'anotada antes' }); // como quedaba antes de este cambio
  await payRepo.addTransaction(T, p, { type: 'CAPTURE', amount: '100.00', status: 'approved_repeated' });
  const [c] = await cases();
  assert.deepEqual([c.returned, c.options[0]], ['100.00', 'RETURNED_BEFORE']);
  await assert.rejects(back(c), code('RETURN_REPEATED'));
  assert.equal((await moves()).length, 0);
  await recon.resolveCases(T, { branchId: b, resolution: 'RETURNED_BEFORE', cases: [c] }, {});
  assert.equal((await cases()).length, 0);
  assert.equal((await moves()).length, 0);
});

test('caja cerrada, de otra sucursal o inexistente: no se anota nada', { skip: SKIP }, async () => {
  const p = await payment({ sessionId: await session() });
  await excess(p);
  const [c] = await cases();
  await db.query("UPDATE cash_sessions SET status = 'CLOSED' WHERE id = ?", [cash2]);
  await assert.rejects(back(c, { cashSessionId: cash2 }), code('CASH_CLOSED'));
  await assert.rejects(back(c, { cashSessionId: cashOther }), code('NOT_FOUND'));
  await assert.rejects(back(c, { cashSessionId: 99999999 }), code('NOT_FOUND'));
  assert.deepEqual((await refundsOf(p)).map((x) => x.status), ['PENDING']);
  assert.equal((await moves()).length, 0);
  assert.equal((await recon.listResolved(T, b)).total, 0);
});

test('medio o número de operación que no corresponden: se rechaza', { skip: SKIP }, async () => {
  const s = await session({ status: 'CLOSED', total: '20.00' });
  await payment({ sessionId: s, provider: 'CASH' });
  const [c] = await cases();
  await assert.rejects(back(c, { method: 'MERCADOPAGO' }), code('RETURN_METHOD'));
  await payRepo.createRefund(T, await payment({ sessionId: await session({ status: 'CLOSED' }) }), { amount: '1.00', reason: 'x', providerRef: 'usada' });
  await excess(await payment({ sessionId: await session({ status: 'CLOSED' }) }));
  const ex = (await cases()).find((x) => x.type === 'EXCESS');
  await assert.rejects(back(ex, { method: 'MERCADOPAGO', operationId: 'usada' }), code('OPERATION_USED'));
});

test('un monto distinto del que dice la lista no se anota', { skip: SKIP }, async () => {
  await excess(await payment({ sessionId: await session() }));
  const [c] = await cases();
  await assert.rejects(back({ ...c, amount: '99.00' }), code('CASE_CHANGED'));
  assert.equal((await moves()).length, 0);
});

test('otra empresa u otra sucursal no puede anotarla', { skip: SKIP }, async () => {
  await excess(await payment({ sessionId: await session() }));
  const [c] = await cases();
  const input = { branchId: b, type: c.type, id: c.id, amount: c.amount, method: 'TRANSFER' };
  await assert.rejects(recon.returnCase(T2, input, {}), code('CASE_CHANGED'));
  await assert.rejects(recon.returnCase(T, { ...input, branchId: b2 }, {}), code('CASE_CHANGED'));
});

test('una devolución anotada no se deshace desde Resueltos', { skip: SKIP }, async () => {
  await excess(await payment({ sessionId: await session() }));
  await back((await cases())[0]);
  const { data: [done] } = await recon.listResolved(T, b);
  await assert.rejects(recon.reopenCase(T, done.id, {}), code('RETURN_FINAL'));
  assert.equal((await recon.listResolved(T, b)).total, 1);
});

test('por la API: permiso de devolver, caja obligatoria en efectivo, y queda quién lo hizo', { skip: SKIP }, async () => {
  await excess(await payment({ sessionId: await session() }));
  const [c] = await cases();
  const post = async (h, body) => {
    const res = await fetch(`${srv.baseUrl}/api/payments/reconciliation/return`, {
      method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ branchId: b, type: c.type, id: c.id, amount: c.amount, ...body }),
    });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await post(moz, { method: 'CASH', cashSessionId: cash })).status, 403);
  assert.equal((await post(caj, { method: 'CASH' })).status, 422);
  assert.equal((await post(caj, { method: 'OTRO' })).status, 422);
  assert.equal((await post(caj, { method: 'CASH', cashSessionId: cash })).status, 200);
  assert.equal((await post(caj, { method: 'CASH', cashSessionId: cash })).status, 409);
  const { data: [done] } = await recon.listResolved(T, b);
  assert.ok(done.resolved_by_name);
  const [audit] = await db.query("SELECT actor_user_id FROM audit_log WHERE tenant_id = ? AND entity_type = 'reconciliation' AND action = 'return'", [T]);
  assert.equal(audit.length, 1);
  assert.ok(audit[0].actor_user_id);
});

// ---- hallazgos de la auditoría de la etapa 2
test('mesa cerrada: si la plata del cancelado ya cubrió otra cosa, no se devuelve sin confirmarlo', { skip: SKIP }, async () => {
  const s = await session({ status: 'CLOSED', total: '80.00', paid: '80.00' });
  await payment({ sessionId: s, provider: 'CASH' }, '80.00');
  await order({ sessionId: s });
  const [c] = await cases();
  assert.deepEqual([c.type, c.covered, c.leavesDebt], ['CANCELLED', true, false]);
  await assert.rejects(back(c), code('RETURN_COVERED'));
  assert.equal((await moves()).length, 0);
});

test('mostrador cancelado: esa plata no cubrió nada, se devuelve sin esa confirmación', { skip: SKIP }, async () => {
  const o = await order();
  await payment({ orderId: o, provider: 'CASH' }, '80.00');
  const [c] = await cases();
  assert.equal(c.covered, false);
  await back(c);
});

async function mpAvisa(paymentId, id, status, amount) {
  const pmt = await row('payments', paymentId);
  const real = mpProvider.fetchPaymentStatus;
  const dataId = `dv-${paymentId}-${id}`;
  mpProvider.fetchPaymentStatus = async () => ({ id, status, statusDetail: status, externalReference: pmt.external_reference, amount, currency: 'ARS' });
  try { await pay.processMpWebhookNotification({ dataId, topic: 'payment', signatureOk: true }); } finally {
    mpProvider.fetchPaymentStatus = real;
    await db.query('DELETE FROM mp_webhook_events WHERE resource_id = ?', [dataId]);
  }
}
async function mpPayment(sessionId, op, status = 'APPROVED', extra = {}) {
  const { id } = await payRepo.createPayment(T, { branchId: b, kind: 'SESSION_GROUP', provider: 'MERCADOPAGO', amount: '100.00', sessionId });
  await db.query('UPDATE payments SET external_reference = ? WHERE id = ?', [`dv-ref-${op}`, id]);
  await payRepo.setPaymentStatus(T, id, status, { providerRef: op, ...extra });
  await payRepo.addTransaction(T, id, { type: 'CAPTURE', providerTxnId: op, amount: '100.00', status: 'approved' });
  return id;
}
const HELD_77 = { statusDetail: 'Monto distinto en Mercado Pago, operación 77: revisar' };

for (const [name, make, op] of [
  ['el pago que sobró entero', async (s) => mpPayment(s, '71'), '71'],
  ['el mismo link pagado dos veces', async (s) => {
    const p = await mpPayment(s, '72');
    await payRepo.addTransaction(T, p, { type: 'CAPTURE', providerTxnId: '73', amount: '100.00', status: 'approved_repeated' });
    return p;
  }, '73'],
  ['un pago retenido por otro monto', async (s) => mpPayment(s, '77', 'CANCELLED', HELD_77), '77'],
]) {
  test(`Mercado Pago avisa que ya devolvió (${name}): se avisa y no se da de nuevo en efectivo`, { skip: SKIP }, async () => {
    const p = await make(await session());
    await excess(p);
    assert.equal((await cases())[0].mpReturned, false);
    await mpAvisa(p, op, 'refunded', 100);
    await mpAvisa(p, op, 'refunded', 100); // repetido
    const [c] = await cases();
    assert.equal(c.mpReturned, true);
    await assert.rejects(back(c), code('RETURN_REPEATED'));
    await assert.rejects(back(c, { method: 'TRANSFER', cashSessionId: undefined }), code('RETURN_REPEATED'));
    assert.equal((await moves()).length, 0);
    await back(c, { method: 'MERCADOPAGO', cashSessionId: undefined }); // es ésa: se anota sin más vueltas
    assert.deepEqual((await refundsOf(p)).map((x) => x.status), ['APPROVED']);
    assert.equal((await cases()).length, 0);
  });
}

test('sobró sólo una parte del cancelado: al devolverla no aparece un caso fantasma', { skip: SKIP }, async () => {
  for (const viaPago of [false, true]) {
    const s = await session({ status: 'CLOSED', total: '50.00', paid: '100.00' });
    const p = await payment({ sessionId: s, provider: 'CASH' });
    const o = await order({ sessionId: s });
    if (viaPago) await pay.refundPayment(T, p, { amount: '50.00', reason: 'x' }, {});
    else await back((await cases())[0]);
    assert.equal((await row('orders', o)).payment_status, 'REFUNDED');
    assert.equal((await cases()).length, 0);
  }
});

test('dos cancelados devueltos en dos veces: no queda ninguno colgado', { skip: SKIP }, async () => {
  const s = await session({ total: '20.00', paid: '150.00' });
  const p = await payment({ sessionId: s, provider: 'CASH' }, '150.00');
  await order({ sessionId: s });
  await order({ sessionId: s, total: '50.00' });
  await pay.refundPayment(T, p, { amount: '60.00', reason: 'x' }, {});
  const [c] = await cases();
  assert.deepEqual([c.type, c.amount], ['OVERPAID', '70.00']);
  await back(c, { confirmRepeat: true });
  assert.equal((await cases()).length, 0);
});

test('mostrador, link pagado dos veces: devolver el bueno desde el pago deja el pedido devuelto', { skip: SKIP }, async () => {
  const o = await order({ total: '80.00' });
  const p = await payment({ orderId: o }, '80.00');
  await payRepo.addTransaction(T, p, { type: 'CAPTURE', amount: '80.00', status: 'approved_repeated' });
  await excess(p, '80.00');
  await pay.refundPayment(T, p, { amount: '80.00', reason: 'x', manual: true }, {});
  assert.equal((await row('orders', o)).payment_status, 'REFUNDED');
  const list = await cases();
  assert.deepEqual(list.map((x) => x.type), ['EXCESS']);
  await back(list[0], { confirmRepeat: true });
  assert.equal((await cases()).length, 0);
});

test('pago retenido y devuelto en efectivo: el cliente puede volver a pagar online; si paga otra vez, se frena', { skip: SKIP }, async () => {
  const { config } = require('../src/config');
  const names = ['createCheckout', 'findPaymentByExternalReference', 'fetchPaymentStatus', 'getCheckout', 'expireCheckout'];
  const orig = Object.fromEntries(names.map((k) => [k, mpProvider[k]]));
  const token = config.mercadopago.accessToken;
  config.mercadopago.accessToken = 'TEST-token';
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'payments.mp_platform_account', 'true')", [T]);
  try {
    let found = { id: '77', status: 'approved', amount: 9, currency: 'ARS' }; // para MP sigue aprobado
    mpProvider.findPaymentByExternalReference = async (ref) => (ref === 'dv-ref-77' ? { ...found, externalReference: ref } : null);
    mpProvider.fetchPaymentStatus = async () => found;
    mpProvider.createCheckout = async () => ({ providerRef: 'pref-x', initPoint: 'https://mp.test/x' });
    mpProvider.getCheckout = async () => ({ initPoint: 'https://mp.test/x' });
    mpProvider.expireCheckout = async () => {};
    const s = await session({ status: 'BILL_REQUESTED', paid: '0.00' });
    const p = await mpPayment(s, '77', 'CANCELLED', HELD_77);
    await excess(p, '9.00');
    const charge = () => pay.chargeSession(T, s, { mode: 'GROUP', provider: 'MERCADOPAGO' }, {});
    await assert.rejects(charge(), code('PAYMENT_REVIEW'));
    await back((await cases())[0]);
    assert.ok((await charge()).checkoutUrl);
    // Otro pago nuevo en aquel link viejo: vuelve a frenar.
    found = { id: '78', status: 'approved', amount: 9, currency: 'ARS' };
    await assert.rejects(charge(), code('PAYMENT_REVIEW'));
    await assert.rejects(charge(), code('PAYMENT_REVIEW'));
  } finally {
    Object.assign(mpProvider, orig);
    config.mercadopago.accessToken = token;
    await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'payments.mp_platform_account'", [T]);
  }
});
