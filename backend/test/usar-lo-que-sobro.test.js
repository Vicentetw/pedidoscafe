// «Usar para lo que falta» (Conciliación, etapa 3; KNOWN_ISSUES 5.58). Plata que
// sobró de un pago y una mesa abierta que todavía debe: se descuenta UNA vez,
// sin devolver ni cobrar de nuevo. La caja no cambia (esa plata ya entró).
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
const T = 998971;
const T2 = 998972;
const CAJ = 'test-usar-caj';
const VER = 'test-usar-ver';
let srv; let caj; let ver; let b; let b2; let tableId; let cash; let seq = 0;
const pid = () => `01US${String(++seq).padStart(22, '0')}`;

async function session({ status = 'PARTIALLY_PAID', total = '200.00', paid = '100.00', table = tableId } = {}) {
  const [r] = await db.query(
    'INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status, total_amount, paid_amount, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [pid(), T, b, table, status, total, paid, status === 'CLOSED' ? new Date() : null]);
  return r.insertId;
}
async function person(sessionId, name) {
  const [r] = await db.query('INSERT INTO session_participants (public_id, tenant_id, session_id, display_name) VALUES (?, ?, ?, ?)', [pid(), T, sessionId, name]);
  return r.insertId;
}
async function payment(fields, amount = '100.00', status = 'APPROVED', extra = {}, op = null) {
  const { id } = await payRepo.createPayment(T, { branchId: b, kind: 'SESSION_GROUP', provider: 'MERCADOPAGO', amount, ...fields });
  await payRepo.setPaymentStatus(T, id, status, extra);
  await payRepo.addTransaction(T, id, { type: 'CAPTURE', amount, status: 'approved', providerTxnId: op });
  return id;
}
const excess = (paymentId, amount = '100.00') => payRepo.createRefund(T, paymentId, { amount, status: 'PENDING', reason: 'Pago duplicado.' });
async function order(sessionId, { participantId = null, total = '100.00', pay: p = 'UNPAID', status = 'DELIVERED' } = {}) {
  const [r] = await db.query(
    "INSERT INTO orders (public_id, tenant_id, branch_id, session_id, participant_id, channel, status, payment_status, total) VALUES (?, ?, ?, ?, ?, 'TABLE', ?, ?, ?)",
    [pid(), T, b, sessionId, participantId, status, p, total]);
  return r.insertId;
}
const excessCases = async () => (await recon.listCases(T, b)).cases.filter((c) => c.type === 'EXCESS');
const use = (c, extra = {}) => recon.useCase(T, { branchId: b, type: 'EXCESS', id: c.id, amount: c.amount, use: c.useAmount, ...extra }, {});
const row = async (table, id) => (await db.query(`SELECT * FROM ${table} WHERE id = ?`, [id]))[0][0];
const refundsOf = async (id) => (await db.query('SELECT amount, status FROM refunds WHERE payment_id = ? ORDER BY id', [id]))[0].map((r) => [r.amount, r.status]);
const moves = async () => (await db.query('SELECT type, amount FROM cash_movements WHERE tenant_id = ? ORDER BY id', [T]))[0];
const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };
const wipe = () => db.query('DELETE FROM reconciliation_resolutions WHERE tenant_id IN (?, ?)', [T, T2]);

const realFind = mpProvider.findPaymentByExternalReference;
before(async () => {
  if (!RUN) return;
  mpProvider.findPaymentByExternalReference = async () => null;
  srv = await startTestServer();
  await wipe();
  for (const [t, slug] of [[T, 'usar-test'], [T2, 'usar-test-2']]) {
    await resetTenant(t);
    await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [t, slug, slug]);
  }
  [{ insertId: b }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  [{ insertId: b2 }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'norte', 'Norte']);
  [{ insertId: tableId }] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, b, '5']);
  const [r] = await db.query('INSERT INTO cash_registers (tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?)', [T, b, 'uno', 'uno']);
  [{ insertId: cash }] = await db.query("INSERT INTO cash_sessions (tenant_id, branch_id, register_id, status, opening_amount) VALUES (?, ?, ?, 'OPEN', 1000)", [T, b, r.insertId]);
  caj = await getTestAuthHeaders(CAJ, { isSuperadmin: false, tenantId: T, roleCodes: ['cajero'] });
  ver = await getTestAuthHeaders(VER, { isSuperadmin: false, tenantId: T, permissions: ['payments:view', 'payments:charge'] });
});
beforeEach(async () => {
  if (!RUN) return;
  mpProvider.findPaymentByExternalReference = async () => null;
  await wipe();
  for (const t of ['cash_movements', 'refunds', 'payment_transactions', 'payment_allocations', 'payments', 'orders', 'session_participants', 'table_sessions', 'audit_log']) {
    await db.query(`DELETE FROM ${t} WHERE tenant_id = ?`, [T]);
  }
});
after(async () => {
  mpProvider.findPaymentByExternalReference = realFind;
  if (!RUN) return;
  await wipe();
  await deleteTestUser(CAJ).catch(() => {});
  await deleteTestUser(VER).catch(() => {});
  await resetTenant(T);
  await resetTenant(T2);
  if (srv) await srv.close();
  await closeDb();
});

