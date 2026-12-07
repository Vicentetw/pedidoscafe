// "Qué mozo atendió la mesa" (pedido del dueño 2026-12-07). Cuando la abre
// el comensal por QR, la mesa no tiene mozo; queda anotado el primero del
// personal que la atiende: carga un pedido, toca "Ya voy" o la cambia de
// mesa. Nunca pisa un mozo ya anotado. Salón muestra el nombre.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const { verifyTableSessionToken } = require('../src/auth/sessionToken');

const T = 998976;
const ctx = {};
let n = 0;

async function user(uid, email, name) {
  const [u] = await db.query(
    `INSERT INTO app_users (firebase_uid, email, display_name, tenant_id, default_branch_id, status) VALUES (?, ?, ?, ?, ?, 'active')`,
    [uid, email, name, T, ctx.branchId]
  );
  return u.insertId;
}

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Mozo', 'mozo-anotado-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  ctx.juan = await user('mozo-anotado-juan', 'juan@mozo.test', 'Juan');
  ctx.ana = await user('mozo-anotado-ana', 'ana.perez@mozo.test', null);
});

after(async () => {
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function newTable() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `W${n}`]);
  return { id: t.insertId, qr: await tablesRepo.createQrToken(T, ctx.branchId, t.insertId) };
}
async function seated() {
  const table = await newTable();
  const started = await tablesSvc.startSession(table.qr, { displayName: 'Marta' }, {});
  return { table, scope: verifyTableSessionToken(started.token) };
}
const staff = (id) => ({ kind: 'staff', actorId: id });
const req = (id) => ({ appUser: { id } });
const waiterOf = async (sessionId) => (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === sessionId);

test('mesa abierta por QR: sin mozo; el que carga el primer pedido queda anotado', async () => {
  const a = await seated();
  assert.equal((await waiterOf(a.scope.sessionId)).waiter_user_id, null);
  await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, channel: 'TABLE' }, staff(ctx.juan));
  const row = await waiterOf(a.scope.sessionId);
  assert.equal(row.waiter_user_id, ctx.juan);
  assert.equal(row.waiter_name, 'Juan');
});

test('no pisa al mozo ya anotado', async () => {
  const a = await seated();
  await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, channel: 'TABLE' }, staff(ctx.juan));
  await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, channel: 'TABLE' }, staff(ctx.ana));
  await tablesSvc.callWaiter(a.scope);
  await tablesSvc.clearWaiterCall(T, a.scope.sessionId, req(ctx.ana));
  assert.equal((await waiterOf(a.scope.sessionId)).waiter_user_id, ctx.juan);
});

test('"Ya voy" anota al mozo; sin nombre se muestra el principio del correo', async () => {
  const a = await seated();
  await tablesSvc.callWaiter(a.scope);
  await tablesSvc.clearWaiterCall(T, a.scope.sessionId, req(ctx.ana));
  const row = await waiterOf(a.scope.sessionId);
  assert.equal(row.waiter_user_id, ctx.ana);
  assert.equal(row.waiter_name, 'ana.perez');
});

test('cambiar de mesa anota al mozo', async () => {
  const a = await seated();
  const to = await newTable();
  await tablesSvc.moveSession(T, a.scope.sessionId, to.id, req(ctx.juan));
  assert.equal((await waiterOf(a.scope.sessionId)).waiter_user_id, ctx.juan);
});

test('el pedido del comensal desde su celular no anota mozo', async () => {
  const a = await seated();
  await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, participantId: a.scope.participantId, channel: 'TABLE' }, { kind: 'guest', actorId: null });
  assert.equal((await waiterOf(a.scope.sessionId)).waiter_user_id, null);
});

// "¿Queda registrado quién cobró?": la lista de pagos trae el nombre.
test('la lista de pagos dice quién cobró (null si pagó el cliente online)', async () => {
  const payRepo = require('../src/modules/payments/payments.repository');
  const a = await seated();
  const byJuan = await payRepo.createPayment(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, kind: 'GROUP', provider: 'CASH', amount: '100.00', status: 'APPROVED', createdBy: ctx.juan });
  const byAna = await payRepo.createPayment(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, kind: 'GROUP', provider: 'CASH', amount: '50.00', status: 'APPROVED', createdBy: ctx.ana });
  const online = await payRepo.createPayment(T, { branchId: ctx.branchId, sessionId: a.scope.sessionId, kind: 'GROUP', provider: 'MERCADOPAGO', amount: '10.00', status: 'PENDING' });
  const rows = await payRepo.listPayments(T, { sessionId: a.scope.sessionId });
  const name = (id) => rows.find((r) => r.id === id).created_by_name;
  assert.equal(name(byJuan.id), 'Juan');
  assert.equal(name(byAna.id), 'ana.perez');
  assert.equal(name(online.id), null);
});
