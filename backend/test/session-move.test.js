// "Cambiar de mesa" (pedido del dueño 2026-12-06: les da el sol, hace frío
// afuera). La cuenta pasa ENTERA a una mesa libre de la misma sucursal:
//  - pedidos, pagos y personas no se tocan; los celulares siguen pidiendo;
//  - la mesa de origen queda libre y su QR abre una cuenta nueva;
//  - el QR de la mesa nueva entra a la cuenta que se movió;
//  - no se puede pasar a una mesa ocupada, de otra sucursal o empresa,
//    ni mover una cuenta cerrada;
//  - una invitación hecha antes de mover sigue llevando al mismo grupo.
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
const { verifyTableSessionToken } = require('../src/auth/sessionToken');

const T = 998965;
const T2 = 998966;
const guest = { kind: 'guest', actorId: null };
const staff = { actorId: null, req: {} };
const ctx = {};
let n = 0;

async function tenant(id, slug) {
  await resetTenant(id);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [id, slug, slug]);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [id]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [id, 'centro', 'Centro']);
  return b.insertId;
}

before(async () => {
  ctx.branchId = await tenant(T, 'mover-test');
  ctx.branch2 = await tenant(T2, 'mover-test-2');
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'norte', 'Norte']);
  ctx.otherBranch = b.insertId;
  await openCash(T, ctx.branchId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});

after(async () => {
  await resetTenant(T);
  await resetTenant(T2);
  await db.end().catch(() => {});
});