// Dos cafés de $100: el primero se pagó dos veces (Mercado Pago y efectivo).
async function twoCoffees() {
  const s = await session();
  const v1 = await person(s, 'Vicente');
  const v2 = await person(s, 'Vicente 2');
  const paid = await order(s, { participantId: v1, pay: 'PAID' });
  const owed = await order(s, { participantId: v2 });
  await payment({ sessionId: s, provider: 'CASH', participantId: v1, cashSessionId: cash });
  const dup = await payment({ sessionId: s });
  const r = await excess(dup);
  return { s, paid, owed, dup, r };
}

test('los dos cafés: lo que sobró salda la mesa, sin devolver, sin caja y sin otro pago', { skip: SKIP }, async () => {
  const { s, owed, dup } = await twoCoffees();
  const [c] = await excessCases();
  assert.deepEqual([c.useAmount, c.owes], ['100.00', '100.00']);
  const r = await use(c);
  assert.deepEqual([r.used, r.left, r.remaining], ['100.00', '0.00', '0.00']);
  const ses = await row('table_sessions', s);
  assert.deepEqual([ses.paid_amount, ses.status], ['200.00', 'PAID']);
  assert.equal((await row('orders', owed)).payment_status, 'PAID');
  assert.equal((await row('payments', dup)).status, 'APPROVED');
  assert.deepEqual(await refundsOf(dup), [['100.00', 'APPLIED']]);
  assert.deepEqual(await moves(), []);
  const [[{ n }]] = await db.query('SELECT COUNT(*) n FROM payments WHERE tenant_id = ?', [T]);
  assert.equal(n, 2);
  const bal = await pay.getSessionBalance(T, s);
  assert.equal(bal.remaining, '0.00');
  bal.byParticipant.forEach((p) => assert.equal(p.remaining, '0.00', p.name));
  assert.equal((await recon.listCases(T, b)).cases.length, 0);
  const { data: [done] } = await recon.listResolved(T, b);
  assert.deepEqual([done.resolution, done.amount, done.label], ['USED', '100.00', 'Mesa 5']);
  const [[a]] = await db.query("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_type = 'reconciliation'", [T]);
  assert.equal(a.action, 'use_excess');
});

test('sobró más de lo que falta: se usa lo justo y el resto sigue para devolver', { skip: SKIP }, async () => {
  const s = await session({ total: '130.00', paid: '100.00' });
  await order(s, { total: '100.00', pay: 'PAID' });
  const owed = await order(s, { total: '30.00' });
  const p = await payment({ sessionId: s });
  await excess(p);
  const [c] = await excessCases();
  assert.deepEqual([c.amount, c.useAmount], ['100.00', '30.00']);
  const r = await use(c);
  assert.deepEqual([r.used, r.left], ['30.00', '70.00']);
  assert.equal((await row('table_sessions', s)).paid_amount, '130.00');
  assert.equal((await row('orders', owed)).payment_status, 'PAID');
  assert.deepEqual(await refundsOf(p), [['70.00', 'PENDING'], ['30.00', 'APPLIED']]);
  const [rest] = await excessCases();
  assert.deepEqual([rest.amount, rest.useAmount, rest.canReturn], ['70.00', null, true]);
  // Y ese resto se devuelve como siempre.
  await recon.returnCase(T, { branchId: b, type: 'EXCESS', id: rest.id, amount: '70.00', method: 'CASH', cashSessionId: cash }, {});
  assert.equal((await row('table_sessions', s)).paid_amount, '130.00');
  assert.equal((await row('payments', p)).status, 'PARTIALLY_REFUNDED');
  assert.deepEqual((await moves()).map((m) => [m.type, m.amount]), [['REFUND', '-70.00']]);
});

