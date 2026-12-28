// Conciliación como lista de tareas, etapa 1 (KNOWN_ISSUES 5.58): cada caso se
// puede archivar con quién y cuándo, sin mover plata.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const recon = require('../src/modules/payments/reconciliation.service');
const payRepo = require('../src/modules/payments/payments.repository');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998941;
const T2 = 998942;
const ENC = 'test-recon-tareas-enc';
const CAJ = 'test-recon-tareas-caj';
let srv; let enc; let caj; let branchId; let branch2; let tableId; let seq = 0;

const pid = () => `01RT${String(++seq).padStart(22, '0')}`;
async function session(fields) {
  const f = { status: 'FORCE_CLOSED', total: '100.00', paid: '0.00', branch: branchId, ...fields };
  const [r] = await db.query(
    'INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status, total_amount, paid_amount, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [pid(), T, f.branch, tableId, f.status, f.total, f.paid, ['CLOSED', 'FORCE_CLOSED'].includes(f.status) ? new Date() : null]);
  return r.insertId;
}
async function order(fields) {
  const f = { status: 'CANCELLED', pay: 'PAID', total: '80.00', sessionId: null, ...fields };
  const [r] = await db.query(
    "INSERT INTO orders (public_id, tenant_id, branch_id, session_id, channel, status, payment_status, total, cancelled_at, delivered_at, cancel_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'no quedaba')",
    [pid(), T, branchId, f.sessionId, f.sessionId ? 'TABLE' : 'COUNTER', f.status, f.pay, f.total]);
  return r.insertId;
}
async function excess(sessionId, amount = '100.00', status = 'APPROVED', extra = {}) {
  const { id } = await payRepo.createPayment(T, { branchId, kind: 'SESSION_GROUP', sessionId, provider: 'MERCADOPAGO', amount });
  await payRepo.setPaymentStatus(T, id, status, extra);
  return payRepo.createRefund(T, id, { amount, status: 'PENDING', reason: 'duplicado' });
}
const pick = (c) => ({ type: c.type, id: c.id, amount: c.amount });
const api = async (path, headers, body) => {
  const res = await fetch(`${srv.baseUrl}/api/payments/reconciliation/${path}`, body === undefined ? { headers }
    : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const archive = (cases, resolution, extra = {}) => recon.resolveCases(T, { branchId, resolution, cases, ...extra }, {});
// Toda la plata y los estados: archivar no puede cambiar nada de esto.
async function money() {
  const out = {};
  for (const t of ['payments', 'refunds', 'orders', 'table_sessions', 'payment_transactions', 'cash_movements']) {
    [out[t]] = await db.query(`SELECT * FROM ${t} WHERE tenant_id = ? ORDER BY id`, [T]);
  }
  return JSON.stringify(out);
}
const wipe = () => db.query('DELETE FROM reconciliation_resolutions WHERE tenant_id IN (?, ?)', [T, T2]);

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await wipe();
  for (const [t, slug] of [[T, 'recon-tareas'], [T2, 'recon-tareas-2']]) {
    await resetTenant(t);
    await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [t, slug, slug]);
  }
  [{ insertId: branchId }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  [{ insertId: branch2 }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'norte', 'Norte']);
  [{ insertId: tableId }] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, branchId, '5']);
  enc = await getTestAuthHeaders(ENC, { isSuperadmin: false, tenantId: T, roleCodes: ['encargado'] });
  caj = await getTestAuthHeaders(CAJ, { isSuperadmin: false, tenantId: T, roleCodes: ['cajero'] });
});
beforeEach(async () => {
  if (!RUN) return;
  await wipe();
  for (const t of ['refunds', 'payment_transactions', 'payments', 'orders', 'table_sessions', 'audit_log']) await db.query(`DELETE FROM ${t} WHERE tenant_id = ?`, [T]);
});
after(async () => {
  if (!RUN) return;
  await wipe();
  await deleteTestUser(ENC).catch(() => {});
  await deleteTestUser(CAJ).catch(() => {});
  await resetTenant(T);
  await resetTenant(T2);
  if (srv) await srv.close();
  await closeDb();
});