async function newTable(tenantId = T, branchId = ctx.branchId) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)' /* 8 lugares: el tope por QR (5.31 #1) no es lo que se prueba acá */, [tenantId, branchId, `M${n}`]);
  const qr = await tablesRepo.createQrToken(tenantId, branchId, t.insertId);
  return { id: t.insertId, code: `M${n}`, qr };
}
async function seated(name = 'Ana') {
  const table = await newTable();
  const started = await tablesSvc.startSession(table.qr, { displayName: name }, {});
  return { table, started, scope: verifyTableSessionToken(started.token) };
}
async function order(scope, qty = 1) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: scope.sessionId, participantId: scope.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}
const tableRow = async (id) => (await db.query('SELECT status, current_session_id FROM tables WHERE id = ?', [id]))[0][0];
const sessRow = async (id) => (await db.query('SELECT table_id, status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [id]))[0][0];

test('pasa la cuenta entera a la mesa nueva y deja libre la vieja', async () => {
  const a = await seated('Ana');
  const orderId = await order(a.scope, 3);
  const two = await tablesSvc.startSession(a.table.qr, { displayName: 'Beto' }, {});
  await order(verifyTableSessionToken(two.token), 1); // Beto también pidió: queda saldo
  const [[p1]] = await db.query('SELECT public_id FROM session_participants WHERE id = ?', [a.scope.participantId]);
  await paySvc.chargeSession(T, a.scope.sessionId, { mode: 'INDIVIDUAL', participantId: p1.public_id, provider: 'CASH' }, staff);
  const before = await sessRow(a.scope.sessionId);
  const to = await newTable();

  const view = await tablesSvc.moveSession(T, a.scope.sessionId, to.id, {});
  assert.equal(view.table_id, to.id);

  const after = await sessRow(a.scope.sessionId);
  assert.equal(after.table_id, to.id);
  assert.equal(after.status, before.status, 'el estado no cambia');
  assert.equal(after.total_amount, before.total_amount, 'el total no cambia');
  assert.equal(after.paid_amount, before.paid_amount, 'lo pagado no cambia');
  assert.equal((await tableRow(a.table.id)).current_session_id, null);
  assert.equal((await tableRow(a.table.id)).status, 'FREE');
  assert.equal((await tableRow(to.id)).current_session_id, a.scope.sessionId);
  assert.notEqual((await tableRow(to.id)).status, 'FREE');

  // El pedido sigue igual y la cocina ve la mesa nueva.
  const [[o]] = await db.query('SELECT session_id, status FROM orders WHERE id = ?', [orderId]);
  assert.equal(o.session_id, a.scope.sessionId);
  const [[k]] = await db.query('SELECT tb.code FROM orders o JOIN table_sessions ts ON ts.id = o.session_id JOIN tables tb ON tb.id = ts.table_id WHERE o.id = ?', [orderId]);
  assert.equal(k.code, to.code);

  // Los dos celulares siguen en la mesa y la ven con su número nuevo.
  const g = await tablesSvc.getGuestSession(a.scope);
  assert.equal(g.table.code, to.code);
  assert.equal(g.participants.length, 2);
  await order(verifyTableSessionToken(two.token), 1);
});

test('el QR de la mesa vieja abre otra cuenta; el de la nueva entra al grupo', async () => {
  const a = await seated('Ana');
  await order(a.scope, 1);
  const to = await newTable();
  await tablesSvc.moveSession(T, a.scope.sessionId, to.id, {});

  const viaNew = await tablesSvc.startSession(to.qr, { displayName: 'Ceci' }, {});
  assert.equal(viaNew.session.id, a.started.session.id, 'la mesa nueva entra a la cuenta movida');
  const viaOld = await tablesSvc.startSession(a.table.qr, { displayName: 'Otro grupo' }, {});
  assert.notEqual(viaOld.session.id, a.started.session.id, 'la mesa vieja empieza de cero');
  const [[fresh]] = await db.query('SELECT total_amount FROM table_sessions WHERE public_id = ?', [viaOld.session.id]);
  assert.equal(fresh.total_amount, '0.00');
});

test('no se puede pasar a una mesa ocupada (y no cambia nada)', async () => {
  const a = await seated('Ana');
  const b = await seated('Otra');
  await assert.rejects(() => tablesSvc.moveSession(T, a.scope.sessionId, b.table.id, {}),
    (e) => { assert.equal(e.code, 'TABLE_OCCUPIED'); return true; });
  assert.equal((await sessRow(a.scope.sessionId)).table_id, a.table.id);
  assert.equal((await tableRow(a.table.id)).current_session_id, a.scope.sessionId);
  assert.equal((await tableRow(b.table.id)).current_session_id, b.scope.sessionId);
});

test('ni a la misma mesa, ni a otra sucursal, ni a otra empresa, ni una cuenta cerrada', async () => {
  const a = await seated('Ana');
  await assert.rejects(() => tablesSvc.moveSession(T, a.scope.sessionId, a.table.id, {}), (e) => e.status === 422);
  const other = await newTable(T, ctx.otherBranch);
  await assert.rejects(() => tablesSvc.moveSession(T, a.scope.sessionId, other.id, {}), (e) => e.status === 422);
  const foreign = await newTable(T2, ctx.branch2);
  await assert.rejects(() => tablesSvc.moveSession(T, a.scope.sessionId, foreign.id, {}), (e) => e.status === 404);
  assert.equal((await sessRow(a.scope.sessionId)).table_id, a.table.id);

  const c = await seated('Cerrada');
  await tablesSvc.closeSession(T, c.scope.sessionId, {});
  const free = await newTable();
  await assert.rejects(() => tablesSvc.moveSession(T, c.scope.sessionId, free.id, {}),
    (e) => { assert.equal(e.code, 'SESSION_CLOSED'); return true; });
  assert.equal((await tableRow(free.id)).current_session_id, null);
});

test('una invitación hecha antes de mover lleva al mismo grupo en la mesa nueva', async () => {
  const a = await seated('Ana');
  const inv = await tablesSvc.createInvite(a.scope);
  const to = await newTable();
  await tablesSvc.moveSession(T, a.scope.sessionId, to.id, {});

  const place = await tablesSvc.resolveInvite(inv.token);
  assert.equal(place.table.code, to.code);
  const joined = await tablesSvc.startSessionByInvite(inv.token, { displayName: 'Dani' }, {});
  assert.equal(joined.session.id, a.started.session.id);

  // Y una invitación nueva, hecha con el pase viejo, también.
  const inv2 = await tablesSvc.createInvite(a.scope);
  const joined2 = await tablesSvc.startSessionByInvite(inv2.token, { displayName: 'Eli' }, {});
  assert.equal(joined2.session.id, a.started.session.id);
});