test('el mismo sobrante se usa en dos veces por el mismo monto y quedan las dos anotadas', { skip: SKIP }, async () => {
  const s = await session({ total: '110.00', paid: '100.00' });
  const p = await payment({ sessionId: s });
  await excess(p);
  await use((await excessCases())[0]);
  await db.query('UPDATE table_sessions SET total_amount = 120 WHERE id = ?', [s]);
  await use((await excessCases())[0]);
  assert.equal((await row('table_sessions', s)).paid_amount, '120.00');
  assert.deepEqual(await refundsOf(p), [['80.00', 'PENDING'], ['10.00', 'APPLIED'], ['10.00', 'APPLIED']]);
  assert.equal((await recon.listResolved(T, b)).total, 2);
});

test('no alcanza para todo: la mesa sigue debiendo la diferencia y se marca primero lo de quien pagó', { skip: SKIP }, async () => {
  const s = await session({ status: 'PARTIALLY_PAID', total: '400.00', paid: '100.00' });
  const ana = await person(s, 'Ana');
  const beto = await person(s, 'Beto');
  await order(s, { participantId: ana, pay: 'PAID' });
  const deBeto = await order(s, { participantId: beto });
  const deAna = await order(s, { participantId: ana });
  const deBeto2 = await order(s, { participantId: beto });
  await excess(await payment({ sessionId: s, kind: 'SESSION_INDIVIDUAL', participantId: ana }));
  const r = await use((await excessCases())[0]);
  assert.deepEqual([r.used, r.left, r.remaining], ['100.00', '0.00', '200.00']);
  const ses = await row('table_sessions', s);
  assert.deepEqual([ses.paid_amount, ses.status], ['200.00', 'PARTIALLY_PAID']);
  assert.equal((await row('orders', deAna)).payment_status, 'PAID');
  assert.equal((await row('orders', deBeto)).payment_status, 'UNPAID');
  assert.equal((await row('orders', deBeto2)).payment_status, 'UNPAID');
  const bal = await pay.getSessionBalance(T, s);
  assert.deepEqual(bal.byParticipant.map((p) => [p.name, p.remaining]), [['Ana', '0.00'], ['Beto', '200.00']]);
});

test('cuatro toques a la vez: se usa una sola vez', { skip: SKIP }, async () => {
  const { s, dup } = await twoCoffees();
  await db.query('UPDATE table_sessions SET total_amount = 900 WHERE id = ?', [s]);
  const [c] = await excessCases();
  const rs = await Promise.allSettled([1, 2, 3, 4].map(() => use(c)));
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await row('table_sessions', s)).paid_amount, '200.00');
  assert.deepEqual(await refundsOf(dup), [['100.00', 'APPLIED']]);
});

test('usar y devolver la misma plata a la vez: gana uno solo', { skip: SKIP }, async () => {
  for (let i = 0; i < 5; i += 1) {
    await wipe();
    for (const t of ['cash_movements', 'refunds', 'payment_transactions', 'payment_allocations', 'payments', 'orders', 'session_participants', 'table_sessions']) await db.query(`DELETE FROM ${t} WHERE tenant_id = ?`, [T]);
    const { s } = await twoCoffees();
    const [c] = await excessCases();
    const rs = await Promise.allSettled([
      use(c), recon.returnCase(T, { branchId: b, type: 'EXCESS', id: c.id, amount: c.amount, method: 'CASH', cashSessionId: cash }, {}),
    ]);
    assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
    const returned = (await moves()).length === 1;
    assert.equal((await row('table_sessions', s)).paid_amount, returned ? '100.00' : '200.00');
  }
});