test('cada caso dice qué es, de qué mesa y cómo se puede archivar', { skip: SKIP }, async () => {
  await session({ total: '300.00', paid: '100.00' });
  await excess(await session({ status: 'CLOSED', paid: '100.00' }));
  await excess(await session({ status: 'OPEN', total: '0.00' }), '70.00');
  await excess(await session({ status: 'CLOSED', paid: '100.00' }), '9.00', 'CANCELLED', { statusDetail: 'Monto distinto en Mercado Pago, operación 1: revisar' });
  await order({ status: 'DELIVERED', pay: 'UNPAID', total: '35.00' });
  const { cases, archiveReady, truncated } = await recon.listCases(T, branchId);
  assert.equal(archiveReady, true);
  assert.equal(truncated, false);
  const by = (a) => cases.find((c) => c.amount === a);
  assert.deepEqual([by('200.00').type, by('200.00').label, by('200.00').options], ['FORCED', 'Mesa 5', ['LOSS', 'TEST']]);
  assert.deepEqual([by('100.00').type, by('100.00').tableOpen, by('100.00').options], ['EXCESS', false, ['NOT_CLAIMED', 'TEST']]);
  assert.deepEqual([by('70.00').tableOpen, by('70.00').options], [true, ['TEST']]);
  assert.deepEqual([by('9.00').held, by('9.00').options], [true, ['TEST']]);
  assert.equal(by('35.00').type, 'UNPAID_ORDER');
  assert.match(by('35.00').label, /^Pedido #/);
});

test('un pedido cancelado que dejó la mesa cobrada de más es UN caso, no dos', { skip: SKIP }, async () => {
  const s = await session({ status: 'CLOSED', total: '0.00', paid: '80.00' });
  await order({ sessionId: s });
  const { cases } = await recon.listCases(T, branchId);
  assert.deepEqual(cases.map((c) => [c.type, c.amount, c.reason]), [['OVERPAID', '80.00', 'no quedaba']]);
  await archive(cases.map(pick), 'EXCHANGED');
  assert.equal((await recon.listCases(T, branchId)).cases.length, 0);
});

test('un pedido cancelado y pago cuya plata cubrió otra cosa sigue a la vista', { skip: SKIP }, async () => {
  await order({ sessionId: await session({ status: 'CLOSED', total: '80.00', paid: '80.00' }) });
  assert.deepEqual((await recon.listCases(T, branchId)).cases.map((c) => c.type), ['CANCELLED']);
});

test('un cancelado con parte ya devuelta lo dice, para no devolver de más', { skip: SKIP }, async () => {
  await order({ pay: 'PARTIALLY_PAID', total: '80.00' });
  await order({ total: '40.00' });
  const { cases } = await recon.listCases(T, branchId);
  assert.deepEqual(cases.map((c) => [c.amount, c.partial]).sort(), [['40.00', false], ['80.00', true]]);
});

test('archivar no toca pagos, devoluciones, pedidos, mesas ni caja, y guarda quién y cuándo', { skip: SKIP }, async () => {
  await session({ total: '300.00', paid: '100.00' });
  await excess(await session({ status: 'CLOSED', paid: '100.00' }));
  const antes = await money();
  const { body: list } = await api(`cases?branchId=${branchId}`, enc);
  const r = await api('resolve', enc, { branchId, resolution: 'TEST', cases: list.cases.map(pick) });
  assert.deepEqual([r.status, r.body], [200, { resolved: 2, skipped: 0 }]);
  assert.equal(await money(), antes);
  assert.equal((await api(`cases?branchId=${branchId}`, enc)).body.cases.length, 0);
  const { body: done } = await api(`resolved?branchId=${branchId}`, enc);
  assert.equal(done.total, 2);
  assert.ok(done.data.every((x) => x.resolution === 'TEST' && x.label === 'Mesa 5' && x.resolved_by_name && x.resolved_at));
  const [audit] = await db.query("SELECT action, actor_user_id FROM audit_log WHERE tenant_id = ? AND entity_type = 'reconciliation'", [T]);
  assert.equal(audit.length, 1);
  assert.ok(audit[0].actor_user_id);
});

test('el cajero ve la lista pero no puede archivar ni reabrir', { skip: SKIP }, async () => {
  await session({});
  const { status, body } = await api(`cases?branchId=${branchId}`, caj);
  assert.equal(status, 200);
  assert.equal((await api('resolve', caj, { branchId, resolution: 'LOSS', cases: body.cases.map(pick) })).status, 403);
  await archive(body.cases.map(pick), 'LOSS');
  const { data: [row] } = await recon.listResolved(T, branchId);
  assert.equal((await api(`resolved/${row.id}/reopen`, caj, {})).status, 403);
});

test('dos personas archivan lo mismo a la vez: queda una sola vez', { skip: SKIP }, async () => {
  await session({});
  const cases = (await recon.listCases(T, branchId)).cases.map(pick);
  const rs = await Promise.all([1, 2, 3, 4].map(() => archive(cases, 'LOSS')));
  assert.equal(rs.reduce((n, r) => n + r.resolved, 0), 1);
  assert.equal(rs.reduce((n, r) => n + r.skipped, 0), 3);
  assert.equal((await recon.listResolved(T, branchId)).total, 1);
});

test('si después cambia el monto, el caso vuelve a aparecer', { skip: SKIP }, async () => {
  const s = await session({});
  await archive((await recon.listCases(T, branchId)).cases.map(pick), 'LOSS');
  await db.query('UPDATE table_sessions SET total_amount = 150.00 WHERE id = ?', [s]);
  assert.deepEqual((await recon.listCases(T, branchId)).cases.map((c) => c.amount), ['150.00']);
});

test('un monto viejo o inventado no archiva nada', { skip: SKIP }, async () => {
  const s = await session({});
  assert.deepEqual(await archive([{ type: 'FORCED', id: s, amount: '1.00' }, { type: 'EXCESS', id: 99999999, amount: '1.00' }], 'TEST'), { resolved: 0, skipped: 2 });
  assert.equal((await recon.listResolved(T, branchId)).total, 0);
});

test('no se archiva de una forma que no corresponde, y no queda a medias', { skip: SKIP }, async () => {
  await session({});
  await excess(await session({ status: 'OPEN', total: '0.00' }), '70.00');
  const cases = (await recon.listCases(T, branchId)).cases.map(pick);
  await assert.rejects(archive(cases, 'LOSS'), (e) => e.code === 'RESOLUTION_NOT_ALLOWED');
  assert.equal((await recon.listResolved(T, branchId)).total, 0);
});

test('una mesa abierta cobrada de más no se archiva: lo que sobra se usa con lo próximo que pidan', { skip: SKIP }, async () => {
  await session({ status: 'OPEN', total: '10.00', paid: '30.00' });
  const { cases: [c] } = await recon.listCases(T, branchId);
  assert.deepEqual([c.type, c.tableOpen, c.options], ['OVERPAID', true, []]);
  await assert.rejects(archive([pick(c)], 'TEST'), (e) => e.code === 'RESOLUTION_NOT_ALLOWED');
});

test('otra empresa u otra sucursal no ve, no archiva ni reabre', { skip: SKIP }, async () => {
  await session({});
  const cases = (await recon.listCases(T, branchId)).cases.map(pick);
  assert.equal((await recon.listCases(T2, branchId)).cases.length, 0);
  assert.equal((await recon.listCases(T, branch2)).cases.length, 0);
  assert.equal((await recon.resolveCases(T2, { branchId, resolution: 'LOSS', cases }, {})).resolved, 0);
  assert.equal((await archive(cases, 'LOSS', { branchId: branch2 })).resolved, 0);
  await archive(cases, 'LOSS');
  const { data: [row] } = await recon.listResolved(T, branchId);
  assert.equal((await recon.listResolved(T2, branchId)).total, 0);
  await assert.rejects(recon.reopenCase(T2, row.id, {}), /ya no está archivado/);
});

test('lo archivado por error vuelve a la lista', { skip: SKIP }, async () => {
  await session({});
  await archive((await recon.listCases(T, branchId)).cases.map(pick), 'LOSS');
  const { data: [row] } = await recon.listResolved(T, branchId);
  assert.equal((await api(`resolved/${row.id}/reopen`, enc, {})).status, 200);
  assert.equal((await recon.listCases(T, branchId)).cases.length, 1);
  assert.equal((await api(`resolved/${row.id}/reopen`, enc, {})).status, 404);
});

test('con más de 100 casos los cuenta y los archiva todos juntos', { skip: SKIP }, async () => {
  for (let i = 0; i < 130; i += 1) await session({});
  const { cases, truncated } = await recon.listCases(T, branchId);
  assert.deepEqual([cases.length, truncated], [130, false]);
  assert.equal((await archive(cases.map(pick), 'TEST')).resolved, 130);
  assert.equal((await recon.listResolved(T, branchId)).data.length, 50);
  assert.equal((await recon.listResolved(T, branchId, { offset: 100 })).data.length, 30);
});

test('datos inválidos: 422 y nada archivado', { skip: SKIP }, async () => {
  for (const b of [{}, { branchId, resolution: 'OTRA', cases: [{ type: 'FORCED', id: 1, amount: '1.00' }] },
    { branchId, resolution: 'TEST', cases: [] }, { branchId, resolution: 'TEST', cases: [{ type: 'STALE', id: 1, amount: '1.00' }] },
    { branchId, resolution: 'TEST', cases: [{ type: 'FORCED', id: 1, amount: '-1' }] }]) {
    assert.equal((await api('resolve', enc, b)).status, 422);
  }
  assert.equal((await api('cases', enc)).status, 422);
});

test('sin la migración 0022 la lista se ve igual y archivar avisa', { skip: SKIP }, async () => {
  await session({});
  await db.query('RENAME TABLE reconciliation_resolutions TO recon_guardada');
  try {
    const r = await recon.listCases(T, branchId);
    assert.deepEqual([r.cases.length, r.archiveReady], [1, false]);
    assert.deepEqual(await recon.listResolved(T, branchId), { data: [], total: 0 });
    await assert.rejects(archive(r.cases.map(pick), 'LOSS'), (e) => e.code === 'MIGRATION_PENDING');
    await assert.rejects(recon.reopenCase(T, 1, {}), (e) => e.code === 'MIGRATION_PENDING');
  } finally {
    await db.query('RENAME TABLE recon_guardada TO reconciliation_resolutions');
  }
});