test('usar mientras cobran la mesa en efectivo: nunca queda pagada de más', { skip: SKIP }, async () => {
  for (let i = 0; i < 5; i += 1) {
    await wipe();
    for (const t of ['cash_movements', 'refunds', 'payment_transactions', 'payment_allocations', 'payments', 'orders', 'session_participants', 'table_sessions']) await db.query(`DELETE FROM ${t} WHERE tenant_id = ?`, [T]);
    const { s, r } = await twoCoffees();
    const [c] = await excessCases();
    const rs = await Promise.allSettled([use(c), pay.chargeSession(T, s, { mode: 'GROUP', provider: 'CASH', cashSessionId: cash }, {})]);
    assert.equal(rs.filter((x) => x.status === 'fulfilled').length, 1, rs.map((x) => x.reason?.message).join(' | '));
    assert.equal((await row('table_sessions', s)).paid_amount, '200.00');
    const cobrado = (await moves()).length === 1;
    assert.equal((await row('refunds', r)).status, cobrado ? 'PENDING' : 'APPLIED');
  }
});

test('si cambió lo que debe la mesa, no se usa otro monto del que se confirmó', { skip: SKIP }, async () => {
  const { s, dup } = await twoCoffees();
  const [c] = await excessCases();
  await db.query('UPDATE table_sessions SET total_amount = 150 WHERE id = ?', [s]);
  await assert.rejects(use(c), code('CASE_CHANGED'));
  assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
  assert.deepEqual(await refundsOf(dup), [['100.00', 'PENDING']]);
});

test('no se ofrece ni se acepta: mesa cerrada, mesa que no debe, pago retenido o ya devuelto por Mercado Pago', { skip: SKIP }, async () => {
  const table = async (n) => (await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, b, n]))[0].insertId;
  const closed = await session({ status: 'CLOSED' });
  await excess(await payment({ sessionId: closed }));
  const even = await session({ status: 'PAID', total: '100.00' });
  await excess(await payment({ sessionId: even }));
  const held = await session({ table: await table('6') });
  await excess(await payment({ sessionId: held }, '100.00', 'CANCELLED', { statusDetail: 'Monto distinto en Mercado Pago: operación 1: revisar' }));
  const back = await session({ table: await table('7') });
  await excess(await payment({ sessionId: back }, '100.00', 'REFUNDED'));
  const cs = await excessCases();
  assert.equal(cs.length, 4);
  for (const c of cs) {
    assert.equal(c.useAmount, null);
    await assert.rejects(use(c, { use: '100.00' }), code('USE_NOT_ALLOWED'));
  }
  for (const s of [closed, even, held, back]) assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
});

test('si el cliente ya pagó online lo que faltaba, se acredita eso y no se usa lo que sobró', { skip: SKIP }, async () => {
  const { s, dup } = await twoCoffees();
  const { id } = await payRepo.createPayment(T, { branchId: b, sessionId: s, kind: 'SESSION_GROUP', provider: 'MERCADOPAGO', amount: '100.00' });
  await payRepo.setPaymentStatus(T, id, 'PENDING', { providerRef: 'pref-x' });
  mpProvider.findPaymentByExternalReference = async () => ({ id: 777001, status: 'approved', amount: 100, currency: 'ARS' });
  const [c] = await excessCases();
  await assert.rejects(use(c), code('PAID_ONLINE'));
  assert.equal((await row('table_sessions', s)).paid_amount, '200.00');
  assert.deepEqual(await refundsOf(dup), [['100.00', 'PENDING']]);
});

test('Mercado Pago dice que esa plata ya no está, o no contesta: no se usa', { skip: SKIP }, async () => {
  const s = await session();
  const p = await payment({ sessionId: s }, '100.00', 'APPROVED', {}, '555001');
  await excess(p);
  const [c] = await excessCases();
  const realFetch = mpProvider.fetchPaymentStatus;
  try {
    mpProvider.fetchPaymentStatus = async () => ({ status: 'refunded' });
    await assert.rejects(use(c), code('USE_NOT_ALLOWED'));
    mpProvider.fetchPaymentStatus = async () => { throw new Error('sin red'); };
    await assert.rejects(use(c), code('PAYMENT_UNVERIFIED'));
    assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
    // El aviso de la devolución entra justo antes de anotar el uso.
    mpProvider.fetchPaymentStatus = async (op) => { await payRepo.noteMpMoneyBack(T, p, op, db); return { status: 'approved' }; };
    await assert.rejects(use(c), code('USE_NOT_ALLOWED'));
    await db.query("DELETE FROM payment_transactions WHERE payment_id = ? AND status = 'mp_money_back'", [p]);
    let asked;
    mpProvider.fetchPaymentStatus = async (op) => { asked = op; return { status: 'approved' }; };
    await use(c);
    assert.equal(asked, '555001');
    assert.equal((await row('table_sessions', s)).paid_amount, '200.00');
  } finally { mpProvider.fetchPaymentStatus = realFetch; }
});

test('el mismo link pagado dos veces: no se ofrece usarlo, así una devolución posterior nunca sale doble', { skip: SKIP }, async () => {
  const s = await session();
  const p = await payment({ sessionId: s }, '100.00', 'APPROVED', {}, '1');
  await payRepo.addTransaction(T, p, { type: 'CAPTURE', amount: '100.00', status: 'approved_repeated', providerTxnId: '2' });
  await excess(p);
  const [c] = await excessCases();
  assert.deepEqual([c.useAmount, c.canReturn], [null, true]);
  const realFetch = mpProvider.fetchPaymentStatus;
  mpProvider.fetchPaymentStatus = async () => ({ status: 'approved' });
  try { await assert.rejects(use(c, { use: '100.00' }), code('USE_NOT_ALLOWED')); } finally { mpProvider.fetchPaymentStatus = realFetch; }
  assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
});

test('devolver después un pago ya usado: vuelve su monto una vez y la mesa debe eso', { skip: SKIP }, async () => {
  const { s, dup } = await twoCoffees();
  await use((await excessCases())[0]);
  await pay.refundPayment(T, dup, { reason: 'lo pidió', manual: true }, {});
  assert.deepEqual(await refundsOf(dup), [['100.00', 'APPLIED'], ['100.00', 'APPROVED']]);
  const ses = await row('table_sessions', s);
  assert.deepEqual([ses.paid_amount, ses.status], ['100.00', 'PARTIALLY_PAID']);
  await assert.rejects(pay.refundPayment(T, dup, { reason: 'otra vez', manual: true }, {}));
});

test('sobró de un cobro en efectivo: se usa igual y la caja sigue como estaba', { skip: SKIP }, async () => {
  const s = await session();
  await excess(await payment({ sessionId: s, provider: 'CASH', cashSessionId: cash }));
  await use((await excessCases())[0]);
  assert.equal((await row('table_sessions', s)).paid_amount, '200.00');
  assert.deepEqual(await moves(), []);
});

test('ya usado no se puede reabrir, y si después cancelan ese pedido se puede devolver', { skip: SKIP }, async () => {
  const { s, dup, owed } = await twoCoffees();
  await use((await excessCases())[0]);
  const { data: [done] } = await recon.listResolved(T, b);
  await assert.rejects(recon.reopenCase(T, done.id, {}), code('USE_FINAL'));
  await db.query("UPDATE orders SET status = 'CANCELLED', cancelled_at = NOW() WHERE id = ?", [owed]);
  await db.query('UPDATE table_sessions SET total_amount = 100 WHERE id = ?', [s]);
  const [c] = (await recon.listCases(T, b)).cases;
  assert.deepEqual([c.type, c.amount, c.canReturn], ['OVERPAID', '100.00', true]);
  await recon.returnCase(T, { branchId: b, type: 'OVERPAID', id: c.id, amount: c.amount, method: 'MERCADOPAGO' }, {});
  assert.equal((await row('payments', dup)).status, 'REFUNDED');
  assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
});

test('ruta: el cajero puede, quien no puede devolver no, y otra sucursal u otra empresa no llegan al caso', { skip: SKIP }, async () => {
  const { s } = await twoCoffees();
  const [c] = await excessCases();
  const post = (h, body) => fetch(`${srv.baseUrl}/api/payments/reconciliation/use`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': String(T), ...h }, body: JSON.stringify(body),
  });
  const body = { branchId: b, type: 'EXCESS', id: c.id, amount: c.amount, use: c.useAmount };
  assert.equal((await post(ver, body)).status, 403);
  assert.equal((await post(caj, { ...body, branchId: b2 })).status, 409);
  assert.equal((await post(caj, { ...body, type: 'OVERPAID' })).status, 422);
  await assert.rejects(recon.useCase(T2, body, {}), code('CASE_CHANGED'));
  assert.equal((await row('table_sessions', s)).paid_amount, '100.00');
  const ok = await post(caj, body);
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal((await row('table_sessions', s)).paid_amount, '200.00');
});
